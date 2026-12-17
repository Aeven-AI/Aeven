/**
 * Client of the Aeven API's `/api/shares` routes.
 *
 * Every call carries the signed-in user's own Aeven access token, so the API files each
 * link under that account and lists and deletes only that account's links.
 * @module @aeven/host-message-share/api
 */

import { Buffer } from 'node:buffer'
import { z } from 'zod'
import type { MessageId } from '@aeven/llm/brand'
import type { SessionId } from '@aeven/session/types'
import type { ShareSnapshot } from './snapshot.ts'
import type {
  MessageShareCursor, MessageShareFailureCode, MessageShareId, MessageShareLink, MessageShareListValue,
} from './types.ts'

const linkSchema = z.object({
  shareId: z.string().min(1).transform(value => value as MessageShareId),
  url: z.url(),
  card: z.url().optional(),
  // An API without file links names no kind; every link it holds shows a message.
  kind: z.enum(['message', 'file']).default('message'),
  title: z.string(),
  sessionId: z.string().min(1).transform(value => value as SessionId),
  messageId: z.string().min(1).transform(value => value as MessageId),
  file: z.object({ name: z.string(), mediaType: z.string(), size: z.number() }).optional(),
  createdAt: z.number(),
  updatedAt: z.number(),
}).transform(({ file, card, ...link }) => ({ ...link, ...card === undefined ? {} : { card }, ...file === undefined ? {} : { file } }))

const listSchema = z.object({
  items: z.array(linkSchema),
  nextCursor: z.string().min(1).transform(value => value as MessageShareCursor).nullable(),
})

const lookupSchema = z.object({ items: z.array(linkSchema) })

const removedSchema = z.object({ removed: z.literal(true) })
const removedCountSchema = z.object({ removed: z.number().int().nonnegative() })

/** A refused API call; `code` is the share failure it maps to. */
export class ShareApiError extends Error {
  /** @param code - the share failure code. */
  constructor(readonly code: MessageShareFailureCode) {
    super(`aeven shares api: ${code}`)
    this.name = 'ShareApiError'
  }
}

/** Settings for one {@link ShareApi}. */
export interface ShareApiOptions {
  /** Aeven API origin, such as `http://localhost:9000`. */
  readonly apiUrl: string
  /** Budget for one call. */
  readonly timeoutMs: number
  /** The user's current Aeven access token, or undefined when that user has no live session. */
  readonly sessionToken: (owner: string) => Promise<string | undefined>
}

/** Calls `/api/shares` as one signed-in user. */
export class ShareApi {
  /** @param options - API origin, call budget, and the per-user token source. */
  constructor(private readonly options: ShareApiOptions) {}

  /**
   * Publish a snapshot, or refresh the link the message already has.
   * @param owner - the signed-in account.
   * @param target - Session and message the snapshot came from.
   * @param snapshot - the published content.
   * @returns the link.
   */
  async create(
    owner: string,
    target: { readonly sessionId: SessionId; readonly messageId: MessageId },
    snapshot: ShareSnapshot,
  ): Promise<MessageShareLink> {
    return linkSchema.parse(await this.call(owner, 'POST', '/api/shares', {
      sessionId: target.sessionId,
      messageId: target.messageId,
      title: snapshot.title,
      prompt: snapshot.prompt,
      response: snapshot.response,
      images: snapshot.images.map(image => ({ mediaType: image.mediaType, data: Buffer.from(image.data).toString('base64') })),
    }))
  }

  /**
   * Publish one file, or refresh the link the file already has.
   * @param owner - the signed-in account.
   * @param target - Session the file belongs to, the key the Host gave the file, its name and media type, and for a web
   * page the address of its running app.
   * @param bytes - the file's content.
   * @param picture - the file's picture, sent ahead of its content; the link's card and page show it.
   * @returns the link.
   */
  async createFile(
    owner: string,
    target: {
      readonly sessionId: SessionId
      readonly key: string
      readonly name: string
      readonly mediaType: string
      readonly site?: string
    },
    bytes: Uint8Array,
    picture: Uint8Array | undefined,
  ): Promise<MessageShareLink> {
    const query = new URLSearchParams({ sessionId: target.sessionId, key: target.key, name: target.name })
    // A web page's running app, which the link's page shows in place of the file.
    if (target.site !== undefined) query.set('site', target.site)
    let body = bytes
    if (picture !== undefined) {
      // The API reads the picture's length from the query and takes the file's bytes after it.
      query.set('pictureBytes', String(picture.byteLength))
      body = new Uint8Array(picture.byteLength + bytes.byteLength)
      body.set(picture, 0)
      body.set(bytes, picture.byteLength)
    }
    const response = await this.send(owner, 'POST', `/api/shares/files?${query.toString()}`, body, target.mediaType)
    if (!response.ok) return await this.refuse(response)
    return linkSchema.parse(await response.json())
  }

  /**
   * Draw the card a file's link would unfurl with; the API stores nothing.
   * @param owner - the signed-in account.
   * @param target - Session, key, and name of the file; Session and key pick its colours.
   * @param picture - the file's picture, which the card shows beside its name; absent, the card shows the name alone.
   * @returns the PNG bytes.
   */
  async fileCard(
    owner: string,
    target: { readonly sessionId: SessionId; readonly key: string; readonly name: string },
    picture: Uint8Array | undefined,
  ): Promise<Uint8Array> {
    const query = new URLSearchParams({ sessionId: target.sessionId, key: target.key, name: target.name })
    const answer = await this.send(owner, 'POST', `/api/shares/files/card?${query.toString()}`, picture ?? new Uint8Array(), 'image/webp')
    if (!answer.ok) return await this.refuse(answer)
    return new Uint8Array(await answer.arrayBuffer())
  }

  /**
   * Find the account's links of the named files.
   * @param owner - the signed-in account.
   * @param files - Session and key of each file, at most the API's `shares.maxLookupFiles`.
   * @returns the links that exist; a file without one is left out.
   */
  async lookupFiles(
    owner: string,
    files: readonly { readonly sessionId: SessionId; readonly key: string }[],
  ): Promise<readonly MessageShareLink[]> {
    return lookupSchema.parse(await this.call(owner, 'POST', '/api/shares/files/lookup', { files })).items
  }

  /**
   * Find the account's links of the named assistant messages.
   * @param owner - the signed-in account.
   * @param messages - Session and id of each message, at most the API's `shares.maxLookupFiles`.
   * @returns the links that exist; a message without one is left out.
   */
  async lookupMessages(
    owner: string,
    messages: readonly { readonly sessionId: SessionId; readonly messageId: MessageId }[],
  ): Promise<readonly MessageShareLink[]> {
    return lookupSchema.parse(await this.call(owner, 'POST', '/api/shares/lookup', { messages })).items
  }

  /**
   * Read one page of the account's links.
   * @param owner - the signed-in account.
   * @param cursor - the previous page's `nextCursor`.
   * @returns the page.
   */
  async list(owner: string, cursor: MessageShareCursor | undefined): Promise<MessageShareListValue> {
    const query = cursor === undefined ? '' : `?cursor=${encodeURIComponent(cursor)}`
    return listSchema.parse(await this.call(owner, 'GET', `/api/shares${query}`))
  }

  /**
   * Delete one of the account's links.
   * @param owner - the signed-in account.
   * @param shareId - the link.
   */
  async remove(owner: string, shareId: MessageShareId): Promise<void> {
    removedSchema.parse(await this.call(owner, 'DELETE', `/api/shares/${encodeURIComponent(shareId)}`))
  }

  /**
   * Delete every link of the account.
   * @param owner - the signed-in account.
   * @returns how many links were deleted.
   */
  async removeAll(owner: string): Promise<number> {
    return removedCountSchema.parse(await this.call(owner, 'DELETE', '/api/shares')).removed
  }

  /** Send one request with the owner's token, or refuse when the owner is signed out. */
  private async send(owner: string, method: string, path: string, body: unknown, mediaType?: string): Promise<Response> {
    const token = await this.options.sessionToken(owner)
    if (token === undefined || token === '') throw new ShareApiError('signed-out')
    const headers: Record<string, string> = { Authorization: `Bearer ${token}`, Accept: 'application/json' }
    const init: RequestInit = { method, headers, signal: AbortSignal.timeout(this.options.timeoutMs), redirect: 'error' }
    if (body instanceof Uint8Array) {
      headers['Content-Type'] = mediaType ?? 'application/octet-stream'
      // A copy backed by its own ArrayBuffer, which is what fetch takes as a body.
      init.body = new Uint8Array(body)
    } else if (body !== undefined) {
      headers['Content-Type'] = 'application/json'
      init.body = JSON.stringify(body)
    }
    try {
      return await fetch(`${this.options.apiUrl.replace(/\/+$/, '')}${path}`, init)
    } catch {
      // A network failure or timeout carries no detail worth surfacing; the caller reports the API as unavailable.
      throw new ShareApiError('unavailable')
    }
  }

  /**
   * Draw the card a message would unfurl with; the API stores nothing.
   * @param owner - the signed-in account.
   * @param target - Session and message the card belongs to; they pick its colours.
   * @param response - the message's Markdown.
   * @returns the PNG bytes.
   */
  async card(
    owner: string,
    target: { readonly sessionId: SessionId; readonly messageId: MessageId },
    response: string,
  ): Promise<Uint8Array> {
    const answer = await this.send(owner, 'POST', '/api/shares/card', { sessionId: target.sessionId, messageId: target.messageId, response })
    if (!answer.ok) return await this.refuse(answer)
    return new Uint8Array(await answer.arrayBuffer())
  }

  /** Send one request and read its JSON, mapping a refusal to its failure code. */
  private async call(owner: string, method: string, path: string, body?: unknown): Promise<unknown> {
    const response = await this.send(owner, method, path, body)
    if (response.ok) return await response.json()
    return await this.refuse(response)
  }

  /** Throw the failure code a refused response maps to. */
  private async refuse(response: Response): Promise<never> {
    if (response.status === 401) throw new ShareApiError('signed-out')
    if (response.status === 404) throw new ShareApiError('not-found')
    const refusal: unknown = await response.json().catch(() => null)
    const error = typeof refusal === 'object' && refusal !== null ? (refusal as { error?: unknown }).error : undefined
    // Only the shares API's own codes mean too large; a bare 413 comes from a proxy or an API without these routes.
    if (typeof error === 'string' && /too-large|too-many-images/.test(error)) throw new ShareApiError('too-large')
    if (error === 'share-limit') throw new ShareApiError('share-limit')
    throw new ShareApiError('unavailable')
  }
}
