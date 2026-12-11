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
export interface ProjectOfferAcceptValue {
  /** The folder workspace the project was imported into. */
  readonly workspaceId: WorkspaceId
}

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
  /** The Aeven API could not be reached or answered unexpectedly. */
  | 'unavailable'

/** A refused call. */
export interface ProjectOfferRejected {
  readonly ok: false
  readonly error: { readonly code: ProjectOfferFailureCode }
}

/** Every `projectOffer` call settles to its value or a refusal. */
export type ProjectOfferResult<T> = { readonly ok: true; readonly value: T } | ProjectOfferRejected
