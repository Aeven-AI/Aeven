/**
 * The offer API client: every call carries the user's own token under the configured `/api` prefix, blobs travel as
 * raw bytes, and each refusal the API sends maps to the failure code the Remote reports.
 */
import { createHash } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { OfferApi, OfferApiError } from '../src/api.ts'
import { startFakeApi, type FakeApi } from './fake-api.ts'

const SENDER = { userId: 'a'.repeat(32), email: 'sender@example.com' }
const RECIPIENT = { userId: 'b'.repeat(32), email: 'friend@example.com' }
const tokens: Record<string, string | undefined> = { [SENDER.userId]: 'token-a', [RECIPIENT.userId]: 'token-b' }

let api: FakeApi
let client: OfferApi
beforeEach(async () => {
  api = await startFakeApi({ 'token-a': SENDER, 'token-b': RECIPIENT })
  client = new OfferApi({ apiUrl: `${api.url}/`, timeoutMs: 5000, blobTimeoutMs: 5000, sessionToken: async owner => tokens[owner] })
})
afterEach(async () => { await api.close() })

const blob = Buffer.from('ciphertext')
const hash = createHash('sha256').update(blob).digest('hex')
const draft = { kind: 'copy' as const, sites: [], email: RECIPIENT.email, title: 'Plan', workspaceId: 'ws', url: 'https://chat.aeven.io', manifest: hash, blobs: [{ hash, size: blob.length }] }

/** The failure code a call is refused with. */
async function codeOf(call: Promise<unknown>): Promise<string> {
  const error = await call.then(() => undefined, (reason: unknown) => reason)
  expect(error).toBeInstanceOf(OfferApiError)
  return (error as OfferApiError).code
}

describe('OfferApi', () => {
  it('creates, uploads, and sends an offer the recipient then reads, downloads, and accepts', async () => {
    const created = await client.create(SENDER.userId, draft)
    expect(created.missing).toEqual([hash])
    expect(created.recipientKey).toBeNull()
    await client.upload(SENDER.userId, created.offerId, hash, new Uint8Array(blob))
    expect(await client.send(SENDER.userId, created.offerId, null)).toBe(true)
    expect(api.requests.slice(0, 3)).toEqual([
      'POST /offers', `PUT /offers/${created.offerId}/blobs/${hash}`, `POST /offers/${created.offerId}/send`,
    ])

    const received = await client.received(RECIPIENT.userId, created.offerId)
    expect(received).toMatchObject({ offerId: created.offerId, title: 'Plan', manifest: hash, key: null })
    expect(Buffer.from(await client.download(RECIPIENT.userId, created.offerId, hash))).toEqual(blob)
    expect((await client.notifications(RECIPIENT.userId)).unread).toBe(1)
    expect((await client.markRead(RECIPIENT.userId, [`offer:${created.offerId}`])).unread).toBe(0)
    await client.answer(RECIPIENT.userId, created.offerId, true)
    expect(api.offers.get(created.offerId)?.status).toBe('accepted')
  })

  it('publishes and reads the account key, lists sent offers, seals, and cancels', async () => {
    expect(await client.publicKey(RECIPIENT.userId)).toBeNull()
    await client.publishKey(RECIPIENT.userId, 'k'.repeat(43))
    expect(await client.publicKey(RECIPIENT.userId)).toBe('k'.repeat(43))
    const created = await client.create(SENDER.userId, draft)
    expect(created.recipientKey).toBe('k'.repeat(43))
    await client.upload(SENDER.userId, created.offerId, hash, new Uint8Array(blob))
    await client.send(SENDER.userId, created.offerId, null)
    expect(await client.sent(SENDER.userId)).toEqual([{ offerId: created.offerId, status: 'pending', recipientKey: 'k'.repeat(43), sealed: false }])
    await client.seal(SENDER.userId, created.offerId, { publicKey: 'k'.repeat(43), sealed: 'sealed' })
    expect(api.offers.get(created.offerId)?.key).toEqual({ publicKey: 'k'.repeat(43), sealed: 'sealed' })
    await client.cancel(SENDER.userId, created.offerId)
    expect(api.offers.get(created.offerId)?.status).toBe('cancelled')
  })

  it('refuses a user without a token as signed out, without calling the API', async () => {
    expect(await codeOf(client.notifications('c'.repeat(32)))).toBe('signed-out')
    expect(api.requests).toEqual([])
  })

  it.each([
    [401, { error: 'invalid-token' }, 'signed-out'],
    [404, { error: 'not-found' }, 'offer-not-found'],
    [400, { error: 'invalid-email' }, 'invalid-email'],
    [400, { error: 'own-email' }, 'invalid-email'],
    [413, { error: 'bundle-too-large' }, 'too-large'],
    [413, { error: 'blob-too-large' }, 'too-large'],
    [400, { error: 'too-many-blobs' }, 'too-large'],
    [409, { error: 'offer-limit' }, 'limit'],
    [409, { error: 'storage-limit' }, 'limit'],
    [429, { error: 'mail-limit' }, 'limit'],
    [409, { error: 'database-limit' }, 'database-limit'],
    [400, { error: 'invalid-title' }, 'unavailable'],
    [500, 'not json', 'unavailable'],
  ] as const)('maps a %i %j refusal to %s', async (status, body, code) => {
    api.refuseNext(/^POST \/offers$/, status, body)
    expect(await codeOf(client.create(SENDER.userId, draft))).toBe(code)
  })

  it('maps a refused blob download to its failure code', async () => {
    const created = await client.create(SENDER.userId, draft)
    await client.upload(SENDER.userId, created.offerId, hash, new Uint8Array(blob))
    await client.send(SENDER.userId, created.offerId, null)
    api.refuseNext(/blobs/, 404, { error: 'not-found' })
    expect(await codeOf(client.download(RECIPIENT.userId, created.offerId, hash))).toBe('offer-not-found')
  })

  it('answers what a copy of the caller\'s app needs by its database reference, and nothing for another\'s', async () => {
    api.appCopies.set('ref0123456789abc', { userId: SENDER.userId, sql: 'create table t (id int);', functions: ['pay'], secrets: ['KEY'], schedules: [] })
    expect(await client.appCopy(SENDER.userId, 'ref0123456789abc')).toEqual({ sql: 'create table t (id int);', functions: ['pay'], secrets: ['KEY'], schedules: [] })
    expect(api.requests).toContain('GET /app-databases/copies/ref0123456789abc')
    expect(await client.appCopy(RECIPIENT.userId, 'ref0123456789abc')).toBeUndefined()
    expect(await client.appCopy(SENDER.userId, 'unknown')).toBeUndefined()
  })

  it('maps a refused app copy other than a missing database to its failure code', async () => {
    api.refuseNext(/copies/, 503, { error: 'app-databases-unavailable' })
    expect(await codeOf(client.appCopy(SENDER.userId, 'ref0123456789abc'))).toBe('unavailable')
    expect(await codeOf(client.appCopy('nobody', 'ref0123456789abc'))).toBe('signed-out')
  })

  it('answers the site of the caller\'s app by its database reference for a transfer, and nothing for another\'s', async () => {
    api.appSites.set('ref0123456789abc', { userId: SENDER.userId, siteId: 'site-1', name: 'bakery', secrets: ['KEY'] })
    expect(await client.appSite(SENDER.userId, 'ref0123456789abc')).toEqual({ siteId: 'site-1', name: 'bakery', secrets: ['KEY'] })
    expect(api.requests).toContain('GET /app-databases/sites/ref0123456789abc')
    expect(await client.appSite(RECIPIENT.userId, 'ref0123456789abc')).toBeUndefined()
    api.refuseNext(/sites/, 503, { error: 'app-databases-unavailable' })
    expect(await codeOf(client.appSite(SENDER.userId, 'ref0123456789abc'))).toBe('unavailable')
  })

  it('sends a transfer with its sites, and lists the answer to the sender with the workspace it came from', async () => {
    api.appSites.set('ref0123456789abc', { userId: SENDER.userId, siteId: 'site-1', name: 'bakery', secrets: [] })
    const created = await client.create(SENDER.userId, { ...draft, kind: 'transfer', sites: ['site-1'] })
    await client.upload(SENDER.userId, created.offerId, hash, new Uint8Array(blob))
    await client.send(SENDER.userId, created.offerId, null)
    expect((await client.notifications(RECIPIENT.userId)).items[0]).toMatchObject({ kind: 'offer', offerKind: 'transfer' })
    await client.answer(RECIPIENT.userId, created.offerId, true)
    expect(api.appSites.get('ref0123456789abc')?.userId).toBe(RECIPIENT.userId)
    expect((await client.notifications(SENDER.userId)).items[0]).toMatchObject({ kind: 'accepted', offerKind: 'transfer', workspaceId: 'ws' })
  })

  it('reports an API it cannot reach as unavailable', async () => {
    await api.close()
    expect(await codeOf(client.notifications(SENDER.userId))).toBe('unavailable')
    api = await startFakeApi({})
  })
})
