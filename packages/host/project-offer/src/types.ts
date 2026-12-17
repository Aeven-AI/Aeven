/**
 * Request, value, and failure vocabulary of the `projectOffer` Remote.
 * @module @aeven/host-project-offer/types
 */

import type { Branded } from '@aeven/brand'
import type { SessionId } from '@aeven/session/types'
import type { WorkspaceId } from '@aeven/workspace/types'

/** Opaque id of one project offer, assigned by the Aeven API. */
export type ProjectOfferId = Branded<'ProjectOfferId'>

/** Opaque id of one notification, as the Aeven API lists it. */
export type ProjectNotificationId = Branded<'ProjectNotificationId'>

/** Opaque id of one shared project, assigned by the Aeven API. */
export type SharedProjectId = Branded<'SharedProjectId'>

/** Opaque id of an Æven account, as the Aeven API names a project's members. */
export type ProjectMemberId = Branded<'ProjectMemberId'>

/** Send a copy of a folder workspace to an email address. */
export interface ProjectOfferSendCopyRequest {
  /** The folder workspace to copy. */
  readonly workspaceId: WorkspaceId
  /** The recipient's email address. */
  readonly email: string
  /** Chats of the workspace whose transcripts travel with the copy, as read-only files; none when absent. */
  readonly chats?: readonly SessionId[]
}

/** Outcome of sending a copy. */
export interface ProjectOfferSendCopyValue {
  /** The offer. */
  readonly offerId: ProjectOfferId
  /** Whether the Aeven API handed the offer mail to its mail server. */
  readonly mailed: boolean
}

/**
 * Transfer a folder workspace, with the app sites and databases of the apps in it, to an email address; or a shared
 * workspace the caller owns to one of its members, who takes the project over with the caller's apps linked to it,
 * their secrets included, while the caller stays in it as an admin.
 */
export type ProjectOfferTransferRequest = ProjectOfferSendCopyRequest | ProjectHandOverRequest

/** Transfer a shared workspace the caller owns to one of its other members. */
export interface ProjectHandOverRequest {
  /** The shared folder workspace. */
  readonly workspaceId: WorkspaceId
  /** The member who takes the project over. */
  readonly memberId: ProjectMemberId
}

/** Outcome of offering a transfer. */
export type ProjectOfferTransferValue = ProjectOfferSendCopyValue

/** What an offer gives its recipient. */
export type ProjectOfferKind =
  /** A copy of the project; the apps in it get new, empty databases. */
  | 'copy'
  /**
   * The project itself: its apps keep their sites, addresses and data, and the sender's workspace goes to the Trash; for
   * a shared project, its ownership, which a member takes over while the sender stays as an admin.
   */
  | 'transfer'
  /** An invitation to work on a shared project together; accepting makes the recipient a member. */
  | 'invite'

/** What a member of a shared project may do. */
export type ProjectRole =
  /** Made the project; manages admins and members, and is the one member who cannot leave or be removed. */
  | 'owner'
  /** Manages members. */
  | 'admin'
  /** Works on the project's files, app and chats, as every member does. */
  | 'member'

/** A role an invitation or a role change can give. */
export type ProjectGrantedRole = Exclude<ProjectRole, 'owner'>

/** What a shared project shares. */
export type ProjectKind =
  /** A folder workspace with its files, its app and its chats. */
  | 'workspace'
  /** One chat, with a folder of its own that the chat's files go in. */
  | 'chat'

/** Share one of the caller's folder workspaces as a project to work on together. */
export interface ProjectShareRequest {
  readonly workspaceId: WorkspaceId
}

/** Outcome of sharing a workspace. */
export interface ProjectShareValue {
  readonly projectId: SharedProjectId
}

/** Share one of the caller's own chats with other people, outside any shared workspace. */
export interface ProjectShareChatRequest {
  readonly sessionId: SessionId
  /** The chat's title, which names the project and the chat's folder. */
  readonly title: string
}

/** Outcome of sharing a chat. */
export interface ProjectShareChatValue {
  readonly projectId: SharedProjectId
  /**
   * The shared chat. Sharing moves a chat into its project under a new id, the way moving a chat to another workspace
   * does; a chat shared already keeps its id.
   */
  readonly sessionId: SessionId
}

/** Ask whether one chat can be shared on its own. */
export interface ProjectChatSharingRequest {
  readonly sessionId: SessionId
}

/** Whether one chat can be shared on its own, and the project it is shared in already. */
export interface ProjectChatSharingValue {
  /**
   * Whether the caller may open the chat's sharing: a chat of its own outside every shared project, or a shared chat
   * whose project it owns or administers. A chat of a shared workspace is shared with the workspace instead.
   */
  readonly shareable: boolean
  /** The chat's project when the chat is shared already, else null. */
  readonly projectId: SharedProjectId | null
}

/** Invite an email address to a shared project. */
export interface ProjectInviteRequest {
  readonly projectId: SharedProjectId
  readonly email: string
  readonly role: ProjectGrantedRole
}

/** Outcome of an invitation. */
export type ProjectInviteValue = ProjectOfferSendCopyValue

/** One member of a shared project. */
export interface ProjectMember {
  readonly userId: ProjectMemberId
  /** The member's display name, or address when it has none. */
  readonly name: string
  /** Stored path of the member's picture, which the page's media origin serves, or `null` while it has none. */
  readonly image: string | null
  readonly role: ProjectRole
}

/** One shared project the caller is a member of. */
export interface SharedProject {
  readonly projectId: SharedProjectId
  readonly title: string
  /** The owner's workspace the project was made from, as the owner's Host names it. */
  readonly workspaceId: string
  /**
   * The caller's workspace on this Host that the project is linked to, null while none is. Unlike `workspaceId` it names
   * the caller's own copy, also after the project changed owners.
   */
  readonly linkedWorkspaceId: WorkspaceId | null
  /** The shared chat of a project that shares one, null until it arrived on this Host and for a shared workspace. */
  readonly sessionId: SessionId | null
  /** What the project shares. */
  readonly kind: ProjectKind
  /** The caller's role. */
  readonly role: ProjectRole
  /** The caller's own member id among {@link SharedProject.members}. */
  readonly self: ProjectMemberId
  readonly members: readonly ProjectMember[]
  /** Invitations not answered yet, oldest first; listed to the owner and admins only. */
  readonly invites: readonly ProjectInvite[]
  /** Whether this device holds the project key, so the project's documents sync here. */
  readonly syncing: boolean
}

/** The caller's shared projects. */
export interface ProjectListValue {
  readonly projects: readonly SharedProject[]
}

/** Change a member's role. */
export interface ProjectSetRoleRequest {
  readonly projectId: SharedProjectId
  readonly userId: ProjectMemberId
  readonly role: ProjectGrantedRole
}

/** An invitation to a shared project that its recipient has not answered yet. */
export interface ProjectInvite {
  readonly offerId: ProjectOfferId
  /** The address the invitation went to. */
  readonly email: string
  /** The role accepting gives. */
  readonly role: ProjectGrantedRole
}

/** Cancel an invitation to a shared project that its recipient has not answered yet. */
export interface ProjectCancelInviteRequest {
  readonly offerId: ProjectOfferId
}

/** Remove a member from a shared project, or leave it by naming the caller. */
export interface ProjectRemoveMemberRequest {
  readonly projectId: SharedProjectId
  readonly userId: ProjectMemberId
}

/** What one notification is about. */
export type ProjectNotificationKind =
  /** Another account offered the caller a project. */
  | 'offer'
  /** The recipient of one of the caller's offers accepted it. */
  | 'accepted'
  /** The recipient of one of the caller's offers declined it. */
  | 'declined'
  /** Another member mentioned the caller in a shared project's chat. */
  | 'mention'

/** One notification in the avatar menu. */
export type ProjectNotification = ProjectOfferNotification | ProjectMentionNotification

/** A notification about an offer: one the caller received, or an answer to one it sent. */
export interface ProjectOfferNotification {
  /** The notification's id, for {@link ProjectOfferMarkReadRequest}. */
  readonly id: ProjectNotificationId
  readonly kind: Exclude<ProjectNotificationKind, 'mention'>
  /** When the offer was sent or answered, in Unix epoch milliseconds. */
  readonly at: number
  /** Whether the caller marked it read. */
  readonly read: boolean
  /** The other account's name: the sender of an offer, or the recipient who answered. */
  readonly from: string
  /** The project's name. */
  readonly title: string
  /** The offer it is about. */
  readonly offerId: ProjectOfferId
  /** What the offer gives. */
  readonly offerKind: ProjectOfferKind
  /** For an invitation, what the project shares; null for a copy or a transfer. */
  readonly projectKind: ProjectKind | null
}

/** Another member mentioned the caller in a message of a shared project's chat. */
export interface ProjectMentionNotification {
  /** The notification's id, for {@link ProjectOfferMarkReadRequest}. */
  readonly id: ProjectNotificationId
  readonly kind: 'mention'
  /** When the message was written, in Unix epoch milliseconds. */
  readonly at: number
  /** Whether the caller marked it read. */
  readonly read: boolean
  /** The name of the member who wrote the message. */
  readonly from: string
  /** The chat's title when the message was written; empty when it had none. */
  readonly title: string
  /** The chat. */
  readonly sessionId: SessionId
  /** The chat's project. */
  readonly projectId: SharedProjectId
}

/** The chat whose members the `@` menu offers. */
export interface ProjectChatMembersRequest {
  readonly sessionId: SessionId
}

/** The members of a shared project's chat, as the `@` menu offers them. */
export interface ProjectChatMembersValue {
  /** The caller's member id; null when the chat belongs to no shared project the caller is in. */
  readonly self: ProjectMemberId | null
  /** The project's members with their names, the caller included; empty for a chat of no shared project. */
  readonly members: readonly { readonly userId: ProjectMemberId; readonly name: string }[]
}

/** The caller's notifications. */
export interface ProjectNotificationsValue {
  /** Newest first. */
  readonly items: readonly ProjectNotification[]
  /** How many are unread. */
  readonly unread: number
}

/** Mark notifications read. */
export interface ProjectOfferMarkReadRequest {
  readonly ids: readonly ProjectNotificationId[]
}

/** Accept or decline one offer addressed to the caller. */
export interface ProjectOfferAnswerRequest {
  readonly offerId: ProjectOfferId
}

/** Outcome of accepting an offer. */
export type ProjectOfferAcceptValue =
  /**
   * A copy or a transfer: the folder workspace the project was imported into, and the chat that opens it, in which
   * Æven introduces the project; no chat when this Host cannot start one.
   */
  | { readonly workspaceId: WorkspaceId; readonly sessionId?: SessionId }
  /** An invitation, or a transfer of a shared project: the shared project the caller joined or took over. */
  | { readonly projectId: SharedProjectId }

/** Outcome of declining an offer. */
export interface ProjectOfferDeclineValue {
  readonly declined: true
}

/** Why a `projectOffer` call was refused. */
export type ProjectOfferFailureCode =
  /** No signed-in account acts on the call, or the Aeven API refused its token. */
  | 'signed-out'
  /** This device cannot read the account's key yet, such as an account protected by a passkey that is not unlocked. */
  | 'locked'
  /** The workspace is not one of the caller's folder workspaces with a directory on this device. */
  | 'workspace-not-found'
  /** The email address is malformed, or is the caller's own. */
  | 'invalid-email'
  /** The project exceeds what one offer may hold. */
  | 'too-large'
  /** The account has too many unanswered offers, or sent too many today. */
  | 'limit'
  /** The offer is gone: answered, cancelled, or never addressed to the caller. */
  | 'offer-not-found'
  /** The sender's devices have not sealed the offer to the caller's key yet; it opens once one of them is on. */
  | 'waiting-for-sender'
  /** Accepting the transfer would give the account more app databases than it may hold. */
  | 'database-limit'
  /**
   * The caller's role in the shared project does not allow the change: a transfer of a shared workspace by anyone but
   * its owner, to an account that is no longer a member, or accepted after the sender stopped owning it.
   */
  | 'not-allowed'
  /** The invited address already belongs to a member of the project. */
  | 'already-member'
  /** The shared project is gone, or the caller is not one of its members. */
  | 'project-not-found'
  /** The chat is not one the caller may share on its own: another account's, or a chat of a shared workspace. */
  | 'session-not-found'
  /** The chat is running a turn, here or on another device; it can be shared once the turn ends. */
  | 'busy'
  /** The Aeven API could not be reached or answered unexpectedly. */
  | 'unavailable'

/** A refused call. */
export interface ProjectOfferRejected {
  readonly ok: false
  readonly error: { readonly code: ProjectOfferFailureCode }
}

/** Every `projectOffer` call settles to its value or a refusal. */
export type ProjectOfferResult<T> = { readonly ok: true; readonly value: T } | ProjectOfferRejected

/** The files of a received copy, as the chat that opens it records them. */
export interface ProjectOfferReceivedEventData {
  /** Who sent the copy, by the name the Aeven API gives. */
  readonly from: string
  /** The project's title. */
  readonly title: string
  /** The received documents and app pages, relative to the chat's folder. */
  readonly files: readonly string[]
}

declare module '@aeven/session/types' {
  interface SessionEventMap {
    /**
     * The documents and app pages of the copy or transfer this chat opens, which Created lists under the chat.
     * Log-only: it never enters the model surface or derived history.
     */
    'project-offer/received': ProjectOfferReceivedEventData
  }
}
