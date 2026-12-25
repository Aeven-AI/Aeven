/**
 * The session's working directory as a capability: every tool that resolves a
 * relative path asks this service instead of reading the session header.
 *
 * A session is created in a directory and that creation path is immutable
 * header metadata, but work moves — a checkout, a subdirectory, a fresh
 * worktree. The effective directory is therefore the header's `cwd` overridden
 * by the last logged `session/cwd`, which keeps it reconstructable from the log:
 * resume and fork both restore it, and no tool can act on a directory the log
 * cannot explain. The workspace root — the directory `workspace-write`
 * confines writes to — moves only through {@link WorkingDirectoryService.enter},
 * so changing into a subdirectory never narrows what the session may write.
 *
 * Both are recorded by the device that wrote them, so neither is a directory
 * *here*. Resolution answers with this device's binding for the session's
 * workspace (see `./local.ts`): that is what lets a conversation synced from
 * another machine act in a folder of this machine, while the log stays the
 * portable record of where in the workspace the session works.
 *
 * @module @aeven/working-directory
 */

import { existsSync, mkdirSync } from 'node:fs'
import { lstat, realpath, rm, rmdir, stat, unlink } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, normalize, relative, resolve as resolvePath } from 'node:path'
import { Service, type Context } from '@deepseek-ai/cordis'
import Schema from '@deepseek-ai/schemastery'
import type { Session, SessionEvent, SessionHeader, SessionId } from '@aeven/session'
import type {} from '@aeven/session-persistence'
import type {} from '@aeven/session-projection'
import { turnDeliverablesProjectionDefinition, type TurnDeliverablesState } from '@aeven/session-turn-outline'
import type {} from '@aeven/agent'
import type {} from '@aeven/host-account-data'
import type {} from '@aeven/system-prompt'
import type { SessionPlacement } from '@aeven/workspace'
import { workingDirectoryProjectionDefinition } from './projection.ts'
import type { WorkingDirectoryProjection, WorkingDirectoryUnitState } from './types.ts'
import { localDirectory, type LocalDirectory, type RecordedDirectory, WorkingDirectoryUnavailableError } from './local.ts'
export type * from './types.ts'
export * from './local.ts'
export { observedSessionDirectory, sessionDirectory, sessionWorkspaceRoot } from './directory.ts'
export { workingDirectoryProjectionDefinition } from './projection.ts'

declare module '@deepseek-ai/cordis' {
  interface Events {
    /**
     * Ask for the folder an account keeps its files in on this device, where a Host with folders of its own gives a
     * session that records no directory, or that sits in a workspace without a folder, its directory: `<folder>/chats`,
     * the folder a Host with `managedRoot` uses under `<managedRoot>/<owner>` for the same sessions. No answer leaves
     * the session without a directory.
     * Synchronous, because directory resolution is.
     * @param owner - the account, which owns the session.
     * @mode bail
     */
    'working-directory/account-folder'(owner: string): string | undefined
    /**
     * Ask, when a session is erased, for the folders it made that go with it whole, such as an app's project folder
     * with its packages and build. A listener answers them relative to the session's workspace root. A folder is
     * removed only when it resolves inside the account's chats folder and the erased log records a file the session
     * produced inside it. Synchronous: it is asked while the erase is announced.
     * @param header - the erased session's header.
     * @mode bail
     */
    'working-directory/erased-folders'(header: SessionHeader): readonly string[] | undefined
  }
}

/** Working-directory resolution configuration. */
export interface Config {
  /**
   * Whether this Host gives sessions a folder of its own. A Host that serves the
   * accounts of different people sets `false`: a conversation another device
   * recorded in a folder continues here without a working directory instead of
   * waiting for a folder this Host never offers. With `true`, a session that
   * records no directory, or that sits in a workspace without a folder, works
   * in the account folder a `working-directory/account-folder` listener names,
   * when one does. Defaults to `true`.
   */
  readonly folders?: boolean
  /**
   * With `folders: false`, the absolute directory under which this Host gives
   * each account's sessions a folder it creates and manages itself, never one
   * a person chooses: `<managedRoot>/<owner>/.aeven-projects/<workspace id>`
   * for a session filed in a folder workspace, `<managedRoot>/<owner>/chats`
   * otherwise. A session without an owner, or whose owner or workspace id is
   * not a plain path segment, gets no folder. Omitted, sessions without a
   * folder of their own stay without one.
   */
  readonly managedRoot?: string
}

/**
 * The folder of an account folder where its sessions without a folder of their own work: unfiled ones and those in a
 * workspace without a folder, such as Chats. File sync carries it with the account folder.
 */
export const MANAGED_CHATS_FOLDER = 'chats'

/**
 * The folder of a Host's managed account folder where a session filed in a folder workspace works until the
 * workspace's files arrive, one subfolder per workspace id: `MANAGED_PROJECTS_FOLDER` of `@aeven/workspace`, which an
 * optional peer cannot be imported for at runtime. File sync leaves it out of the account folder it carries.
 */
const MANAGED_PROJECTS_FOLDER = '.aeven-projects'

/** An owner or workspace id usable as one directory name. */
const PATH_SEGMENT = /^[A-Za-z0-9_-]{1,128}$/u

/** Directory resolution and change for one session. */
export class WorkingDirectoryService extends Service {
  static inject = ['sessionProjections']

  static Config: Schema<Config> = Schema.object({ folders: Schema.boolean(), managedRoot: Schema.string() })

  /**
   * Whether sessions on this Host work in folders people name. False where the Host manages every directory itself:
   * a directory a caller names is then never taken as a session's place.
   */
  readonly folders: boolean
  private readonly managedRoot: string | undefined
  /** Managed folders this process has created. */
  private readonly created = new Set<string>()

  /**
   * Directories this process moved a session into. A replicated session's
   * recorded path belongs to another device, so a move made here is the one
   * local fact that outranks its workspace binding; it lives for this process
   * because the log carries the move for the next one.
   */
  private readonly entered = new Map<SessionId, RecordedDirectory>()

  /** Sessions and working directories {@link adoptProjectFolder} already considered, as `<session id>\0<directory>`. */
  private readonly considered = new Set<string>()

  constructor(ctx: Context, config: Config = {}) {
    super(ctx, 'workingDirectory')
    this.folders = config.folders ?? true
    this.managedRoot = config.managedRoot
    if (this.managedRoot !== undefined) {
      if (this.folders) throw new Error('working-directory: managedRoot requires folders: false')
      if (!isAbsolute(this.managedRoot)) throw new Error(`working-directory: managedRoot "${this.managedRoot}" must be absolute`)
    }
    ctx.sessionProjections.register(workingDirectoryProjectionDefinition)
    // Each account's managed folder holds the files its sessions made on this Host: part of its data export, and
    // removed when a purged account is erased.
    const managedRoot = this.managedRoot
    if (managedRoot !== undefined) {
      ctx.inject(['accountData'], (scoped) => {
        scoped.effect(() => scoped.accountData.register({
          name: 'chat files',
          export: async (owner, out) => {
            if (PATH_SEGMENT.test(owner)) await out.directory('Chat files', join(managedRoot, owner))
          },
          erase: async (owner) => {
            if (PATH_SEGMENT.test(owner)) await rm(join(managedRoot, owner), { recursive: true, force: true })
          },
        }), 'working-directory: account data')
      })
    }

    // An erased session takes the files it created in the account's chats folder with it; a moved one keeps them.
    ctx.on('session-persistence/erased', (header, events, _origin, replacedBy) => {
      if (replacedBy !== undefined) return
      const chatsSession = this.chatsSession(header)
      const folders = ctx.bail('working-directory/erased-folders', header) ?? []
      void this.eraseChatFiles(header, events, chatsSession, folders).catch((error: unknown) => {
        ctx.logger.warn(`working-directory: removing the chat files of erased session "${header.id}" failed: ${String(error)}`)
      })
    })

    // A session loaded here that already works outside every workspace, such as one from before folders were adopted.
    ctx.on('session/created', (session) => { this.adoptProjectFolder(session.header, this.local(session)) })

    ctx.inject(['systemPrompt'], (scope: Context) => {
      scope.systemPrompt.context({
        name: 'session:working-directory',
        order: scope.systemPrompt.getContextOrder('WORKING_DIRECTORY'),
        text: (context) => {
          const session = context.agent?.session
          if (session === undefined) return ''
          const local = this.local(session)
          if (local.state === 'absent') return ''
          if (local.state === 'unresolved') {
            return local.reason === 'workspace-unbound'
              ? 'This conversation belongs to a workspace that has no folder on this machine yet. '
                + 'Ask the user which folder to use before reading or writing files here.'
              : 'This conversation was written on another device and belongs to a workspace that has not reached this machine. '
                + 'Ask the user which folder to use before reading or writing files here.'
          }
          return existsSync(local.cwd)
            ? `Current working directory: ${JSON.stringify(local.cwd)}. Relative paths in file, search, and shell calls resolve against it.`
            : `The working directory ${JSON.stringify(local.cwd)} no longer exists. Move the session to an existing directory before using relative paths.`
        },
      })
    })
  }

  /**
   * The directory pair in force for a session on this device.
   * @param session - the session to resolve.
   * @returns the local directory and workspace root, why this device has none,
   *   or the fact that the session records no directory at all.
   */
  local(session: Session): LocalDirectory {
    return this.place(session.header, this.ctx.sessionProjections.stateOf(session, 'workingDirectory'))
  }

  /**
   * The directory pair in force on this device for a session this process
   * holds no Session object for — an idle one, or a replica another device
   * runs — from its stored header and folded `workingDirectory` projection.
   * Answers exactly as {@link local} would for the same log.
   * @param header - the session's stored header.
   * @param logged - the folded `workingDirectory` projection of its log, when one was read.
   * @returns the local directory and workspace root, why this device has none,
   *   or the fact that the session records no directory at all.
   */
  observed(header: SessionHeader, logged: WorkingDirectoryProjection | undefined): LocalDirectory {
    const local = this.place(header, logged)
    // A reader of an idle session's files is the first to see a session that works outside every workspace.
    this.adoptProjectFolder(header, local)
    return local
  }

  private place(header: SessionHeader, logged: WorkingDirectoryProjection | undefined): LocalDirectory {
    const cwd = logged?.cwd ?? header.cwd
    const registry = this.ctx.get('workspaceRegistry')
    const placement: SessionPlacement = registry?.placeSession(header.id) ?? { state: 'unfiled' }
    const resolved = localDirectory({
      recorded: cwd === undefined ? undefined : { cwd, root: logged?.root ?? cwd },
      placement,
      replicated: registry?.replicated(header.id) ?? false,
      entered: this.entered.get(header.id),
    })
    // On a Host without folders of its own, every recorded directory is one it managed. Once workspace sync gives the
    // session's workspace its own directory here, that directory replaces a recorded one outside it, or none.
    if (!this.folders && placement.state === 'filed' && placement.workspace.kind === 'folder' && placement.workspace.path !== undefined) {
      const bound = placement.workspace.path
      return resolved.state === 'local' && isWithin(bound, resolved.cwd) ? resolved : { state: 'local', cwd: bound, root: bound }
    }
    if (resolved.state === 'local') return resolved
    if (this.folders) {
      // A refusal stands: the session's workspace has a folder, just not one here yet. A session with no directory,
      // in a workspace without a folder, works in the account's own folder, which file sync carries to its devices.
      if (resolved.state === 'unresolved' || (placement.state === 'filed' && placement.workspace.kind !== 'virtual')) return resolved
      const owned = this.managedFolder(header, placement)
      return owned === undefined ? resolved : { state: 'local', cwd: owned, root: owned }
    }
    // Without folders here, a folder another device recorded is one this Host will never have.
    const managed = this.managedFolder(header, placement)
    return managed === undefined ? { state: 'absent' } : { state: 'local', cwd: managed, root: managed }
  }

  /**
   * The folder this Host gives a session it has no other directory for, created on first use and private to the
   * Host's user: under `<managedRoot>/<owner>` on a Host without folders of its own, otherwise under the account
   * folder a `working-directory/account-folder` listener names.
   * @param header - the header of the session to place.
   * @param placement - where the registry says the session sits on this device.
   * @returns the folder, or undefined when no account folder is known or the session has no usable owner.
   */
  private managedFolder(header: SessionHeader, placement: SessionPlacement): string | undefined {
    const owner = header.owner
    if (owner === undefined || !PATH_SEGMENT.test(owner)) return undefined
    const base = this.managedRoot === undefined
      ? this.ctx.bail('working-directory/account-folder', owner)
      : join(this.managedRoot, owner)
    if (base === undefined) return undefined
    let path: string
    if (placement.state === 'filed' && placement.workspace.kind !== 'virtual') {
      const workspaceId = String(placement.workspace.id)
      if (!PATH_SEGMENT.test(workspaceId)) return undefined
      path = join(base, MANAGED_PROJECTS_FOLDER, workspaceId)
    } else {
      // Every device names a workspace without a folder, such as Chats, by its own id, so the chats of all of them
      // share one folder whose name every device agrees on.
      path = join(base, MANAGED_CHATS_FOLDER)
    }
    if (!this.created.has(path)) {
      mkdirSync(path, { recursive: true, mode: 0o700 })
      this.created.add(path)
    }
    return path
  }

  /**
   * The directory in force for a session on this device.
   * @param session - the session whose tool calls resolve paths against it.
   * @returns the local directory, or undefined when this device has none — read
   *   {@link local} to tell a refusal from a session that records none.
   */
  of(session: Session): string | undefined {
    const local = this.local(session)
    return local.state === 'local' ? local.cwd : undefined
  }

  /**
   * The workspace root in force for a session on this device: the directory
   * sandboxed writes are confined to.
   * @param session - the session to resolve.
   * @returns the local root, or undefined when this device has none.
   */
  rootOf(session: Session): string | undefined {
    const local = this.local(session)
    return local.state === 'local' ? local.root : undefined
  }

  /**
   * Resolve a path the way the tools do, without touching the filesystem.
   * @param session - the session supplying the base directory.
   * @param path - absolute, or relative to {@link of}.
   * @returns the normalized absolute path.
   * @throws {WorkingDirectoryUnavailableError} when this device has no directory
   *   for a session that records one, so a relative path cannot resolve here.
   * @throws when the session records no directory at all and `path` is relative.
   */
  resolve(session: Session, path: string): string {
    if (isAbsolute(path)) return normalize(path)
    return normalize(resolvePath(this.baseOf(session, path), path))
  }

  /**
   * Move the session into a directory and record it in the log. The
   * workspace root stays where it is.
   *
   * The directory must already exist: this changes where later calls run, it
   * does not create directories. A relative target resolves against the current
   * directory, so successive changes compose the way a shell's `cd` does.
   * @param session - the session to move.
   * @param target - absolute, or relative to the current directory.
   * @returns the absolute directory now in force.
   * @throws when the target is empty, missing, or not a directory.
   */
  async change(session: Session, target: string): Promise<string> {
    const path = await this.existingDirectory(session, target)
    if (this.of(session) === path) return path
    this.entered.set(session.header.id, { cwd: path, root: this.rootOf(session) ?? path })
    session.append('session/cwd', { cwd: path })
    this.adoptProjectFolder(session.header, this.local(session))
    return path
  }

  /**
   * Register the folder a session of this device works in as a hidden workspace of its account when it left its
   * workspace root; see {@link adoptFolder}. Each session and directory is considered once per process.
   * @param header - the header of a session whose working directory was just read or changed.
   * @param local - the directory pair in force for it on this device.
   */
  private adoptProjectFolder(header: SessionHeader, local: LocalDirectory): void {
    if (local.state !== 'local' || isWithin(local.root, local.cwd)) return
    const key = `${header.id}\u0000${local.cwd}`
    if (this.considered.has(key)) return
    this.considered.add(key)
    // A copy of another device's log records that device's directory, which may name an unrelated folder here.
    if (this.ctx.get('workspaceRegistry')?.replicated(header.id) === true && !this.entered.has(header.id)) return
    this.adoptFolder(header, local.cwd)
  }

  /**
   * Register a folder on this device that a session made or works in as a hidden workspace of the session's account
   * when no workspace of that account and no account folder holds it, so workspace sync carries its files to the
   * account's other devices while no workspace list shows it. The workspace is the nearest folder from `directory`
   * upward that holds a `package.json` or a `.git`, else `directory` itself. The session stays in the workspace it
   * is filed in.
   *
   * Nothing is registered for the home directory or a folder above it, a filesystem root, the system's temporary
   * folder, or a folder that contains a workspace or the account folder, and nothing on a Host without folders of
   * its own or for a subagent's session. The caller vouches that the folder on this disk is the session's, which a
   * path read from a copy of another device's log does not show. A failed registration is logged.
   * @param header - the header of the session.
   * @param directory - an absolute folder on this device that the session made or works in.
   */
  adoptFolder(header: SessionHeader, directory: string): void {
    const registry = this.ctx.get('workspaceRegistry')
    const owner = header.owner
    if (!this.folders || registry === undefined || owner === undefined || header.origin === 'subagent') return
    if (!existsSync(directory)) return
    const held = [
      ...registry.list().flatMap(workspace => workspace.owner === owner && workspace.path !== undefined ? [workspace.path] : []),
      ...[this.ctx.bail('working-directory/account-folder', owner)].filter(folder => folder !== undefined),
    ]
    if (held.some(folder => isWithin(folder, directory))) return
    let folder = directory
    for (let at = directory; dirname(at) !== at && at !== homedir(); at = dirname(at)) {
      if (existsSync(join(at, 'package.json')) || existsSync(join(at, '.git'))) {
        folder = at
        break
      }
    }
    const refused = dirname(folder) === folder || isWithin(folder, homedir()) || isWithin(tmpdir(), folder)
      || held.some(other => isWithin(folder, other))
    if (refused) return
    void registry.createHidden(folder, owner).catch((error: unknown) => {
      this.ctx.logger.warn(`working-directory: registering "${folder}" as a hidden workspace failed: ${String(error)}`)
    })
  }

  /**
   * Move the session into another workspace: the directory becomes both the
   * working directory and the root sandboxed writes are confined to.
   * @param session - the session to move.
   * @param target - absolute, or relative to the current directory.
   * @returns the absolute directory now in force.
   * @throws when the target is empty, missing, or not a directory.
   */
  async enter(session: Session, target: string): Promise<string> {
    const path = await this.existingDirectory(session, target)
    this.enterVerified(session, path)
    return path
  }

  /**
   * {@link enter} for a directory the caller has just created and checked, in
   * a window that cannot await — a child agent's creation setup.
   * @param session - the session to move.
   * @param path - absolute path of an existing directory.
   */
  enterVerified(session: Session, path: string): void {
    const unchanged = this.of(session) === path && this.rootOf(session) === path
    this.entered.set(session.header.id, { cwd: path, root: path })
    if (unchanged) return
    session.append('session/cwd', { cwd: path, root: path })
  }

  /**
   * Start a child session where its parent works: copy the parent's logged
   * directory and workspace root onto the child's log. A parent still in its
   * header directory leaves the child on its own header.
   *
   * A parent working through this device's workspace binding has no portable
   * directory to copy: the child's own header already names this device's
   * directory, and copying the parent's recorded path would carry another
   * machine's spelling into the child's synced log.
   * @param child - the child session, inside its creation window.
   * @param parent - the delegating session.
   */
  inherit(child: Session, parent: Session): void {
    const parentLocal = this.local(parent)
    if (parentLocal.state === 'unresolved') return
    const logged = this.ctx.sessionProjections.stateOf(parent, 'workingDirectory')
    const recorded = logged?.cwd ?? parent.header.cwd
    if (recorded === undefined) return
    const root = logged?.root ?? recorded
    this.entered.set(child.header.id, parentLocal.state === 'local'
      ? { cwd: parentLocal.cwd, root: parentLocal.root }
      : { cwd: recorded, root })
    // A parent acting through this device's binding has nothing portable to log:
    // the child's header already names the directory this device works in.
    if (parentLocal.state === 'local' && parentLocal.cwd !== recorded) return
    if (this.of(child) === logged?.cwd && this.rootOf(child) === (logged?.root ?? parent.header.cwd)) return
    child.append('session/cwd', {
      cwd: recorded,
      ...logged?.root === null || logged?.root === undefined ? {} : { root: logged.root },
    })
  }

  /**
   * Whether a session without a recorded directory worked in the account's chats folder: unfiled, or filed in a
   * workspace without a folder. Read when the erase is announced, before the registry may forget the session.
   * @param header - the erased session's header.
   * @returns whether its relative paths resolved against the chats folder.
   */
  private chatsSession(header: SessionHeader): boolean {
    const placement = this.ctx.get('workspaceRegistry')?.placeSession(header.id) ?? { state: 'unfiled' as const }
    return placement.state !== 'filed' || placement.workspace.kind === 'virtual'
  }

  /**
   * Remove the files an erased session created in its account's chats folder on this device, then the directories
   * that removal left empty there. A file counts when the session's log records creating it, through a file tool or
   * a command's declared output, including turns a rewind later dropped. Only regular files and links whose location
   * resolves inside the chats folder are removed: a file the session only edited, a workspace's files, and paths that
   * resolve outside the folder stay. A path another device wrote resolves to no file here; file sync carries the
   * writing device's removal instead.
   * @param header - the erased session's header.
   * @param events - the erased session's log.
   * @param chatsSession - whether a session without a recorded directory worked in the chats folder.
   * @param folders - folders that go whole, relative to the session's workspace root, as
   *   `working-directory/erased-folders` answered them; each needs a file the log records the session produced in it.
   */
  private async eraseChatFiles(
    header: SessionHeader, events: readonly SessionEvent[], chatsSession: boolean, folders: readonly string[],
  ): Promise<void> {
    const owner = header.owner
    if (owner === undefined || !PATH_SEGMENT.test(owner)) return
    const base = this.managedRoot === undefined
      ? this.ctx.bail('working-directory/account-folder', owner)
      : join(this.managedRoot, owner)
    if (base === undefined) return
    const chats = await realpath(join(base, MANAGED_CHATS_FOLDER)).catch(() => undefined)
    if (chats === undefined) return
    let logged: WorkingDirectoryUnitState = workingDirectoryProjectionDefinition.init()
    let deliverables: TurnDeliverablesState = turnDeliverablesProjectionDefinition.init()
    for (const event of events) {
      logged = workingDirectoryProjectionDefinition.apply(logged, event)
      // A rewind drops a turn from the conversation, not the files it created.
      if (event.type !== 'session/rewind') deliverables = turnDeliverablesProjectionDefinition.apply(deliverables, event)
    }
    const cwd = logged.cwd ?? header.cwd ?? (chatsSession ? join(base, MANAGED_CHATS_FOLDER) : undefined)
    const root = logged.root ?? header.cwd ?? cwd
    const created = new Set<string>()
    const produced = new Set<string>()
    for (const turn of deliverables.turns) {
      for (const file of turn.produced) {
        // A declared output is recorded relative to the folder the command shared from; a file tool's path to the directory it ran in.
        const from = file.declared === true ? root : cwd
        const path = isAbsolute(file.path) ? normalize(file.path) : from === undefined ? undefined : resolvePath(from, file.path)
        if (path === undefined) continue
        produced.add(path)
        if (file.created) created.add(path)
      }
    }
    for (const folder of folders) {
      if (root === undefined || folder === '' || isAbsolute(folder)) continue
      const named = resolvePath(root, folder)
      // A folder the session only looked at, such as another conversation's app it previewed, stays.
      if (![...produced].some(path => path !== named && isWithin(named, path))) continue
      const target = await realpath(named).catch(() => undefined)
      if (target === undefined || target === chats || !isWithin(chats, target)) continue
      if (!(await lstat(target)).isDirectory()) continue
      await rm(target, { recursive: true, force: true })
    }
    const emptied = new Set<string>()
    for (const path of created) {
      const parent = await realpath(dirname(path)).catch(() => undefined)
      if (parent === undefined || !isWithin(chats, parent)) continue
      const target = join(parent, basename(path))
      if (target === chats) continue
      const entry = await lstat(target).catch(() => undefined)
      if (entry === undefined || !(entry.isFile() || entry.isSymbolicLink())) continue
      await unlink(target).catch((error: unknown) => {
        if ((error as { code?: unknown } | null)?.code !== 'ENOENT') throw error
      })
      emptied.add(parent)
    }
    for (const start of emptied) {
      for (let directory = start; directory !== chats && isWithin(chats, directory); directory = dirname(directory)) {
        try {
          await rmdir(directory)
        } catch {
          // A directory that still holds files, or that another removal took first, ends the walk up.
          break
        }
      }
    }
  }

  /** The directory a relative target resolves against, refusing rather than guessing. */
  private baseOf(session: Session, path: string): string {
    const local = this.local(session)
    if (local.state === 'local') return local.cwd
    if (local.state === 'unresolved') {
      throw new WorkingDirectoryUnavailableError(session.header.id, local.reason)
    }
    throw new Error(`working directory: the session records no directory, so "${path}" cannot resolve`)
  }

  /** Resolve a target and require it to be an existing directory. */
  private async existingDirectory(session: Session, target: string): Promise<string> {
    const trimmed = target.trim()
    if (trimmed === '') throw new Error('working directory: a target directory is required')
    const path = this.resolve(session, trimmed)
    const entry = await stat(path).catch(() => undefined)
    if (entry === undefined) {
      throw new Error(`working directory: "${path}" does not exist`)
    }
    if (!entry.isDirectory()) {
      throw new Error(`working directory: "${path}" is not a directory`)
    }
    return path
  }
}

export default WorkingDirectoryService

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Session working directory: this device's directory for the session's workspace. */
    workingDirectory: WorkingDirectoryService
  }
}

/** Whether `path` is `root` or lies inside it. */
function isWithin(root: string, path: string): boolean {
  const rel = relative(root, path)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}
