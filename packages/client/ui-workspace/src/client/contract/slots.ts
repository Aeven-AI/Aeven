/**
 * ui-workspace contracts. Four registrations share this package:
 *
 * - WorkspaceHeaderSearch fills the sidebar shell's `sidebar.header.leading`
 *   seat: the search control leading the shell's header row, which opens the
 *   Session search popup.
 * - WorkspaceHeaderActions fills the shell's `sidebar.header.action` seat: the
 *   view-options menu and add-workspace control at that row's trailing edge.
 * - WorkspaceBrowser fills the shell's `sidebar.workspaces` hole — the list
 *   body (grouped or flat session rows) plus the workspace dialogs. It shares
 *   the header actions' viewing store, so the view options reach it.
 * - WorkspacePicker fills the conversation empty-state hole (menu + error
 *   dialog shared with the browser).
 *
 * Each registration that offers adding also declares one **directory-flow
 * hole** (`single` kind): the slot a composed picker package's client half
 * fills with its picking interaction — a renderless native-chooser driver or
 * an in-app browsing dialog. ui-workspace owns the trigger (the "Add
 * workspace…" entry, present only while the hole is occupied) and the
 * adoption semantics (`createWorkspace({ path })`, the retryable error
 * dialog, Choose again); the occupant owns everything between `open` and the
 * picked path, including creating a new directory to hand back. That
 * occupant-owned creation is why adding a workspace has a single route: an
 * unoccupied hole leaves the surface with no add affordance at all.
 * Two holes exist because the two menu surfaces are independent slot entries
 * and a hole has exactly one declaring entry — they carry the same owner
 * contract and the same occupant.
 */
import type { HostObservable, PropsHooks, PropsLocale, PropsRenderSlots, PropsRuntime, PropsStore } from '@aeven/client-ui-slots'
// Type-only: pull the owner SlotMap merges into programs that resolve the
// runtime shares below.
import type {} from '@aeven/client-ui-sidebar/client'
import type {} from '@aeven/client-ui-conversation/client'
import type { SessionSearchResultItem } from '@aeven/api-session-controller/client'
import type { RemoteHostFacts } from '@aeven/api-remotes/client'
import type { WorkspaceConflictView, WorkspaceId, WorkspaceView } from '@aeven/api-workspace-controller/client'
import type { SessionId, SessionSeq } from '@aeven/session/types'
import type { SessionDialogRequest, SessionMoveTarget } from '../navigation.ts'
import type { createWorkspaceViewStore } from '../stores.ts'

/**
 * Owner share of the directory-flow holes: the complete conversation between
 * the trigger surface and the picking interaction. The occupant reads `open`
 * to run/render its interaction and reports exactly one outcome per open.
 */
export interface DirectoryFlowOwnerProps {
  /** True while a picking interaction is requested; flipping back to false withdraws the request. */
  open: boolean
  /** True while the owner adopts a picked path (`createWorkspace` in flight); occupants disable their commit affordances. */
  busy: boolean
  /** The operator picked a directory (absolute host path); the owner adopts it. */
  onPicked: (path: string) => void
  /** The operator named a new Workspace with no directory; the owner creates it. */
  onNamed: (title: string) => void
  /** The operator dismissed the interaction; the owner just closes the flow. */
  onCancel: () => void
  /** The interaction itself failed (chooser missing, listing denied); the owner shows its error surface. */
  onError: (message: string) => void
}

declare module '@aeven/client-ui-slots' {
  interface SlotMap {
    /** Directory-flow hole under the conversation empty-state picker (declared by the WorkspacePicker entry). */
    'conversation.hero.workspace.directoryFlow': { kind: 'single'; scope: 'root'; owner: DirectoryFlowOwnerProps }
    /** Directory-flow hole under the sidebar header's add control (declared by the WorkspaceHeaderActions entry). */
    'sidebar.header.action.directoryFlow': { kind: 'single'; scope: 'root'; owner: DirectoryFlowOwnerProps }
  }
}

/** The two directory-flow holes; a flow package's client half registers its one component into both. */
export type DirectoryFlowSlotName =
  | 'conversation.hero.workspace.directoryFlow'
  | 'sidebar.header.action.directoryFlow'

/**
 * Directory-picking share both trigger surfaces consume. Occupancy rides the
 * inject face's reserved `hooks` compartment: the renderer binds the source
 * into the `useDirectoryFlow` selector hook, so an empty hole hides the
 * "Add workspace…" entry reactively and the surface withdraws an open
 * flow whose occupant unloaded mid-interaction (nobody is left to cancel).
 */
export type DirectoryPickingInjected = {
  hooks: {
    /** True while this surface's directory-flow hole is occupied. */
    directoryFlow: HostObservable<boolean>
  }
}

/** Component-side view of the picking share: the bound occupancy selector hook. */
export type DirectoryPickingHooks = PropsHooks<DirectoryPickingInjected['hooks']>

/** How sending a copy or a transfer of a Workspace ended; every value but `sent` names why it did not go. */
export type SendCopyOutcome = 'sent' | 'invalid-email' | 'too-large' | 'limit' | 'locked' | 'failed'

/** A member's role in a shared Workspace or chat: `owner` manages admins and members, `admin` members; every member works in it. */
export type TogetherRole = 'owner' | 'admin' | 'member'

/** A Workspace shared to work on together, as the Work together dialog shows it. */
export interface TogetherProject {
  readonly projectId: string
  /** The reader's role. */
  readonly role: TogetherRole
  /** The reader's own member id among {@link TogetherProject.members}. */
  readonly self: string
  /** Every member, the owner first. */
  readonly members: readonly { readonly userId: string; readonly name: string; readonly role: TogetherRole }[]
  /** Invitations not answered yet, oldest first; listed to the owner and admins only. */
  readonly invites: readonly { readonly offerId: string; readonly email: string; readonly role: Exclude<TogetherRole, 'owner'> }[]
}

/** Why a Work together change was refused. `busy`: the chat runs a turn, so it cannot be shared until the turn ends. */
export type TogetherFailure = 'invalid-email' | 'already-member' | 'not-allowed' | 'limit' | 'locked' | 'busy' | 'failed'

/** What the Work together dialog shares: a whole Workspace, or one chat outside any shared Workspace. */
export type TogetherTarget =
  | { readonly kind: 'workspace'; readonly workspaceId: WorkspaceId }
  /** `title` names the chat's project and folder once the chat is shared. */
  | { readonly kind: 'chat'; readonly sessionId: SessionId; readonly title: string }

/** The Work together dialog's Host actions; every change answers the project after it, or why it was refused. */
export interface WorkTogether {
  /**
   * The shared project made from a Workspace of the reader's, or the project a chat is shared in.
   * @returns the project, null while the Workspace or chat is not shared, or why it could not be read.
   */
  load: (target: TogetherTarget) => Promise<TogetherProject | null | TogetherFailure>
  /**
   * Invite an email address with a role; both people get a mail. Without `projectId` the Workspace or chat is shared
   * first, and sharing a chat moves it into its project under a new id, which the open chat follows.
   * @param projectId - the project the dialog already shows, so the target is not shared again.
   * @returns the project, or why the invitation was refused.
   */
  invite: (
    target: TogetherTarget, email: string, role: Exclude<TogetherRole, 'owner'>, projectId: string | undefined,
  ) => Promise<TogetherProject | TogetherFailure>
  /**
   * Change a member's role.
   * @returns the project, or why the change was refused.
   */
  setRole: (projectId: string, userId: string, role: Exclude<TogetherRole, 'owner'>) => Promise<TogetherProject | TogetherFailure>
  /**
   * Cancel an invitation that its recipient has not answered yet.
   * @returns the project, or why the cancellation was refused.
   */
  cancelInvite: (projectId: string, offerId: string) => Promise<TogetherProject | TogetherFailure>
  /**
   * Remove a member, or leave by naming the reader.
   * @returns the project, null once the reader left, or why the removal was refused.
   */
  remove: (projectId: string, userId: string) => Promise<TogetherProject | null | TogetherFailure>
  /**
   * Offer a shared Workspace the reader owns to another of its members, who owns the project and the reader's apps in it
   * once they accept, while the reader stays as an admin.
   * @returns `sent`, or why the transfer was not sent.
   */
  handOver: (workspaceId: WorkspaceId, memberId: string) => Promise<'sent' | TogetherFailure>
  /**
   * Make chats of a shared Workspace chats of its project, in place; a chat open now stays open.
   * @returns how many chats the Host refused, such as one running a turn; they stay the reader's own.
   */
  shareChats: (workspaceId: WorkspaceId, sessionIds: readonly SessionId[]) => Promise<number>
}

/**
 * Browser-private injected share (arrives via the register inject factory).
 * Data reads use the global framework hooks; these are the Host actions the
 * region drives.
 */
export type WorkspaceBrowserInjected = {
  hooks: {
    /**
     * Fixed Host facts, reached through a hook rather than injected as values:
     * the renderer memoizes an entry's inject result for the registration's
     * lifetime, so facts read there would freeze at whatever the first render
     * saw. Select the field the surface needs (`info => info.home`).
     */
    hostInfo: HostObservable<RemoteHostFacts>
    /** Rename or delete dialog requested by a surface outside this region, or null. */
    sessionDialogRequest: HostObservable<SessionDialogRequest | null>
    /** Workspaces a pending New Session choice offers, or null. */
    workspaceChoiceRequest: HostObservable<readonly SessionMoveTarget[] | null>
  }
  /**
   * Start a New Session: reuse-or-create its blank Session in an explicit
   * Workspace and open it; without an explicit workspace, inherit the current
   * Session Workspace, then the recent Workspace, or clear into the New Session
   * view.
   *
   * Reuse comes first on purpose: a chat nobody has prompted yet holds whatever
   * was drafted in it, so a New Session action taken while that text is unsent
   * returns to the same chat instead of stranding the text behind a second one.
   * @param workspaceId - Workspace to start in; absent resolves by that policy.
   */
  startSession: (workspaceId?: WorkspaceId) => void
  /** Start and open a New Session only the reader sees in a Workspace linked to a shared project. */
  startPrivateSession: (workspaceId: WorkspaceId) => void
  /**
   * Address a New Session link publishes for the open the browser owns — a
   * middle click, "Open link in new window", a copied address. A plain press
   * runs `startSession` instead, so this is what those produce, not what a
   * plain press opens.
   */
  newSessionHref: () => { href: string; sessionId: SessionId }
  /** Open a real Session. */
  open: (sessionId: SessionId) => void
  /** Rename a Session (explicit user title; resolves on host acceptance). */
  renameSession: (sessionId: SessionId, title: string) => Promise<void>
  /** Clear the pending dialog request once this region's dialog is open. */
  clearSessionDialogRequest: () => void
  /** Clear the pending Workspace choice once this region's dialog is open. */
  clearWorkspaceChoiceRequest: () => void
  /**
   * Report the Workspace groups in the order the browser shows them, top to bottom, so other surfaces that list
   * Workspaces, such as the Session menu's Move to workspace, list them the same way.
   * @param workspaceIds - every listed Workspace in display order.
   */
  publishGroupOrder: (workspaceIds: readonly WorkspaceId[]) => void
  /** Rename a Host Workspace (rejects on name conflict; resolves on durability). */
  renameWorkspace: (workspaceId: WorkspaceId, title: string) => Promise<void>
  /** Delete only a Host Workspace registration; directory and Session logs remain. */
  deleteWorkspace: (workspaceId: WorkspaceId) => Promise<void>
  /** Ask for a folder of this device and give it to a Workspace that has none here. */
  bindWorkspace: (workspaceId: WorkspaceId) => void
  /** Whether this deployment can send a copy of a Workspace to another person; without it the menu has no Send a copy row. */
  canSendCopy: () => boolean
  /**
   * Send a copy of a folder Workspace's files to an email address, with transcripts of the picked chats.
   * @returns `sent`, or why the copy was not sent.
   */
  sendCopy: (workspaceId: WorkspaceId, email: string, chats: readonly SessionId[]) => Promise<SendCopyOutcome>
  /**
   * Offer a folder Workspace, with the sites and data of the apps in it, to an email address; once accepted the
   * Workspace goes to the Trash; transcripts of the picked chats go with it. Offered wherever
   * {@link WorkspaceBrowserInjected.canSendCopy} holds.
   * @returns `sent`, or why the transfer was not sent.
   */
  transfer: (workspaceId: WorkspaceId, email: string, chats: readonly SessionId[]) => Promise<SendCopyOutcome>
  /** Work together on a folder Workspace; offered wherever {@link WorkspaceBrowserInjected.canSendCopy} holds. */
  together: WorkTogether
  /** Ask the Host for a Workspace's files now, such as after the user accepts to install Git. */
  getWorkspaceFiles: (workspaceId: WorkspaceId) => void
  /** List a Workspace's files that two devices changed differently. */
  listConflicts: (workspaceId: WorkspaceId) => Promise<readonly WorkspaceConflictView[]>
  /** Keep one version of a conflicting file; `copy` names the conflict's other version. */
  resolveConflict: (workspaceId: WorkspaceId, copy: string, keep: 'this' | 'other') => Promise<void>
  /**
   * Reorder a Workspace in the durable registry display order.
   * Omitted anchor appends to the end.
   */
  insertWorkspaceBefore: (workspaceId: WorkspaceId, beforeWorkspaceId?: WorkspaceId) => Promise<void>
  /**
   * Permanently delete a Session and everything recorded about it on every device of the account; deleting the
   * current Session opens a new chat in its place. A Session whose app is published is not deleted: the promise
   * resolves to those apps' addresses, and to undefined once the delete was asked.
   */
  deleteSession: (sessionId: SessionId) => Promise<readonly string[] | undefined>
  /**
   * Move a Session to the Trash; moving the current Session opens a new chat in its place. A Session whose app is
   * published stays where it is: the promise resolves to those apps' addresses, and to undefined once it moved.
   */
  trashSession: (sessionId: SessionId) => Promise<readonly string[] | undefined>
  /** Take a Session out of the Trash. */
  restoreSession: (sessionId: SessionId) => Promise<void>
  /** Move a Workspace and its Sessions to the Trash. */
  trashWorkspace: (workspaceId: WorkspaceId) => Promise<void>
  /** Take a Workspace out of the Trash. */
  restoreWorkspace: (workspaceId: WorkspaceId) => Promise<void>
  /** Delete everything in the Trash for good. */
  emptyTrash: () => Promise<void>
  /**
   * Reorder a session inside its Workspace account (DOM-insertBefore
   * semantics: omitted anchor appends to the end). The view refreshes from
   * the Host response/changed frame; failures leave the order unchanged.
   */
  insertSessionBefore: (workspaceId: WorkspaceId, sessionId: SessionId, beforeSessionId?: SessionId) => Promise<void>
}

/**
 * Full browser props: shell owner share + the shared viewing store + injected
 * actions + the locale seat.
 */
export type WorkspaceBrowserProps =
  PropsRuntime<'sidebar.workspaces'>
  & PropsStore<ReturnType<typeof createWorkspaceViewStore>>
  & Omit<WorkspaceBrowserInjected, 'hooks'>
  & PropsHooks<WorkspaceBrowserInjected['hooks']>
  & PropsLocale<'workspace'>

/**
 * Search-control injected share (arrives via the register inject factory):
 * the Host search the popup runs and the Session it opens.
 */
export type WorkspaceHeaderSearchInjected = {
  /** Open a real Session, optionally revealing an exact matched event. */
  open: (sessionId: SessionId, matchSeq?: SessionSeq) => void
  /**
   * Search current visible conversation messages. The Host fixes the result
   * bound; `hasMore` means the query needs narrowing.
   */
  searchSessions: (
    query: string,
    signal: AbortSignal,
  ) => Promise<{ items: readonly SessionSearchResultItem[]; hasMore: boolean }>
  /** Maximum number of rows the popup renders, for recent Sessions and for one search. */
  searchResultLimit: number
}

/**
 * Full search-control props: the shell's empty owner share + injected search
 * actions + the locale seat. The popup reads Sessions and Workspaces through
 * the global hooks the owner share carries.
 */
export type WorkspaceHeaderSearchProps =
  PropsRuntime<'sidebar.header.leading'>
  & WorkspaceHeaderSearchInjected
  & PropsLocale<'workspace'>

/**
 * Header-controls injected share (arrives via the register inject factory):
 * the two Host actions the cluster drives plus this surface's picking
 * occupancy.
 */
export type WorkspaceHeaderActionsInjected = DirectoryPickingInjected & {
  /**
   * Start a New Session in a Workspace: reuse-or-create its blank session and
   * open it.
   */
  startSession: (workspaceId?: WorkspaceId) => void
  /** Adopt a picked host directory as a real Workspace before targeting a Session. */
  createWorkspace: (input: { path: string } | { title: string }) => Promise<WorkspaceView>
}

/**
 * Full header slot props: the shell's empty owner share + the shared viewing
 * store + injected actions + the locale seat.
 */
export type WorkspaceHeaderActionsProps =
  PropsRuntime<'sidebar.header.action'>
  & PropsRenderSlots<'sidebar.header.action.directoryFlow'>
  & PropsStore<ReturnType<typeof createWorkspaceViewStore>>
  & Omit<WorkspaceHeaderActionsInjected, 'hooks'>
  & PropsHooks<WorkspaceHeaderActionsInjected['hooks']>
  & PropsLocale<'workspace'>

/**
 * Picker-private injected share. Pick semantics remain in the owner's onPick
 * callback; this callback creates only the real Host Workspace. A type alias
 * supplies the implicit index signature required by the registry.
 */
export type WorkspacePickerInjected = DirectoryPickingInjected & {
  /** Adopt a picked host directory as a real Workspace before targeting a Session. */
  createWorkspace: (input: { path: string } | { title: string }) => Promise<WorkspaceView>
}

/**
 * Full picker props: the owner share plus the creation callback and the
 * locale seat. The two picker holes (blank-session hero / New-Session view)
 * share one owner currency, so one composed type serves both registrations.
 */
export type WorkspacePickerProps =
  PropsRuntime<'conversation.hero.workspace'>
  & PropsRenderSlots<'conversation.hero.workspace.directoryFlow'>
  & Omit<WorkspacePickerInjected, 'hooks'>
  & DirectoryPickingHooks
  & PropsLocale<'workspace'>
