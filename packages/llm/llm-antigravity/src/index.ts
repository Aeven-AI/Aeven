/**
 * Google Antigravity as an LLM route. Each chat that selects one of the
 * route's models drives a managed `agy acp` session signed in with the user's
 * own Google account, with dynamic model discovery, quota reporting, optional
 * on-demand CLI installation, and idle process shutdown.
 *
 * @module @aeven/llm-antigravity
 */

import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { accountHomePath, avnHomePath } from '@aeven/home-paths'
import type {} from '@aeven/identity-user'
import {
  LlmAdapter,
  ReasoningEffortId,
  resolveRetryPolicy,
  type GenerateOptions,
  type LlmModelInfo,
  type LlmProviderInfo,
  type LlmResolvedModelInfo,
  type ResolvedRetryPolicy,
  type StreamChunk,
} from '@aeven/llm'
import type { SubprocessHandle, SubprocessSpawnSpec } from '@aeven/subprocess'
import { MAX_TIMER_DELAY_MS } from '@aeven/timeout'
import {
  ANTIGRAVITY_MODES,
  type AntigravityEffort,
  type AntigravityMode,
} from './acp-client.ts'
import { AntigravityAccount } from './account.ts'
import { AntigravityRuntime } from './runtime.ts'
import { AntigravityRuntimeInstaller, DEFAULT_MANIFEST_BASE_URL } from './runtime-installer.ts'

export type {
  AntigravityAccount,
  AntigravityAccountStatus,
  AntigravityModel,
  AntigravityModelView,
  AntigravityUsage,
  AntigravityUsageWindow,
} from './account.ts'
export type {
  AntigravityEffort,
  AntigravityMode,
} from './acp-client.ts'
export type {
  AntigravityInstallProgress,
  AntigravityManifest,
  AntigravityPlatform,
  DetectedAntigravityBinary,
} from './runtime-installer.ts'

/** Per-account Antigravity registry provided when `accounts: true` (hosted multi-tenant mode). */
export interface AntigravityAccountRegistry {
  /** Whether this Host runs in multi-account hosted mode (remote browser login, managed read-only binary). */
  readonly hosted: boolean
  /**
   * Return (lazily creating) the Antigravity account manager for `owner`.
   * @param owner - signed-in Aeven account id.
   * @returns the account's manager; repeated calls for one owner return the same instance.
   */
  forAccount(owner: string): AntigravityAccount
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /**
     * The Antigravity CLI runtime and Google account behind this route;
     * present while the route is mounted in single-user mode. Settings reads
     * and changes install state, sign-in, model selection, and quota usage
     * through it.
     */
    antigravityAccount: AntigravityAccount
    /**
     * Per-account Antigravity registry; present when `accounts: true` on a
     * multi-account hosted Host.
     */
    antigravityAccounts: AntigravityAccountRegistry
  }
}

export const name = 'llm-antigravity'
export const inject = ['llm', 'agents', 'subprocess', 'tools']

/** Configuration for the Antigravity LLM route. */
export interface Config {
  /** Provider route name. */
  route?: string
  /** Route display name in model pickers and settings. */
  displayName?: string
  /** Explicit path to an `agy` binary; overrides managed and PATH detection. */
  binaryPath?: string
  /** Directory where Aeven stores its on-demand managed `agy` binary. */
  managedDir?: string
  /** Optional isolated HOME directory for Antigravity credentials and state. */
  profileHome?: string
  /** Keep Antigravity sign-in, model selection, and ACP processes per signed-in Aeven account. */
  accounts?: boolean
  /** Sandbox accounts root (e.g. `avnHomePath('sandbox', 'accounts')`) where per-account profiles live when jailed. */
  accountsRoot?: string
  /** Confine every account `agy` call inside `ctx.sandbox` and bridge MCP tools over a per-account Unix domain socket. */
  sandboxed?: boolean
  /** Path to `aeven-mcp-relay.mjs` visible inside the jail when `sandboxed` is true. */
  bridgeRelayScript?: string
  /** Path to Node.js visible inside the jail when `sandboxed` is true. */
  bridgeNodePath?: string
  /** Release manifest base URL for optional CLI downloads. */
  manifestBaseUrl?: string
  /** File holding hidden model ids; defaults to `antigravity-model-selection.json` in Aeven home. */
  modelSelectionFile?: string
  /** ACP execution mode for `read-only` or unknown sandbox modes. */
  permissionMode?: AntigravityMode
  /** ACP execution mode for `workspace-write` chats. */
  workspaceWritePermissionMode?: AntigravityMode
  /** Explicit environment entries layered over the scrubbed parent environment. */
  env?: Record<string, string>
  /** Grace in milliseconds before a CLI process tree is killed. */
  disposeGraceMs?: number
  /** Idle duration in milliseconds before an unused `agy acp` process shuts down. */
  idleTimeoutMs?: number
  /** Disable CLI telemetry on `agy acp` invocations. */
  disableTelemetry?: boolean
  /** Total-pixel budget of each image sent to Antigravity. */
  requestImagePixelBudget?: number
  /** Encoded-byte target of each image sent to Antigravity. */
  requestImageMaxBytes?: number
  /** Maximum characters of prior conversation handed to Antigravity when taking over from another route. */
  handoffMaxChars?: number
  /** Maximum characters per tool call or result in a handoff transcript. */
  handoffToolTextMaxChars?: number
  /**
   * Aeven tools never offered to Antigravity: those it has its own tool for
   * (shell, files, search, web, subagents, plan mode, git) and those that serve
   * another model's loop. Every other tool of the chat, including connected
   * accounts (`mcp__*`) and `skill`, reaches Antigravity through the `aeven`
   * MCP server.
   */
  bridgeExcludedTools?: string[]
}

export const Config: z<Config> = z.object({
  route: z.string().min(1).default('antigravity'),
  displayName: z.string().min(1).default('Antigravity'),
  binaryPath: z.string().min(1),
  managedDir: z.string().min(1),
  profileHome: z.string().min(1),
  accounts: z.boolean().default(false),
  accountsRoot: z.string().min(1),
  sandboxed: z.boolean().default(false),
  bridgeRelayScript: z.string().min(1),
  bridgeNodePath: z.string().min(1),
  manifestBaseUrl: z.string().min(1).default(DEFAULT_MANIFEST_BASE_URL),
  modelSelectionFile: z.string().min(1),
  permissionMode: z.union([...ANTIGRAVITY_MODES]).default('default'),
  workspaceWritePermissionMode: z.union([...ANTIGRAVITY_MODES]).default('accept-edits'),
  env: z.dict(z.string()).default({}),
  disposeGraceMs: z.number().default(3_000),
  idleTimeoutMs: z.number().default(120_000),
  /* jscpd:ignore-start -- parallel to llm-claude-code: sibling agent-CLI providers keep symmetric config defaults. */
  disableTelemetry: z.boolean().default(true),
  requestImagePixelBudget: z.number().step(1).min(1).default(2048 * 2048),
  requestImageMaxBytes: z.number().step(1).min(1).default(1024 * 1024),
  handoffMaxChars: z.number().step(1).min(1).default(200_000),
  handoffToolTextMaxChars: z.number().step(1).min(1).default(2_000),
  bridgeExcludedTools: z.array(z.string().min(1)).default([
    'bash', 'read', 'edit', 'write', 'glob', 'grep', 'read_image', 'web_fetch', 'web_search',
    'subagent', 'subagent_fork', 'wait_agent', 'exit_plan_mode', 'job_kill', 'job_list', 'job_output',
    'git_branch', 'git_commit', 'git_diff', 'git_log', 'git_merge', 'git_remote', 'git_status',
    'working_directory', 'create_worktree', 'remove_worktree',
  ]),
})

const NO_RETRY: ResolvedRetryPolicy = resolveRetryPolicy({ mode: 'normal', maxRetries: 0 }, 'llm-antigravity')
/* jscpd:ignore-end */
const ANTIGRAVITY_INPUT_MODALITIES = ['text', 'image'] as const

const EFFORT_NAMES: Readonly<Record<AntigravityEffort, string>> = {
  none: 'None',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra high',
  max: 'Max',
}

/* jscpd:ignore-start -- parallel to llm-claude-code: sibling agent-CLI providers keep symmetric LLM adapter shapes. */
class AntigravityAdapter extends LlmAdapter {
  constructor(
    private readonly displayName: string,
    private readonly account: AntigravityAccount,
    private readonly runtime: AntigravityRuntime,
  ) {
    super()
  }

  override providerInfo(provider: string): LlmProviderInfo {
    return { id: provider, name: this.displayName }
  }

  override providerRetryPolicy(): ResolvedRetryPolicy {
    return NO_RETRY
  }

  override listModels(provider: string): Promise<readonly LlmModelInfo[]> {
    return Promise.resolve(this.account.visibleModels().map(model => ({
      provider,
      id: model.id,
      name: model.name,
      ...model.description === undefined ? {} : { description: model.description },
      inputModalities: ANTIGRAVITY_INPUT_MODALITIES,
    })))
  }

  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    const known = this.account.models().find(entry => entry.id === model)
    const efforts = known?.efforts ?? []
    return Promise.resolve({
      provider,
      id: model,
      name: known?.name ?? model,
      ...known?.description === undefined ? {} : { description: known.description },
      inputModalities: ANTIGRAVITY_INPUT_MODALITIES,
      ...efforts.length === 0
        ? {}
        : { reasoning: { efforts: efforts.map(id => ({ id: ReasoningEffortId(id), name: EFFORT_NAMES[id] })) } },
    })
  }

  stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    return this.runtime.stream(options)
  }
}
/* jscpd:ignore-end */

/**
 * Register the Google Antigravity LLM route and its account/runtime service.
 * @param ctx - plugin context carrying LLM, agent, subprocess, and tool services.
 * @param config - route, optional binary/profile overrides, permission mode, and lifecycle timers.
 */
export function apply(ctx: Context, config: Config): void {
  const disposeGraceMs = config.disposeGraceMs as number
  if (!(disposeGraceMs > 0) || disposeGraceMs > MAX_TIMER_DELAY_MS) {
    throw new Error(`llm-antigravity: disposeGraceMs must be positive and no greater than ${MAX_TIMER_DELAY_MS}`)
  }
  const idleTimeoutMs = config.idleTimeoutMs as number
  if (!(idleTimeoutMs > 0) || idleTimeoutMs > MAX_TIMER_DELAY_MS) {
    throw new Error(`llm-antigravity: idleTimeoutMs must be positive and no greater than ${MAX_TIMER_DELAY_MS}`)
  }

  const route = config.route as string
  const env = config.env as Record<string, string>
  const installer = new AntigravityRuntimeInstaller({
    ...config.binaryPath === undefined ? {} : { configuredBinaryPath: config.binaryPath },
    ...config.managedDir === undefined ? {} : { managedDir: config.managedDir },
    manifestBaseUrl: config.manifestBaseUrl as string,
    graceMs: disposeGraceMs,
    spawn: spec => ctx.subprocess.spawn(spec),
  })

  const notifyModelsChanged = (): void => {
    try {
      ctx.emit('llm/adapters-updated')
    } catch (error: unknown) {
      ctx.logger.warn('llm-antigravity: an llm/adapters-updated listener failed: %o', error)
    }
  }

  // Sandboxed, every `agy` process of an account (status, sign-in, models, usage, chat) runs in that account's jail
  // as the sandbox user, so one user owns the profile's sign-in files.
  /* jscpd:ignore-start -- parallel to llm-claude-code: sibling agent-CLI providers
     jail their account's CLI calls the same way. */
  const accountSpawn = (owner: string | undefined, profileHome: string | undefined) => (spec: SubprocessSpawnSpec): SubprocessHandle => {
    if (config.sandboxed !== true || profileHome === undefined) return ctx.subprocess.spawn(spec)
    const sandbox = ctx.get('sandbox')
    if (sandbox === undefined) throw new Error('llm-antigravity: sandboxed mode requires the sandbox service, which is not mounted')
    mkdirSync(profileHome, { recursive: true })
    const argv = sandbox.confine(['/usr/bin/env', `HOME=${profileHome}`, ...spec.argv], {
      mode: 'workspace-write',
      workspaceRoot: profileHome,
      ...owner === undefined ? {} : { account: owner },
    }).argv
    return ctx.subprocess.spawn({ ...spec, argv, cwd: profileHome })
  }
  /* jscpd:ignore-end */

  const createPair = (
    owner: string | undefined,
    profileHome: string | undefined,
    selectionFile: string,
  ): { readonly account: AntigravityAccount; readonly runtime: AntigravityRuntime; readonly adapter: AntigravityAdapter } => {
    const account = new AntigravityAccount(
      installer,
      accountSpawn(owner, profileHome),
      env,
      profileHome,
      disposeGraceMs,
      selectionFile,
      notifyModelsChanged,
    )
    const runtime = new AntigravityRuntime(ctx, account, {
      route,
      ...owner === undefined ? {} : { account: owner },
      permissionMode: config.permissionMode as AntigravityMode,
      workspaceWritePermissionMode: config.workspaceWritePermissionMode as AntigravityMode,
      env,
      ...profileHome === undefined ? {} : { profileHome },
      ...config.sandboxed === true ? { sandboxed: true } : {},
      ...config.bridgeRelayScript === undefined ? {} : { bridgeRelayScript: config.bridgeRelayScript },
      ...config.bridgeNodePath === undefined ? {} : { bridgeNodePath: config.bridgeNodePath },
      disposeGraceMs,
      idleTimeoutMs,
      disableTelemetry: config.disableTelemetry as boolean,
      imagePolicy: {
        maxPixels: config.requestImagePixelBudget as number,
        maxBytes: config.requestImageMaxBytes as number,
      },
      handoff: {
        maxChars: config.handoffMaxChars as number,
        toolTextMaxChars: config.handoffToolTextMaxChars as number,
      },
      bridgeExcludedTools: config.bridgeExcludedTools as string[],
    })
    const adapter = new AntigravityAdapter(config.displayName as string, account, runtime)
    return { account, runtime, adapter }
  }

  if (config.accounts === true) {
    /* jscpd:ignore-start -- parallel to llm-claude-code: sibling agent-CLI providers keep symmetric per-account route wiring. */
    interface AccountEntry {
      readonly account: AntigravityAccount
      readonly runtime: AntigravityRuntime
      readonly release: () => void
    }
    const entries = new Map<string, AccountEntry>()
    const forAccount = (owner: string): AccountEntry => {
      let entry = entries.get(owner)
      if (entry === undefined) {
        const profileHome = config.accountsRoot === undefined
          ? accountHomePath(owner, 'antigravity')
          : join(config.accountsRoot, owner, '.aeven-cli', 'antigravity')
        const selectionFile = join(accountHomePath(owner, 'subscriptions'), 'antigravity-model-selection.json')
        const { account, runtime, adapter } = createPair(owner, profileHome, selectionFile)
        const release = ctx.llm.registerAdapter([route], adapter, owner)
        entry = { account, runtime, release }
        entries.set(owner, entry)
        void account.start()
      }
      return entry
    }
    const currentAccount = (): string | undefined =>
      ctx.get('agents')?.currentInitiator()?.session.actor() ?? ctx.get('identityUsers')?.actingUser()?.id
    ctx.llm.registerAccountSource(currentAccount, (owner) => {
      forAccount(owner)
      return Promise.resolve()
    })
    const registry: AntigravityAccountRegistry = {
      hosted: true,
      forAccount: owner => forAccount(owner).account,
    }
    ctx.effect(() => ctx.provide('antigravityAccounts', registry), 'llm-antigravity.accounts-service')
    ctx.on('agent/disposed', ({ agent }) => {
      for (const entry of entries.values()) void entry.runtime.disposeChat(agent.id)
    })
    ctx.effect(() => () => Promise.all([...entries.values()].map(async (entry) => {
      entry.release()
      await entry.runtime.disposeAll()
      await entry.account.dispose()
    })).then(() => { entries.clear() }), 'llm-antigravity.accounts')
    /* jscpd:ignore-end */
    return
  }

  const { account, runtime, adapter } = createPair(
    undefined,
    config.profileHome,
    config.modelSelectionFile ?? avnHomePath('antigravity-model-selection.json'),
  )
  ctx.effect(() => () => runtime.disposeAll(), 'llm-antigravity.sessions')
  ctx.effect(() => () => account.dispose(), 'llm-antigravity.account')
  ctx.effect(() => ctx.provide('antigravityAccount', account), 'llm-antigravity.account-service')
  ctx.on('agent/disposed', ({ agent }) => { void runtime.disposeChat(agent.id) })
  ctx.llm.registerAdapter([route], adapter)
  void account.start()
}
