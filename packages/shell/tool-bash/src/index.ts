/**
 * Model-facing Consumer of the `ctx.shell` capability seam. Background calls
 * register process handles with `ctx.jobs`; their work uses job cancellation
 * rather than the tool-call signal after an id is returned.
 *
 * TODO(permissions): deployment policy belongs in `tools/pre-execute` and
 * sandboxing executors; see docs/architecture.md § Where new behavior goes.
 * @module @aeven/tool-bash
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { extname, isAbsolute, normalize, relative, resolve as resolvePath } from 'node:path'
import { defineTool, TOOL_ABORTED } from '@aeven/tools'
import type { GenericCallView, TerminalCallView, ToolExecution, ToolResult, ToolResultView } from '@aeven/tools'
import { HarnessError } from '@aeven/llm'
import type { Agent } from '@aeven/agent'
import type { FileSystem, FsTarget } from '@aeven/fs'
import type { FileAttachmentRef, ImageAttachmentRef } from '@aeven/attachment'
import type { JobId, JobOutcome, JobProducedFile, JobRegistry } from '@aeven/jobs'
import { sessionDirectory } from '@aeven/working-directory'
import type {} from '@aeven/user-approval'
import type {} from '@aeven/shell-env'
import type {} from '@aeven/host-app-preview'
import type { SandboxExecutionPolicy, SandboxMode } from '@aeven/sandbox'
import { ESCALATION_TARGETS, approveEscalation, canonicalPath, validateEscalationArgs } from '@aeven/sandbox'
import type { SandboxPolicyService } from '@aeven/sandbox-policy'
import { AVN_ENV_PREFIX, isDetachedRun } from '@aeven/shell'
import type { ShellProcess, ShellRunResult } from '@aeven/shell'
import { processOutcome, processSources } from './background.ts'
import { BACKGROUND_ACK, parseExitStatus, renderResult } from './render.ts'
import { sharedBytesOf, shareOutputs, type SharedOutputs } from './share.ts'
import { ShareLedger } from './share-ledger.ts'
import { watchAppBuilds, watchOutputs } from './detect-outputs.ts'
import { isPreApprovedSkillScript, type EscalationSkillScript } from './skill-escalation.ts'
import type {} from '@aeven/skill'

export const name = 'tool-bash'
export const inject = ['tools', 'shell', 'systemPrompt', 'shellEnv']

/** Default foreground budget before a still-running command is handed to a background job. */
const DEFAULT_DETACH_AFTER_MS = 20_000

/** Configuration for the bash tool. */
export interface Config {
  /** Expose `run_in_background` (default true); disabled calls are also rejected. */
  enableRunInBackground?: boolean
  /**
   * How long a foreground command may run before the tool hands it back as a
   * background job (default 20000). Applies only when `run_in_background` is
   * available and a job runtime is mounted; without one, foreground calls wait.
   */
  detachAfterMs?: number
  /**
   * Store each file a command lists in `output_files` and produces inside the
   * session workspace as an attachment shown at the call: images inline,
   * other files as downloads (default false). A declared path outside the
   * workspace is then refused. For deployments whose readers cannot open the
   * Host's folders; it requires `ctx.attachments`.
   */
  shareOutputFiles?: boolean
  /**
   * Store a copy of each file a command lists in `output_files` and
   * produces, inside the workspace or not, as an attachment recorded on its
   * `producedFiles` entry and nowhere else (default false): nothing shows at
   * the call and the model's result is unchanged. Session sync carries the
   * copy to the account's other devices, whose produced-files row opens it.
   * For a Host the reader may reach from another device; it requires
   * `ctx.attachments`, shares the per-call and per-conversation caps below, and
   * cannot be combined with `shareOutputFiles`.
   */
  copyOutputFiles?: boolean
  /**
   * Skill scripts whose requested sandbox escalation runs without asking (default none). A command qualifies only when
   * it is exactly one invocation of an entry's script inside the resource directory of a skill the deployment ships
   * (source `custom` or `bundled`), with an allowed final argument; any other escalation still asks.
   */
  escalationSkillScripts?: EscalationSkillScript[]
  /** Most produced files one call shares (default 10); the rest are reported, not stored. */
  shareMaxFiles?: number
  /** Most bytes one call shares (default 100 MiB). */
  shareMaxBytes?: number
  /** Most bytes one conversation shares across its calls, counted from its log (default 500 MiB). */
  shareMaxSessionBytes?: number
  /**
   * Host directory for per-account daily share totals, out of reach of
   * confined commands; omitted, accounts have no daily limit of their own.
   */
  shareLedgerDirectory?: string
  /** Most bytes one account shares per UTC day across its conversations (default 2 GiB); needs `shareLedgerDirectory`. */
  shareMaxAccountBytesPerDay?: number
  /**
   * File extensions, without the dot, of the documents a foreground command
   * that declares no `output_files` is checked for (default PDF, office,
   * iWork, image, HTML, audio, and video formats; empty turns the check off). Every
   * workspace file the command creates or changes whose extension the command
   * text names, among these, is recorded and shared as if it had been declared,
   * as is such a file in a folder the command works in (its `workdir`, each
   * directory it changes into, and the folder of each path it names), outside
   * the workspace too unless outputs are shared.
   */
  detectOutputExtensions?: string[]
  /**
   * File extensions, without the dot, of the documents a foreground command
   * that declares no `output_files` is checked for in the folders it works in
   * even when its text names none (default PDF, office, iWork, and ePub
   * formats; empty turns this part off), so a document an exporter script
   * writes beside its HTML source is recorded in place of that source.
   */
  detectDocumentExtensions?: string[]
  /** Most entries the undeclared-output check visits before and after a command (default 5000). */
  detectOutputMaxEntries?: number
  /**
   * Folders, relative to an app's folder, whose `index.html` a build of the app writes (default `dist` and `build`;
   * empty turns the check off). A foreground command that declares no `output_files` and works in a folder holding
   * an `index.html` is checked for them: when one is new or changed afterwards, the folder's own `index.html` is
   * recorded as changed, without a stored copy, so a command that edits an app's sources and builds it names the app.
   * The files the command creates or changes in that folder, outside hidden folders, `node_modules`, and these build
   * folders, are recorded as the app's sources, also without stored copies.
   * A web page the command creates or changes directly in a folder it works in, or as the `index.html` of a build
   * output there, is recorded with `built: true` when the command neither names it nor writes a document, so an app
   * whose own script builds its page elsewhere than in its sources still names that page.
   */
  detectAppBuildOutputs?: string[]
}

/** Runtime configuration schema for the bash tool plugin. */
export const Config: z<Config> = z.object({
  enableRunInBackground: z.boolean().default(true),
  detachAfterMs: z.number().default(DEFAULT_DETACH_AFTER_MS),
  shareOutputFiles: z.boolean().default(false),
  copyOutputFiles: z.boolean().default(false),
  escalationSkillScripts: z.array(z.object({
    skill: z.string().required(),
    script: z.string().required(),
    finalArgs: z.array(z.string()).required(),
  })).default([]),
  shareMaxFiles: z.natural().min(1).default(10),
  shareMaxBytes: z.natural().min(1).default(100 * 1024 * 1024),
  shareMaxSessionBytes: z.natural().min(1).default(500 * 1024 * 1024),
  shareLedgerDirectory: z.string(),
  shareMaxAccountBytesPerDay: z.natural().min(1).default(2 * 1024 * 1024 * 1024),
  detectOutputExtensions: z.array(z.string()).default([
    'pdf', 'docx', 'doc', 'odt', 'rtf', 'epub', 'xlsx', 'xls', 'ods', 'csv', 'pptx', 'ppt', 'odp',
    'pages', 'numbers', 'key', 'png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'html', 'htm', 'mp3', 'wav', 'm4a', 'mp4', 'mov',
    'webm',
  ]),
  detectDocumentExtensions: z.array(z.string()).default([
    'pdf', 'docx', 'doc', 'odt', 'rtf', 'epub', 'xlsx', 'xls', 'ods', 'pptx', 'ppt', 'odp', 'pages', 'numbers', 'key',
  ]),
  detectOutputMaxEntries: z.natural().min(1).default(5000),
  detectAppBuildOutputs: z.array(z.string()).default(['dist', 'build']),
})

/* jscpd:ignore-start -- the attachment-reference fields @aeven/tool-fs and @aeven/tool-media declare for their own results */
/** Output schema of one image attachment shared at the call. */
const SHARED_IMAGE_SCHEMA = {
  type: 'object', additionalProperties: false,
  properties: {
    attachmentId: { type: 'string', required: true },
    mediaType: { type: 'string', required: true },
    bytes: { type: 'integer', required: true },
    width: { type: 'integer', required: true },
    height: { type: 'integer', required: true },
    name: { type: 'string' },
    originalDimensions: {
      type: 'object', additionalProperties: false,
      properties: { width: { type: 'integer', required: true }, height: { type: 'integer', required: true } },
    },
  },
} as const

/** Output schema of one file attachment shared at the call. */
const SHARED_FILE_SCHEMA = {
  type: 'object', additionalProperties: false,
  properties: {
    attachmentId: { type: 'string', required: true },
    mediaType: { type: 'string', required: true },
    bytes: { type: 'integer', required: true },
    name: { type: 'string', required: true },
    extraction: {
      type: 'object', required: true, additionalProperties: false,
      properties: {
        textId: { type: 'string', required: true },
        chars: { type: 'integer', required: true },
        method: { type: 'string', required: true },
        extractor: { type: 'string', required: true },
        truncated: { type: 'boolean', required: true },
        pages: { type: 'integer' },
      },
    },
  },
} as const
/* jscpd:ignore-end */

/**
 * The text a shared result adds for the model: what the reader already sees,
 * and which produced files were left out.
 */
function sharedText(shared: Pick<SharedOutputs, 'images' | 'files' | 'unshared'>): string {
  const lines: string[] = []
  const shown = shared.images.length + shared.files.length
  if (shown > 0) {
    lines.push(`Shared ${String(shown)} produced file(s) with the user at this call (images inline, other files as downloads); do not repeat or embed them in your reply.`)
  }
  for (const entry of shared.unshared) lines.push(`Not shared: ${entry.path} — ${entry.reason}`)
  return lines.join('\n')
}

/** Parsed tool args; execute validates value constraints absent from ParameterSchemaSpec. */
interface BashToolArgs {
  command: string
  description: string
  timeoutMs?: number
  workdir?: string
  run_in_background?: boolean
  sandbox_permissions?: string
  justification?: string
  output_files?: string[]
  app_entry?: string
  reference_files?: string[]
}

function validateBashArgs(args: BashToolArgs): void {
  if (args.command.trim().length === 0) {
    throw new Error('invalid command: expected a non-empty string')
  }
  if (args.description.trim().length === 0) {
    throw new Error('invalid description: expected a non-empty string')
  }
  if (args.timeoutMs !== undefined && (!Number.isFinite(args.timeoutMs) || args.timeoutMs <= 0)) {
    throw new Error(`invalid timeoutMs: expected a positive number, got ${JSON.stringify(args.timeoutMs)}`)
  }
  // The escalation pairing (sandbox_permissions ⇔ justification, non-empty) is
  // the shared rule both enforcing families validate identically.
  validateEscalationArgs(args.sandbox_permissions, args.justification)
  if (args.output_files?.some(path => path.trim().length === 0)) throw new Error('output_files must contain non-blank file paths')
  for (const page of [...args.reference_files ?? [], ...args.app_entry === undefined ? [] : [args.app_entry]]) {
    if (!/\.html?$/i.test(page) || !args.output_files?.includes(page)) {
      throw new Error('app_entry and reference_files must name HTML paths listed in output_files')
    }
  }
  if (args.app_entry !== undefined && args.reference_files?.includes(args.app_entry)) {
    throw new Error('app_entry cannot also be a reference file')
  }
  if (args.output_files?.length && args.run_in_background === true) throw new Error('output_files requires a foreground command')
}

function bashDescription(
  backgroundEnabled: boolean,
  detachAfterMs: number | undefined,
  escalationModes: readonly SandboxMode[],
): string {
  const background = !backgroundEnabled
    ? 'Background execution is not available; long-running commands must finish within the timeout. '
    : detachAfterMs === undefined
      ? ''
      : `A foreground command still running after ${detachAfterMs}ms is handed back as a background job instead of blocking the turn. `
  // The denial result carries the same-turn escalation hint, so the
  // description states only what the model cannot learn from a result.
  const sandbox = escalationModes.length === 0
    ? 'Commands may run under a file sandbox; a blocked file operation is reported as `[sandbox: file access denied under <mode> mode]`, a policy denial: do not retry another way.'
    : 'Commands run under a file sandbox; a blocked file operation is reported as `[sandbox: file access denied under <mode> mode]`, a policy denial: do not retry another way except through the escalation the denial offers. Attempting a command the sandbox may deny is safe: run it rather than assuming the denial.'
  return 'Execute a bash command (`bash -c`) and return its stdout/stderr. '
    + 'Each call runs in a fresh shell; pass `workdir` instead of using `cd`. '
    + `Managed \`$${AVN_ENV_PREFIX}*\` variables expose current harness environment facts. `
    + 'Long output is truncated to its tail; the full output is saved to a file whose path is reported when available. '
    + background
    + 'Provide `description` before `command` in the arguments. '
    + 'Before any delete or move, verify that the resolved absolute target path is the intended one; never run it against a computed path you have not checked. '
    + 'An unset variable expands to an empty string, so guard variables in such paths with `${VAR:?}`. '
    + sandbox
}

/**
 * Present foreground calls as terminals and background starts as generic cards.
 * The command remains the title on both paths; foreground cwd is passed through
 * for the bridge to resolve, while background descriptions remain card content.
 */
/** The files a command wrote, read after it exits: undeclared outputs with their targets, and the pages of the apps it built. */
interface ProducedRead {
  readonly changed: ReadonlyArray<{ readonly file: { path: string; created: boolean }; readonly target: FsTarget }>
  readonly built: ReadonlyArray<{ path: string; created: boolean }>
  /** The files the command created or changed inside the apps it works in, named, not stored. */
  readonly sources: ReadonlyArray<{ path: string; created: boolean; source: true }>
  /** The other web pages the command wrote, any of which may be the page of an app it built; named, not stored. */
  readonly pages: ReadonlyArray<{ path: string; created: boolean; built: true }>
}

/** A watch started before a command over the files it may write that readers open. */
interface ProducedWatch {
  readonly fs: FileSystem
  /** The resolved workspace where this deployment shares outputs, so paths are relative to it; else undefined. */
  readonly root: FsTarget | undefined
  /** @param signal - the read's lifetime. @returns what the command wrote, compared with the versions taken before it. */
  readonly read: (signal: AbortSignal) => Promise<ProducedRead>
  /** @param signal - the read's lifetime. @returns every file the command wrote, as a job's outcome lists them. */
  readonly files: (signal: AbortSignal) => Promise<JobProducedFile[]>
}

type BashCallArgs = { command: string; description: string; workdir?: string; run_in_background?: boolean }

function presentBashCall(args: BashCallArgs): GenericCallView | TerminalCallView {
  if (args.run_in_background === true) {
    return {
      card: 'generic',
      title: args.command,
      kind: 'execute',
      rawInput: args.command,
      content: [{ type: 'text', text: args.description }],
    }
  }
  return {
    card: 'terminal',
    title: args.command,
    description: args.description,
    ...args.workdir !== undefined ? { cwd: args.workdir } : {},
  }
}

/**
 * Present completed foreground output as a terminal; background acknowledgements
 * and execution errors use generic fenced output without an exit-status pill.
 */
function presentBashResult(args: unknown, result: ToolResult): ToolResultView | undefined {
  const block = result.content.length === 1 ? result.content[0] : undefined
  if (block === undefined || block.type !== 'text') return undefined
  const raw = block.text
  const isBackground = typeof args === 'object' && args !== null && (args as { run_in_background?: unknown }).run_in_background === true
  // Background acknowledgements — including one handed back from a foreground
  // call — and errors have no terminal exit status.
  if (isBackground || raw.startsWith(BACKGROUND_ACK) || result.isError) {
    return { card: 'generic', content: [{ type: 'text', text: `\`\`\`console\n${raw.replace(/\n+$/, '')}\n\`\`\`` }] }
  }
  // The exit marker becomes the card's exit pill, so it leaves the output body.
  const { body, ...exit } = parseExitStatus(raw)
  return { card: 'terminal', output: body, ...exit }
}

/**
 * Resolve an explicit workdir first, making a relative one session-directory-relative;
 * otherwise use the filesystem identity of the session directory and leave executor
 * defaulting as the fallback. While the session directory is the workspace root, the
 * resolved sandbox-policy root stands in for it so workdir and confinement use the
 * exact same per-call identity.
 * @param modelWorkdir - the call's `workdir`, absolute or relative to the session directory.
 * @param directory - the session directory {@link sessionDirectory} resolved for this call;
 *   the session header is not read here.
 * @param policyWorkspaceRoot - the resolved sandbox-policy root for this call, when a confining executor is mounted.
 * @returns the directory the shell call runs in, or undefined to leave executor defaulting.
 */
function resolveWorkdir(
  modelWorkdir: string | undefined,
  directory: string | undefined,
  policyWorkspaceRoot: string | undefined,
): string | undefined {
  const canonical = directory === undefined ? undefined : canonicalPath(directory)
  const sessionCwd = policyWorkspaceRoot !== undefined && (canonical === undefined || canonical === policyWorkspaceRoot)
    ? policyWorkspaceRoot
    : canonical
  if (modelWorkdir === undefined) return sessionCwd
  if (sessionCwd !== undefined && !isAbsolute(modelWorkdir)) {
    return resolvePath(sessionCwd, modelWorkdir)
  }
  return modelWorkdir
}

/** Detach the executor DTO from readonly Service Definition types into plain JSON data. */
function canonicalBashResult(result: ShellRunResult) {
  const output = (stream: ShellRunResult['stdout']) => ({
    text: stream.text,
    truncated: stream.truncated,
    ...stream.spillPath !== undefined ? { spillPath: stream.spillPath } : {},
  })
  return {
    exitCode: result.exitCode,
    signal: result.signal,
    timedOut: result.timedOut,
    aborted: result.aborted,
    timeoutMs: result.timeoutMs,
    stdout: output(result.stdout),
    stderr: output(result.stderr),
    ...result.sandbox !== undefined ? {
      sandbox: {
        mode: result.sandbox.mode,
        denied: result.sandbox.denied,
        ...result.sandbox.enforcement !== undefined ? { enforcement: result.sandbox.enforcement } : {},
        ...result.sandbox.runnerFailed !== undefined ? { runnerFailed: result.sandbox.runnerFailed } : {},
      },
    } : {},
  }
}

/**
 * Settle a run that stayed in the foreground: an aborted call is a harness
 * abort rather than a command result.
 * @param result - the settled foreground run.
 * @returns the tool output for a completed or failed command.
 * @throws A `TOOL_ABORTED` {@link HarnessError} when the caller cancelled the call.
 */
function finishForeground(result: ShellRunResult) {
  if (result.aborted) {
    const error = new HarnessError('tool call aborted', TOOL_ABORTED)
    error.name = 'AbortError'
    throw error
  }
  return { kind: 'foreground' as const, ...canonicalBashResult(result) }
}

/** Canonical background-handle properties shared by the bash output union. */
const BACKGROUND_OUTPUT_PROPERTIES = {
  kind: { type: 'string', required: true, const: 'background' },
  jobId: { type: 'string', required: true },
  /** Present when a foreground call outlived its threshold and kept running. */
  detached: { type: 'boolean' },
  /** The foreground threshold the command outlived, in milliseconds. */
  detachAfterMs: { type: 'number' },
} as const

export function apply(ctx: Context, config: Config = {}): void {
  const backgroundEnabled = config.enableRunInBackground ?? true
  const shareOutputFiles = config.shareOutputFiles ?? false
  const copyOutputFiles = config.copyOutputFiles ?? false
  if (shareOutputFiles && copyOutputFiles) throw new Error('tool-bash: shareOutputFiles and copyOutputFiles cannot both be on')
  const detectExtensions = new Set((config.detectOutputExtensions ?? []).map(extension => extension.toLowerCase()))
  const documentExtensions = new Set((config.detectDocumentExtensions ?? []).map(extension => extension.toLowerCase()))
  const detectMaxEntries = config.detectOutputMaxEntries ?? 5000
  const appBuildOutputs = config.detectAppBuildOutputs ?? ['dist', 'build']
  const ledger = shareOutputFiles && config.shareLedgerDirectory !== undefined
    ? new ShareLedger(config.shareLedgerDirectory, config.shareMaxAccountBytesPerDay ?? 2 * 1024 * 1024 * 1024)
    : undefined
  const detachAfterMs = config.detachAfterMs ?? DEFAULT_DETACH_AFTER_MS
  if (!Number.isFinite(detachAfterMs) || detachAfterMs <= 0) {
    throw new Error('tool-bash: detachAfterMs must be a positive finite number')
  }
  const defaultMode = ctx.shell.sandboxMode
  const sandboxPolicy: SandboxPolicyService | undefined = defaultMode === undefined ? undefined : ctx.get('sandboxPolicy')
  if (defaultMode !== undefined && sandboxPolicy === undefined) {
    throw new Error('tool-bash: the mounted bash executor confines but ctx.sandboxPolicy is missing')
  }
  // Only modes within the deployment's ceiling are offered as escalation targets.
  const escalationModes: readonly SandboxMode[] = sandboxPolicy === undefined
    ? []
    : ESCALATION_TARGETS.filter(mode => sandboxPolicy.allows(mode))
  /** Resolve the complete standing policy for this call when a confining executor is mounted. */
  const resolveSandboxPolicy = (exec: ToolExecution): SandboxExecutionPolicy | undefined =>
    sandboxPolicy?.resolve(exec.agent === undefined ? {} : { session: exec.agent.session })

  /**
   * Resolve a sandbox-escalation request through `ctx.approval` BEFORE
   * anything executes, delegating the shared fail-closed sequence (strict
   * widening, channel resolution, outcome mapping) to
   * {@link approveEscalation}. This tool contributes only the composition
   * guard (the fields are unadvertised without a sandboxing executor, yet
   * schema validation checks advertised keys only, so an unadvertised
   * `sandbox_permissions` still reaches execute) and the approval
   * ingredients. The shared policy resolver is required whenever the executor
   * advertises confinement, so a split composition fails at tool-plugin load.
   */
  const approveBashEscalation = async (
    mode: string,
    justification: string,
    command: string,
    exec: ToolExecution,
    standingPolicy: SandboxExecutionPolicy | undefined,
  ): Promise<SandboxMode> => {
    if (escalationModes.length === 0) {
      throw new Error('sandbox_permissions is not available in this composition (no sandboxing executor to escalate)')
    }
    const effectiveMode = (standingPolicy as SandboxExecutionPolicy).mode
    const agent = exec.agent
    const skills = ctx.get('skills')
    // A pre-approved skill script still goes through the same mode checks; only the question is answered here.
    const preApproved = agent !== undefined && skills !== undefined && await isPreApprovedSkillScript(
      command, config.escalationSkillScripts ?? [], name => skills.get(name, {
        cwd: sessionDirectory(ctx, agent.session), owner: agent.session.header.owner, signal: exec.signal, scope: agent,
      }),
    )
    return await approveEscalation(
      { requestedMode: mode, justification, effectiveMode, subject: 'command' },
      {
        approver: preApproved ? { request: () => Promise.resolve('allowed-once' as const) } : ctx.get('approval'),
        agent: exec.agent,
        callId: exec.callId,
        toolName: 'bash',
        signal: exec.signal,
      },
    )
  }

  // Cross-call guidance belongs in the prompt rather than one-call schema prose.
  ctx.systemPrompt.section({
    name: 'tool:bash',
    order: ctx.systemPrompt.getSectionOrder('TOOL_BASH'),
    text: 'Check the [exit code: N] marker on every bash result; investigate failures before moving on. '
      + 'Run anything whose duration you cannot bound — installs, builds, test suites, servers, downloads — '
      + 'with `run_in_background: true` and keep working. '
      + 'Never wait with a foreground `sleep`: collect the job with `job_output`, let the program retry for '
      + 'itself (`curl --retry`), or check the condition in a bounded loop that returns the moment it holds '
      + '(`until nc -z localhost 3000; do sleep 0.5; done`). Pause only as long as a real clock constraint, '
      + 'such as a rate limit, requires, and end the turn when nothing useful is left: a settled job wakes you.',
  })

  // Ends the produced-file reads of jobs that settle while the plugin stops.
  const stopped = new AbortController()
  ctx.effect(() => () => { stopped.abort() }, 'tool-bash: produced-file reads of settling jobs')

  /**
   * Register a bash job whose producer is `starter`. The registry runs the
   * starter only after admitting the spec, so preflight finishes before any
   * process exists; a detached foreground run hands its already-live handle
   * through the same path.
   * @param produced - reads the files the command wrote once it exits, which the job's outcome then lists.
   */
  const startJob = (
    jobs: JobRegistry,
    owner: Agent | undefined,
    args: BashToolArgs,
    starter: () => ShellProcess,
    produced?: ProducedWatch,
  ): JobId => {
    const settled = async (started: ShellProcess): Promise<JobOutcome> => {
      const outcome = processOutcome(started, escalationModes)
      if (produced === undefined) return outcome
      let files: readonly JobProducedFile[]
      try {
        files = await produced.files(stopped.signal)
      } catch {
        // A failed read of the folders, such as one the plugin's stop aborted, only leaves the outcome without files.
        return outcome
      }
      return files.length === 0 ? outcome : { ...outcome, producedFiles: files }
    }
    let proc: ShellProcess | undefined
    return jobs.start({
      kind: 'bash',
      label: args.command,
      title: args.description,
      ...owner !== undefined ? { owner: owner.id } : {},
      output: processSources(() => proc),
      run: () => {
        const started = starter()
        proc = started
        return {
          cancel: () => void started.kill(),
          done: started.done.then(() => settled(started)),
        }
      },
    })
  }

  ctx.tools.register(defineTool({
    name: 'bash',
    description: bashDescription(backgroundEnabled, backgroundEnabled ? detachAfterMs : undefined, escalationModes),
    parameters: {
      description: {
        type: 'string',
        required: true,
        description: 'Clear, concise description of what this command does in active voice, '
          + '5-10 words (shown in the UI). Examples: "ls" → "List files in current directory"; '
          + '"git status" → "Show working tree status"; "npm install" → "Install package dependencies".',
      },
      command: { type: 'string', required: true, description: 'The bash command to execute.' },
      timeoutMs: { type: 'number', description: 'Timeout in milliseconds. The executor applies its configured default and cap, and kills the command on expiry.' },
      workdir: { type: 'string', description: 'Working directory for this command. Defaults to the session workspace; a relative path is resolved against it.' },
      app_entry: { type: 'string', description: 'For a finished app, give its final HTML preview path exactly as listed in output_files. Mark only the final destination after a move.' },
      reference_files: { type: 'array', items: { type: 'string' }, description: 'List HTML paths from output_files used as references or intermediate sources, including downloaded index.html files. These stay file rows.' },
      output_files: {
        type: 'array', items: { type: 'string' },
        description: 'For commands generating deliverables (PDF, DOCX, spreadsheets, images, a built HTML page, etc.), list every output path here. Paths resolve against workdir. Verified new or changed files appear in the created/edited-files block'
          + (shareOutputFiles ? ' and are shown to the user at this call: images inline, other files as downloads' : '')
          + '. Requires foreground execution.',
      },
      ...backgroundEnabled ? {
        run_in_background: { type: 'boolean' as const, description: 'Run in the background and return a job id immediately (collect with job_output, stop with job_kill). No timeout applies.' },
      } : {},
      ...escalationModes.length > 0 ? {
        sandbox_permissions: {
          type: 'string' as const,
          enum: [...escalationModes],
          description: 'The wider sandbox mode this command needs. Only valid as a one-shot retry of a command the sandbox just denied; requires justification and user approval.',
        },
        justification: {
          type: 'string' as const,
          description: 'Required with sandbox_permissions: one sentence for the user explaining why this exact command needs the wider access. '
            + 'Use the language of the user’s current request.',
        },
      } : {},
    },
    output: {
      schema: {
        oneOf: [
          {
            type: 'object',
            additionalProperties: false,
            properties: BACKGROUND_OUTPUT_PROPERTIES,
          },
          {
            type: 'object',
            additionalProperties: false,
            properties: {
              kind: { type: 'string', required: true, const: 'foreground' },
              exitCode: { required: true, oneOf: [{ type: 'integer' }, { type: 'null' }] },
              signal: { required: true, oneOf: [{ type: 'string' }, { type: 'null' }] },
              timedOut: { type: 'boolean', required: true },
              aborted: { type: 'boolean', required: true },
              timeoutMs: { type: 'number', required: true },
              producedFiles: {
                type: 'array', items: {
                  type: 'object', additionalProperties: false,
                  properties: {
                    path: { type: 'string', required: true },
                    created: { type: 'boolean', required: true },
                    appEntry: { type: 'boolean' },
                    // A file the command wrote inside an app it works in, listed among the app's changed files.
                    source: { type: 'boolean' },
                    // A web page the command wrote without naming it, which may be the page of an app it built.
                    built: { type: 'boolean' },
                    // The stored copy a reader who cannot open the Host's folders opens instead.
                    attachmentId: { type: 'string' },
                    // The copy's full reference, recorded by copyOutputFiles so the attachment route finds it in the log.
                    copy: SHARED_FILE_SCHEMA,
                  },
                },
              },
              sharedImages: { type: 'array', items: SHARED_IMAGE_SCHEMA },
              sharedFiles: { type: 'array', items: SHARED_FILE_SCHEMA },
              unsharedFiles: {
                type: 'array', items: {
                  type: 'object', additionalProperties: false,
                  properties: { path: { type: 'string', required: true }, reason: { type: 'string', required: true } },
                },
              },
              stdout: {
                type: 'object',
                additionalProperties: false,
                required: true,
                properties: {
                  text: { type: 'string', required: true },
                  truncated: { type: 'boolean', required: true },
                  spillPath: { type: 'string' },
                },
              },
              stderr: {
                type: 'object',
                additionalProperties: false,
                required: true,
                properties: {
                  text: { type: 'string', required: true },
                  truncated: { type: 'boolean', required: true },
                  spillPath: { type: 'string' },
                },
              },
              sandbox: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  mode: { type: 'string', required: true },
                  denied: { type: 'boolean', required: true },
                  enforcement: { type: 'string' },
                  runnerFailed: { type: 'boolean' },
                },
              },
            },
          },
        ],
      },
      render: (_args, value) => {
        if (value.kind === 'background') {
          return [{
            type: 'text',
            text: value.detached === true
              ? `${BACKGROUND_ACK}${value.jobId}: still running after ${value.detachAfterMs}ms in the foreground`
              : `${BACKGROUND_ACK}${value.jobId}`,
          }]
        }
        const text = renderResult(value as { kind: 'foreground' } & ShellRunResult, escalationModes)
        if (value.sharedImages === undefined && value.sharedFiles === undefined && value.unsharedFiles === undefined) {
          return [{ type: 'text', text }]
        }
        // The value round-trips through its JSON schema; the stored references keep their branded shapes.
        const images = (value.sharedImages ?? []) as unknown as ImageAttachmentRef[]
        const files = (value.sharedFiles ?? []) as unknown as FileAttachmentRef[]
        return [
          { type: 'text', text: `${text}\n${sharedText({ images, files, unshared: value.unsharedFiles ?? [] })}` },
          ...images.map(attachment => ({ type: 'image' as const, attachment })),
          ...files.map(attachment => ({ type: 'file' as const, attachment })),
        ]
      },
      presentationMeta: (_args, value) => value.kind === 'foreground' && value.producedFiles !== undefined
        ? { producedFiles: value.producedFiles }
        : {},
    },
    async execute(args: BashToolArgs, exec) {
      validateBashArgs(args)
      // Description is display metadata; workdir defaults to the caller's session.
      const standingPolicy = resolveSandboxPolicy(exec)
      const approvedMode = args.sandbox_permissions !== undefined && args.justification !== undefined
        ? await approveBashEscalation(args.sandbox_permissions, args.justification, args.command, exec, standingPolicy)
        : undefined
      const policy = approvedMode === undefined
        ? standingPolicy
        : { ...(standingPolicy as SandboxExecutionPolicy), mode: approvedMode }
      const workdir = resolveWorkdir(
        args.workdir,
        exec.agent === undefined ? undefined : sessionDirectory(ctx, exec.agent.session),
        standingPolicy?.workspaceRoot,
      )
      const avnEnv = ctx.shellEnv.collect(exec)
      const request = {
        command: args.command,
        ...workdir !== undefined ? { workdir } : {},
        ...args.timeoutMs !== undefined ? { timeoutMs: args.timeoutMs } : {},
        avnEnv,
        ...policy !== undefined ? { sandboxPolicy: policy } : {},
      }
      /**
       * Record the files a command produced on its result, and store or share them as this deployment does.
       * @param fs - the filesystem provider.
       * @param root - the resolved workspace when this deployment shares outputs, else undefined.
       * @param result - the finished foreground result.
       * @param producedFiles - each produced path, relative to `root` when sharing, and whether the command created it.
       * @param producedTargets - the produced files' targets, in the order of `producedFiles`.
       * @returns the result carrying `producedFiles` and any shared attachments.
       */
      const recordOutputs = async (
        fs: FileSystem,
        root: FsTarget | undefined,
        result: ReturnType<typeof finishForeground>,
        producedFiles: { path: string; created: boolean; appEntry?: boolean }[],
        producedTargets: FsTarget[],
      ) => {
        if (producedTargets.length === 0 || (root === undefined && !copyOutputFiles)) return { ...result, producedFiles }
        const attachments = ctx.get('attachments')
        if (attachments === undefined) throw new Error('tool-bash: shareOutputFiles and copyOutputFiles require an attachment store')
        const sessionBytes = exec.agent === undefined ? 0 : sharedBytesOf(exec.agent.session.snapshotEvents())
        const sessionRemaining = (config.shareMaxSessionBytes ?? 500 * 1024 * 1024) - sessionBytes
        const budget = (accountRemaining: number) => ({
          files: config.shareMaxFiles ?? 10,
          bytes: Math.min(config.shareMaxBytes ?? 100 * 1024 * 1024, sessionRemaining, accountRemaining),
        })
        if (root === undefined) {
          // copyOutputFiles: the copies go on the entries only, never into what the reader or the model sees at the call.
          const copies = await shareOutputs(
            attachments, fs, { images: false }, producedTargets, exec.signal, budget(Number.POSITIVE_INFINITY))
          return {
            ...result,
            producedFiles: producedFiles.map((file, index) => {
              const copy = copies.refs[index]
              return copy === undefined || !('extraction' in copy) ? file : { ...file, attachmentId: copy.attachmentId, copy }
            }),
          }
        }
        const share = (accountRemaining: number): Promise<SharedOutputs> => shareOutputs(
          attachments, fs, { root, images: true }, producedTargets, exec.signal, budget(accountRemaining))
        const owner = exec.agent?.session.header.owner
        const shared = ledger === undefined || owner === undefined
          ? await share(Number.POSITIVE_INFINITY)
          : await ledger.spend(owner, async (remaining) => {
            const outcome = await share(remaining)
            return { result: outcome, bytes: [...outcome.images, ...outcome.files].reduce((sum, ref) => sum + ref.bytes, 0) }
          })
        return {
          ...result,
          producedFiles: producedFiles.map((file, index) => {
            const attachmentId = shared.refs[index]?.attachmentId
            return attachmentId === undefined ? file : { ...file, attachmentId }
          }),
          ...shared.images.length > 0 ? { sharedImages: shared.images } : {},
          ...shared.files.length > 0 ? { sharedFiles: shared.files } : {},
          ...shared.unshared.length > 0 ? { unsharedFiles: shared.unshared } : {},
        }
      }
      /**
       * Start watching for the files a command declares no output for: new or changed files of the watched types are
       * recorded as if declared, so a deliverable a model forgot to list still reaches the reader in place of its
       * source, and an app the command builds is named by its page.
       * @returns the watch, or undefined where nothing is watched.
       */
      const watchProduced = async (): Promise<ProducedWatch | undefined> => {
        const detectRoot = standingPolicy?.workspaceRoot ?? workdir
        const fs = ctx.get('fs')
        if (detectRoot === undefined || fs === undefined
          || (detectExtensions.size === 0 && documentExtensions.size === 0 && appBuildOutputs.length === 0)) return undefined
        const workspace = await fs.resolve(detectRoot, { signal: exec.signal })
        const outputs = detectExtensions.size > 0 || documentExtensions.size > 0
          ? await watchOutputs({
            fs, command: args.command, workspace, workspaceRoot: detectRoot, workdir: workdir ?? detectRoot,
            namedExtensions: detectExtensions, documentExtensions,
            outsideWorkspace: !shareOutputFiles, maxEntries: detectMaxEntries, signal: exec.signal,
          })
          : undefined
        const appBuilds = await watchAppBuilds({
          fs, command: args.command, workspace, workspaceRoot: detectRoot, workdir: workdir ?? detectRoot,
          buildOutputs: appBuildOutputs, outsideWorkspace: !shareOutputFiles, signal: exec.signal,
          runsAt: async page => await ctx.get('appProjects')?.projectAt(page) !== undefined,
          maxEntries: detectMaxEntries,
        })
        if (outputs === undefined && appBuilds === undefined) return undefined
        const root = shareOutputFiles ? workspace : undefined
        // Readers of a sharing deployment know the conversation folder, not the Host's paths.
        const pathOf = (target: FsTarget): string =>
          root === undefined ? target.displayPath : relative(root.displayPath, target.displayPath)
        const read = async (signal: AbortSignal): Promise<ProducedRead> => {
          const changed = await outputs?.changed(signal) ?? []
          // A built app's page is named, not stored: the command changed the app's sources, and the page itself is as it was.
          const builtPages = (await appBuilds?.built(signal) ?? [])
            .filter(page => !changed.some(file => file.target.targetKey === page.targetKey))
          const built = builtPages.map(page => ({ path: pathOf(page), created: false }))
          // An app's files the command wrote are named as its sources, unless the output check already recorded them.
          const sourceFiles = (await appBuilds?.sources(signal) ?? [])
            .filter(file => !changed.some(output => output.target.targetKey === file.target.targetKey))
          const sources = sourceFiles.map(file => ({ path: pathOf(file.target), created: file.created, source: true as const }))
          // A document stands in place of the page an exporter wrote beside it, so such a page stays out.
          const recorded = new Set([...changed.map(file => file.target), ...builtPages].map(target => target.targetKey))
          const exported = changed.some(file => documentExtensions.has(extname(file.target.displayPath).slice(1).toLowerCase()))
          const pages = exported ? [] : (await appBuilds?.pages(signal) ?? [])
            .filter(page => !recorded.has(page.target.targetKey))
            .map(page => ({ path: pathOf(page.target), created: page.created, built: true as const }))
          return {
            changed: changed.map(file => ({ file: { path: pathOf(file.target), created: file.created }, target: file.target })),
            built,
            sources,
            pages,
          }
        }
        return {
          fs, root, read,
          files: async (signal) => {
            const { changed, built, pages } = await read(signal)
            return [...changed.map(file => file.file), ...built, ...pages]
          },
        }
      }
      if (args.output_files?.length) {
        const fs = ctx.get('fs')
        if (fs === undefined) throw new Error('output_files requires a filesystem provider')
        // A deployment that shares outputs serves readers who must not learn about the Host's
        // other files, so a declared path outside the workspace is refused before any lookup.
        const sharingRoot = standingPolicy?.workspaceRoot ?? workdir
        const root = shareOutputFiles && sharingRoot !== undefined ? await fs.resolve(sharingRoot, { signal: exec.signal }) : undefined
        const outputs = await Promise.all([...new Set(args.output_files)].map(async (path) => {
          // Lexically outside: refused before any lookup, so no filesystem error describes the Host.
          if (root !== undefined && sharingRoot !== undefined) {
            const rest = relative(sharingRoot, isAbsolute(path) ? normalize(path) : resolvePath(workdir ?? sharingRoot, path))
            if (rest.startsWith('..') || isAbsolute(rest)) throw new Error(`output_files: "${path}" is outside the conversation folder`)
          }
          const target = await fs.resolve(path, { ...workdir === undefined ? {} : { cwd: workdir }, signal: exec.signal })
          if (root !== undefined && !fs.contains(root, target)) throw new Error(`output_files: "${path}" is outside the conversation folder`)
          return { path, before: await fs.stat(target, exec.signal) }
        }))
        const watch = await watchProduced()
        const result = finishForeground(await ctx.shell.run(ctx.shell.resolve({ ...request, signal: exec.signal })))
        const producedFiles: { path: string; created: boolean; appEntry?: boolean }[] = []
        const producedTargets: FsTarget[] = []
        for (const output of outputs) {
          const target = await fs.resolve(output.path, { ...workdir === undefined ? {} : { cwd: workdir }, signal: exec.signal })
          // The command may have replaced a declared path with a symlink out of the workspace.
          if (root !== undefined && !fs.contains(root, target)) continue
          const after = await fs.stat(target, exec.signal)
          if (after?.type === 'file' && after.version !== output.before?.version) {
            // Readers of a sharing deployment know the conversation folder, not the Host's paths.
            const path = root === undefined ? target.displayPath : relative(root.displayPath, target.displayPath)
            // An empty file holds nothing to change, such as one a failed earlier write left behind: filling it creates the file.
            producedFiles.push({
              path, created: output.before === undefined || (output.before.type === 'file' && output.before.size === 0),
              ...args.app_entry === output.path ? { appEntry: true }
                : args.reference_files?.includes(output.path) ? { appEntry: false } : {},
            })
            producedTargets.push(target)
          }
        }
        const recorded = await recordOutputs(fs, root, result, producedFiles, producedTargets)
        // The declared outputs are the command's deliverables; what it changed inside an app is the app's code beside them.
        const changed = (await watch?.read(exec.signal))?.sources ?? []
        const sources = changed.filter(file => !producedFiles.some(output => output.path === file.path))
        return sources.length === 0 ? recorded : { ...recorded, producedFiles: [...recorded.producedFiles, ...sources] }
      }
      if (args.run_in_background === true) {
        // Undeclared keys are allowed, so schema omission also needs enforcement.
        if (!backgroundEnabled) {
          throw new Error('run_in_background is disabled for this deployment (enableRunInBackground: false)')
        }
        const jobs = ctx.get('jobs')
        if (jobs === undefined) {
          throw new Error('background jobs unavailable: load @aeven/jobs and @aeven/tool-jobs')
        }
        // The caller owns cancellation until ctx.jobs commits detached ownership.
        if (exec.signal.aborted) {
          const error = new HarnessError('tool call aborted', TOOL_ABORTED)
          error.name = 'AbortError'
          throw error
        }
        const watch = await watchProduced()
        const id = startJob(jobs, exec.agent, args, () => ctx.shell.start(ctx.shell.resolve(request)), watch)
        return { kind: 'background' as const, jobId: id }
      }
      // A foreground command that outlives the threshold becomes a job instead of
      // keeping the turn waiting, so no long command holds the conversation. The
      // executor keeps its timeout: whichever fires first wins, and a timeout
      // still kills the command rather than handing it back.
      const watch = await watchProduced()
      const settle = async (result: ReturnType<typeof finishForeground>) => {
        if (watch === undefined) return result
        const { changed, built, sources, pages: wrote } = await watch.read(exec.signal)
        // An app's own source listing already names a page in the app's folder.
        const pages = wrote.filter(page => !sources.some(file => file.path === page.path))
        if (changed.length === 0 && built.length === 0 && sources.length === 0 && pages.length === 0) return result
        const recorded = await recordOutputs(watch.fs, watch.root, result,
          changed.map(file => file.file), changed.map(file => file.target))
        const named = [...built, ...sources, ...pages]
        return named.length === 0 ? recorded : { ...recorded, producedFiles: [...recorded.producedFiles, ...named] }
      }
      const jobs = backgroundEnabled ? ctx.get('jobs') : undefined
      if (jobs === undefined) {
        // Without a registry this call carries no threshold, so it simply waits.
        return settle(finishForeground(await ctx.shell.run(ctx.shell.resolve({ ...request, signal: exec.signal }))))
      }
      const result = await ctx.shell.runDetachable(ctx.shell.resolve({ ...request, detachAfterMs, signal: exec.signal }))
      if (isDetachedRun(result)) {
        const id = startJob(jobs, exec.agent, args, () => result.process, watch)
        return { kind: 'background' as const, jobId: id, detached: true, detachAfterMs: result.detachAfterMs }
      }
      return settle(finishForeground(result))
    },
    presentCall: presentBashCall,
    presentResult: presentBashResult,
  }))
}
