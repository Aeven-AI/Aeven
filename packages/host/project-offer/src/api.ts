/**
 * Client of the Aeven API's `/api/offers`, `/api/account-key` and `/api/notifications` routes, and of the
 * `/api/app-databases/copies` and `/api/app-databases/sites` routes that answer what a copy or a transfer of an app
 * needs.
 *
 * Every call carries the signed-in user's own Aeven access token, so the API files each offer under that account and
 * shows it only offers it sent or that are addressed to its verified address.
 * @module @aeven/host-project-offer/api
 */

import { z } from 'zod'
import type { ProjectOfferFailureCode, ProjectOfferKind } from './types.ts'
import type { AppCopySource, AppTransferSource } from './app-copy.ts'

const sha256 = z.string().regex(/^[0-9a-f]{64}$/)
const offerId = z.string().regex(/^[0-9a-f]{32}$/)

const createdSchema = z.object({ offerId, missing: z.array(sha256), recipientKey: z.string().nullable() })
const sentSchema = z.object({ status: z.literal('pending'), mailed: z.boolean() })
const appCopySchema = z.object({ sql: z.string(), functions: z.array(z.string()), secrets: z.array(z.string()) })
const appSiteSchema = z.object({ siteId: z.string(), name: z.string(), secrets: z.array(z.string()) })
const keySchema = z.object({ publicKey: z.string().nullable() })
const sentListSchema = z.object({
  offers: z.array(z.object({ offerId, status: z.string(), recipientKey: z.string().nullable(), sealed: z.boolean() })),
})
const receivedSchema = z.object({
  offer: z.object({
    offerId,
    kind: z.string(),
    title: z.string(),
    manifest: sha256,
    blobs: z.array(z.object({ hash: sha256, size: z.number().int().nonnegative() })),
    key: z.string().nullable(),
  }),
})
const notificationsSchema = z.object({
  items: z.array(z.object({
    id: z.string(),
    kind: z.enum(['offer', 'accepted', 'declined']),
    at: z.string().nullable(),
    read: z.boolean(),
    from: z.object({ name: z.string() }),
    title: z.string(),
    offerId,
    offerKind: z.enum(['copy', 'transfer']),
    workspaceId: z.string().optional(),
  })),
  unread: z.number().int().nonnegative(),
})

/** One offer as the sender's open-offer list gives it. */
export type SentOffer = z.infer<typeof sentListSchema>['offers'][number]
/** One offer as its recipient reads it. */
export type ReceivedOffer = z.infer<typeof receivedSchema>['offer']
/** The account's notifications as the API lists them. */
export type ApiNotifications = z.infer<typeof notificationsSchema>

/** A refused API call; `code` is the offer failure it maps to. */
export class OfferApiError extends Error {
  /** @param code - the offer failure code. */
  constructor(readonly code: ProjectOfferFailureCode) {
    super(`aeven offers api: ${code}`)
    this.name = 'OfferApiError'
  }
}

/** Settings for one {@link OfferApi}. */
export interface OfferApiOptions {
  /** Aeven API origin, such as `http://localhost:9000`. */
  readonly apiUrl: string
  /** Budget for one call that carries no blob. */
  readonly timeoutMs: number
  /** Budget for one blob upload or download. */
  readonly blobTimeoutMs: number
  /** The user's current Aeven access token, or undefined when that user has no live session. */
  readonly sessionToken: (owner: string) => Promise<string | undefined>
}

/** The offer fields `create` sends. */
export interface OfferDraft {
  readonly kind: ProjectOfferKind
  readonly email: string
  readonly title: string
  readonly workspaceId: string
  /** The sender's app sites a transfer moves; a copy names none. */
  readonly sites: readonly string[]
  readonly url: string
  readonly manifest: string
  readonly blobs: readonly { readonly hash: string; readonly size: number }[]
}

/** A sealed content key as the API stores it. */
export interface SealedKey {
  readonly publicKey: string
  readonly sealed: string
}

/** Calls the offer routes as one signed-in user. */
export class OfferApi {
  /** @param options - API origin, call budgets, and the per-user token source. */
  constructor(private readonly options: OfferApiOptions) {}

  /**
   * Record an offer.
   * @param owner - the sender.
   * @param draft - the offer.
   * @returns its id, the blobs to upload, and the recipient's current public key.
   */
  async create(owner: string, draft: OfferDraft): Promise<z.infer<typeof createdSchema>> {
    return createdSchema.parse(await this.call(owner, 'POST', '/api/offers', draft))
  }

  /**
   * Upload one encrypted blob.
   * @param owner - the sender.
   * @param id - the offer.
   * @param hash - the blob's SHA-256.
   * @param bytes - the blob.
   */
  async upload(owner: string, id: string, hash: string, bytes: Uint8Array<ArrayBuffer>): Promise<void> {
    await this.call(owner, 'PUT', `/api/offers/${id}/blobs/${hash}`, bytes)
  }

  /**
   * Send an offer whose blobs all arrived.
   * @param owner - the sender.
   * @param id - the offer.
   * @param key - the content key sealed to the recipient, or null when the recipient has no key yet.
   * @returns whether the mail was sent.
   */
  async send(owner: string, id: string, key: SealedKey | null): Promise<boolean> {
    return sentSchema.parse(await this.call(owner, 'POST', `/api/offers/${id}/send`, { key })).mailed
  }

  /**
   * Seal a pending offer to the recipient's current key.
   * @param owner - the sender.
   * @param id - the offer.
   * @param key - the sealed content key.
   */
  async seal(owner: string, id: string, key: SealedKey): Promise<void> {
    await this.call(owner, 'PUT', `/api/offers/${id}/key`, { key })
  }

  /**
   * Cancel one of the sender's offers.
   * @param owner - the sender.
   * @param id - the offer.
   */
  async cancel(owner: string, id: string): Promise<void> {
    await this.call(owner, 'DELETE', `/api/offers/${id}`)
  }

  /**
   * The sender's open offers.
   * @param owner - the sender.
   * @returns them, oldest first.
   */
  async sent(owner: string): Promise<readonly SentOffer[]> {
    return sentListSchema.parse(await this.call(owner, 'GET', '/api/offers/sent')).offers
  }

  /**
   * One offer addressed to the caller.
   * @param owner - the recipient.
   * @param id - the offer.
   * @returns the offer.
   */
  async received(owner: string, id: string): Promise<ReceivedOffer> {
    return receivedSchema.parse(await this.call(owner, 'GET', `/api/offers/${id}`)).offer
  }

  /**
   * Download one encrypted blob.
   * @param owner - the recipient.
   * @param id - the offer.
   * @param hash - the blob.
   * @returns its bytes.
   */
  async download(owner: string, id: string, hash: string): Promise<Uint8Array> {
    const response = await this.request(owner, 'GET', `/api/offers/${id}/blobs/${hash}`, undefined, this.options.blobTimeoutMs)
    if (!response.ok) return await this.refuse(response)
    return new Uint8Array(await response.arrayBuffer())
  }

  /**
   * Accept or decline an offer addressed to the caller.
   * @param owner - the recipient.
   * @param id - the offer.
   * @param accept - whether to accept.
   */
  async answer(owner: string, id: string, accept: boolean): Promise<void> {
    await this.call(owner, 'POST', `/api/offers/${id}/${accept ? 'accept' : 'decline'}`)
  }

  /**
   * The account's published public key.
   * @param owner - the account.
   * @returns it, or null when none is published.
   */
  async publicKey(owner: string): Promise<string | null> {
    return keySchema.parse(await this.call(owner, 'GET', '/api/account-key')).publicKey
  }

  /**
   * Publish the account's public key.
   * @param owner - the account.
   * @param publicKey - 32 bytes as unpadded base64url.
   */
  async publishKey(owner: string, publicKey: string): Promise<void> {
    await this.call(owner, 'PUT', '/api/account-key', { publicKey })
  }

  /**
   * The account's notifications.
   * @param owner - the account.
   * @returns them, newest first.
   */
  async notifications(owner: string): Promise<ApiNotifications> {
    return notificationsSchema.parse(await this.call(owner, 'GET', '/api/notifications'))
  }

  /**
   * Mark notifications read.
   * @param owner - the account.
   * @param ids - their ids.
   * @returns the list after marking.
   */
  async markRead(owner: string, ids: readonly string[]): Promise<ApiNotifications> {
    return notificationsSchema.parse(await this.call(owner, 'POST', '/api/notifications/read', { ids }))
  }

  /**
   * What a copy of one of the caller's apps needs, by the database reference its folder's `.env` holds: the structure
   * without rows, the function names and the secret names.
   * @param owner - the sender.
   * @param ref - the database's public reference.
   * @returns the app's copy source, or undefined when no database of the caller's has the reference.
   */
  async appCopy(owner: string, ref: string): Promise<AppCopySource | undefined> {
    const response = await this.request(owner, 'GET', `/api/app-databases/copies/${encodeURIComponent(ref)}`, undefined)
    if (response.status === 404) return undefined
    if (!response.ok) return await this.refuse(response)
    return appCopySchema.parse(await response.json())
  }

  /**
   * The site of one of the caller's apps, by the database reference its folder's `.env` holds, for a transfer.
   * @param owner - the sender.
   * @param ref - the database's public reference.
   * @returns the site, or undefined when no site of the caller's holds the database.
   */
  async appSite(owner: string, ref: string): Promise<AppTransferSource | undefined> {
    const response = await this.request(owner, 'GET', `/api/app-databases/sites/${encodeURIComponent(ref)}`, undefined)
    if (response.status === 404) return undefined
    if (!response.ok) return await this.refuse(response)
    return appSiteSchema.parse(await response.json())
  }

  /** Send one request with the owner's token, or refuse when the owner is signed out. */
  private async request(
    owner: string, method: string, path: string, body: Uint8Array<ArrayBuffer> | object | undefined, timeoutMs = this.options.timeoutMs,
  ): Promise<Response> {
    const token = await this.options.sessionToken(owner)
    if (token === undefined || token === '') throw new OfferApiError('signed-out')
    const headers: Record<string, string> = { Authorization: `Bearer ${token}`, Accept: 'application/json' }
    const init: RequestInit = { method, headers, signal: AbortSignal.timeout(timeoutMs), redirect: 'error' }
    if (body instanceof Uint8Array) {
      headers['Content-Type'] = 'application/octet-stream'
      init.body = body
      init.signal = AbortSignal.timeout(this.options.blobTimeoutMs)
    } else if (body !== undefined) {
      headers['Content-Type'] = 'application/json'
      init.body = JSON.stringify(body)
    }
    try {
      return await fetch(`${this.options.apiUrl.replace(/\/+$/, '')}${path}`, init)
    } catch {
      // A network failure or timeout carries no detail worth surfacing; the caller reports the API as unavailable.
      throw new OfferApiError('unavailable')
    }
  }

  /** Send one request and read its JSON, mapping a refusal to its failure code. */
  private async call(owner: string, method: string, path: string, body?: Uint8Array<ArrayBuffer> | object): Promise<unknown> {
    const response = await this.request(owner, method, path, body)
    if (response.ok) return await response.json()
    return await this.refuse(response)
  }

  /** Throw the failure code a refused response maps to. */
  private async refuse(response: Response): Promise<never> {
    const refusal: unknown = await response.json().catch(() => null)
    const error = typeof refusal === 'object' && refusal !== null ? (refusal as { error?: unknown }).error : undefined
    if (response.status === 401) throw new OfferApiError('signed-out')
    if (response.status === 404) throw new OfferApiError('offer-not-found')
    if (error === 'invalid-email' || error === 'own-email') throw new OfferApiError('invalid-email')
    if (typeof error === 'string' && /too-large|too-many-blobs/.test(error)) throw new OfferApiError('too-large')
    if (error === 'offer-limit' || error === 'storage-limit' || error === 'mail-limit') throw new OfferApiError('limit')
    if (error === 'database-limit') throw new OfferApiError('database-limit')
    throw new OfferApiError('unavailable')
  }
}
