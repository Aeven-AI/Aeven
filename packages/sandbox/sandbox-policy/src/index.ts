/**
 * The sandbox POLICY home (`ctx.sandboxPolicy`): the single owner of the
 * deployment's sandbox fallbacks plus per-session resolution: the file-effect
 * {@link SandboxMode}, the `workspace-write` root, and the override kit (the
 * `sandbox/mode` event, its fold, and its write path; the fold is the
 * `sandboxMode` session-projection unit registered here, while the event and
 * write path come from `./session-mode.ts`).
 * Before each agent request, the owner also contributes the resolved policy to
 * the cache-safe runtime-context snapshot. The agent loop logs that snapshot as
 * model history, so replay reconstructs the same mode and root the enforcing
 * consumers resolve without rewriting the stable system prompt.
 *
 * Enforcing filesystem, one-shot bash, and terminal backends read the SAME
 * resolved policy here. The context describes that policy without inventorying
 * capabilities, while each backend retains its own enforcement dialect and each
 * tool owns its operation-specific denial and escalation guidance. The service
 * reads session state once at each operation boundary; executors and providers
 * remain session-free.
 *
 * @module @aeven/sandbox-policy
 */

import { readFileSync } from 'node:fs'
import { isAbsolute, join, resolve as resolvePath } from 'node:path'
import { Context, Service } from '@deepseek-ai/cordis'
import { z as zod } from 'zod'
import z from '@deepseek-ai/schemastery'
import type {} from '@aeven/agent'
import { canonicalPath, type SandboxExecutionPolicy, type SandboxMode } from '@aeven/sandbox'
import type { Session } from '@aeven/session'
import type {} from '@aeven/session-projection'
import type {} from '@aeven/system-prompt'
import { sessionWorkspaceRoot } from '@aeven/working-directory'
import type {} from '@aeven/workspace'

export { SANDBOX_MODES, setSandboxMode } from './session-mode.ts'

/** Resolve filesystem identity before lexical normalization can erase symlink-sensitive components. */
function resolveWorkspaceRoot(path: string): string {
  return resolvePath(canonicalPath(path))
}

/**
 * The shared repository metadata of a linked git worktree. A linked checkout's
 * `.git` is a file naming its private git directory, whose `commondir` names
 * the repository's shared one; commits, refs, and objects land there, outside
 * the checkout, so a workspace rooted at the checkout must also write it.
 * @param root - the canonical workspace root.
 * @returns the shared git directory, or undefined when the root is not a linked worktree.
 */
function linkedWorktreeGitDir(root: string): string | undefined {
  let pointer: string
  try {
    pointer = readFileSync(join(root, '.git'), 'utf8')
  } catch {
    // Missing, or a directory (EISDIR): the root is a main checkout or no repository.
    return undefined
  }
  const target = /^gitdir: (.+)$/m.exec(pointer)?.[1]
  if (target === undefined) return undefined
  const gitDir = resolvePath(root, target.trim())
  let common: string
  try {
    common = readFileSync(join(gitDir, 'commondir'), 'utf8').trim()
  } catch {
    // A submodule's `.git` file names a git directory without `commondir`.
    return undefined
  }
  return resolveWorkspaceRoot(resolvePath(gitDir, common))
}

/** Breadth of each mode: a wider mode permits every file effect a narrower one does. */
const MODE_BREADTH: Record<SandboxMode, number> = { 'read-only': 0, 'workspace-write': 1, 'danger-full-access': 2 }

/**
 * The policy text for one call, without claiming which capabilities are mounted.
 * @param policy - the resolved policy.
 * @param writableRoots - the deployment's configured directories besides the workspace, which the text names.
 * @returns the text.
 */
function renderPolicyContext(policy: SandboxExecutionPolicy, writableRoots: readonly string[]): string {
  const mode = renderModeContext(policy, writableRoots)
  return policy.readableRoots === undefined
    ? mode
    : `${mode} Reads are limited too: outside the folder ${JSON.stringify(policy.workspaceRoot)}, the people's own folders on this computer cannot be read.`
}

/**
 * The mode's part of the policy text.
 * @param policy - the resolved policy.
 * @param writableRoots - the deployment's configured directories besides the workspace, which the text names.
 * @returns the text.
 */
function renderModeContext(policy: SandboxExecutionPolicy, writableRoots: readonly string[]): string {
  const extraRoots = writableRoots.length === 0 ? '' : `, and under ${writableRoots.map(root => JSON.stringify(root)).join(', ')}`
  switch (policy.mode) {
    case 'read-only':
      return 'Current AVN file policy: read-only. Any available operation enforced by the AVN file sandbox cannot modify files in the standing mode. Do not refuse a required modification from this policy alone: try an available tool normally and follow any denial and escalation guidance it returns.'
    case 'workspace-write':
      return `Current AVN file policy: workspace-write. Any available operation enforced by the AVN file sandbox may modify files under the session workspace: ${JSON.stringify(policy.workspaceRoot)}${extraRoots}. Some platform temporary areas may also be writable.`
    case 'danger-full-access':
      return 'Current AVN file policy: danger-full-access. The AVN file sandbox does not restrict file modifications by available operations.'
    /* v8 ignore next 4 -- SandboxMode is a typed same-process closed union; this branch is only the static exhaustiveness guard. */
    default: {
      const mode: never = policy.mode
      throw new Error(`unreachable sandbox mode: ${String(mode)}`)
    }
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    sandboxPolicy: SandboxPolicyService
  }
}

/**
 * Plugin config: the deployment's sandbox default. All optional — `Config`
 * supplies the defaults (`mode: 'read-only'` is the fail-safe default; a
 * deployment that wants a workspace-writable agent opts in explicitly). The
 * runner choice is NOT here (it is the `ctx.sandbox` provider's config), nor
 * is any per-family knob: this is the one shared policy home.
 */
export interface Config {
  /** File-sandbox mode a session starts from (default: `read-only`). */
  mode?: SandboxMode
  /**
   * Fallback root for agentless calls and for sessions that record no directory
   * (default: `process.cwd()`). A session with a workspace uses this device's
   * binding for it instead.
   */
  workspaceRoot?: string
  /**
   * Widest mode any call may run under (default: `danger-full-access`, no
   * limit). A Host that runs the commands of many accounts sets
   * `workspace-write`: an approved escalation above it is refused, and a
   * session override above it, such as one recorded on another device,
   * resolves to the ceiling.
   */
  ceiling?: SandboxMode
  /**
   * Absolute directories every `workspace-write` call may also modify (default none), such as the Aeven folder
   * where the desktop keeps the files it makes for the user.
   */
  writableRoots?: string[]
  /**
   * Absolute directories no call may modify in any mode (default none): the Host's own data stores, such as session
   * logs and account and workspace records, which only the Host writes.
   */
  protectedRoots?: string[]
  /**
   * Whether a session may read the other workspace folders of its owner (default false). A deployment that confines
   * reads to the session's workspace turns it on, so a conversation reaches the person's earlier projects, the shared
   * projects they work on included. A shared project's chat gets those of the member who started its current turn.
   */
  ownerWorkspaceReads?: boolean
}

/** Inputs that select the sandbox policy for one capability call. */
export interface SandboxPolicyRequest {
  /** Calling session; its workspace root becomes the workspace boundary. */
  session?: Session
  /** Explicit approved mode override, which outranks session policy. */
  mode?: SandboxMode
}

/** The sandbox-mode projection's state schema (state equals the public shape). */
const sandboxModeStateSchema = zod.union([
  zod.literal('read-only'),
  zod.literal('workspace-write'),
  zod.literal('danger-full-access'),
]).nullable()

type SandboxModeState = zod.infer<typeof sandboxModeStateSchema>
declare module '@aeven/session-projection/types' {
  interface SessionProjectionStateMap {
    /** Last logged sandbox-mode override, or null before one (deployment default applies at resolve time). */
    sandboxMode: SandboxModeState
  }
}

/**
 * The sandbox-policy service (`ctx.sandboxPolicy`). Owns the deployment
 * default mode, fallback workspace root, and current request-time policy
 * section. Tool layers call {@link resolve} for each execution so a session's
 * mode log and workspace root travel together to every enforcing capability.
 */
export class SandboxPolicyService extends Service {
  // Inline schema call: the config catalog walks `static Config` statically.
  static Config: z<Config> = z.object({
    mode: z.union(['read-only', 'workspace-write', 'danger-full-access'] as const).default('read-only'),
    // No schema default: process.cwd() is resolved in the constructor so the
    // stored root is always absolute regardless of how it was supplied.
    workspaceRoot: z.string(),
    ceiling: z.union(['read-only', 'workspace-write', 'danger-full-access'] as const).default('danger-full-access'),
    writableRoots: z.array(z.string()).default([]),
    protectedRoots: z.array(z.string()).default([]),
    ownerWorkspaceReads: z.boolean().default(false),
  })

  static inject = ['sessionProjections']

  /** The deployment default mode — the fallback beneath a session override. */
  readonly defaultMode: SandboxMode
  /** The absolute `workspace-write` fallback root for calls without a session directory. */
  readonly workspaceRoot: string
  /** The widest mode any call may resolve to. */
  readonly ceiling: SandboxMode
  /** Absolute directories every `workspace-write` call may also modify. */
  readonly writableRoots: readonly string[]
  /** Absolute directories no call may modify in any mode. */
  readonly protectedRoots: readonly string[]
  /** Whether a session may read the other workspace folders of its owner. */
  readonly ownerWorkspaceReads: boolean
  constructor(ctx: Context, config: Config) {
    super(ctx, 'sandboxPolicy')
    // schemastery (static Config) already filled `mode`; the cast records that
    // runtime fact. `workspaceRoot` has NO schema default, so its fallback to
    // the process cwd is real branching, resolved absolute either way.
    this.defaultMode = config.mode as SandboxMode
    this.workspaceRoot = resolveWorkspaceRoot(config.workspaceRoot ?? process.cwd())
    this.ceiling = config.ceiling as SandboxMode
    this.writableRoots = (config.writableRoots ?? []).map((root) => {
      if (!isAbsolute(root)) throw new Error(`sandbox-policy: writableRoots entries must be absolute: ${root}`)
      return resolveWorkspaceRoot(root)
    })
    this.protectedRoots = (config.protectedRoots ?? []).map((root) => {
      if (!isAbsolute(root)) throw new Error(`sandbox-policy: protectedRoots entries must be absolute: ${root}`)
      return resolveWorkspaceRoot(root)
    })
    this.ownerWorkspaceReads = config.ownerWorkspaceReads === true
    if (!this.allows(this.defaultMode)) {
      throw new Error(`sandbox-policy: default mode "${this.defaultMode}" is wider than the ceiling "${this.ceiling}"`)
    }

    ctx.sessionProjections.register({
      key: 'sandboxMode',
      stateVersion: 1,
      stateSchema: sandboxModeStateSchema,
      init: () => null,
      apply: (state, event) => (event.type === 'sandbox/mode' ? event.data.mode : state),
    })

    ctx.inject(['systemPrompt'], (scope: Context) => {
      scope.systemPrompt.context({
        name: 'sandbox:policy',
        order: scope.systemPrompt.getContextOrder('SANDBOX_POLICY'),
        text: (context) => {
          const session = context.agent?.session
          return session === undefined
            ? ''
            : renderPolicyContext(this.resolve({ session }), this.writableRoots)
        },
      })
    })
  }

  /**
   * Resolve the complete policy for one capability call. An approved explicit
   * mode outranks the session's last `sandbox/mode` event, which outranks the
   * deployment default. A session's workspace root is this device's binding for
   * the workspace that session belongs to, and is its workspace-write boundary;
   * a session whose workspace has no folder here is refused rather than
   * confined to a path its log recorded on another machine. The configured root
   * is the fallback for agentless calls and sessions that record no directory
   * at all. A root that is a linked git worktree also grants the repository's
   * shared git directory. A session override wider than {@link ceiling}
   * resolves to the ceiling. A shared project's chat (`header.project`), and a
   * private chat filed in a workspace linked to a shared project, has the
   * ceiling `workspace-write` at most and a read limit (`readableRoots`) of its
   * workspace root and, where the deployment grants them, the other workspace
   * folders of the member who started the current turn.
   * @param request - optional session and approved mode override.
   * @returns the fully resolved per-call mode, absolute workspace root, and additional writable roots.
   * @throws {WorkingDirectoryUnavailableError} when the session records a directory but no folder on this device stands for its workspace.
   * @throws when the approved mode override is wider than {@link ceiling}.
   */
  resolve(request: SandboxPolicyRequest = {}): SandboxExecutionPolicy {
    const { session } = request
    // A shared project's chat runs requests other members wrote: it never writes outside its folder, and reads nothing
    // of the people's own files on this computer beyond the project's folder. A private chat in a shared project's
    // workspace reads and runs the files other members wrote into that folder, so it is held to the same limits.
    const shared = session !== undefined && (session.header.project !== undefined || this.inSharedWorkspace(session))
    const ceiling = shared && MODE_BREADTH[this.ceiling] > MODE_BREADTH['workspace-write'] ? 'workspace-write' : this.ceiling
    const allows = (mode: SandboxMode): boolean => MODE_BREADTH[mode] <= MODE_BREADTH[ceiling]
    if (request.mode !== undefined && !allows(request.mode)) {
      throw new Error(`sandbox-policy: mode "${request.mode}" is wider than this ${shared ? 'shared project\'s chat' : 'deployment'}'s ceiling "${ceiling}"`)
    }
    const override = session === undefined ? undefined : this.overrideOf(session)
    const sessionRoot = session === undefined ? undefined : sessionWorkspaceRoot(this.ctx, session)
    const workspaceRoot = resolveWorkspaceRoot(sessionRoot ?? this.workspaceRoot)
    const gitDir = linkedWorktreeGitDir(workspaceRoot)
    const additionalWritableRoots = [...gitDir === undefined ? [] : [gitDir], ...this.writableRoots]
    const standing = override === undefined ? this.defaultMode : override
    const additionalReadableRoots = session === undefined ? [] : this.ownerWorkspaces(session, workspaceRoot, shared)
    return {
      mode: request.mode ?? (allows(standing) ? standing : ceiling),
      workspaceRoot,
      ...additionalWritableRoots.length === 0 ? {} : { additionalWritableRoots },
      ...additionalReadableRoots.length === 0 ? {} : { additionalReadableRoots },
      ...this.protectedRoots.length === 0 ? {} : { protectedRoots: this.protectedRoots },
      ...shared ? { readableRoots: [workspaceRoot, ...gitDir === undefined ? [] : [gitDir], ...additionalReadableRoots] } : {},
      ...session === undefined ? {} : { sessionId: session.id },
    }
  }

  /**
   * The other workspace folders of a session's owner on this device, where the deployment grants reading them.
   * @param session - the session; one without an owner gets none.
   * @param workspaceRoot - the session's own workspace root, which is left out.
   * @param shared - whether the session is a shared project's chat or filed in a shared project's workspace. Its turns
   * come from several members, so the folders are those of the member who started the current turn, never the chat
   * owner's: a member reads through the chat only what that member reads elsewhere.
   * A shared project the owner works on is one of them: the owner reads its files in the project's own chats too.
   * @returns absolute folder paths; empty where the Host has no workspace registry.
   */
  private ownerWorkspaces(session: Session, workspaceRoot: string, shared: boolean): string[] {
    const owner = shared ? session.actor() : session.header.owner
    if (!this.ownerWorkspaceReads || owner === undefined) return []
    // Each folder as the registry names it and as it resolves, so a path through a symlinked data directory matches.
    return [...(this.ctx.get('workspaceRegistry')?.list() ?? []).flatMap(workspace => (
      workspace.kind === 'folder' && workspace.owner === owner && workspace.path !== undefined
      && resolveWorkspaceRoot(workspace.path) !== workspaceRoot
        ? [resolvePath(workspace.path), resolveWorkspaceRoot(workspace.path)]
        : []
    ))].filter((root, index, roots) => roots.indexOf(root) === index)
  }

  /**
   * Whether a session is filed in a workspace linked to a shared project on this device.
   * @param session - the session.
   * @returns false where the Host has no workspace registry.
   */
  private inSharedWorkspace(session: Session): boolean {
    const workspace = this.ctx.get('workspaceRegistry')?.sessionWorkspace(session.id)
    return workspace !== undefined && this.ctx.bail('workspace/shared-project', workspace.id) !== undefined
  }

  /**
   * Whether a mode is within this deployment's ceiling.
   * @param mode - the mode a call would run under.
   * @returns true when the mode is no wider than {@link ceiling}.
   */
  allows(mode: SandboxMode): boolean {
    return MODE_BREADTH[mode] <= MODE_BREADTH[this.ceiling]
  }

  /**
   * Read the session override without applying the deployment default.
   * @param session - session whose log supplies the override.
   * @returns the last logged mode, or `undefined` without one.
   */
  overrideOf(session: Session): SandboxMode | undefined {
    return this.ctx.sessionProjections.stateOf(session, 'sandboxMode') ?? undefined
  }
}

export default SandboxPolicyService
