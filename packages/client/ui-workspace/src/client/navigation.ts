/** Workspace archive and directory UI capability. */

import { Service, type Context } from '@deepseek-ai/cordis'
import type { ClientRemote, DirectoryListing, RemoteFailure } from '@aeven/api-remotes/client'
import type {
  ISessions,
  SessionFace,
  SessionDeleteError,
  SessionListState,
} from '@aeven/api-session-controller/client'
import type {
  IWorkspaces, WorkspaceId, WorkspaceTrashedSession, WorkspaceView,
} from '@aeven/api-workspace-controller/client'
import type { SessionId } from '@aeven/session/types'
import { randomUUID } from '@aeven/util-crypto'
import { createSnapshotStore, type ObservableSnapshot } from '@aeven/client-store'
import { sessionPathOf, type SessionUrlNavigation } from './session-url.ts'
import { isManagedWorkspace, orderGroupsByRecency } from './tree.ts'

type InitialNavigation = 'waiting' | 'connecting' | 'done'

/** The move targets of a Session that moves nowhere; one instance, so a snapshot read twice compares equal. */
const NO_MOVE_TARGETS: readonly SessionMoveTarget[] = []

/**
 * @param item - a Workspace of the account, listed or in the Trash.
 * @returns whether the reader may put a Session in it: not one a plugin manages, such as Automations, and not one in
 * the Trash, which the sidebar does not list.
 */
function takesSessions(item: WorkspaceView): boolean {
  return !isManagedWorkspace(item) && item.trashedAt === null
}

/** One Session dialog the browsing region has been asked to open. */
export interface SessionDialogRequest {
  /** The dialog: the rename form, the permanent-delete confirmation, or the Share chat dialog. */
  readonly dialog: 'rename' | 'delete' | 'share'
  /** Session the dialog acts on. */
  readonly sessionId: SessionId
  /** Title the rename form opens with, or the name the delete confirmation shows. */
  readonly title: string
}

/** One Workspace offered as a destination: where a Session can move, or where a New Session can start. */
export interface SessionMoveTarget {
  readonly workspaceId: WorkspaceId
  readonly title: string
}

/**
 * What one start-address claim contributes to the shell that shows its page.
 *
 * A start page's own plugin authors its copy in its dictionary and binds the
 * namespace, so the shell never carries another feature's words.
 */
export interface StartAddressClaim {
  /**
   * Placeholder of the empty composer while this page is the open address.
   * Read on every render, so it follows the active locale.
   */
  composerPlaceholder?: (() => string) | undefined
  /**
   * Whether the page's blank Session belongs to the built-in Workspace instead
   * of the current Session's: for pages whose work is a chat of its own, such as
   * a resume or a deck, that should not land in a project folder the reader
   * happened to have open.
   */
  builtInWorkspace?: boolean | undefined
  /**
   * Whether the page shows the composer under its content. False for a page
   * that only lists or manages, such as the bot overview; absent keeps it.
   */
  composer?: boolean | undefined
  /**
   * Model text of a message sent from this page's blank Session, given what
   * the reader typed: lets a page scoped to one record, such as one bot, name
   * that record without the reader typing it. The result is the message the
   * Session logs and shows; absent sends the typed text unchanged.
   * @param path - the open address, such as `/bots/<uuid>`.
   * @param text - the typed message, trimmed and non-empty.
   */
  frameMessage?: ((path: string, text: string) => string) | undefined
  /**
   * The registered start address whose `conversation.start` entry shows this
   * address, such as `/inspiration` for a card popup at `/inspiration/:key`:
   * moving between the two keeps that page mounted. Absent shows this
   * address's own entry.
   */
  page?: string | undefined
}

/** How the shell shows one open start address, resolved from its claim. */
export interface StartPage {
  /**
   * The key of the `conversation.start` entry that shows the address: the
   * claim's `page`, else the registration the address resolved to, such as `/bots/:id`.
   */
  readonly key: string
  /** Whether the composer shows under the page. */
  readonly composer: boolean
  /** Placeholder of the empty composer in the active locale, or undefined when the claim declared none. */
  readonly composerPlaceholder: string | undefined
}

/** Workspace archive and directory operations consumed by Client UI domains. */
export interface UiWorkspace {
  /**
   * Resolve the reusable or newly created blank Session for a Workspace.
   *
   * Reusable means a chat nobody has prompted yet that the Workspace accounts
   * for and that sits in its directory; a Workspace with no directory of its
   * own takes the account alone. Reuse is what returns unsent composer text.
   * @param workspaceId - target Workspace.
   * @param sessionId - preallocated id to create under; when present the
   * Workspace's reusable blank is skipped, because the caller already
   * published that id as the address it is about to open.
   * @param privately - in a Workspace linked to a shared project, keep the Session to the reader's account. A shared
   * project's Workspace reuses only a blank this client created with the same choice, since the other members' blank
   * chats are listed in it too.
   * @returns a Session already addressable through the Session Controller.
   */
  connectWorkspace(workspaceId: WorkspaceId, sessionId?: SessionId, privately?: boolean): Promise<SessionId>
  /**
   * Start a New Session flow and navigate to its Session.
   * @param workspaceId - explicit target; absent inherits the current or most recent Workspace, and
   * without any Workspace the chat is created outside one.
   * @param sessionId - the id the New Session link named. The Host creates the
   * Session under exactly this id, so the address that was opened and the
   * Session that appears are the same chat.
   */
  startSession(workspaceId?: WorkspaceId, sessionId?: SessionId): void
  /**
   * Start a New Session that only the reader sees in a Workspace linked to a shared project, and navigate to it.
   * @param workspaceId - the shared project's Workspace.
   */
  startPrivateSession(workspaceId: WorkspaceId): void
  /**
   * Ask which Workspace a New Session starts in.
   *
   * The browsing region owns the dialog: it lists the Workspaces this request
   * captured and starts the New Session in the one picked. With fewer than two
   * Workspaces outside the managed ones there is nothing to choose between,
   * and the New Session starts at once as {@link startSession} without a
   * Workspace would.
   */
  requestWorkspaceChoice(): void
  /** Workspaces the pending choice offers, in the browser's group order, or null when none is pending. */
  readonly workspaceChoiceRequest: ObservableSnapshot<readonly SessionMoveTarget[] | null>
  /** Clear the pending choice once its dialog is open. */
  clearWorkspaceChoiceRequest(): void
  /**
   * Address for a New Session that does not exist yet, with the id it names.
   *
   * A link's target has to be known before there is a Session to name, because
   * the browser — not this client — owns activation. The id is minted here,
   * under the Host's `session-<uuid>` scheme, and the caller hands it back to
   * {@link startSession}. Every call mints a fresh id, which is what re-arms
   * the link once a chat has been started from it.
   * @returns the absolute `/c/<uuid>` path, and the Session id it addresses.
   */
  newSessionHref(): { href: string; sessionId: SessionId }
  /**
   * Claim a start address, such as `/inspiration`: a chat address that names no
   * Session. A blank Session is shown under it, and the address moves to that
   * Session's own `/c/<uuid>` once the Session is no longer blank.
   *
   * The claim carries the page's own copy and Workspace choice, so the address
   * and what the shared shell does with it are registered together and cannot
   * disagree.
   * @param path - absolute path, such as `/inspiration` or `/bots/runs`, or a
   * pattern ending in `/:id`, such as `/bots/:id`, that claims every child whose
   * last segment is a UUID, or in `/:key`, such as `/created/:key`, that claims
   * every child whose last segment is letters, digits, `-` and `_`; an exact
   * registration wins over a pattern, and `:id` over `:key`.
   * @param claim - what this page contributes to the shell; absent claims nothing.
   * @returns disposer releasing the claim.
   */
  registerStartAddress(path: string, claim?: StartAddressClaim): () => void
  /**
   * Move to a start address as a new history entry, and show a blank Session
   * under it: the current one when it is still blank (and, for a claim with
   * `builtInWorkspace`, in the built-in Workspace), else a New Session.
   * @param path - a registered start address.
   */
  openStartAddress(path: string): void
  /**
   * How the shell shows one start address.
   * @param path - a concrete start address, such as `/bots/<uuid>`.
   * @returns the page's registration key and composer choices, or undefined when no claim matches.
   */
  startPage(path: string): StartPage | undefined
  /**
   * The message to send from one Session: framed by the open start page's
   * claim when the Session is the blank one that page shows, else unchanged.
   * @param sessionId - the Session sending.
   * @param text - the typed message, trimmed and non-empty.
   * @returns the message text to send.
   */
  frameMessage(sessionId: SessionId, text: string): string
  /** The start address the address bar shows, or undefined on any other address. */
  readonly startAddress: ObservableSnapshot<string | undefined>
  /**
   * Ask the browsing region to open its Session rename or delete dialog.
   *
   * The dialogs belong to the region that lists Sessions: it holds the rename
   * draft and empty-title rule, the pending delete state, and both calls. A
   * surface outside that region — the conversation band's options control —
   * asks for them rather than growing second dialogs.
   * @param request - the dialog, the Session, and the title it shows.
   */
  requestSessionDialog(request: SessionDialogRequest): void
  /** Dialog request the browsing region has not opened yet, or null. */
  readonly sessionDialogRequest: ObservableSnapshot<SessionDialogRequest | null>
  /** Clear the pending dialog request once its dialog is open. */
  clearSessionDialogRequest(): void
  /**
   * Archive a Session. A current selection stays selected and reads as archived, behind the Unarchive bar.
   * @param sessionId - Session to archive.
   */
  archiveSession(sessionId: SessionId): Promise<void>
  /**
   * Restore an archived Session to its recorded Workspace position.
   * @param sessionId - Session to unarchive.
   */
  unarchiveSession(sessionId: SessionId): Promise<void>
  /**
   * Permanently delete a Session and everything recorded about it; deleting the current Session opens a new chat in
   * its place, as the New Session action does. A Session whose app is published is not deleted.
   * @param sessionId - Session to delete.
   * @returns the addresses of the published apps that keep the Session, or undefined once the delete was asked.
   */
  deleteSession(sessionId: SessionId): Promise<readonly string[] | undefined>
  /**
   * Move a Session to the Trash, where it stays restorable until the Host deletes it for good; moving the current
   * Session opens a new chat in its place, as {@link deleteSession} does. A Session whose app is published is refused.
   * @param sessionId - Session to move.
   * @returns the addresses of the published apps that keep the Session, or undefined once it is in the Trash.
   */
  trashSession(sessionId: SessionId): Promise<readonly string[] | undefined>
  /**
   * Take a Session out of the Trash; it returns to its recorded Workspace position.
   * @param sessionId - Session to restore.
   */
  restoreSession(sessionId: SessionId): Promise<void>
  /**
   * Move a Workspace to the Trash with its Sessions; the Host deletes the registration for good once its days run out.
   * @param workspaceId - Workspace to move.
   */
  trashWorkspace(workspaceId: WorkspaceId): Promise<void>
  /**
   * Take a Workspace out of the Trash.
   * @param workspaceId - Workspace to restore.
   */
  restoreWorkspace(workspaceId: WorkspaceId): Promise<void>
  /**
   * Delete everything in the Trash for good: each Session as {@link deleteSession} deletes it and each Workspace
   * registration as the workspace delete does. A Session whose app is published stays in the Trash.
   */
  emptyTrash(): Promise<void>
  /** The registry-global archive set in Host order. */
  readonly archivedSessionIds: ObservableSnapshot<readonly SessionId[]>
  /** The Sessions in the Trash, oldest first. */
  readonly trashedSessionIds: ObservableSnapshot<readonly SessionId[]>
  /**
   * Workspaces a Session can move into: every listed Workspace that does not
   * already account for it, in the order the workspace browser shows its
   * groups. Before the browser has reported an order, the built-in Workspace
   * comes first and the rest follow by last activity, which is the browser's
   * default order. The source is stable per Session.
   * @param sessionId - Session that would move.
   * @returns the observable target list.
   */
  moveTargets(sessionId: SessionId): ObservableSnapshot<readonly SessionMoveTarget[]>
  /**
   * Move a Session into another Workspace and open the Session that replaces it.
   * @param sessionId - Session to move; the Host deletes it once the move lands.
   * @param workspaceId - target Workspace.
   * @returns the replacing Session.
   */
  moveSession(sessionId: SessionId, workspaceId: WorkspaceId): Promise<SessionId>
  /**
   * Whether the reader may open a chat's Share chat dialog: a chat of its own outside every shared Workspace, or a chat
   * shared on its own that it owns or administers. False where the Host offers no project sharing.
   * @param sessionId - the chat.
   * @returns the answer; a failed read answers false.
   */
  chatShareable(sessionId: SessionId): Promise<boolean>
  /**
   * Share a chat on its own and open the chat that replaces it: sharing moves the chat into its project under a new id.
   * A chat shared already answers its project and stays open.
   * @param sessionId - the chat.
   * @param title - the chat's title, which names its project and folder.
   * @returns the project's id, or the Host's refusal code; `failed` when the Host could not be asked.
   */
  shareChat(sessionId: SessionId, title: string): Promise<{ readonly projectId: string } | string>
  /**
   * Make chats of a shared Workspace chats of its project in place, one at a time, each under a new id; the chat open
   * now stays open under its new id. A chat the Host refuses, such as one running a turn, stays as it was.
   * @param workspaceId - the shared Workspace the chats are in.
   * @param sessionIds - the chats.
   * @returns how many chats stayed as they were.
   */
  shareChats(workspaceId: WorkspaceId, sessionIds: readonly SessionId[]): Promise<number>
  /**
   * Open the Host-native directory picker.
   * @param directory - directory the chooser opens at; absent leaves the
   *   platform's own default, which is its last-used folder.
   * @returns the selected directory, or null when cancelled.
   */
  pickDirectory(directory?: string): Promise<string | null>
  /**
   * List one Host directory level.
   * @param path - directory path; absent selects the Host home.
   * @param signal - cancellation for a superseded scan.
   * @returns directory entries and breadcrumb ancestry.
   */
  listDirectory(path?: string, signal?: AbortSignal): Promise<DirectoryListing>
  /**
   * Create a child directory.
   * @param path - existing parent directory.
   * @param name - child directory name.
   * @returns created absolute path.
   */
  createDirectory(path: string, name: string): Promise<string>
  /**
   * Wait until the first Workspace and Session lists have arrived and the
   * selected Session's first history page has settled. Later navigation does
   * not reset the wait. Resolves on plugin disposal so boot cannot hang
   * behind teardown.
   * @returns when that first shell payload is ready to reveal.
   */
  whenInitialDataReady(): Promise<void>
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Cross-Controller Workspace navigation and directory UI capability. */
    uiWorkspace: UiWorkspace
  }
}

/** Structured directory failure exposed to directory UI consumers. */
export class DirectoryBrowseError extends Error {
  override readonly name = 'DirectoryBrowseError'

  /** @param rpcError - Host directory business failure. */
  constructor(readonly rpcError: RemoteFailure) {
    super(`directory browse failed: ${rpcError.code}: ${rpcError.message}`)
  }
}

/** Implements Workspace archive and directory UI operations. */
class UiWorkspaceService extends Service implements UiWorkspace {
  private readonly connecting = new Map<WorkspaceId | SessionId, Promise<SessionId>>()
  /** The orphaned current Session a new chat is being opened in place of, so the reconciler starts one only. */
  private replacingOrphan: SessionId | undefined
  /** Sessions this client created, until the lists catch up with them; they are arriving, not orphaned. */
  private readonly created = new Set<SessionId>()
  /** Whether each Session this client created in a shared project's Workspace was created private. */
  private readonly createdPrivately = new Map<SessionId, boolean>()
  private initialNav: InitialNavigation = 'waiting'
  private initialDataReady: Promise<void> | undefined
  private initialDataCheck: (() => void) | undefined
  private watchedSessionId: SessionId | undefined
  private watchedSession: SessionFace | undefined
  private sessionUnsub: (() => void) | undefined

  /**
   * @param ctx - Client root Context.
   * @param directoryPicker - the directory-picking Remote namespace.
   * @param workspaces - pure Workspace Controller.
   * @param sessions - pure Session Controller.
   * @param sessionUrl - address-bar projection for Session selection.
   */
  constructor(
    ctx: Context,
    private readonly directoryPicker: ClientRemote['directoryPicker'],
    private readonly workspaces: IWorkspaces,
    private readonly sessions: ISessions,
    private readonly sessionUrl: SessionUrlNavigation,
  ) {
    super(ctx, 'uiWorkspace')
    ctx.effect(() => this.watchNavigation(), 'ui-workspace: Workspace navigation policy')
    ctx.effect(() => this.sessionUrl.subscribeAddress(() => { this.publishStart() }), 'ui-workspace: start address')
  }

  private currentStart: string | undefined
  /** The blank Session the current start address opened; the only one shown under it. */
  private startSessionId: SessionId | undefined
  /** What each claimed start address contributes to the shell, by address. */
  private readonly startClaims = new Map<string, StartAddressClaim>()
  /** Whether the start address's blank Session is still being created. */
  private startPending = false
  /** New Sessions requested so far; a creation that answers after a later request does not select its Session. */
  private newSessionRequests = 0
  /**
   * The Workspace of the open Session being deleted, while its delete is in
   * flight: the empty selection the removal leaves starts its New Session there.
   */
  private deletedOwner: WorkspaceId | undefined
  private readonly startListeners = new Set<() => void>()

  /** Pending dialog request; the browsing region clears it when its dialog opens. */
  readonly sessionDialogRequest = createSnapshotStore<SessionDialogRequest | null>(null)

  requestSessionDialog(request: SessionDialogRequest): void {
    this.sessionDialogRequest.set(request)
  }

  /** Pending Workspace choice; the browsing region clears it when its dialog opens. */
  readonly workspaceChoiceRequest = createSnapshotStore<readonly SessionMoveTarget[] | null>(null)

  requestWorkspaceChoice(): void {
    // Managed Workspaces such as Automations hold only the Sessions their plugin creates.
    const choices = this.displayOrder(this.workspaces.list.getSnapshot().items.filter(takesSessions))
    if (choices.length < 2) {
      this.startSession()
      return
    }
    this.workspaceChoiceRequest.set(choices.map(item => ({ workspaceId: item.workspaceId, title: item.title })))
  }

  clearWorkspaceChoiceRequest(): void {
    this.workspaceChoiceRequest.set(null)
  }

  clearSessionDialogRequest(): void {
    this.sessionDialogRequest.set(null)
  }

  readonly startAddress: ObservableSnapshot<string | undefined> = {
    getSnapshot: () => this.currentStart,
    subscribe: (fn) => {
      this.startListeners.add(fn)
      return () => { this.startListeners.delete(fn) }
    },
  }

  registerStartAddress(path: string, claim?: StartAddressClaim): () => void {
    const release = this.sessionUrl.registerStart(path)
    if (claim !== undefined) this.startClaims.set(path, claim)
    this.publishStart()
    if (this.currentStart !== undefined && this.sessionUrl.matchStart(this.currentStart) === path
      && this.sessions.list.getSnapshot().phase === 'ready') this.showStart()
    return () => {
      this.startClaims.delete(path)
      release()
      this.publishStart()
    }
  }

  startPage(path: string): StartPage | undefined {
    const key = this.sessionUrl.matchStart(path)
    if (key === undefined) return undefined
    const claim = this.startClaims.get(key)
    return { key: claim?.page ?? key, composer: claim?.composer !== false, composerPlaceholder: claim?.composerPlaceholder?.() }
  }

  frameMessage(sessionId: SessionId, text: string): string {
    const start = this.sessionUrl.readStart()
    if (start === undefined || sessionId !== this.startSessionId) return text
    return this.claimOf(start)?.frameMessage?.(start, text) ?? text
  }

  /**
   * The claim one concrete start address resolves to.
   * @param path - a concrete start address.
   * @returns its claim, or undefined when none claims it or it claimed nothing.
   */
  private claimOf(path: string): StartAddressClaim | undefined {
    const key = this.sessionUrl.matchStart(path)
    return key === undefined ? undefined : this.startClaims.get(key)
  }

  openStartAddress(path: string): void {
    this.sessionUrl.pushStart(path)
    this.showStart()
  }

  /** Re-read the start address and notify its subscribers when it moved. */
  private publishStart(): void {
    const next = this.sessionUrl.readStart()
    if (next === this.currentStart) return
    this.currentStart = next
    for (const fn of this.startListeners) fn()
  }

  /**
   * Whether a Session is still blank. A Session the list does not carry yet was
   * just created by a New Session flow, so it counts as blank.
   * @param sessionId - the Session to check.
   * @returns true while nobody has prompted it.
   */
  private isBlank(sessionId: SessionId): boolean {
    return this.sessions.list.getSnapshot().byId[sessionId]?.blank !== false
  }

  /**
   * Resolve which Workspace a New Session belongs to.
   *
   * One policy for both the link's target and the click that creates it: an
   * explicit Workspace wins, then the current Session's, then the most
   * recently touched; a managed Workspace is never inferred. They must agree, or the address a reader opened would
   * name a chat in a different Workspace than the one where it is created.
   * @param workspaceId - explicit target, when the caller has one.
   * @returns the Workspace id, or undefined when nothing can host a chat yet.
   */
  private targetWorkspace(workspaceId?: WorkspaceId): WorkspaceId | undefined {
    const workspace = this.workspaces.list.getSnapshot()
    const sessions = this.sessions.list.getSnapshot()
    const current = sessions.current
    const currentWorkspace = current === undefined
      ? undefined
      : workspace.items.find(item => item.sessionIds.includes(current))
    const currentWorkspaceId = currentWorkspace === undefined || isManagedWorkspace(currentWorkspace)
      ? undefined
      : currentWorkspace.workspaceId
    const recent = workspace.phase === 'ready' && sessions.phase === 'ready'
      ? recentWorkspace(workspace.items, sessions.byId)
      : undefined
    return workspaceId ?? currentWorkspaceId ?? recent ?? this.defaultWorkspaceId()
  }

  async connectWorkspace(workspaceId: WorkspaceId, sessionId?: SessionId, privately = false): Promise<SessionId> {
    const workspace = this.workspaces.list.getSnapshot().items
      .find(item => item.workspaceId === workspaceId)
    if (workspace === undefined) {
      throw new Error(`uiWorkspace.connectWorkspace: unknown workspace ${workspaceId}`)
    }
    // A named id IS the identity, so the in-flight map keys on it. The
    // workspace key would collide two different chats in one Workspace and
    // hand the second caller the first one's Session.
    const key = sessionId ?? (privately ? `${workspaceId}#private` as WorkspaceId : workspaceId)
    const inflight = this.connecting.get(key)
    if (inflight !== undefined) return inflight

    if (sessionId === undefined) {
      const archived = this.workspaces.list.getSnapshot().archivedSessionIds
      const sessions = this.sessions.list.getSnapshot()
      for (const id of sessions.ids) {
        const summary = sessions.byId[id]
        // A Workspace with no directory of its own — the built-in Chats, or a
        // remote one — has no cwd for its chats to match, which is why the
        // account alone decides there. A folder Workspace needs both, so a chat
        // that only shares the directory it was started in is not adopted.
        const inWorkspaceDirectory = workspace.path === null || summary?.cwd === workspace.path
        const samePrivacy = !workspace.shared || this.createdPrivately.get(id) === privately
        if (summary !== undefined && summary.blank && inWorkspaceDirectory && samePrivacy
          && workspace.sessionIds.includes(summary.id)
          && !archived.includes(summary.id)) return summary.id
      }
    }

    const attempt = this.sessions.create({
      workspaceId,
      ...(sessionId === undefined ? {} : { sessionId }),
      ...(privately ? { private: true } : {}),
    })
      .then((id) => {
        this.created.add(id)
        if (workspace.shared) this.createdPrivately.set(id, privately)
        return id
      })
      .finally(() => { this.connecting.delete(key) })
    this.connecting.set(key, attempt)
    return attempt
  }

  startSession(workspaceId?: WorkspaceId, sessionId?: SessionId): void {
    // A New Session started on a start address leaves it: the reused blank
    // Session may be the very one the start address shows, so the claim is
    // dropped and the address moved to the Session's own explicitly.
    const leavingStart = this.sessionUrl.readStart() !== undefined
    if (leavingStart) this.startSessionId = undefined
    this.openNewSession(workspaceId, sessionId, false, leavingStart)
  }

  startPrivateSession(workspaceId: WorkspaceId): void {
    const leavingStart = this.sessionUrl.readStart() !== undefined
    if (leavingStart) this.startSessionId = undefined
    this.openNewSession(workspaceId, undefined, false, leavingStart, true)
  }

  /**
   * Create or reuse a blank Session and select it.
   * @param workspaceId - explicit target Workspace.
   * @param sessionId - the id a New Session link named.
   * @param forStart - whether the Session is the one the current start address shows.
   * @param leaveStart - move the address from a start address to the Session's own once it is open.
   * @param privately - keep a Session in a shared project's Workspace to the reader's account.
   */
  private openNewSession(
    workspaceId: WorkspaceId | undefined,
    sessionId: SessionId | undefined,
    forStart: boolean,
    leaveStart = false,
    privately = false,
  ): void {
    const target = this.targetWorkspace(workspaceId)
    const request = ++this.newSessionRequests
    const shown = this.sessions.list.getSnapshot().current
    this.startPending = forStart
    // Without a Workspace to put it in, the chat is created without one:
    // clearing the selection instead would leave a page with no composer.
    const opening = target === undefined
      ? this.createChat(sessionId)
      : this.connectWorkspace(target, sessionId, privately).catch((reason: unknown) => {
        // The target can vanish between choosing it and creating in it, such as a Workspace deleted meanwhile.
        // A New Session then lands in the built-in Workspace instead of leaving the selection without one.
        const fallback = this.defaultWorkspaceId()
        if (fallback === undefined || fallback === target) throw reason
        return this.connectWorkspace(fallback, sessionId)
      })
    void opening.then(
      (opened) => {
        if (forStart) this.startPending = false
        // Creating takes a round trip: a later New Session, or a Session the reader opened meanwhile, keeps the
        // selection.
        if (this.superseded(request, shown, opened)) return
        if (forStart) this.startSessionId = opened
        this.sessions.open(opened)
        if (leaveStart) this.sessionUrl.push(opened)
      },
      (reason: unknown) => {
        if (forStart) this.startPending = false
        console.warn('new session failed:', reason)
      },
    )
  }

  /**
   * Show a blank Session under the current start address: the current Session
   * when it is still blank, else a New Session.
   */
  private showStart(): void {
    const start = this.sessionUrl.readStart()
    const builtIn = start !== undefined && this.claimOf(start)?.builtInWorkspace === true
    const workspaceId = builtIn ? this.defaultWorkspaceId() : undefined
    const current = this.sessions.list.getSnapshot().current
    // The Session this start address already opened is in place even before the
    // Workspace list carries its membership.
    const inPlace = (session: SessionId): boolean => workspaceId === undefined || session === this.startSessionId
      || this.workspaces.list.getSnapshot().items.some(item => item.workspaceId === workspaceId && item.sessionIds.includes(session))
    if (current !== undefined && this.isBlank(current) && inPlace(current)) {
      this.startSessionId = current
      return
    }
    this.openNewSession(workspaceId, undefined, true)
  }

  /**
   * Whether the address should stay on a start address for the current
   * selection: only the blank Session the start address itself opened keeps
   * it. Any other selection — a New Session link, a chat row — moves the
   * address to that Session's own.
   * @param current - the selected Session.
   * @returns true while the start address keeps its address.
   */
  private keepsStart(current: SessionId | undefined): boolean {
    if (this.sessionUrl.readStart() === undefined) return false
    if (this.startPending) return true
    return current !== undefined && current === this.startSessionId && this.isBlank(current)
  }

  /** The built-in Workspace every reader has, when the Host seeds one. */
  private defaultWorkspaceId(): WorkspaceId | undefined {
    return this.workspaces.list.getSnapshot().items.find(item => item.isDefault)?.workspaceId
  }

  /**
   * Create a chat that belongs to no Workspace, sharing one in-flight creation.
   * @param sessionId - the id to create under, when a link already names one.
   * @returns the created Session id.
   */
  private createChat(sessionId?: SessionId): Promise<SessionId> {
    const key = sessionId ?? ('' as SessionId)
    const inflight = this.connecting.get(key)
    if (inflight !== undefined) return inflight
    const attempt = this.sessions.create(sessionId === undefined ? {} : { sessionId })
      .then((id) => { this.created.add(id); return id })
      .finally(() => { this.connecting.delete(key) })
    this.connecting.set(key, attempt)
    return attempt
  }

  newSessionHref(): { href: string; sessionId: SessionId } {
    // Deliberately not remembered: a link nobody activates must not reserve an
    // id, so every call names a chat that can still be created.
    const sessionId = `session-${randomUUID()}` as SessionId
    return { href: sessionPathOf(sessionId), sessionId }
  }

  async archiveSession(sessionId: SessionId): Promise<void> {
    await this.workspaces.archiveSession(sessionId)
  }

  async unarchiveSession(sessionId: SessionId): Promise<void> {
    await this.workspaces.unarchiveSession(sessionId)
  }

  async deleteSession(sessionId: SessionId): Promise<readonly string[] | undefined> {
    const apps = await this.leaveSession(sessionId, () => this.sessions.delete(sessionId))
    if (apps === undefined) this.moveTargetSources.delete(sessionId)
    return apps
  }

  /**
   * Run a delete or Trash move of a Session; when it was the open Session, a New Session takes its place in the
   * Workspace it belonged to.
   * @param sessionId - the Session that leaves the lists.
   * @param leave - the delete or Trash move.
   * @returns the published apps that refused it, or undefined once it succeeded.
   */
  private async leaveSession(sessionId: SessionId, leave: () => Promise<void>): Promise<readonly string[] | undefined> {
    const wasCurrent = this.sessions.list.getSnapshot().current === sessionId
    const request = this.newSessionRequests
    // The New Session that replaces an open Session starts in the Workspace the
    // reader was in, read before the delete removes the membership.
    const owner = this.workspaces.list.getSnapshot().items
      .find(item => item.sessionIds.includes(sessionId) && !isManagedWorkspace(item))?.workspaceId
    if (wasCurrent) this.deletedOwner = owner
    try {
      await leave()
    } catch (error: unknown) {
      const apps = publishedAppsOf(error)
      if (apps === undefined) throw error
      return apps
    } finally {
      this.deletedOwner = undefined
    }
    if (wasCurrent && !this.superseded(request, sessionId)) this.startSession(owner)
    return undefined
  }

  /**
   * Whether the reader moved on while an operation that would select a Session awaited the Host.
   * @param request - the New Session request count when the operation began.
   * @param shown - the Session open when it began.
   * @param opened - a Session the operation itself opens, which does not count as moving on.
   * @returns whether a later New Session was requested or another Session was opened since.
   */
  private superseded(request: number, shown: SessionId | undefined, opened?: SessionId): boolean {
    const current = this.sessions.list.getSnapshot().current
    return request !== this.newSessionRequests || (current !== undefined && current !== shown && current !== opened)
  }

  readonly archivedSessionIds: ObservableSnapshot<readonly SessionId[]> = {
    getSnapshot: () => this.workspaces.list.getSnapshot().archivedSessionIds,
    subscribe: listener => this.workspaces.list.subscribe(listener),
  }

  async trashSession(sessionId: SessionId): Promise<readonly string[] | undefined> {
    return this.leaveSession(sessionId, () => this.sessions.trash(sessionId))
  }

  async restoreSession(sessionId: SessionId): Promise<void> {
    await this.sessions.restore(sessionId)
  }

  async trashWorkspace(workspaceId: WorkspaceId): Promise<void> {
    const current = this.sessions.list.getSnapshot().current
    const inside = current !== undefined && this.workspaces.list.getSnapshot().items
      .some(item => item.workspaceId === workspaceId && item.sessionIds.includes(current))
    const request = this.newSessionRequests
    await this.workspaces.trash(workspaceId)
    // The open Session left the lists with its Workspace, so a new chat takes its place in the default Workspace.
    if (inside && !this.superseded(request, current)) this.startSession(this.defaultWorkspaceId())
  }

  async restoreWorkspace(workspaceId: WorkspaceId): Promise<void> {
    await this.workspaces.restore(workspaceId)
  }

  async emptyTrash(): Promise<void> {
    const snapshot = this.workspaces.list.getSnapshot()
    for (const { sessionId } of snapshot.trashedSessions) {
      try {
        await this.deleteSession(sessionId)
      } catch (error: unknown) {
        console.warn(`emptying the Trash kept session ${sessionId}:`, error)
      }
    }
    for (const item of snapshot.items) {
      if (item.trashedAt === null) continue
      try {
        await this.workspaces.delete(item.workspaceId)
      } catch (error: unknown) {
        console.warn(`emptying the Trash kept workspace ${item.workspaceId}:`, error)
      }
    }
  }

  private trashedIdsSource: readonly WorkspaceTrashedSession[] | undefined
  private trashedIds: readonly SessionId[] = []
  readonly trashedSessionIds: ObservableSnapshot<readonly SessionId[]> = {
    getSnapshot: () => {
      const source = this.workspaces.list.getSnapshot().trashedSessions
      if (source !== this.trashedIdsSource) {
        this.trashedIdsSource = source
        this.trashedIds = source.map(entry => entry.sessionId)
      }
      return this.trashedIds
    },
    subscribe: listener => this.workspaces.list.subscribe(listener),
  }

  private readonly moveTargetSources = new Map<SessionId, ObservableSnapshot<readonly SessionMoveTarget[]>>()
  /** Workspace groups in the browser's display order, or undefined before a browser reported one. */
  private groupOrder: readonly WorkspaceId[] | undefined
  private readonly groupOrderListeners = new Set<() => void>()

  /**
   * Record the workspace browser's group order, which the Move to workspace targets follow.
   * @param workspaceIds - every listed Workspace, top to bottom.
   */
  setGroupOrder(workspaceIds: readonly WorkspaceId[]): void {
    const previous = this.groupOrder
    if (previous !== undefined && previous.length === workspaceIds.length
      && previous.every((id, index) => id === workspaceIds[index])) return
    this.groupOrder = [...workspaceIds]
    for (const listener of this.groupOrderListeners) listener()
  }

  /** Workspaces in the browser's group order; unreported ones keep registry order after the reported ones. */
  private displayOrder(items: readonly WorkspaceView[]): readonly WorkspaceView[] {
    const order = this.groupOrder
    if (order === undefined) return orderGroupsByRecency(items, this.sessions.list.getSnapshot())
    const rank = new Map(order.map((id, index) => [id, index]))
    return items
      .map((item, index) => ({ item, index, rank: rank.get(item.workspaceId) ?? order.length + index }))
      .sort((left, right) => left.rank - right.rank)
      .map(entry => entry.item)
  }

  moveTargets(sessionId: SessionId): ObservableSnapshot<readonly SessionMoveTarget[]> {
    const existing = this.moveTargetSources.get(sessionId)
    if (existing !== undefined) return existing
    let items: readonly WorkspaceView[] | undefined
    let order: readonly WorkspaceId[] | undefined
    let sessionList: unknown
    let targets: readonly SessionMoveTarget[] = []
    const source: ObservableSnapshot<readonly SessionMoveTarget[]> = {
      getSnapshot: () => {
        const next = this.workspaces.list.getSnapshot().items
        // Recency is read from the sessions list only while no browser reported its order.
        const listed = this.sessions.list.getSnapshot()
        const nextSessions = this.groupOrder === undefined ? listed : undefined
        // A shared project's chat stays with its project's members: the Host refuses to move it anywhere.
        if (listed.byId[sessionId]?.shared === true) return NO_MOVE_TARGETS
        if (next !== items || this.groupOrder !== order || nextSessions !== sessionList) {
          items = next
          order = this.groupOrder
          sessionList = nextSessions
          // A managed Workspace such as Automations holds only the Sessions its
          // plugin creates: none moves in, and one of its own moves nowhere (it
          // can still be archived). With a single Workspace besides those there
          // is nowhere to go, and the move row stays hidden.
          const destinations = next.filter(takesSessions)
          const inManaged = next.some(item => isManagedWorkspace(item) && item.sessionIds.includes(sessionId))
          const shown = inManaged || destinations.length < 2
            ? []
            : this.displayOrder(destinations)
              .filter(item => !item.sessionIds.includes(sessionId))
              .map(item => ({ workspaceId: item.workspaceId, title: item.title }))
          const same = shown.length === targets.length
            && shown.every((target, index) =>
              target.workspaceId === targets.at(index)?.workspaceId && target.title === targets.at(index)?.title)
          if (!same) targets = shown
        }
        return targets
      },
      subscribe: (listener) => {
        const workspaces = this.workspaces.list.subscribe(listener)
        const sessions = this.sessions.list.subscribe(listener)
        this.groupOrderListeners.add(listener)
        return () => {
          workspaces()
          sessions()
          this.groupOrderListeners.delete(listener)
        }
      },
    }
    this.moveTargetSources.set(sessionId, source)
    return source
  }

  async moveSession(sessionId: SessionId, workspaceId: WorkspaceId): Promise<SessionId> {
    const movedId = await this.sessions.move({ sessionId, workspaceId })
    this.moveTargetSources.delete(sessionId)
    this.created.add(movedId)
    this.sessions.open(movedId)
    return movedId
  }

  /** The Host's project-sharing Remote, where the Host mounts project offers. */
  private projectOffer(): ClientRemote['projectOffer'] | undefined {
    // `ctx.get`: the projectOffer Remote exists only where the Host mounts project offers.
    return this.ctx.get('remote.projectOffer') as ClientRemote['projectOffer'] | undefined
  }

  async chatShareable(sessionId: SessionId): Promise<boolean> {
    const carried = await this.projectOffer()?.chatSharing({ sessionId })
    return carried?.ok === true && carried.value.ok && carried.value.value.shareable
  }

  async shareChat(sessionId: SessionId, title: string): Promise<{ readonly projectId: string } | string> {
    const carried = await this.projectOffer()?.shareChat({ sessionId, title })
    if (carried?.ok !== true) return 'failed'
    if (!carried.value.ok) return carried.value.error.code
    const shared = carried.value.value
    if (shared.sessionId !== sessionId) {
      this.moveTargetSources.delete(sessionId)
      this.created.add(shared.sessionId)
      this.sessions.open(shared.sessionId)
    }
    return { projectId: shared.projectId }
  }

  async shareChats(workspaceId: WorkspaceId, sessionIds: readonly SessionId[]): Promise<number> {
    let refused = 0
    for (const sessionId of sessionIds) {
      const open = this.sessions.list.getSnapshot().current === sessionId
      const movedId = await this.sessions.move({ sessionId, workspaceId, shared: true }).catch(() => undefined)
      if (movedId === undefined) {
        refused += 1
        continue
      }
      this.moveTargetSources.delete(sessionId)
      this.created.add(movedId)
      if (open) this.sessions.open(movedId)
    }
    return refused
  }

  async pickDirectory(directory?: string): Promise<string | null> {
    const result = await this.directoryPicker.pick(directory)
    if (!result.ok) throw new Error(`directory picker failed: ${result.error.message}`)
    return result.value
  }

  async listDirectory(path?: string, signal?: AbortSignal): Promise<DirectoryListing> {
    const result = await this.directoryPicker.list(path, signal)
    if (!result.ok) throw new DirectoryBrowseError(result.error)
    return result.value
  }

  async createDirectory(path: string, name: string): Promise<string> {
    const result = await this.directoryPicker.createDirectory(path, name)
    if (!result.ok) throw new DirectoryBrowseError(result.error)
    return result.value
  }

  whenInitialDataReady(): Promise<void> {
    if (this.initialDataReady !== undefined) return this.initialDataReady
    this.initialDataReady = new Promise((resolve) => {
      if (this.initialDataIsReady()) {
        resolve()
        return
      }
      let settled = false
      // Placeholders: both are replaced with the real disposers before anything
      // can settle this wait, so neither empty body is ever the one that runs.
      /* v8 ignore next -- replaced before this wait can settle */
      let unsubWorkspaces = (): void => {}
      /* v8 ignore next -- replaced before this wait can settle */
      let unsubSessions = (): void => {}
      const finish = (): void => {
        if (settled) return
        settled = true
        this.initialDataCheck = undefined
        unsubWorkspaces()
        unsubSessions()
        this.detachSession()
        resolve()
      }
      const check = (): void => {
        this.attachSession(this.sessions.list.getSnapshot().current, check)
        if (this.initialDataIsReady()) finish()
      }
      this.initialDataCheck = check
      unsubWorkspaces = this.workspaces.list.subscribe(check)
      unsubSessions = this.sessions.list.subscribe(check)
      this.ctx.effect(() => () => { finish() }, 'ui-workspace: initial shell data wait')
      check()
    })
    return this.initialDataReady
  }

  /** True when the first sidebar lists and selected history page can be revealed. */
  private initialDataIsReady(): boolean {
    const workspace = this.workspaces.list.getSnapshot()
    const sessions = this.sessions.list.getSnapshot()
    const workspaceArrived = workspace.phase === 'ready' || workspace.state === 'error'
    if (!workspaceArrived || sessions.phase !== 'ready') return false
    if (workspace.phase === 'ready' && this.initialNav !== 'done') return false
    const current = sessions.current
    if (current === undefined) return true
    const openState = this.sessions.binding(current)?.session.getSnapshot().openState
    return openState === 'open' || openState === 'error'
  }

  /** Follow the selected Session snapshot so a still-loading history can settle. */
  private attachSession(current: SessionId | undefined, onChange: () => void): void {
    const session = current === undefined ? undefined : this.sessions.binding(current)?.session
    if (current === this.watchedSessionId && session === this.watchedSession) return
    this.detachSession()
    this.watchedSessionId = current
    this.watchedSession = session
    if (session === undefined) return
    this.sessionUnsub = session.subscribe(onChange)
  }

  private detachSession(): void {
    this.sessionUnsub?.()
    this.sessionUnsub = undefined
    this.watchedSessionId = undefined
    this.watchedSession = undefined
  }

  private markInitialNav(next: InitialNavigation): void {
    this.initialNav = next
    this.initialDataCheck?.()
  }

  private watchNavigation(): () => void {
    let urlInitialized = false
    let disposed = false
    // The address names its chat before either list arrives, so the chat's first page is read beside them.
    const named = this.sessionUrl.read()
    if (named !== undefined) this.sessions.expectOpen(named)
    const reconcile = (): void => {
      if (disposed) return
      const workspace = this.workspaces.list.getSnapshot()
      const sessions = this.sessions.list.getSnapshot()
      if (workspace.phase !== 'ready' || sessions.phase !== 'ready') return
      if (this.replaceOrphanedCurrent()) return

      if (!urlInitialized) {
        const requested = this.sessionUrl.read()
        if (requested !== undefined && this.openKnown(requested, sessions)) {
          urlInitialized = true
          this.markInitialNav('done')
          return
        }
        if (requested !== undefined && this.adoptRequestedSession(
          requested,
          () => { urlInitialized = true },
          () => {
            // The address names a Session this account cannot claim, such as
            // one owned by the account that signed in before. Dropping it lets
            // the next pass open a chat the way an address naming nothing does.
            this.sessionUrl.replace(undefined)
            reconcile()
          },
        )) return
        if (requested !== undefined) {
          // The address named nothing this client can open. Dropping it settles
          // this pass: the blank-view fallback below would otherwise rewrite the
          // very same entry a second time before the pass ended.
          this.sessionUrl.replace(undefined)
          urlInitialized = true
          return
        }
        if (sessions.current !== undefined) {
          urlInitialized = true
          this.markInitialNav('done')
          // A start address keeps its own address over a blank Session, and
          // opens a New Session when the restored one has been prompted.
          if (this.sessionUrl.readStart() !== undefined) {
            this.showStart()
            return
          }
          this.sessionUrl.replace(sessions.current)
          return
        }
      } else if (this.sessionUrl.read() !== sessions.current) {
        // Under a start address a blank Session keeps the address; its first
        // prompt moves the address to the Session's own.
        if (!this.keepsStart(sessions.current)) this.sessionUrl.push(sessions.current)
      }

      // A chat address with nothing selected shows a composer that accepts no input. After a New Session that
      // failed, such as one sent while the Host restarted, the next list update, which the reconnect delivers,
      // opens a chat again, so that state lasts only while no attempt can succeed.
      if (urlInitialized && this.initialNav === 'done' && sessions.current === undefined && this.connecting.size === 0
        && this.sessionUrl.ownsAddress() && this.sessionUrl.readStart() === undefined) {
        this.startSession(this.deletedOwner)
        return
      }

      if (this.initialNav !== 'waiting') return
      /* v8 ignore next 4 -- guard only: every branch above that sets
       * `urlInitialized` also marks navigation done, and a done navigation
       * returns on the line before, so a selection is already settled here. */
      if (sessions.current !== undefined) {
        this.markInitialNav('done')
        return
      }
      const target = recentWorkspace(workspace.items, sessions.byId)
      // No Workspace yet: open a chat outside one rather than an empty page.
      if (target === undefined) urlInitialized = true
      this.markInitialNav('connecting')
      void (target === undefined ? this.createChat() : this.connectWorkspace(target)).then(
        (sessionId) => {
          if (disposed) return
          if (this.sessions.list.getSnapshot().current === undefined) {
            this.sessions.open(sessionId)
          }
          this.markInitialNav('done')
        },
        (reason: unknown) => {
          if (disposed) return
          this.markInitialNav('waiting')
          console.warn('initial workspace selection failed:', reason)
        },
      )
    }
    const navigateFromUrl = (): void => {
      // Another surface's address selects no chat: Back into Imagine must
      // not start a New Session.
      if (disposed || !urlInitialized || !this.sessionUrl.ownsAddress()) return
      const sessions = this.sessions.list.getSnapshot()
      if (sessions.phase !== 'ready') return
      const requested = this.sessionUrl.read()
      if (requested === sessions.current) return
      if (requested === undefined && this.sessionUrl.readStart() !== undefined) {
        this.showStart()
        return
      }
      // An address naming no chat opens one, as the New Session action does;
      // an empty selection has no composer to continue from.
      if (requested === undefined) {
        this.startSession()
        return
      }
      if (this.openKnown(requested, sessions)) return
      this.sessionUrl.replace(sessions.current)
    }
    const disposeWorkspaces = this.workspaces.list.subscribe(reconcile)
    const disposeSessions = this.sessions.list.subscribe(reconcile)
    const disposeUrl = this.sessionUrl.subscribe(navigateFromUrl)
    reconcile()
    return () => {
      disposed = true
      disposeUrl()
      disposeSessions()
      disposeWorkspaces()
    }
  }

  /**
   * Select the Session an address names when this client already knows it: a listed chat, or a subagent's
   * conversation, which is not listed but whose address the selection restores across a reload. A subagent id must
   * never reach {@link adoptRequestedSession}, which would create an empty chat under the same id.
   * @param requested - the Session id the address names.
   * @param sessions - the current Session list.
   * @returns true when the id is known and selected.
   */
  private openKnown(requested: SessionId, sessions: ReturnType<ISessions['list']['getSnapshot']>): boolean {
    // An address written before subagent conversations had their own form reads back with the chat prefix.
    const address = sessions.byId[requested] === undefined
      ? this.sessions.subagentAddress(requested)
        ?? this.sessions.subagentAddress(requested.replace(/^session-/u, '') as SessionId)
      : undefined
    if (sessions.byId[requested] === undefined && address === undefined) return false
    // A listed chat has no subagent address, so its target is the requested id itself; comparing against
    // `address?.childSessionId` there would match an empty selection and report a chat open that never was.
    if (sessions.current === (address?.childSessionId ?? requested)) return true
    if (address === undefined) this.sessions.open(requested)
    else this.sessions.openSubagent(address)
    return true
  }

  /**
   * Create the Session an address already names.
   *
   * The New Session link publishes its `/c/<uuid>` address before the chat
   * exists, because the browser — not this client — decides when a link opens.
   * Following that link in a new window therefore lands on an id no Session has
   * yet, and this is where the promise is kept: the address that named the chat
   * is the id the Host is asked to create, so a fresh window yields the same
   * chat the link offered rather than an arbitrary recent one.
   * @param requested - the Session id the address names.
   * @param claim - marks the address as initialised. Called synchronously, so a
   * reconcile triggered by the creation itself cannot adopt it a second time.
   * @param failed - called once the Host refuses the id or the selection refuses the Session it returned, after
   * initial navigation returns to waiting.
   * @returns true when the address was claimed, so the caller keeps the URL.
   */
  private adoptRequestedSession(requested: SessionId, claim: () => void, failed: () => void): boolean {
    const workspace = this.targetWorkspace()
    if (workspace === undefined) return false
    claim()
    this.markInitialNav('connecting')
    // A refused create and a refused selection both settle here: an exception left in the success callback
    // would keep initial navigation `connecting` with nothing selected, which leaves the composer disabled.
    void this.connectWorkspace(workspace, requested)
      .then((opened) => {
        // A chat that was moved answers under its new id; the address follows it, so Back does not return to the
        // old one and land here again.
        if (opened !== requested) this.sessionUrl.replace(opened)
        this.sessions.open(opened)
      })
      .then(
        () => { this.markInitialNav('done') },
        (reason: unknown) => {
          // The id could not be claimed or selected, so it is not an address this
          // client can honour; drop it rather than presenting a browser URL naming nothing.
          this.markInitialNav('waiting')
          console.warn('address-named session failed:', reason)
          failed()
        },
      )
    return true
  }

  /**
   * Replace an unused current Session that no Workspace owns, such as the blank chat of a Workspace that was
   * just deleted, with a blank chat in the built-in Workspace. A New Session always has a Workspace; without
   * one the composer has nothing to send into. A Session with history keeps its selection.
   * @returns true while the current selection is such an orphan.
   */
  private replaceOrphanedCurrent(): boolean {
    const workspace = this.workspaces.list.getSnapshot()
    const sessions = this.sessions.list.getSnapshot()
    const current = sessions.current
    if (current === undefined || workspace.items.some(item => item.sessionIds.includes(current))) {
      if (current !== undefined) this.created.delete(current)
      this.replacingOrphan = undefined
      return false
    }
    const summary = sessions.byId[current]
    const snapshot = this.sessions.binding(current)?.session.getSnapshot()
    if ((summary?.blank ?? snapshot?.blank) !== true || snapshot?.promptAttempted === true) return false
    // A Session this client just created, or one whose directory a Workspace still registers, is joining
    // that Workspace; its membership arrives with a later list.
    if (summary === undefined && this.created.has(current)) return false
    if (summary !== undefined && workspace.items.some(item => item.path === (summary.cwd ?? null))) return false
    if (this.replacingOrphan !== current) {
      this.replacingOrphan = current
      this.startSession(this.defaultWorkspaceId())
    }
    return true
  }

}

/** Most recently touched Workspace that accepts New Sessions; stable tie-breaking follows Host Workspace order. */
function recentWorkspace(
  workspaces: readonly WorkspaceView[],
  sessions: SessionListState['byId'],
): WorkspaceId | undefined {
  let selected: WorkspaceId | undefined
  let selectedTime = Number.NEGATIVE_INFINITY
  for (const workspace of workspaces) {
    if (isManagedWorkspace(workspace)) continue
    let latest = Number.NEGATIVE_INFINITY
    for (const sessionId of workspace.sessionIds) {
      const session = sessions[sessionId]
      if (session !== undefined) latest = Math.max(latest, session.updatedAt)
    }
    if (latest === Number.NEGATIVE_INFINITY) latest = Date.parse(workspace.createdAt)
    if (selected === undefined || latest > selectedTime) {
      selected = workspace.workspaceId
      selectedTime = latest
    }
  }
  return selected
}

export { UiWorkspaceService }

/**
 * Read the published apps a Host named when it refused to delete or trash a Session.
 * @param error - what the delete or trash threw.
 * @returns the app addresses, or undefined when the error is another failure.
 */
function publishedAppsOf(error: unknown): readonly string[] | undefined {
  // Read by name: this bundle may not import another plugin's class, only its type.
  const refusal = error instanceof Error && error.name === 'SessionDeleteError' ? (error as SessionDeleteError).rpcError : undefined
  if (refusal?.code !== 'session/delete-unavailable' || refusal.details.reason !== 'published-app') return undefined
  return refusal.details.apps ?? []
}
