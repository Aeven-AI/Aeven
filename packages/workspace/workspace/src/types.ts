/**
 * Public type vocabulary of the workspace entity: the `WorkspaceId` brand and
 * the `Workspace` consumer interface. Types only — the `WorkspaceId` factory
 * lives in `index.ts` (this file carries no runtime code).
 * @module @aeven/workspace/src/types
 */

import type { Branded } from '@aeven/brand'
import type { SessionHeader, SessionId } from '@aeven/session/types'
import type {} from '@aeven/typert-protocol'
import type {} from '@deepseek-ai/cordis'

/**
 * Identifies one workspace record. A generated uuid, never the path: path
 * normalization rewrites paths, and a reference anchor must stay stable.
 */
export type WorkspaceId = Branded<'WorkspaceId'>

/**
 * How a workspace binds to a filesystem location.
 *
 * - `folder` — backed by an existing local directory; {@link Workspace.path} is
 *   present and is the workspace's whole identity, so sessions join it by
 *   having that exact canonical cwd.
 * - `virtual` — no filesystem binding at all. The built-in Chats workspace is
 *   the first instance. Sessions carry no cwd and join through the record's own
 *   account, which is what lets such a workspace exist where there is no
 *   directory to point at — a hosted deployment, or a record that must sync
 *   between machines whose filesystems are unrelated.
 * - `remote` — content owned by a provider elsewhere. RESERVED: no composition
 *   produces this kind yet, and nothing may assume it is absent forever.
 */
export type WorkspaceKind = 'folder' | 'virtual' | 'remote'

/** The device of the account or shared project that holds files of a conversation this device is still missing. */
export interface SessionFilesHolder {
  /** Its name as the account lists it; absent for a device the account no longer lists. */
  readonly device?: string
  /** Whether it is connected, so the files are on their way. */
  readonly connected: boolean
}

declare module '@deepseek-ai/cordis' {
  interface Events {
    /**
     * The registry committed a change to its workspaces: one was created, bound to a directory, renamed, reordered,
     * deleted, or received from another device. Read the registry for the new state.
     * @mode emit
     */
    'workspace/changed'(): void
    /**
     * Sessions stayed in the Trash for the configured number of days: the Consumer that erases sessions erases them
     * now, everywhere. A session it cannot erase yet stays in the Trash and is announced again at the next sweep.
     * @mode emit
     * @param sessionIds - the expired sessions.
     */
    'workspace/trash-expired'(sessionIds: readonly SessionId[]): void
    /**
     * A workspace's file status on this device changed; read it with `WorkspaceRegistry.fileStatus`.
     * @mode emit
     * @param workspace - the workspace whose status changed.
     */
    'workspace/files'(workspace: WorkspaceId): void
    /**
     * The registry learned the owner of a session a workspace already lists, which changes who may see that session
     * in the workspace; read the workspace from the registry again.
     * @mode emit
     * @param workspace - the workspace that lists the session.
     */
    'workspace/session-owner'(workspace: WorkspaceId): void
    /**
     * The user asked for a workspace's files now, for example by accepting to install Git: the Consumer that syncs
     * them installs what they need and tries again at once.
     * @mode emit
     * @param workspace - the workspace whose files were requested.
     */
    'workspace/files-requested'(workspace: WorkspaceId): void
    /**
     * A reader on this device, such as the file explorer of a client following the session, needs the files of the
     * session's workspace here. A Consumer that syncs workspace files brings them as it would for a turn the session
     * runs on this device, and settles once this device holds the workspace or once `signal` aborts; reads of files
     * that have not arrived wait for them as a turn's reads do.
     * @mode parallel
     * @param sessionId - the session whose workspace files are wanted.
     * @param signal - the reader's cancellation; an abort ends the wait, not the transfer.
     */
    'workspace/session-files-wanted'(sessionId: SessionId, signal: AbortSignal): Promise<void>
    /**
     * A caller on this device is about to use a conversation's files as they are now, such as to publish its app. The
     * Consumer that syncs the files waits until the files the conversation's last turn on another device left are here.
     * @mode serial
     * @param sessionId - the conversation.
     * @param signal - the caller's cancellation, which ends the wait.
     * @returns undefined once they are here, or the device that holds files still missing when the wait ended.
     */
    'workspace/session-files-missing'(sessionId: SessionId, signal: AbortSignal): Promise<SessionFilesHolder | undefined>
    /**
     * A reader on this device needs the files of a workspace no session names for it, such as a file a conversation
     * of another workspace made there. A Consumer that syncs workspace files brings them as
     * `workspace/session-files-wanted` does for a session's workspace.
     * @mode parallel
     * @param workspace - the workspace whose files are wanted.
     * @param signal - the reader's cancellation; an abort ends the wait, not the transfer.
     */
    'workspace/files-wanted'(workspace: WorkspaceId, signal: AbortSignal): Promise<void>
    /**
     * The user paused or resumed file sync for an account on this device; read it with
     * `WorkspaceRegistry.filesPaused`.
     * @mode emit
     * @param owner - the account.
     */
    'workspace/files-paused'(owner: string): void
    /**
     * The shared project a workspace is linked to, as its account's `workspace/shared-projects` document records it;
     * a session created there and not kept private is shared with the project's members.
     * @mode bail
     * @param workspace - the workspace.
     * @returns the project's id, or undefined when this device knows no link for the workspace.
     */
    'workspace/shared-project'(workspace: WorkspaceId): string | undefined
    /**
     * This device learned a different link for a workspace, or different roles of its project's members, which changes
     * whether the workspace is shared and which of its sessions each member may see; read the workspace again.
     * @mode emit
     * @param workspace - the workspace whose sharing changed.
     * @param accounts - the accounts that may now see different sessions of it: members given, changed or taken out of a
     * role, or every member of either project when the link itself changed.
     */
    'workspace/sharing'(workspace: WorkspaceId, accounts: readonly string[]): void
  }
}

/**
 * Where a workspace's files stand on this device while they are not simply here and up to date.
 *
 * - `syncing` — files are arriving: the first download, a clone, a copy from another device, or later changes.
 * - `installing` — this device is installing Git before it can get the repository.
 * - `preparing` — the repository arrived and its dependencies are being installed.
 * - `paused` — a large first download waits until this computer is plugged in.
 * - `stopped` — the user paused file sync on this computer.
 * - `conflict` — two devices changed the same files; {@link WorkspaceFileStatus.count} files have two versions.
 * - `waiting` — no device or server that holds the files is reachable yet.
 * - `git-needed` — the repository needs Git, which this device installs only once the user accepts.
 * - `failed` — the files cannot arrive; {@link WorkspaceFileStatus.reason} says why.
 */
export type WorkspaceFileState =
  | 'syncing' | 'installing' | 'preparing' | 'paused' | 'stopped' | 'waiting' | 'git-needed' | 'conflict' | 'failed'

/**
 * Why a workspace's files cannot arrive.
 *
 * - `access` — the remote refused this device's credentials.
 * - `network` — the remote could not be reached.
 * - `disk` — the files would not leave the required share of the disk free.
 * - `folder` — the workspace's directory is missing or unreadable.
 * - `git-install` — installing Git failed or was declined at the system prompt.
 * - `unstorable` — {@link WorkspaceFileStatus.count} files have names or sizes this computer's filesystem rejects.
 * - `unknown` — any other failure; the Host log has the detail.
 */
export type WorkspaceFileFailure = 'access' | 'network' | 'disk' | 'folder' | 'git-install' | 'unstorable' | 'unknown'

/** One workspace's file status on this device, which the file sync Consumers report. */
export interface WorkspaceFileStatus {
  readonly state: WorkspaceFileState
  /** Share of the folder's bytes already here, from 0 to 1, while `syncing` with a known size. */
  readonly progress?: number
  /** Why the files cannot arrive; present only in `failed`. */
  readonly reason?: WorkspaceFileFailure
  /** How many files have two versions in `conflict`, or cannot be stored in `failed` with `unstorable`. */
  readonly count?: number
}

/** One file that two devices changed differently: this device's version and the one another device kept. */
export interface WorkspaceConflict {
  /** `/`-separated path relative to the workspace directory. */
  readonly path: string
  /**
   * `/`-separated path of the other device's version, relative to the workspace directory; it names this conflict,
   * since one file can have one conflicting version per other device.
   */
  readonly copy: string
  /** This device's text, or `null` when the file is not text or too large to compare. */
  readonly thisText: string | null
  /** The other device's text, or `null` when it is not text or too large to compare. */
  readonly otherText: string | null
}

/** Which version of a conflicting file stays. */
export type WorkspaceConflictChoice = 'this' | 'other'

/** A file sync Consumer's view of the conflicts in the workspaces it syncs. */
export interface WorkspaceConflictSource {
  /**
   * List a workspace's conflicts.
   * @param workspace - the workspace.
   * @returns its conflicts, or undefined for a workspace this source does not sync.
   */
  list(workspace: WorkspaceId): Promise<readonly WorkspaceConflict[] | undefined>
  /**
   * Keep one version of a conflicting file and remove the other.
   * @param workspace - the workspace.
   * @param copy - the conflict's other version, as {@link WorkspaceConflict.copy} names it.
   * @param keep - which version stays.
   * @returns whether this source syncs the workspace and resolved the conflict.
   */
  resolve(workspace: WorkspaceId, copy: string, keep: WorkspaceConflictChoice): Promise<boolean>
}

declare module '@aeven/typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** No registration carries that Workspace identity. */
    'workspace/not-found': { readonly workspaceId: WorkspaceId }
    /** The built-in workspace refuses the named mutation because it is pinned. */
    'workspace/default-immutable': {
      readonly workspaceId: WorkspaceId
      readonly operation: 'delete' | 'move' | 'rename'
    }
  }
}

/**
 * One workspace: a stable id over a filesystem binding, a display title, and an
 * ordered candidate account of sessions. Membership requires an id on that
 * account, plus agreement between the session's location and the workspace's:
 * a `folder` workspace also demands a session header whose canonical cwd equals
 * the workspace path, while a workspace with no directory demands a session
 * that records no cwd either. Consumers only see this interface; the
 * implementation stays private.
 */
export interface Workspace {
  /** Stable record id (generated uuid). */
  readonly id: WorkspaceId

  /**
   * Whether this is the registry's built-in workspace: the one registration the
   * product guarantees a reader has, pinned at the head of the order and
   * refusing delete, rename, and move. Consumers render it as a fixed part of
   * the product rather than as a registration the reader owns, which is why the
   * bit travels outward as a fact instead of being inferred from an id or title.
   */
  readonly isDefault: boolean

  /**
   * Whether this registration is fixed product structure: the default
   * workspace, or a pathless workspace a plugin declared through
   * `WorkspaceRegistry.builtIn`. A built-in workspace refuses delete, rename,
   * and move, and every account can reach it.
   */
  readonly isBuiltIn: boolean

  /**
   * Whether the workspace was registered only so its files travel between the account's devices, such as a project
   * folder a session made outside every workspace. No workspace list shows a hidden workspace; sync and file reads
   * treat it as any other. Registering its directory through `WorkspaceRegistry.create` clears the bit.
   */
  readonly hidden: boolean

  /**
   * When a reader moved the workspace to the Trash, as an ISO-8601 timestamp; undefined while it is listed. A trashed
   * workspace keeps its record, sessions, and directory: lists show it only in the Trash, `WorkspaceRegistry.restoreWorkspace`
   * lists it again, and the registry deletes it once it has been in the Trash for the configured number of days.
   */
  readonly trashedAt: string | undefined

  /**
   * How this workspace binds to a filesystem location. Consumers that need a
   * directory must narrow on `'folder'` (see `isFolderWorkspace`) rather than
   * assume {@link path} is present.
   */
  readonly kind: WorkspaceKind

  /**
   * Canonical directory path: the `fs.realpath` of the path given at create
   * time (trailing slashes, `..`, and symlinks all resolved). Present exactly
   * when {@link kind} is `'folder'`; a `virtual` or `remote` workspace has no
   * local directory and is always `undefined` here. Rewritten only by a
   * relink, which moves the workspace onto a new directory and records the old
   * one in {@link anchorPaths}; a directory that merely disappears stays named
   * here (see {@link status}).
   */
  readonly path: string | undefined

  /**
   * Directories this workspace occupied earlier on this device, most recent
   * first. Device-local: they never enter the account document. A session whose
   * record names one still belongs here, so a relink keeps its sessions.
   */
  readonly anchorPaths: readonly string[]

  /** Display title. Defaults to the final path segment, or a filesystem root's own spelling; duplicates are allowed. */
  readonly title: string

  /**
   * Account id of the signed-in user who created this workspace, absent when
   * nobody was signed in. A record written before workspaces carried an owner
   * answers with the one account all its sessions belong to, and with none when
   * they belong to several. One Host serves several accounts, and a workspace is
   * reachable only by its owner; the built-in workspace is the product's own
   * and is reachable by every account.
   */
  readonly owner: string | undefined

  /** ISO-8601 creation instant, stamped at create and never rewritten. */
  readonly createdAt: string

  /** ISO-8601 instant of the last durable mutation (create counts as one). */
  readonly updatedAt: string

  /**
   * Header-validated sessions in manually owned order: a new session is
   * prepended at attach, explicit reordering goes through
   * `insertSessionBefore`, and activity never reorders. The durable candidate
   * account is filtered synchronously for a folder workspace — missing
   * headers, invalid cwd values, and canonical cwd mismatches are never
   * returned — while a workspace with no directory binding has no such fact to
   * check and returns its account verbatim. A subsequent workspace mutation
   * prunes those filtered candidates durably.
   */
  readonly sessionIds: readonly SessionId[]

  /**
   * Replace the display title durably.
   * @param title - New title; any string, duplicates across workspaces allowed.
   * @returns resolution after durability.
   */
  setTitle(title: string): Promise<void>

  /**
   * Prepend a session to this workspace's candidate account. An already
   * accounted id resolves without writing, aside from the durable
   * filtered-candidate prune every accepted mutation performs. Otherwise the
   * candidate must agree with the workspace's own location: for a folder
   * workspace its live or persisted header cwd must resolve to an existing
   * directory equal to {@link path}, and for a workspace with no directory it
   * must record no cwd at all — a machine-local path inside a record expected
   * to travel between machines is refused rather than tolerated. Unknown ids,
   * missing or invalid cwd values, and mismatches reject without writing.
   * @param sessionId - The session to record.
   * @returns resolution after durability.
   */
  attachSession(sessionId: SessionId): Promise<void>

  /**
   * Move an accounted session within the manual order, DOM-insertBefore-like:
   * with an anchor the session lands before it, without one it appends to the
   * end. Only the moved id changes position. A session or anchor absent from
   * the account rejects without writing; a move to the current position
   * resolves without writing, aside from the durable filtered-candidate
   * prune every accepted mutation performs; decided on the domain write
   * chain.
   * @param sessionId - The accounted session to move.
   * @param beforeSessionId - Accounted anchor to insert before; omitted appends.
   * @returns resolution after durability.
   */
  insertSessionBefore(sessionId: SessionId, beforeSessionId?: SessionId): Promise<void>

  /**
   * Remove a session from this workspace's account. Idempotent: an id not on
   * the account resolves without writing, aside from the durable
   * filtered-candidate prune every accepted mutation performs; decided on
   * the domain write chain like attach. Never touches the session's own stored log.
   * @param sessionId - The session to remove.
   * @returns resolution after durability.
   */
  detachSession(sessionId: SessionId): Promise<void>

  /**
   * Live directory check, uncached: whether {@link path} currently exists and
   * is a directory. A missing directory never mutates the record — the
   * directory may only be temporarily moved. A workspace with no directory
   * binding is always `'ok'`: it makes no filesystem claim to check.
   * @returns `'ok'` when the directory exists, `'missing-dir'` otherwise.
   */
  status(): Promise<'ok' | 'missing-dir'>
}

/**
 * A {@link Workspace} known to be folder-backed, so {@link Workspace.path} is
 * a present string. Produced only by the `isFolderWorkspace` guard — the
 * narrowing is what lets a consumer that genuinely needs a directory treat the
 * path as authoritative instead of re-checking it.
 */
export type FolderWorkspace = Workspace & { readonly kind: 'folder'; readonly path: string }

/** One session to file into the workspace another device of the account filed it in. */
export interface SessionFilingRequest {
  /** The session, already stored on this device. */
  readonly sessionId: SessionId
  /** The shared workspace name, as `sessionHome` gives it. */
  readonly home: string
  /** Received metadata when the body has not been downloaded yet. */
  readonly header?: SessionHeader
}

/**
 * Where one Session sits in this device's registry: which workspace owns it
 * here, whether that workspace has arrived yet, or that no workspace names it.
 *
 * A Session's own header records the directory of the device that created it,
 * so a consumer that needs a directory here asks this question first: `filed`
 * hands it the local workspace (which may still carry no directory), while
 * `pending` and `unfiled` say the workspace identity is known but nothing local
 * can act in a directory yet.
 */
export type SessionPlacement =
  /** A workspace on this device accounts the Session. */
  | { readonly state: 'filed'; readonly workspace: Workspace }
  /** The Session names a shared workspace that has not reached this device. */
  | { readonly state: 'pending'; readonly home: string }
  /** No workspace accounts the Session here. */
  | { readonly state: 'unfiled' }
