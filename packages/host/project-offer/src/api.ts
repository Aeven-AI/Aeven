/**
 * Client of the Aeven API's `/api/offers`, `/api/projects`, `/api/account-key` and `/api/notifications` routes, and of the
 * `/api/app-databases/copies` and `/api/app-databases/sites` routes that answer what a copy or a transfer of an app
 * needs.
 *
 * Every call carries the signed-in user's own Aeven access token, so the API files each offer under that account and
 * shows it only offers it sent or that are addressed to its verified address.
 * @module @aeven/host-project-offer/api
 */

import { z } from 'zod'
import type { ProjectGrantedRole, ProjectKind, ProjectOfferFailureCode, ProjectOfferKind } from './types.ts'
import type { AppCopySource, AppTransferSource } from './app-copy.ts'

const sha256 = z.string().regex(/^[0-9a-f]{64}$/)
const offerId = z.string().regex(/^[0-9a-f]{32}$/)
const projectId = z.string().regex(/^[0-9a-f]{32}$/)
const role = z.enum(['owner', 'admin', 'member'])

const createdSchema = z.object({ offerId, missing: z.array(sha256), recipientKey: z.string().nullable() })
const sentSchema = z.object({ status: z.literal('pending'), mailed: z.boolean() })
const invitedSchema = z.object({ offerId, mailed: z.boolean() })
const projectCreatedSchema = z.object({ projectId })
const projectsSchema = z.object({
  projects: z.array(z.object({
    projectId,
    title: z.string(),
    workspaceId: z.string(),
    // servers/node names the kind from 2026-12-11 on; a project made before shares a workspace.
    kind: z.enum(['workspace', 'chat']).default('workspace'),
    role,
    keyId: z.string(),
    key: z.string().nullable(),
    members: z.array(z.object({
      userId: z.string(), name: z.string(), image: z.string().nullable().default(null), role,
      // When the member joined, which servers/node records from 2026-12-11 on; null for a member who joined before.
      joinedAt: z.iso.datetime().nullable().default(null).transform(value => (value === null ? null : Date.parse(value))),
    })),
    peers: z.array(z.object({ userId: z.string(), peer: z.string() })),
    // Listed to the owner and admins only; the API answers every other member an empty list.
    invites: z.array(z.object({
      offerId, email: z.string(), role: role.exclude(['owner']), at: z.iso.datetime(),
      // The invited account's public key while the project key is not sealed to it, which servers/node gives from
      // 2026-12-17 on; null for an address without an account or a key.
      publicKey: z.string().nullable().default(null),
    })),
    sites: z.array(z.string()),
    unsealed: z.array(z.object({ userId: z.string(), publicKey: z.string() })),
  })),
})
const appCopySchema = z.object({
  sql: z.string(),
  functions: z.array(z.string()),
  secrets: z.array(z.string()),
  schedules: z.array(z.object({ function: z.string(), cron: z.string(), timeZone: z.string() })),
})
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
    /** Set for an invitation and for a transfer of a shared project to a member, which carry no files. */
    projectId: projectId.nullable().default(null),
    projectKind: z.enum(['workspace', 'chat']).nullable().default(null),
    manifest: sha256.nullable(),
    blobs: z.array(z.object({ hash: sha256, size: z.number().int().nonnegative() })),
    key: z.string().nullable(),
  }),
})
const noticeFields = {
  id: z.string(),
  at: z.string().nullable(),
  read: z.boolean(),
  from: z.object({ name: z.string() }),
  title: z.string(),
}
const notificationsSchema = z.object({
  items: z.array(z.discriminatedUnion('kind', [
    z.object({
      ...noticeFields,
      kind: z.enum(['offer', 'accepted', 'declined']),
      offerId,
      offerKind: z.enum(['copy', 'transfer', 'invite']),
      projectKind: z.enum(['workspace', 'chat']).nullable().default(null),
      workspaceId: z.string().optional(),
    }),
    z.object({ ...noticeFields, kind: z.literal('mention'), sessionId: z.string(), projectId: z.string() }),
  ])),
  unread: z.number().int().nonnegative(),
})

/** One offer as the sender's open-offer list gives it. */
export type SentOffer = z.infer<typeof sentListSchema>['offers'][number]
/** One offer as its recipient reads it. */
export type ReceivedOffer = z.infer<typeof receivedSchema>['offer']
/** The account's notifications as the API lists them. */
export type ApiNotifications = z.infer<typeof notificationsSchema>
/** One shared project as a member lists it. */
export type ApiProject = z.infer<typeof projectsSchema>['projects'][number]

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
   * Seal a project's key to the account an open invitation is for, so the project opens there the moment it accepts.
   * @param owner - the sender, or the project's owner or an admin, holding the key.
   * @param id - the invitation.
   * @param seal - the project key id and the key sealed to the invited account's current public key.
   */
  async sealInvite(owner: string, id: string, seal: { readonly keyId: string; readonly key: SealedKey }): Promise<void> {
    await this.call(owner, 'PUT', `/api/offers/${id}/key`, seal)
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
    // The API lists mentions only to a caller that names them, because older Hosts refuse a kind they do not know.
    return notificationsSchema.parse(await this.call(owner, 'GET', '/api/notifications?include=mention'))
  }

  /**
   * Mark notifications read.
   * @param owner - the account.
   * @param ids - their ids.
   * @returns the list after marking.
   */
  async markRead(owner: string, ids: readonly string[]): Promise<ApiNotifications> {
    return notificationsSchema.parse(await this.call(owner, 'POST', '/api/notifications/read?include=mention', { ids }))
  }

  /**
   * Tell the Aeven API that a message the caller wrote in a shared project's chat mentions other members, which it
   * stores in their notifications and pushes to their devices.
   * @param owner - the member who wrote the message.
   * @param projectId - the chat's project.
   * @param mention - the chat, its title, and the mentioned members.
   */
  async mention(
    owner: string, projectId: string, mention: { sessionId: string; title: string; userIds: readonly string[] },
  ): Promise<void> {
    await this.call(owner, 'POST', `/api/projects/${projectId}/mentions`, mention)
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

  /**
   * Make a shared project from one of the caller's workspaces, with the project key sealed to the caller.
   * @param owner - the caller, who becomes the project's owner.
   * @param project - the title, the workspace or the chat's folder workspace, what it shares, the project key id and the key
   * sealed to the caller's public key.
   * @returns the project's id.
   */
  async createProject(
    owner: string,
    project: {
      readonly title: string
      readonly workspaceId: string
      readonly kind: ProjectKind
      readonly keyId: string
      readonly key: SealedKey
    },
  ): Promise<string> {
    return projectCreatedSchema.parse(await this.call(owner, 'POST', '/api/projects', project)).projectId
  }

  /**
   * The shared projects the caller is a member of.
   * @param owner - the caller.
   * @returns them, each with the project key sealed to the caller's current key and the members it should be sealed to.
   */
  async projects(owner: string): Promise<readonly ApiProject[]> {
    return projectsSchema.parse(await this.call(owner, 'GET', '/api/projects')).projects
  }

  /**
   * Seal a project's key to a member who lacks it.
   * @param owner - a member who holds the key.
   * @param id - the project.
   * @param seal - the member, the project key id and the key sealed to the member's current public key.
   */
  async sealProject(
    owner: string, id: string, seal: { readonly userId: string; readonly keyId: string; readonly key: SealedKey },
  ): Promise<void> {
    await this.call(owner, 'PUT', `/api/projects/${id}/keys`, seal)
  }

  /**
   * Invite an address to a shared project.
   * @param owner - a member who may give the role.
   * @param invitation - the project, the address, the role, and the app's address the mail links to.
   * @returns the offer and whether the mail was sent.
   */
  async invite(
    owner: string,
    invitation: { readonly projectId: string; readonly email: string; readonly role: ProjectGrantedRole; readonly url: string },
  ): Promise<z.infer<typeof invitedSchema>> {
    return invitedSchema.parse(await this.call(owner, 'POST', '/api/offers', { kind: 'invite', ...invitation }))
  }

  /**
   * Offer a shared project the caller owns to another of its members, who takes it over on accept.
   * @param owner - the project's owner.
   * @param handOver - the project, the member, and the link the offer mail carries.
   * @returns the offer and whether its mail was sent.
   */
  async handOver(
    owner: string,
    handOver: { readonly projectId: string; readonly memberId: string; readonly url: string },
  ): Promise<z.infer<typeof invitedSchema>> {
    return invitedSchema.parse(await this.call(owner, 'POST', '/api/offers', { kind: 'transfer', ...handOver }))
  }

  /**
   * Change a member's role.
   * @param owner - the owner, or an admin for a member who edits or views.
   * @param id - the project.
   * @param userId - the member.
   * @param role - the new role.
   */
  async setRole(owner: string, id: string, userId: string, role: ProjectGrantedRole): Promise<void> {
    await this.call(owner, 'PATCH', `/api/projects/${id}/members/${encodeURIComponent(userId)}`, { role })
  }

  /**
   * List one of the caller's file-sync devices in a project, so the other members' devices link to it.
   * @param owner - the caller.
   * @param id - the project.
   * @param peer - the device's file-sync peer id.
   */
  async setPeer(owner: string, id: string, peer: string): Promise<void> {
    await this.call(owner, 'PUT', `/api/projects/${id}/peers`, { peer })
  }

  /**
   * Link one of the caller's app sites to a project, so its owner, admins and members who edit work on it.
   * @param owner - the caller, the site's owner.
   * @param id - the project.
   * @param siteId - the site.
   */
  async linkSite(owner: string, id: string, siteId: string): Promise<void> {
    await this.call(owner, 'PUT', `/api/projects/${id}/sites/${encodeURIComponent(siteId)}`)
  }

  /**
   * Remove a member, or leave the project by naming the caller.
   * @param owner - the caller.
   * @param id - the project.
   * @param userId - the member.
   */
  async removeMember(owner: string, id: string, userId: string): Promise<void> {
    await this.call(owner, 'DELETE', `/api/projects/${id}/members/${encodeURIComponent(userId)}`)
  }

  /**
   * Delete a project the caller made and nobody else joined.
   * @param owner - the project's owner.
   * @param id - the project.
   */
  async discardProject(owner: string, id: string): Promise<void> {
    await this.call(owner, 'DELETE', `/api/projects/${id}`)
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
    return await this.refuse(response, path.startsWith('/api/projects'))
  }

  /** Throw the failure code a refused response maps to; `project` marks a call about a shared project. */
  private async refuse(response: Response, project = false): Promise<never> {
    const refusal: unknown = await response.json().catch(() => null)
    const error = typeof refusal === 'object' && refusal !== null ? (refusal as { error?: unknown }).error : undefined
    if (response.status === 401) throw new OfferApiError('signed-out')
    if (response.status === 404) throw new OfferApiError(project ? 'project-not-found' : 'offer-not-found')
    if (error === 'invalid-email' || error === 'own-email') throw new OfferApiError('invalid-email')
    if (typeof error === 'string' && /too-large|too-many-blobs/.test(error)) throw new OfferApiError('too-large')
    if (error === 'offer-limit' || error === 'storage-limit' || error === 'mail-limit') throw new OfferApiError('limit')
    if (error === 'database-limit') throw new OfferApiError('database-limit')
    if (error === 'project-limit' || error === 'member-limit') throw new OfferApiError('limit')
    if (error === 'already-member') throw new OfferApiError('already-member')
    if (response.status === 403 && (error === 'not-allowed' || error === 'owner-stays')) throw new OfferApiError('not-allowed')
    if (error === 'not-a-member' || error === 'not-owner') throw new OfferApiError('not-allowed')
    throw new OfferApiError('unavailable')
  }
}
