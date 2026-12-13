/** Reconnect-safe Workspace baseline and increment producer. */

import type { Context } from '@deepseek-ai/cordis'
import { Deque } from '@aeven/deque'
import type { DomainChanged } from '@aeven/storage-domain'
import type { User } from '@aeven/identity-user'
import type { SessionId } from '@aeven/session'
import type { Workspace, WorkspaceFileStatus, WorkspaceRecord } from '@aeven/workspace'
import {
  workspaceDomainState,
  workspaceRecord,
  WorkspaceId,
} from '@aeven/workspace'
import type {
  WorkspaceBaseline,
  WorkspaceFilesView,
  WorkspaceFollowFrame,
  WorkspaceTrashedSession,
  WorkspaceView,
} from './types.ts'

/**
 * Project a registry file status into its Remote value, carrying absence as `null`.
 * @param status - the status the registry holds, if any.
 * @returns the Remote value.
 */
export function filesView(status: WorkspaceFileStatus | undefined): WorkspaceFilesView | null {
  if (status === undefined) return null
  return { state: status.state, progress: status.progress ?? null, reason: status.reason ?? null, count: status.count ?? null }
}

/**
 * Project one authoritative Workspace entity into its Remote value.
 *
 * The domain expresses "no directory" as an absent (`undefined`) path, but a
 * Remote boundary carries JSON only, so absence crosses the wire as `null`.
 * This mapping is the single place that conversion happens.
 * @param workspace - authoritative registry entity.
 * @param files - the registry's file status for the entity.
 * @param shared - whether the workspace is linked to a shared project.
 * @returns detached Workspace projection for Remote consumers.
 */
export function workspaceView(workspace: Workspace, files: WorkspaceFileStatus | undefined, shared: boolean): WorkspaceView {
  return {
    workspaceId: workspace.id,
    isDefault: workspace.isDefault,
    isBuiltIn: workspace.isBuiltIn,
    kind: workspace.kind,
    path: workspace.path ?? null,
    title: workspace.title,
    sessionIds: [...workspace.sessionIds],
    files: filesView(files),
    shared,
    createdAt: workspace.createdAt,
    updatedAt: workspace.updatedAt,
    trashedAt: workspace.trashedAt ?? null,
  }
}

/**
 * Project one durable record that arrived as a domain change.
 *
 * The built-in bits are not in the record — they live in the domain global — so
 * they are decided by the registry's current answer for the changed id rather
 * than by reading the changed value.
 * @param workspaceId - id the change names.
 * @param value - the changed record value.
 * @param defaultWorkspaceId - the registry's default id, when it has one.
 * @param isBuiltIn - whether the registry publishes the id as built-in.
 * @param files - the registry's file status for the id.
 * @param shared - whether the workspace is linked to a shared project.
 * @returns detached Workspace projection for Remote consumers.
 */
function changedWorkspaceView(
  workspaceId: string,
  value: unknown,
  defaultWorkspaceId: string | undefined,
  isBuiltIn: boolean,
  files: WorkspaceFileStatus | undefined,
  shared: boolean,
): WorkspaceView {
  const record: WorkspaceRecord = workspaceRecord.parse(value)
  return {
    workspaceId: WorkspaceId(workspaceId),
    isDefault: defaultWorkspaceId === workspaceId,
    isBuiltIn,
    kind: record.kind,
    path: record.path ?? null,
    title: record.title,
    sessionIds: [...record.sessionIds],
    files: filesView(files),
    shared,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    trashedAt: record.trashedAt ?? null,
  }
}

/**
 * The Sessions in the Trash one caller may see, oldest first.
 * @param ctx - Host context carrying the workspace registry and identity seam.
 * @param trashed - each trashed Session's move time.
 * @param caller - the caller the projection is for.
 * @returns the caller's trashed Sessions.
 */
function trashedSessionsView(ctx: Context, trashed: Readonly<Record<string, number>>, caller: User | undefined): WorkspaceTrashedSession[] {
  return Object.entries(trashed)
    .map(([id, trashedAt]) => ({ sessionId: id as SessionId, trashedAt }))
    .filter(entry => workspaceSessionVisible(ctx, entry.sessionId, caller))
    .sort((a, b) => a.trashedAt - b.trashedAt)
}

/**
 * @param a - one Trash.
 * @param b - another Trash.
 * @returns whether both hold the same Sessions with the same move times.
 */
function sameTrash(a: Readonly<Record<string, number>>, b: Readonly<Record<string, number>>): boolean {
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every(key => a[key] === b[key])
}

/**
 * Whether a caller may see a workspace: built-in ones belong to the product
 * and every account sees them, every other one only its owner.
 * @param ctx - Host context carrying the identity seam.
 * @param isBuiltIn - whether the workspace is built-in.
 * @param owner - account id the workspace records.
 * @param caller - the caller captured at admission; defaults to the acting user.
 * @returns true when the caller may see and change the workspace.
 */
export function workspaceVisible(
  ctx: Context,
  isBuiltIn: boolean,
  owner: string | undefined,
  caller: User | undefined = ctx.get('identityUsers')?.actingUser(),
): boolean {
  return isBuiltIn || (ctx.get('identityUsers')?.mayAccess(owner, caller) ?? true)
}

/**
 * Whether a caller may see a session listed in a workspace.
 * @param ctx - Host context carrying the workspace registry and identity seam.
 * @param sessionId - the listed session.
 * @param caller - the caller captured at admission; defaults to the acting user.
 * @returns true when the caller owns the session or shares it through a project, or nothing is authenticated.
 */
export function workspaceSessionVisible(
  ctx: Context,
  sessionId: SessionId,
  caller: User | undefined = ctx.get('identityUsers')?.actingUser(),
): boolean {
  const registry = ctx.workspaceRegistry
  return ctx.get('identityUsers')?.mayReach(
    { owner: registry.sessionOwner(sessionId), project: registry.sessionProject(sessionId) },
    caller,
  ) ?? true
}

/**
 * The other workspaces on this Host linked to the same shared project as one workspace, such as the workspaces of the
 * project's other members.
 * @param ctx - Host context carrying the workspace registry.
 * @param workspaceId - the workspace.
 * @returns the project and its other workspaces, or undefined when the workspace is not linked to a project.
 */
export function linkedWorkspaces(ctx: Context, workspaceId: WorkspaceId): { project: string; workspaces: Workspace[] } | undefined {
  const project = ctx.bail('workspace/shared-project', workspaceId)
  if (project === undefined) return undefined
  const workspaces = ctx.workspaceRegistry.list()
    .filter(workspace => workspace.id !== workspaceId && ctx.bail('workspace/shared-project', workspace.id) === project)
  return { project, workspaces }
}

/**
 * The chats shared on their own, outside any shared workspace: those of each project a hidden workspace is linked to,
 * which holds a shared chat's folder and which no workspace list shows.
 * @param ctx - Host context carrying the workspace registry.
 * @returns the chats' ids.
 */
export function sharedChatSessionIds(ctx: Context): SessionId[] {
  const registry = ctx.workspaceRegistry
  const projects = new Set(registry.list().flatMap((workspace) => {
    const project = workspace.hidden ? ctx.bail('workspace/shared-project', workspace.id) : undefined
    return project === undefined ? [] : [project]
  }))
  return [...projects].flatMap(project => registry.projectSessionIds(project))
}

/**
 * A workspace projection reduced to the sessions one caller may see. A shared project's chats belong to the project,
 * whichever workspace files them: a workspace linked to the project lists them all, so every member sees them in their
 * own workspace, and a workspace no longer linked to it, such as a removed member's, lists none of them while another
 * workspace here is linked to it. The default workspace also lists the chats shared on their own, whose own workspaces
 * are hidden, so each member finds such a chat under Chats.
 * @param ctx - Host context carrying the workspace registry and identity seam.
 * @param view - the full projection.
 * @param caller - the caller the projection is for.
 * @returns the projection listing only the sessions the caller may see.
 */
export function callerWorkspaceView(ctx: Context, view: WorkspaceView, caller: User | undefined): WorkspaceView {
  // Resolved once per view: a workspace can list hundreds of sessions, and each service lookup crosses Cordis proxies.
  const users = ctx.get('identityUsers')
  if (users === undefined) return view
  const registry = ctx.workspaceRegistry
  const project = ctx.bail('workspace/shared-project', view.workspaceId)
  const linkedElsewhere = new Map<string, boolean>()
  const keeps = (id: SessionId): boolean => {
    const own = registry.sessionProject(id)
    if (own === undefined || own === project) return true
    let linked = linkedElsewhere.get(own)
    if (linked === undefined) {
      linked = registry.list().some(workspace => ctx.bail('workspace/shared-project', workspace.id) === own)
      linkedElsewhere.set(own, linked)
    }
    return !linked
  }
  const filed = view.sessionIds.filter(keeps)
  const linked = project === undefined ? [] : registry.projectSessionIds(project)
  const chats = view.workspaceId === registry.defaultWorkspaceId ? sharedChatSessionIds(ctx) : []
  const sessionIds = [...new Set([...filed, ...linked, ...chats])]
  return {
    ...view,
    sessionIds: sessionIds.filter(id => users.mayReach({ owner: registry.sessionOwner(id), project: registry.sessionProject(id) }, caller)),
  }
}

/** Owns Workspace domain observation and all active follow generations. */
export class WorkspaceFeed {
  private readonly followers = new Set<WorkspaceFollower>()
  private knownIds: Set<string>
  /** Known workspaces no list shows; followers receive nothing about them until a reader registers their directory. */
  private readonly hiddenIds: Set<string>
  private order: readonly string[]
  private archived: readonly string[]
  private trashed: Readonly<Record<string, number>>

  /** @param ctx - Host context containing the authoritative Workspace registry. */
  constructor(private readonly ctx: Context) {
    const baseline = ctx.workspaceRegistry.list()
    this.knownIds = new Set(baseline.map(workspace => String(workspace.id)))
    this.hiddenIds = new Set(baseline.filter(workspace => workspace.hidden).map(workspace => String(workspace.id)))
    this.order = baseline.map(workspace => String(workspace.id))
    this.archived = ctx.workspaceRegistry.archivedSessionIds.map(String)
    this.trashed = ctx.workspaceRegistry.trashedSessions
    ctx.on('domain/changed', (change: DomainChanged) => { this.changed(change) })
    ctx.on('workspace/files', (id) => { this.filesChanged(id) })
    // A session filed before its owner was known was left out of each caller's projection.
    ctx.on('workspace/session-owner', (id) => { this.filesChanged(id) })
    // A link or the roles of a shared project's members arrive after the workspaces were listed, as on every Host start.
    ctx.on('workspace/sharing', (id) => { this.sharingChanged(id) })
    ctx.effect(() => () => {
      for (const follower of this.followers) follower.close()
      this.followers.clear()
    }, 'workspace-controller.feed')
  }

  /**
   * Read the complete current projection for one caller synchronously.
   * @param caller - the user the projection is for; defaults to the acting user.
   * @returns the caller's active Workspaces and archived Session identities.
   */
  baseline(caller: User | undefined = this.ctx.get('identityUsers')?.actingUser()): WorkspaceBaseline {
    return {
      items: this.ctx.workspaceRegistry.list()
        .filter(workspace => !workspace.hidden && workspaceVisible(this.ctx, workspace.isBuiltIn, workspace.owner, caller))
        .map(workspace => callerWorkspaceView(this.ctx, this.view(workspace), caller)),
      archivedSessionIds: this.ctx.workspaceRegistry.archivedSessionIds
        .filter(id => workspaceSessionVisible(this.ctx, id, caller)),
      trashedSessions: trashedSessionsView(this.ctx, this.ctx.workspaceRegistry.trashedSessions, caller),
    }
  }

  /**
   * Open one generation beginning with a complete baseline.
   * @param signal - generation cancellation.
   * @returns baseline followed by ordered Workspace increments.
   */
  async *follow(signal: AbortSignal): AsyncIterable<WorkspaceFollowFrame> {
    signal.throwIfAborted()
    // Each follower sees only the workspaces and sessions its caller owns.
    const follower = new WorkspaceFollower(this.ctx.get('identityUsers')?.actingUser())
    this.followers.add(follower)
    try {
      yield { type: 'baseline', value: this.baseline(follower.caller) }
      yield* follower.read(signal)
    } finally {
      this.followers.delete(follower)
      follower.close()
    }
  }

  private changed(change: DomainChanged): void {
    if (change.domain !== 'workspace') return
    if (change.table === '') {
      if (change.operation !== 'put') return
      const state = workspaceDomainState.parse(change.value)
      const nextOrder = state.workspaceIds.map(String)
      const orderChanged = !sameStrings(this.order, nextOrder)
      for (const id of state.workspaceIds) {
        if (this.knownIds.has(id)) continue
        const workspace = this.ctx.workspaceRegistry.get(id)
        if (workspace === undefined) {
          throw new Error(`committed Workspace registry references missing Workspace "${id}"`)
        }
        this.knownIds.add(id)
        if (workspace.hidden) this.hiddenIds.add(id)
        else this.publishUpsert(this.view(workspace), workspace.owner)
      }
      this.order = nextOrder
      if (orderChanged) this.publishOrder(state.workspaceIds)
      const nextArchived = state.archivedSessionIds.map(String)
      if (!sameStrings(this.archived, nextArchived)) {
        this.archived = nextArchived
        for (const follower of this.followers) {
          follower.push({
            type: 'archived',
            archivedSessionIds: state.archivedSessionIds
              .filter(id => workspaceSessionVisible(this.ctx, id, follower.caller)),
          })
        }
      }
      if (!sameTrash(this.trashed, state.trashedSessions)) {
        this.trashed = state.trashedSessions
        for (const follower of this.followers) {
          follower.push({ type: 'trashed', trashedSessions: trashedSessionsView(this.ctx, state.trashedSessions, follower.caller) })
        }
      }
      return
    }
    if (change.table !== 'workspaces') return
    if (change.operation === 'deleted') {
      if (!this.knownIds.delete(change.key)) return
      if (this.hiddenIds.delete(change.key)) {
        // A shared chat's workspace that went leaves the chat out of the default workspace's list.
        const defaultId = this.ctx.workspaceRegistry.defaultWorkspaceId
        if (defaultId !== undefined) this.filesChanged(defaultId)
        return
      }
      this.publish({ type: 'remove', workspaceId: WorkspaceId(change.key) })
      return
    }
    if (!this.knownIds.has(change.key)) return
    const revealed = this.hiddenIds.has(change.key) && workspaceRecord.parse(change.value).hidden !== true
    if (this.hiddenIds.has(change.key) && !revealed) {
      this.sharedChatsChanged(WorkspaceId(change.key))
      return
    }
    this.hiddenIds.delete(change.key)
    // The registry's owner, not the stored field: a record written before
    // workspaces carried an owner takes the owner of its Sessions there.
    this.publishUpsert(
      changedWorkspaceView(
        change.key,
        change.value,
        this.ctx.workspaceRegistry.defaultWorkspaceId,
        this.ctx.workspaceRegistry.get(WorkspaceId(change.key))?.isBuiltIn ?? false,
        this.ctx.workspaceRegistry.fileStatus(WorkspaceId(change.key)),
        this.ctx.bail('workspace/shared-project', WorkspaceId(change.key)) !== undefined,
      ),
      this.ctx.workspaceRegistry.get(WorkspaceId(change.key))?.owner,
    )
    // A workspace followers first hear of here also needs its place among the others.
    if (revealed) this.publishOrder(this.ctx.workspaceRegistry.list().map(workspace => workspace.id))
  }

  private publishOrder(workspaceIds: readonly WorkspaceId[]): void {
    for (const follower of this.followers) {
      follower.push({
        type: 'order',
        workspaceIds: workspaceIds.filter((id) => {
          const workspace = this.ctx.workspaceRegistry.get(id)
          return workspace !== undefined && !this.hiddenIds.has(id)
            && workspaceVisible(this.ctx, workspace.isBuiltIn, workspace.owner, follower.caller)
        }),
      })
    }
  }

  private view(workspace: Workspace): WorkspaceView {
    return workspaceView(
      workspace,
      this.ctx.workspaceRegistry.fileStatus(workspace.id),
      this.ctx.bail('workspace/shared-project', workspace.id) !== undefined,
    )
  }

  /** Publish a known workspace again after its file status, a listed session's owner, or its sharing changed. */
  /**
   * Publish a workspace whose link or project roles changed, and every workspace that files one of its project's
   * chats, such as a folder a removed member started one in, which lists them or not by where the project is linked.
   */
  private sharingChanged(id: WorkspaceId): void {
    this.filesChanged(id)
    this.sharedChatsChanged(id)
    for (const follower of this.followers) {
      follower.push({
        type: 'archived',
        archivedSessionIds: this.ctx.workspaceRegistry.archivedSessionIds
          .filter(sessionId => workspaceSessionVisible(this.ctx, sessionId, follower.caller)),
      })
      follower.push({
        type: 'trashed',
        trashedSessions: trashedSessionsView(this.ctx, this.trashed, follower.caller),
      })
    }
    const project = this.ctx.bail('workspace/shared-project', id)
    if (project === undefined) return
    const registry = this.ctx.workspaceRegistry
    const holders = new Set(registry.projectSessionIds(project).map(sessionId => registry.sessionWorkspace(sessionId)?.id))
    holders.delete(id)
    for (const holder of holders) if (holder !== undefined) this.filesChanged(holder)
  }

  /** Publish the default workspace again when a hidden workspace linked to (or unlinked from) a shared project changed. */
  private sharedChatsChanged(id: WorkspaceId): void {
    const defaultId = this.ctx.workspaceRegistry.defaultWorkspaceId
    if (defaultId === undefined || !this.hiddenIds.has(id)) return
    this.filesChanged(defaultId)
  }

  private filesChanged(id: WorkspaceId): void {
    const workspace = this.ctx.workspaceRegistry.get(id)
    if (workspace === undefined || !this.knownIds.has(id) || this.hiddenIds.has(id)) return
    this.publishUpsert(this.view(workspace), workspace.owner)
  }

  /**
   * Publish a workspace to the followers who see it, and publish again the workspaces linked to the same shared
   * project, whose projections list the shared sessions this one holds.
   */
  private publishUpsert(view: WorkspaceView, owner: string | undefined): void {
    this.pushUpsert(view, owner)
    for (const workspace of linkedWorkspaces(this.ctx, view.workspaceId)?.workspaces ?? []) {
      if (this.knownIds.has(workspace.id) && !this.hiddenIds.has(workspace.id)) this.pushUpsert(this.view(workspace), workspace.owner)
    }
  }

  private pushUpsert(view: WorkspaceView, owner: string | undefined): void {
    for (const follower of this.followers) {
      if (!workspaceVisible(this.ctx, view.isBuiltIn, owner, follower.caller)) continue
      follower.push({ type: 'upsert', workspace: callerWorkspaceView(this.ctx, view, follower.caller) })
    }
  }

  private publish(frame: Exclude<WorkspaceFollowFrame, { readonly type: 'baseline' }>): void {
    for (const follower of this.followers) follower.push(frame)
  }
}

function sameStrings(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index])
}

class WorkspaceFollower {
  /** @param caller - the user the stream was opened for. */
  constructor(readonly caller: User | undefined) {}

  private readonly frames = new Deque<WorkspaceFollowFrame>()
  private waiting: (() => void) | undefined
  private closed = false

  push(frame: WorkspaceFollowFrame): void {
    /* v8 ignore next -- closed followers are removed before later publication can reach them. */
    if (this.closed) return
    this.frames.pushBack(frame)
    this.waiting?.()
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.waiting?.()
  }

  async *read(signal: AbortSignal): AsyncIterable<WorkspaceFollowFrame> {
    while (!this.closed && !signal.aborted) {
      const frame = this.frames.popFront()
      if (frame !== undefined) {
        yield frame
        continue
      }
      await this.wait(signal)
    }
  }

  private wait(signal: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      const finish = (): void => {
        signal.removeEventListener('abort', finish)
        /* v8 ignore next -- one read owns the sole installed wait callback. */
        if (this.waiting === finish) this.waiting = undefined
        resolve()
      }
      this.waiting = finish
      signal.addEventListener('abort', finish, { once: true })
      /* v8 ignore next -- native signals and the private queue cannot change during this synchronous setup. */
      if (signal.aborted || this.closed || this.frames.size > 0) finish()
    })
  }
}
