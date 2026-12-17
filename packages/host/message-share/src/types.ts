/**
 * Request, value, and failure vocabulary of the `messageShare` Remote.
 * @module @aeven/host-message-share/types
 */

import type { Branded } from '@aeven/brand'
import type { MessageId } from '@aeven/llm/brand'
import type { SessionId } from '@aeven/session/types'

/** Opaque id of one public share link, assigned by the Aeven API. */
export type MessageShareId = Branded<'MessageShareId'>

/** Opaque position after which the next page of links starts. */
export type MessageShareCursor = Branded<'MessageShareCursor'>

/** One public link the signed-in account created. */
export interface MessageShareLink {
  /** The link's id. */
  readonly shareId: MessageShareId
  /** Public URL anyone holding it can open. */
  readonly url: string
  /**
   * Public URL of the card the link unfurls with, as the API stored it for the link's current snapshot; absent from
   * an API that names none.
   */
  readonly card?: string
  /** What the link shows: one assistant message, or one file of a conversation's workspace. */
  readonly kind: 'message' | 'file'
  /** Title shown on the public page and in the link list: the opening of the response, or the file's name. */
  readonly title: string
  /** Session the shared message or file belongs to. */
  readonly sessionId: SessionId
  /** The shared assistant message; for a file link, the key the Host gave the file. */
  readonly messageId: MessageId
  /** The shared file's name, media type and size in bytes, on a file link. */
  readonly file?: MessageShareFile
  /** Creation time in Unix epoch milliseconds. */
  readonly createdAt: number
  /** Time the published snapshot was last replaced, in Unix epoch milliseconds. */
  readonly updatedAt: number
}

/** Publish one finalized assistant message, or refresh the link it already has. */
export interface MessageShareCreateRequest {
  /** Persisted Session that owns the message. */
  readonly sessionId: SessionId
  /** Finalized assistant message to publish. */
  readonly messageId: MessageId
}

/** The file a file link shows. */
export interface MessageShareFile {
  /** The file's name, as the public page titles it. */
  readonly name: string
  /** Media type the public page chooses its viewer by. */
  readonly mediaType: string
  /** Size in bytes. */
  readonly size: number
}

/** Publish one file of a conversation's workspace, or refresh the link it already has. */
export interface MessageShareFileRequest {
  /** Session whose workspace holds the file. */
  readonly sessionId: SessionId
  /** Workspace-relative or absolute path of the file. */
  readonly path: string
  /**
   * Attachment id of the file's stored copy, which the Session's log cites; shared when the workspace holds no file at
   * `path`, such as a generated clip or a file made on another device.
   */
  readonly copy?: string | undefined
}

/** Ask which workspace files already have a link. */
export interface MessageShareFileLinksRequest {
  /** The files, each by Session and path. */
  readonly files: readonly MessageShareFileRequest[]
}

/** One workspace file's existing link. */
export interface MessageShareFileLink {
  /** Session whose workspace holds the file, as the request named it. */
  readonly sessionId: SessionId
  /** Path of the file, as the request named it. */
  readonly path: string
  /** The file's link. */
  readonly link: MessageShareLink
}

/** The requested files that already have a link; a file without one is left out. */
export interface MessageShareFileLinksValue {
  readonly links: readonly MessageShareFileLink[]
}

/** One assistant message's existing link. */
export interface MessageShareMessageLinkValue {
  /** The message's link, or null when the message has none. */
  readonly link: MessageShareLink | null
}

/** The card a message's or file's link unfurls with, drawn before the link exists. */
export interface MessageSharePreview {
  /** Media type of `data`. */
  readonly mediaType: 'image/png'
  /** The PNG bytes, base64-encoded. */
  readonly data: string
}

/** Read one page of the account's links, newest first. */
export interface MessageShareListRequest {
  /** `nextCursor` of the previous page; absent for the first page. */
  readonly cursor?: MessageShareCursor
}

/** One page of the account's links. */
export interface MessageShareListValue {
  /** Links on this page, newest first. */
  readonly items: readonly MessageShareLink[]
  /** Cursor of the next page, or `null` on the last page. */
  readonly nextCursor: MessageShareCursor | null
}

/** Delete one of the account's links. */
export interface MessageShareDeleteRequest {
  /** The link to delete. */
  readonly shareId: MessageShareId
}

/** Outcome of deleting one link. */
export interface MessageShareDeleteValue {
  /** The public page now answers that the link no longer exists. */
  readonly removed: true
}

/** Outcome of deleting every link of the account. */
export interface MessageShareDeleteAllValue {
  /** How many links were deleted. */
  readonly removed: number
}

/**
 * Why a share operation was refused.
 * - `signed-out`: no Aeven account is signed in, or its session expired.
 * - `session-not-found`: the Session is not persisted or belongs to another account.
 * - `target-not-found`: the message is not a finalized assistant message of the Session, or the path holds no file.
 * - `too-large`: the response or its images, or the file, exceed what a share may hold.
 * - `share-limit`: the account holds as many links as it may.
 * - `not-found`: the link does not exist or belongs to another account.
 * - `unavailable`: the Aeven API could not be reached or failed.
 */
export type MessageShareFailureCode =
  | 'signed-out'
  | 'session-not-found'
  | 'target-not-found'
  | 'too-large'
  | 'share-limit'
  | 'not-found'
  | 'unavailable'

/** One refused share operation. */
export interface MessageShareFailure {
  readonly code: MessageShareFailureCode
}

/** Successful share operation. */
export interface MessageShareSuccess<T> {
  readonly ok: true
  readonly value: T
}

/** Refused share operation. */
export interface MessageShareRejected {
  readonly ok: false
  readonly error: MessageShareFailure
}

/** Settled share operation. */
export type MessageShareResult<T> = MessageShareSuccess<T> | MessageShareRejected

/** Name of the settings namespace holding each account's share preferences. */
export type MessageShareSettingsNamespace = 'message-share'

/** One account's share preferences. */
export interface MessageShareSettings {
  /** Whether a published page also shows the person's message that led to the reply. */
  includePrompt: boolean
}
