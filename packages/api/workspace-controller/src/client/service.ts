/** React-free Client Workspace service and command facade. */

import { Service, type Context } from '@deepseek-ai/cordis'
import type { SessionId } from '@aeven/session/types'
import type { RemoteFailure } from '@aeven/typert-protocol'
import type { WorkspaceId } from '@aeven/workspace/types'
import type { WorkspaceConflictView, WorkspaceView } from '../types.ts'
import type { ClientWorkspaceModel, WorkspaceSnapshot } from './model.ts'

/** Structured create failure for callers that distinguish Host business errors. */
export class WorkspaceCreateError extends Error {
  override readonly name = 'WorkspaceCreateError'

  /** @param rpcError - Host business or folded carrier failure. */
  constructor(readonly rpcError: RemoteFailure) {
    super(`workspace create failed: ${rpcError.code}: ${rpcError.message}`)
  }
}

/** Bare observable source for the Workspace Controller snapshot. */
export interface WorkspaceSource {
  /** Read the identity-stable current snapshot. */
  getSnapshot(): WorkspaceSnapshot
  /**
   * Subscribe to snapshot changes.
   * @param listener - invalidation callback.
   * @returns unsubscribe function.
   */
  subscribe(listener: () => void): () => void
}

/** Workspace Controller's Client service face. */
export interface IWorkspaces {
  /** Host-authoritative Workspace rows, order, archive set, and follow lifecycle. */
  readonly list: WorkspaceSource
  /**
   * Register an existing path as a Workspace, or create a Workspace with no directory under a title.
   * @param input - Host create payload: a directory path or a title.
   * @returns the created or idempotently resolved Workspace.
   */
  create(input: { path: string } | { title: string }): Promise<WorkspaceView>
  /**
   * Rename a Workspace.
   * @param workspaceId - target Workspace.
   * @param title - new display title.
   * @returns the renamed Workspace.
   */
  rename(workspaceId: WorkspaceId, title: string): Promise<WorkspaceView>
  /**
   * Give a Workspace without a directory on this device a directory here.
   * @param workspaceId - target Workspace.
   * @param path - directory on this device.
   * @returns the bound Workspace.
   */
  bind(workspaceId: WorkspaceId, path: string): Promise<WorkspaceView>
  /**
   * Ask the Host for a Workspace's files now, such as after the user accepts to install Git.
   * @param workspaceId - target Workspace.
   */
  getFiles(workspaceId: WorkspaceId): Promise<void>
  /**
   * List a Workspace's files that two devices changed differently.
   * @param workspaceId - target Workspace.
   * @returns the conflicts with both versions' text where available.
   */
  conflicts(workspaceId: WorkspaceId): Promise<readonly WorkspaceConflictView[]>
  /**
   * Keep one version of a conflicting file.
   * @param workspaceId - target Workspace.
   * @param copy - the conflict's other version, as {@link WorkspaceConflictView.copy} names it.
   * @param keep - which version stays.
   */
  resolveConflict(workspaceId: WorkspaceId, copy: string, keep: 'this' | 'other'): Promise<void>
  /**
   * Delete a Workspace registration without deleting Sessions or files.
   * @param workspaceId - target Workspace.
   */
  delete(workspaceId: WorkspaceId): Promise<void>
  /**
   * Move a Workspace to the Trash; the Host deletes it as {@link delete} does once its days in the Trash run out.
   * @param workspaceId - target Workspace.
   */
  trash(workspaceId: WorkspaceId): Promise<void>
  /**
   * Take a Workspace out of the Trash.
   * @param workspaceId - target Workspace.
   */
  restore(workspaceId: WorkspaceId): Promise<void>
  /**
   * Move a Workspace within the Host registry order.
   * @param workspaceId - Workspace to move.
   * @param beforeWorkspaceId - anchor Workspace; omitted appends.
   */
  insertBefore(workspaceId: WorkspaceId, beforeWorkspaceId?: WorkspaceId): Promise<void>
  /**
   * Archive a Session from Workspace grouping surfaces.
   * @param sessionId - Session to archive.
   */
  archiveSession(sessionId: SessionId): Promise<void>
  /**
   * Restore an archived Session to Workspace grouping surfaces.
   * @param sessionId - Session to unarchive.
   */
  unarchiveSession(sessionId: SessionId): Promise<void>
  /**
   * Move a Session within one Workspace account.
   * @param workspaceId - owning Workspace.
   * @param sessionId - Session to move.
   * @param beforeSessionId - anchor Session; omitted appends.
   * @returns the changed Workspace.
   */
  insertSessionBefore(
    workspaceId: WorkspaceId,
    sessionId: SessionId,
    beforeSessionId?: SessionId,
  ): Promise<WorkspaceView>
}

/** Owns the bare Workspace snapshot and Workspace-only commands. */
export class WorkspaceController extends Service implements IWorkspaces {
  readonly list: WorkspaceSource

  /**
   * @param ctx - Client root Context.
   * @param model - Remote-backed Workspace state model.
   */
  constructor(ctx: Context, private readonly model: ClientWorkspaceModel) {
    super(ctx, 'workspaces')
    this.list = model
  }

  async create(input: { path: string } | { title: string }): Promise<WorkspaceView> {
    const result = await this.model.create(input)
    if (!result.ok) throw new WorkspaceCreateError(result.error)
    return result.value.workspace
  }

  async rename(workspaceId: WorkspaceId, title: string): Promise<WorkspaceView> {
    const result = await this.model.rename(workspaceId, title)
    if (!result.ok) throw commandError('rename', result.error)
    return result.value.workspace
  }

  async bind(workspaceId: WorkspaceId, path: string): Promise<WorkspaceView> {
    const result = await this.model.bind(workspaceId, path)
    if (!result.ok) throw commandError('bind', result.error)
    return result.value.workspace
  }

  async getFiles(workspaceId: WorkspaceId): Promise<void> {
    const result = await this.model.getFiles(workspaceId)
    if (!result.ok) throw commandError('getFiles', result.error)
  }

  async conflicts(workspaceId: WorkspaceId): Promise<readonly WorkspaceConflictView[]> {
    const result = await this.model.conflicts(workspaceId)
    if (!result.ok) throw commandError('conflicts', result.error)
    return result.value.conflicts
  }

  async resolveConflict(workspaceId: WorkspaceId, copy: string, keep: 'this' | 'other'): Promise<void> {
    const result = await this.model.resolveConflict(workspaceId, copy, keep)
    if (!result.ok) throw commandError('resolveConflict', result.error)
  }

  async delete(workspaceId: WorkspaceId): Promise<void> {
    const result = await this.model.delete(workspaceId)
    if (!result.ok) throw commandError('delete', result.error)
  }

  async trash(workspaceId: WorkspaceId): Promise<void> {
    const result = await this.model.trash(workspaceId)
    if (!result.ok) throw commandError('trash', result.error)
  }

  async restore(workspaceId: WorkspaceId): Promise<void> {
    const result = await this.model.restore(workspaceId)
    if (!result.ok) throw commandError('restore', result.error)
  }

  async insertBefore(workspaceId: WorkspaceId, beforeWorkspaceId?: WorkspaceId): Promise<void> {
    const result = await this.model.insertBefore(workspaceId, beforeWorkspaceId)
    if (!result.ok) throw commandError('reorder', result.error)
  }

  async archiveSession(sessionId: SessionId): Promise<void> {
    const result = await this.model.archiveSession(sessionId)
    if (!result.ok) throw commandError('session archive', result.error)
  }

  async unarchiveSession(sessionId: SessionId): Promise<void> {
    const result = await this.model.unarchiveSession(sessionId)
    if (!result.ok) throw commandError('session unarchive', result.error)
  }

  async insertSessionBefore(
    workspaceId: WorkspaceId,
    sessionId: SessionId,
    beforeSessionId?: SessionId,
  ): Promise<WorkspaceView> {
    const result = await this.model.insertSessionBefore(workspaceId, sessionId, beforeSessionId)
    if (!result.ok) throw commandError('move', result.error)
    return result.value.workspace
  }
}

function commandError(operation: string, failure: RemoteFailure): Error {
  return new Error(`workspace ${operation} failed: ${failure.code}: ${failure.message}`)
}
