/**
 * Git Consumer for workspaces: a workspace whose directory is a Git work tree follows the account to its other
 * devices as a repository. A device that receives one binds an existing checkout of the same remote, or clones it
 * with submodules and Git LFS objects, or copies it from a device that holds it when the remote cannot be reached;
 * environment files that Git ignores travel beside it and never replace a local file. Repository descriptions,
 * holders, and copy requests travel in the account's `workspace-git/repository-holders` document, and each workspace's
 * environment files in `workspace-git/env/<workspace id>`, as the
 * [workspace file sync note](../../../../.agents/notes/proposed/architecture/2026-11-03-workspace-file-sync.md) plans.
 * @module @aeven/workspace-git-sync
 */
import { rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import Schema from '@deepseek-ai/schemastery'
import type {} from '@aeven/agent'
import type {} from '@aeven/file-sync'
import type {} from '@aeven/sandbox'
import type { SessionId } from '@aeven/session'
import type {} from '@aeven/api-workspace-files'
import type {} from '@aeven/session-handoff'
import { avnHomePath } from '@aeven/home-paths'
import { onBatteryPower } from '@aeven/workspace'
import type {} from '@aeven/subprocess'
import type {} from '@aeven/sync'
import type {} from '@aeven/workspace'
import { CheckoutDiscovery } from './discovery.ts'
import { Git } from './git.ts'
import { WorkspaceRepositories } from './repositories.ts'

export type { SyncedRepository } from './repositories.ts'
export { publicRemote, remoteKey } from './remote.ts'

/** Plugin name. */
export const name = 'workspace-git-sync'

/**
 * Services this Consumer requires. `fileSync` is read through `ctx.get` when a copy travels and is never injected:
 * every injected service is required, so injecting it would keep the Consumer from starting on a Host without file
 * sync, which still clones and binds repositories.
 */
export const inject = ['workspaceRegistry', 'sync', 'subprocess']

/** Consumer configuration. */
export interface Config {
  /** Directory a repository from another device lands in when its location hint names no free directory here. */
  root: string
  /** Share of the disk, from 0 to 1, a download must leave free. */
  minFreeDiskRatio: number
  /** The most free space, in bytes, `minFreeDiskRatio` asks a download to leave, however large the disk. */
  maxFreeDiskBytes: number
  /** Interval between checks for a finished Git install. */
  gitInstallPollMs: number
  /** Longest wait for a Git install the user may have to confirm. */
  gitInstallTimeoutMs: number
  /** Longest an ordinary Git command runs. */
  commandTimeoutMs: number
  /** Longest a Git command is tried again while another program, such as an editor, holds a work tree's index lock. */
  lockWaitMs: number
  /** Longest a clone, LFS fetch, or bundle runs. */
  transferTimeoutMs: number
  /** Grace a stopped Git command gets before it is killed. */
  stopGraceMs: number
  /** Largest output of one Git command; a command whose standard output is larger fails rather than return part of it. */
  outputMaxBytes: number
  /** Directories whose subdirectories may hold an existing checkout. */
  discoveryRoots: string[]
  /** Levels of subdirectories under each discovery root that are searched. */
  discoveryDepth: number
  /** Longest one search for an existing checkout reads. */
  discoveryTimeoutMs: number
  /** How long the list of directories under the discovery roots is reused. */
  discoveryCacheMs: number
  /** Directories one search reads at once. */
  discoveryConcurrency: number
  /** Which files Git ignores travel as environment files. */
  envFiles: {
    /** File-name patterns that travel, with `*` and `?` wildcards. */
    patterns: string[]
    /** File-name patterns that never travel, such as templates. */
    exclude: string[]
    /** Largest environment file, in bytes, that travels. */
    maxBytes: number
    /** Most environment files one workspace carries. */
    maxFiles: number
    /** Largest total, in bytes, of one workspace's environment files, which travel in one account document. */
    maxTotalBytes: number
  }
  /** Interval between passes that publish changed environment files and retry repositories not yet received. */
  passIntervalMs: number
  /** Wait after the Host starts before the first pass; passes requested sooner run once when it ends. */
  startDelayMs: number
  /** Shortest wait before trying again to get a repository that could not be cloned or copied. */
  retryMs: number
  /** Longest a copy request waits for a device that holds the repository to take it. */
  copyAnswerMs: number
  /** Longest a copy from another device may take. */
  copyTimeoutMs: number
  /** Lifetime of the lease that picks one device to serve a copy. */
  copyLeaseMs: number
  /** Directory copies and checkpoints travel through. */
  transferRoot: string
  /** Largest checkpoint of uncommitted work, in bytes, that travels to other devices. */
  checkpointMaxBytes: number
  /** Untracked files a checkpoint reads the size of at once. */
  checkpointFileConcurrency: number
  /**
   * Folder names whose untracked files no checkpoint lists or carries, wherever they lie in the work tree, such as the
   * tool caches a jailed command writes into the work tree it has as `HOME`.
   */
  checkpointSkip: string[]
  /** Delay after a turn before its uncommitted work is checkpointed. */
  checkpointDebounceMs: number
  /** Longest a turn waits for another device's checkpoint before it runs without it. */
  handoffWaitMs: number
  /**
   * Longest that wait goes on while the checkpoint's transfer folder reports no change. A transfer under way keeps
   * changing the folder's status, so this bounds only a wait for a checkpoint the other device is not sending.
   */
  handoffStallMs: number
  /** File recording which checkpoint each workspace last applied on this device. */
  checkpointStateFile: string
  /** Size above which a first clone or copy waits while this computer runs on battery. */
  batteryDeferBytes: number
  /** Interval between checks of whether this computer runs on battery. */
  powerPollMs: number
  /** Install a received repository's dependencies from its lockfile when the toolchain is on `PATH`. */
  prepareDependencies: boolean
  /** Longest a dependency install runs. */
  prepareTimeoutMs: number
  /**
   * For a Host serving many accounts, the absolute directory holding each account's managed folder. Every repository
   * workspace of the account then lands in `<managedRoot>/<owner>/.aeven-projects/<workspace id>` without being asked
   * for, so its files are here while the account's other devices are off, and every Git command and every copy into
   * or out of a work tree runs in the account's jail through the sandbox capability, which must be composed. Omitted,
   * repositories land under `root` as on a person's own computer.
   */
  managedRoot?: string
}

/** Where developers keep checkouts, under the home directory on every platform. */
const DISCOVERY_ROOTS = ['Projects', 'code', 'src', 'Developer', 'repos', 'git', 'workspace', join('source', 'repos')]

/** Configuration schema. */
export const Config: Schema<Config> = Schema.object({
  root: Schema.string().default(join(homedir(), 'Aeven')),
  minFreeDiskRatio: Schema.number().min(0).max(1).default(0.1),
  maxFreeDiskBytes: Schema.natural().default(10 * 1024 ** 3),
  gitInstallPollMs: Schema.natural().min(100).default(5_000),
  gitInstallTimeoutMs: Schema.natural().min(1_000).default(1_800_000),
  commandTimeoutMs: Schema.natural().min(1_000).default(60_000),
  lockWaitMs: Schema.natural().default(5_000),
  transferTimeoutMs: Schema.natural().min(1_000).default(3_600_000),
  stopGraceMs: Schema.natural().min(100).default(5_000),
  outputMaxBytes: Schema.natural().min(1_024).default(4 * 1024 ** 2),
  discoveryRoots: Schema.array(Schema.string()).default(DISCOVERY_ROOTS.map(root => join(homedir(), root))),
  discoveryDepth: Schema.natural().min(1).default(2),
  discoveryTimeoutMs: Schema.natural().min(1).default(500),
  discoveryCacheMs: Schema.natural().default(600_000),
  discoveryConcurrency: Schema.natural().min(1).default(16),
  envFiles: Schema.object({
    patterns: Schema.array(Schema.string()).default(['.env', '.env.*', '.dev.vars', '.envrc']),
    exclude: Schema.array(Schema.string()).default(['*.example', '*.sample', '*.template']),
    maxBytes: Schema.natural().min(1).default(64 * 1024),
    maxFiles: Schema.natural().min(1).default(50),
    maxTotalBytes: Schema.natural().min(1).default(1024 * 1024),
  }),
  passIntervalMs: Schema.natural().min(1_000).default(300_000),
  startDelayMs: Schema.natural().default(15_000),
  retryMs: Schema.natural().min(1_000).default(600_000),
  copyAnswerMs: Schema.natural().min(1_000).default(30_000),
  copyTimeoutMs: Schema.natural().min(1_000).default(600_000),
  copyLeaseMs: Schema.natural().min(1_000).default(60_000),
  transferRoot: Schema.string().default(avnHomePath('workspace-git-sync', 'transfer')),
  checkpointMaxBytes: Schema.natural().min(1).default(100 * 1024 ** 2),
  checkpointFileConcurrency: Schema.natural().min(1).default(16),
  checkpointSkip: Schema.array(Schema.string()).default([]),
  checkpointDebounceMs: Schema.natural().default(1_000),
  handoffWaitMs: Schema.natural().min(1_000).default(60_000),
  handoffStallMs: Schema.natural().min(1_000).default(10_000),
  checkpointStateFile: Schema.string().default(avnHomePath('workspace-git-sync', 'applied.json')),
  batteryDeferBytes: Schema.natural().default(100 * 1024 ** 2),
  powerPollMs: Schema.natural().min(1_000).default(60_000),
  prepareDependencies: Schema.boolean().default(true),
  prepareTimeoutMs: Schema.natural().min(1_000).default(1_800_000),
  managedRoot: Schema.string(),
})

/**
 * Keep the account's repository workspaces present on every device that syncs the account.
 * @param ctx - context providing `workspaceRegistry`, `sync`, and `subprocess`, and optionally `fileSync`.
 * @param config - placement, Git, discovery, environment file, and copy settings.
 */
export function apply(ctx: Context, config: Config): void {
  const managedRoot = config.managedRoot
  if (managedRoot !== undefined && !isAbsolute(managedRoot)) throw new Error(`workspace-git-sync: managedRoot "${managedRoot}" must be absolute`)
  const git = new Git(ctx, {
    installPollMs: config.gitInstallPollMs,
    installTimeoutMs: config.gitInstallTimeoutMs,
    commandTimeoutMs: config.commandTimeoutMs,
    lockWaitMs: config.lockWaitMs,
    transferTimeoutMs: config.transferTimeoutMs,
    graceMs: config.stopGraceMs,
    outputMaxBytes: config.outputMaxBytes,
    // A repository's configuration and hooks run with whatever runs Git, so on a Host serving many accounts Git runs
    // in the account's jail, seeing only the work tree and the transfer folder it is handed. In a shared project's
    // folder it runs as the project's upkeep, with no member's credentials.
    confine: managedRoot === undefined ? undefined : (argv, roots) => {
      const sandbox = ctx.get('sandbox')
      if (sandbox === undefined) throw new Error('workspace-git-sync: managedRoot confines Git commands, which needs the sandbox capability')
      const [workspaceRoot = '', ...additionalWritableRoots] = roots
      return sandbox.confine(argv, { mode: 'workspace-write', workspaceRoot, additionalWritableRoots, upkeep: true }).argv
    },
  })
  const discovery = new CheckoutDiscovery({
    roots: config.discoveryRoots,
    depth: config.discoveryDepth,
    timeoutMs: config.discoveryTimeoutMs,
    cacheMs: config.discoveryCacheMs,
    concurrency: config.discoveryConcurrency,
  })
  const repositories = new WorkspaceRepositories(ctx, git, discovery, config)
  const warn = (error: unknown): void => {
    ctx.logger('workspace-git-sync').warn(`workspace-git-sync: ${String(error)}`)
  }
  // Transfer folders live only while a copy travels; what a previous run left is never resumed.
  const cleared = rm(config.transferRoot, { recursive: true, force: true }).catch(warn)
  ctx.on('sync/status', (owner) => { void cleared.then(() => repositories.attach(owner)).catch(warn) })
  ctx.on('sync/project-status', (scope) => { void cleared.then(() => repositories.attachProject(scope)).catch(warn) })
  ctx.on('sync/project-reset', (scope) => { repositories.resetProject(scope).catch(warn) })
  ctx.on('sync/project-left', async (scope) => { await repositories.resetProject(scope).catch(warn) })
  ctx.on('sync/reset', (owner) => { repositories.reset(owner).catch(warn) })
  ctx.on('workspace/changed', () => { repositories.reconcileAll() })
  ctx.on('workspace/sharing', () => { repositories.reconcileAll() })
  ctx.on('workspace/files-paused', () => { repositories.reconcileAll() })
  ctx.on('workspace/files-requested', (workspace) => { repositories.requested(workspace) })
  // Work continues on whichever device runs the session: the device that loses it checkpoints its work, an agent that
  // goes idle checkpoints it shortly after, and the first step of each turn applies work from the other devices. A
  // stopped or failed turn goes idle without reaching its stop boundary, and a steered one runs on after it.
  ctx.on('session-handoff/released', async (owner, sessionId) => { await repositories.released(owner, sessionId) })
  ctx.on('agent/status', ({ agent, status }) => {
    if (status === 'idle') repositories.turnEnded(agent.session.id)
  })
  const prepared = new Map<SessionId, number>()
  ctx.on('agent/pre-step', async ({ agent, turn, signal }, next) => {
    if (prepared.get(agent.session.id) !== turn) {
      prepared.set(agent.session.id, turn)
      await repositories.beforeTurn(agent.session.id, signal).catch(warn)
    }
    return next()
  })
  ctx.on('workspace-files/changed', (sessionId) => { repositories.edited(sessionId) })
  ctx.on('workspace/session-files-missing', (sessionId, signal) => repositories.missingFrom(sessionId, signal))
  ctx.on('file-sync/folder', (folder) => { repositories.folderChanged(folder) })
  ctx.on('agent/disposed', ({ agent }) => {
    prepared.delete(agent.session.id)
    repositories.turnEnded(agent.session.id)
  })
  // A reader of a session's files, such as the explorer of a client following it, brings its repository as a turn does.
  ctx.on('workspace/session-files-wanted', async (sessionId, signal) => {
    await repositories.wantedForReading(sessionId, signal).catch(warn)
  })
  ctx.on('workspace/files-wanted', async (workspace, signal) => { await repositories.fetchWorkspace(workspace, signal).catch(warn) })
  ctx.effect(() => {
    const timer = setInterval(() => { repositories.reconcileAll() }, config.passIntervalMs)
    // Plugging in releases the first downloads that waited for power.
    let battery: boolean | undefined
    const power = setInterval(() => {
      void onBatteryPower(ctx).then((now) => {
        if (battery === true && !now) repositories.powerChanged()
        battery = now
      })
    }, config.powerPollMs)
    return () => {
      clearInterval(timer)
      clearInterval(power)
      return repositories.dispose()
    }
  }, 'workspace-git-sync: repositories')
}
