/**
 * The outward sessions-service face — what `ctx.sessions` exposes to feature
 * packages. Transport entry points and implementation internals stay on
 * the concrete class. Widening this interface is the
 * explicit act of widening what features may do to the sessions domain.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { SubagentAddress } from '@aeven/subagent/client'
import type { SessionId } from '@aeven/session/types'
import type { WorkspaceId } from '@aeven/workspace/types'
import type { RemoteResult } from '@aeven/typert-protocol'
import type { AgentContext } from '../scope.ts'
import type { SessionSearchResultItem } from '../sessions/manager.ts'
import type { SessionBinding, SessionListState } from '../sessions/service.ts'
import type { SessionFace } from './session.ts'
import type { ObservableSnapshot } from '@aeven/client-store'

export type { AgentContext } from '../scope.ts'

/** The sessions-service face injected as `ctx.sessions`. */
export interface ISessions {
  /** The useSessions standard feed (list rows + current selection; read face — writes stay inside the domain). */
  readonly list: ObservableSnapshot<SessionListState>
  /**
   * The `session.search` result bound the wire schema fixes, exposed to
   * presentation as injected data. Not per-connection state: every transport
   * (fixture included) reports the same number.
   */
  readonly searchResultLimit: number
  /**
   * Create or adopt a Session on the Host.
   * @param opts - target workspace, directory, optional preallocated identity, and `private` to keep a Session in a
   * Workspace linked to a shared project to the reader's account.
   * @returns the Session identity after its local binding is addressable.
   */
  create(opts?: {
    workspaceId?: WorkspaceId
    cwd?: string
    sessionId?: SessionId
    private?: boolean
  }): Promise<SessionId>
  /**
   * Select a session as current.
   * @param id - session id (must exist in the list; unknown ids fail loud).
   */
  open(id: SessionId): void
  /**
   * Start reading the first page of a Session that is about to be opened, such as the one the page address names
   * while the list is still loading. Its first {@link open} shows that page; opening another Session first
   * discards it. An id that names no Session the caller can read is ignored.
   * @param id - an ordinary Session's id.
   */
  expectOpen(id: SessionId): void
  /**
   * Open a healthy catalog child through its exact direct-parent address.
   * @param address - catalog-derived parent and child ids.
   */
  openSubagent(address: SubagentAddress): void
  /**
   * Resolve an already discovered direct-parent address without opening it.
   * @param id - possible addressed child id.
   * @returns the retained address, when present.
   */
  subagentAddress(id: SessionId): SubagentAddress | undefined
  /**
   * Mark whether a catalog menu is consuming live membership updates.
   * @param parentSessionId - catalog owner.
   * @param open - current menu state.
   */
  setSubagentCatalogOpen(parentSessionId: SessionId, open: boolean): void
  /**
   * Refresh one direct-child catalog.
   * @param parentSessionId - catalog owner.
   * @returns completion of the current or newly started refresh.
   */
  refreshSubagents(parentSessionId: SessionId): Promise<void>
  /**
   * Stop a running direct child's current turn from its parent's catalog, for either address mode. A continuable
   * child keeps its parked inbox; a one-shot child's run settles `aborted`, which ends the parent's delegation call.
   * @param address - catalog-derived parent and child ids with the child's mode.
   * @returns whether the Host admitted the stop; a refusal is not retried.
   */
  interruptSubagent(address: SubagentAddress): Promise<boolean>

  /** Clear the current selection into the no-session view state. */
  clear(): void
  /**
   * Refresh the Host-authoritative Session list.
   * @returns completion of the current or newly started Session-list refresh.
   */
  refresh(): Promise<void>
  /**
   * Search the Host's visible message-content index. Results stay
   * request-local; the list snapshot remains the metadata authority.
   * @param query - non-blank literal phrase.
   * @param signal - cancellation for a superseded search.
   * @returns bounded results, or a business/transport error.
   */
  search(
    query: string,
    signal: AbortSignal,
  ): Promise<RemoteResult<{ items: SessionSearchResultItem[]; hasMore: boolean }>>
  /**
   * Fork a session from a completed-turn prefix of the source; on resolution
   * the child is in the list store and `open()` can target it.
   * @param opts - source session id, the optional event seq anchoring the
   *   cut (the boundary is the first turn/end at or after it; an in-log
   *   anchor in an open turn is unavailable rather than clipped backward),
   *   and whether to increment an inherited durable title before resolving.
   * @returns the child session id.
   * @throws when the fork fails, or when a requested child-title rename fails after creation.
   */
  fork(opts: { sessionId: SessionId; atSeq?: number; increaseTitle?: boolean }): Promise<SessionId>
  /**
   * Move an idle Session into another Workspace. The Host replaces it with a
   * new Session located at the target's directory and deletes the original;
   * on resolution the replacement is in the list store and `open()` can target it.
   * With `shared` the replacement is a chat of the shared project the target is linked to, as
   * `SessionMoveRequest.shared` describes; the Session may then already be in the target.
   * @param opts - source session id, target Workspace, and whether the replacement is the project's chat.
   * @returns the replacing session id.
   * @throws {SessionMoveError} when the Host refuses or fails the move.
   */
  move(opts: { sessionId: SessionId; workspaceId: WorkspaceId; shared?: true }): Promise<SessionId>
  /**
   * Permanently delete a Session and everything recorded about it on every device of the account; on resolution it
   * is gone from the list store.
   * @param sessionId - session to delete.
   * @throws {SessionDeleteError} when the Host refuses or fails the delete; the message is the Host's.
   */
  delete(sessionId: SessionId): Promise<void>
  /**
   * Move a Session to the Trash, where it stays restorable for the Host's configured days before it is deleted as
   * {@link delete} deletes it; the Workspace state reports it in the Trash.
   * @param sessionId - session to move.
   * @throws {SessionDeleteError} when the Host refuses, as it refuses {@link delete}; the message is the Host's.
   */
  trash(sessionId: SessionId): Promise<void>
  /**
   * Take a Session out of the Trash; the Workspace state reports it listed again.
   * @param sessionId - session to restore.
   * @throws {SessionDeleteError} when the Host refuses or fails the restore; the message is the Host's.
   */
  restore(sessionId: SessionId): Promise<void>
  /**
   * Resolve an Agent-scoped context view (use-and-discard).
   * @param id - session id.
   * @returns scoped ctx, or undefined for a session neither listed nor already scoped.
   */
  scope(id: SessionId): AgentContext | undefined
  /**
   * Read the Agent scope tag off a context (service-method boundary: fetch
   * bundles must reach scope resolution through ctx.sessions).
   * @param ctx - any client context.
   * @returns the session id, or undefined on root contexts.
   */
  scopeOf(ctx: Context): SessionId | undefined
  /**
   * Resolve the session face behind an Agent-scoped context.
   * @param ctx - an Agent-scoped context.
   * @returns the session face, or undefined when the ctx is untagged or its scope was pruned.
   */
  sessionOf(ctx: Context): SessionFace | undefined
  /**
   * Resolve the stable session binding (scope-addressed assembly feed).
   * @param id - session id.
   * @returns binding, or undefined for a session neither listed nor already scoped.
   */
  binding(id: SessionId): SessionBinding | undefined
}
