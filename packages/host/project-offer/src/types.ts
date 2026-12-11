/**
 * Request, value, and failure vocabulary of the `projectOffer` Remote.
 * @module @aeven/host-project-offer/types
 */

import type { Branded } from '@aeven/brand'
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
}

/** Outcome of sending a copy. */
export interface ProjectOfferSendCopyValue {
  /** The offer. */
  readonly offerId: ProjectOfferId
  /** Whether the Aeven API handed the offer mail to its mail server. */
  readonly mailed: boolean
}

/** Transfer a folder workspace, with the app sites and databases of the apps in it, to an email address. */
export type ProjectOfferTransferRequest = ProjectOfferSendCopyRequest

/** Outcome of offering a transfer. */
export type ProjectOfferTransferValue = ProjectOfferSendCopyValue

/** What an offer gives its recipient. */
export type ProjectOfferKind =
  /** A copy of the project; the apps in it get new, empty databases. */
  | 'copy'
  /** The project itself: its apps keep their sites, addresses and data, and the sender's workspace goes to the Trash. */
  | 'transfer'
  /** An invitation to work on a shared project together; accepting makes the recipient a member. */
  | 'invite'

/** What a member of a shared project may do. */
export type ProjectRole =
  /** Made the project; manages admins and members, and is the one member who cannot leave or be removed. */
  | 'owner'
  /** Manages members who edit or view. */
  | 'admin'
  /** Changes the project's files, app and chats. */
  | 'edit'
  /** Reads the project. */
  | 'view'

/** A role an invitation or a role change can give. */
export type ProjectGrantedRole = Exclude<ProjectRole, 'owner'>

/** Share one of the caller's folder workspaces as a project to work on together. */
export interface ProjectShareRequest {
  readonly workspaceId: WorkspaceId
}

/** Outcome of sharing a workspace. */
export interface ProjectShareValue {
  readonly projectId: SharedProjectId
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
  /** Absolute URL of the member's picture, or `null` while it has none. */
  readonly image: string | null
  readonly role: ProjectRole
}

/** One shared project the caller is a member of. */
export interface SharedProject {
  readonly projectId: SharedProjectId
  readonly title: string
  /** The owner's workspace the project was made from, as the owner's Host names it. */
  readonly workspaceId: string
  /** The caller's role. */
  readonly role: ProjectRole
  /** The caller's own member id among {@link SharedProject.members}. */
  readonly self: ProjectMemberId
  readonly members: readonly ProjectMember[]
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

/** One notification in the avatar menu. */
export interface ProjectNotification {
  /** The notification's id, for {@link ProjectOfferMarkReadRequest}. */
  readonly id: ProjectNotificationId
  readonly kind: ProjectNotificationKind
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
  /** A copy or a transfer: the folder workspace the project was imported into. */
  | { readonly workspaceId: WorkspaceId }
  /** An invitation: the shared project the caller joined. */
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
  /** The caller's role in the shared project does not allow the change. */
  | 'not-allowed'
  /** The invited address already belongs to a member of the project. */
  | 'already-member'
  /** The shared project is gone, or the caller is not one of its members. */
  | 'project-not-found'
  /** The Aeven API could not be reached or answered unexpectedly. */
  | 'unavailable'

/** A refused call. */
export interface ProjectOfferRejected {
  readonly ok: false
  readonly error: { readonly code: ProjectOfferFailureCode }
}

/** Every `projectOffer` call settles to its value or a refusal. */
export type ProjectOfferResult<T> = { readonly ok: true; readonly value: T } | ProjectOfferRejected
