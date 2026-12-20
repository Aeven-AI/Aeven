/**
 * The site records an account's devices share: a site published on one device is read on another, the other device is
 * told of the change, and a removed site stays removed for a device that was away.
 */
import { describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@aeven/brand'
import type { SessionId } from '@aeven/session'
import { MemorySyncNetwork, type MemorySyncDevice } from '../../../sync/sync/tests/memory.ts'
import type { AdoptedSite } from '../src/names.ts'
import { PageCopies } from '../src/page-copies.ts'
import { SiteDocuments } from '../src/site-documents.ts'

const OWNER = 'owner-1'
const site: AdoptedSite = {
  name: 'salmon-run', id: 'site-1', sessionId: brandString<SessionId>('chat'), folder: 'salmon-run', createdAt: 1, changedAt: 2,
  published: { page: 'index.html', at: 2 },
}
const KEY = PageCopies.keyOf(site.sessionId, site.folder)

function host(device: MemorySyncDevice) {
  const ctx = new Context()
  ctx.provide('sync', device.asSync())
  const arrived = vi.fn()
  return { documents: new SiteDocuments(ctx, arrived), arrived }
}

describe('SiteDocuments', () => {
  it('gives another device a published site and its later unpublishing, and says each arrived', async () => {
    const network = new MemorySyncNetwork()
    const a = host(network.device())
    const b = host(network.device())
    await b.documents.read(OWNER)

    await a.documents.keep(OWNER, site)
    expect((await b.documents.read(OWNER))?.sites.get(KEY)).toEqual(site)
    expect(b.arrived).toHaveBeenCalledWith(OWNER)
    expect(a.arrived).not.toHaveBeenCalled()

    const { published: _published, ...draft } = { ...site, changedAt: 3 }
    await a.documents.keep(OWNER, draft)
    expect((await b.documents.read(OWNER))?.sites.get(KEY)).toEqual(draft)
  })

  it('tells a device that was away that a site was removed', async () => {
    const network = new MemorySyncNetwork()
    const a = host(network.device())
    await a.documents.keep(OWNER, site)
    await a.documents.forget(OWNER, KEY)
    const late = await host(network.device()).documents.read(OWNER)
    expect(late?.sites.size).toBe(0)
    expect(late?.removed.get(KEY)).toBeGreaterThan(site.changedAt!)
  })

  it('counts a removal as later than the last change, also one from a device whose clock is ahead', async () => {
    const { documents } = host(new MemorySyncNetwork().device())
    const ahead = Date.now() + 3_600_000
    await documents.keep(OWNER, { ...site, changedAt: ahead })
    await documents.forget(OWNER, KEY)
    expect((await documents.read(OWNER))?.removed.get(KEY)).toBe(ahead + 1)
  })

  it('answers nothing while sync does not serve the account, and reads it once it does', async () => {
    const device = new MemorySyncNetwork().device('starting')
    const { documents } = host(device)
    expect(await documents.read(OWNER)).toBeUndefined()
    expect(documents.has(OWNER)).toBe(false)
    device.setState('online')
    expect((await documents.read(OWNER))?.sites.size).toBe(0)
    expect(documents.has(OWNER)).toBe(true)
  })

  it('keeps the document opened anew when an earlier opening of it fails late', async () => {
    const sync = new MemorySyncNetwork().device().asSync()
    const open = sync.openDocument.bind(sync)
    const failing = Promise.withResolvers<never>()
    const opens = vi.spyOn(sync, 'openDocument').mockReturnValueOnce(failing.promise).mockImplementation(open)
    const ctx = { get: () => sync, logger: { warn: () => {} } } as unknown as Context
    const documents = new SiteDocuments(ctx, () => {})
    const early = documents.read(OWNER)
    const closed = documents.close(OWNER)
    await documents.keep(OWNER, site)
    failing.reject(new Error('the key was replaced'))
    expect(await early).toBeUndefined()
    await closed
    expect(documents.has(OWNER)).toBe(true)
    expect((await documents.read(OWNER))?.sites.get(KEY)).toEqual(site)
    expect(opens).toHaveBeenCalledTimes(2)
  })
})
