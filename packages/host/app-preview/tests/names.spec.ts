/**
 * The site registry's published folders: per conversation, the folders of sites that have a published copy, the
 * owner's only when an owner is named and every site's when none is; a transferred site; and a moved conversation's
 * sites, which go to the conversation its log moved to.
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { brandString } from '@aeven/brand'
import type { SessionId } from '@aeven/session'
import { SiteNames } from '../src/names.ts'

const dirs: string[] = []
afterEach(async () => { await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))) })
async function registryPath(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'app-preview-names-'))
  dirs.push(dir)
  return join(dir, 'sites.json')
}

/** A registry file of format 2 holding the given sites. */
async function seeded(sites: readonly Record<string, unknown>[]): Promise<SiteNames> {
  const file = await registryPath()
  await writeFile(file, `${JSON.stringify({ format: 2, sites, released: [] })}\n`)
  const names = new SiteNames(file)
  await names.load()
  return names
}

const site = (name: string, sessionId: string, folder: string, owner: string, published: boolean): Record<string, unknown> => ({
  name, id: `id-${name}`, sessionId, folder, owner, createdAt: 1,
  ...published ? { published: { page: 'index.html', at: 2 } } : {},
})

describe('published folders', () => {
  it("lists each conversation's published folders of the named owner and leaves unpublished sites out", async () => {
    const names = await seeded([
      site('alpha-one', 'session-a', 'site', 'owner-a', true),
      site('alpha-two', 'session-a', '', 'owner-a', true),
      site('alpha-draft', 'session-a', 'draft', 'owner-a', false),
      site('alpha-other', 'session-c', 'deck', 'owner-a', true),
      site('bravo-one', 'session-b', 'site', 'owner-b', true),
    ])
    expect(names.publishedFolders('owner-a')).toEqual({ 'session-a': ['site', ''], 'session-c': ['deck'] })
    expect(names.publishedFolders('owner-b')).toEqual({ 'session-b': ['site'] })
    expect(names.publishedFolders('owner-z')).toEqual({})
  })

  it('lists every published site when no owner is named', async () => {
    const names = await seeded([
      site('alpha-one', 'session-a', 'site', 'owner-a', true),
      site('alpha-draft', 'session-a', 'draft', 'owner-a', false),
      site('bravo-one', 'session-b', 'site', 'owner-b', true),
    ])
    expect(names.publishedFolders(undefined)).toEqual({ 'session-a': ['site'], 'session-b': ['site'] })
  })

  it('follows a publish and an unpublish, and keeps them across a reload of the file', async () => {
    const file = await registryPath()
    const names = new SiteNames(file)
    await names.load()
    const session = brandString<SessionId>('session-a')
    const record = await names.of(session, 'site', 'owner-a')
    await names.of(session, 'draft', 'owner-a')
    expect(names.publishedFolders('owner-a')).toEqual({})

    await names.publish(record.name, { page: 'index.html', at: 3 })
    expect(names.publishedFolders('owner-a')).toEqual({ 'session-a': ['site'] })
    const reloaded = new SiteNames(file)
    await reloaded.load()
    expect(reloaded.publishedFolders('owner-a')).toEqual({ 'session-a': ['site'] })

    await names.publish(record.name, undefined)
    expect(names.publishedFolders('owner-a')).toEqual({})
  })
})

describe('names an owner may choose', () => {
  it('refuses a name that holds a double hyphen, which deployments keep for the hosts they form around a name', async () => {
    const names = await seeded([])
    expect(names.refusal('my--shop')).toBe('invalid')
    expect(names.refusal('xn--shop')).toBe('invalid')
    expect(names.refusal('my-shop')).toBeUndefined()
  })
})

describe('a site transferred in', () => {
  const transferred = (sessionId: string, folder: string) => ({
    name: 'bakery', id: 'id-bakery', sessionId: brandString<SessionId>(sessionId), folder, createdAt: 5, claimed: true,
    published: { page: 'index.html', at: 2 },
  })

  it("replaces the sender's record of the same site on a Host both accounts use, and the folder's own site", async () => {
    const names = await seeded([site('bakery', 's-sender', 'bakery', 'sender', true), site('fresh-name', 's-new', 'shop', 'recipient', false)])

    const record = await names.transferIn(transferred('s-new', 'shop'), 'recipient')
    expect(record).toMatchObject({ name: 'bakery', id: 'id-bakery', sessionId: 's-new', folder: 'shop', owner: 'recipient', claimed: true })
    expect(names.known(brandString<SessionId>('s-sender'), 'bakery')).toBeUndefined()
    expect(names.find('fresh-name')).toBeUndefined()
    expect(names.ownedBy('sender')).toEqual([])
  })

  it("counts as older than the folder's own site, so the account's other devices keep the transferred one too", async () => {
    const names = await seeded([{ ...site('fresh-name', 's-new', 'shop', 'recipient', false), createdAt: 3 }])
    expect((await names.transferIn(transferred('s-new', 'shop'), 'recipient'))?.createdAt).toBe(2)
  })

  it('leaves a record of another site under the name, and one of the same account in another folder, alone', async () => {
    const other = await seeded([{ ...site('bakery', 's-sender', 'bakery', 'sender', false), id: 'id-other' }])
    expect(await other.transferIn(transferred('s-new', 'shop'), 'recipient')).toBeUndefined()
    expect(other.find('bakery')?.owner).toBe('sender')

    const own = await seeded([site('bakery', 's-old', 'bakery', 'recipient', false)])
    expect(await own.transferIn(transferred('s-new', 'shop'), 'recipient')).toBeUndefined()
    expect(own.find('bakery')?.sessionId).toBe('s-old')
  })
})

describe('a change made after one from a device whose clock is ahead', () => {
  it('is recorded as the later one, so it stands on every device', async () => {
    const ahead = Date.now() + 3_600_000
    const names = await seeded([{ ...site('shop', 's', 'shop', 'owner', true), changedAt: ahead }])
    expect((await names.publish('shop', undefined))?.changedAt).toBe(ahead + 1)
    expect(await names.rename('shop', 'calm-sea')).toMatchObject({ changedAt: ahead + 2 })
  })
})

describe('a site adopted from another device', () => {
  const sessionId = brandString<SessionId>('session-a')
  const adopted = (name: string, published: boolean) => ({
    name, id: `id-${name}`, sessionId, folder: 'site', createdAt: 5,
    ...published ? { published: { page: 'index.html', at: 6, url: `https://${name}.sites.test/` } } : {},
  })

  it("never displaces the folder's published site with another, unpublished one", async () => {
    const names = await seeded([site('alpha-live', 'session-a', 'site', 'owner-a', true)])
    expect(await names.adopt(adopted('member-draft', false), 'owner-b')).toBeUndefined()
    expect(names.known(sessionId, 'site')).toMatchObject({ name: 'alpha-live', owner: 'owner-a', published: { at: 2 } })
    expect(names.find('member-draft')).toBeUndefined()
  })

  it("takes another device's published site over the folder's unpublished one, and an unpublish of the same site", async () => {
    const names = await seeded([site('alpha-draft', 'session-a', 'site', 'owner-a', false)])
    expect(await names.adopt(adopted('desk-live', true), 'owner-a')).toMatchObject({ name: 'desk-live', published: { at: 6 } })
    expect(names.refusal('alpha-draft')).toBe('taken')
    expect(await names.adopt({ ...adopted('desk-live', false), changedAt: 9 }, 'owner-a')).toMatchObject({ name: 'desk-live' })
    expect(names.known(sessionId, 'site')?.published).toBeUndefined()
  })
})

describe('a moved conversation', () => {
  const from = brandString<SessionId>('session-a')
  const to = brandString<SessionId>('session-moved')

  it('gives its sites, published or not, to the conversation its log moved to, and keeps that across a reload', async () => {
    const file = await registryPath()
    const sites = [
      site('alpha-live', 'session-a', 'site', 'owner-a', true),
      site('alpha-draft', 'session-a', 'draft', 'owner-a', false),
      site('bravo-live', 'session-b', 'site', 'owner-b', true),
    ]
    await writeFile(file, `${JSON.stringify({ format: 2, sites, released: [] })}\n`)
    const names = new SiteNames(file)
    await names.load()
    const moved = await names.moveSession(from, to)
    expect(moved.map(record => record.name).sort()).toEqual(['alpha-draft', 'alpha-live'])
    expect(names.known(to, 'site')?.name).toBe('alpha-live')
    expect(names.known(from, 'site')).toBeUndefined()
    expect(names.publishedFolders('owner-a')).toEqual({ 'session-moved': ['site'] })
    const reloaded = new SiteNames(file)
    await reloaded.load()
    expect(reloaded.known(to, 'draft')?.name).toBe('alpha-draft')
  })

  it("takes the folder's address from a site the new conversation made for it meanwhile", async () => {
    const names = await seeded([
      site('alpha-live', 'session-a', 'site', 'owner-a', true),
      site('fresh-name', 'session-moved', 'site', 'owner-a', false),
    ])
    await names.moveSession(from, to)
    expect(names.known(to, 'site')?.name).toBe('alpha-live')
    expect(names.find('fresh-name')).toBeUndefined()
    expect(names.refusal('fresh-name')).toBe('taken')
  })

  it('keeps a published site the new conversation has for a folder over an unpublished moved one', async () => {
    const file = await registryPath()
    const sites = [site('alpha-draft', 'session-a', 'site', 'owner-a', false), site('moved-live', 'session-moved', 'site', 'owner-a', true)]
    await writeFile(file, `${JSON.stringify({ format: 2, sites, released: [] })}\n`)
    const names = new SiteNames(file)
    await names.load()
    expect(await names.moveSession(from, to)).toEqual([])
    expect(names.known(to, 'site')).toMatchObject({ name: 'moved-live', published: { at: 2 } })
    expect(names.ofSession(from)).toEqual([])
    expect(names.refusal('alpha-draft')).toBe('taken')
    const reloaded = new SiteNames(file)
    await reloaded.load()
    expect(reloaded.known(to, 'site')?.name).toBe('moved-live')
    expect(reloaded.find('alpha-draft')).toBeUndefined()
  })

  it('keeps both sites where each conversation published the folder, the moved one with its old conversation', async () => {
    const file = await registryPath()
    const sites = [site('alpha-live', 'session-a', 'site', 'owner-a', true), site('moved-live', 'session-moved', 'site', 'owner-a', true)]
    await writeFile(file, `${JSON.stringify({ format: 2, sites, released: [] })}\n`)
    const names = new SiteNames(file)
    await names.load()
    expect(await names.moveSession(from, to)).toEqual([])
    const reloaded = new SiteNames(file)
    await reloaded.load()
    for (const known of [names, reloaded]) {
      expect(known.known(to, 'site')?.name).toBe('moved-live')
      expect(known.known(from, 'site')?.name).toBe('alpha-live')
      expect(known.find('alpha-live')?.published).toBeDefined()
    }
  })

  it('keeps a site both conversations record once, under the name the new one has for it', async () => {
    const renamed = { ...site('calm-sea', 'session-moved', 'site', 'owner-a', true), id: 'id-alpha-live' }
    const names = await seeded([site('alpha-live', 'session-a', 'site', 'owner-a', true), renamed])
    await names.moveSession(from, to)
    expect(names.ofSession(from)).toEqual([])
    expect(names.known(to, 'site')?.name).toBe('calm-sea')
    expect(names.find('calm-sea')?.published).toBeDefined()
    expect(names.find('alpha-live')).toBeUndefined()
    expect(names.refusal('alpha-live')).toBe('taken')
    expect(names.refusal('calm-sea')).toBe('taken')
  })
})

describe('announced records', () => {
  it('announces what changes a published site and nothing else', async () => {
    const shown: string[] = []
    const names = new SiteNames(await registryPath(), undefined, (record) => { shown.push(`${record.name}:${String(record.published !== undefined)}`) })
    await names.load()
    const { name } = await names.of(brandString<SessionId>('session-a'), 'site', 'owner-a')
    expect(shown).toEqual([])
    await names.publish(name, { page: 'index.html', at: 3 })
    await names.publish(name, undefined)
    expect(shown).toEqual([`${name}:true`, `${name}:false`])
    await names.remove(name)
    expect(shown).toHaveLength(2)
  })

  it('announces a site another device published as it is recorded here', async () => {
    const shown: string[] = []
    const names = new SiteNames(await registryPath(), undefined, (record) => { shown.push(record.name) })
    await names.load()
    await names.adopt({
      name: 'salmon-run', id: 'site-1', sessionId: brandString<SessionId>('session-a'), folder: 'site', createdAt: 1, changedAt: 2,
      published: { page: 'index.html', at: 2 },
    }, 'owner-a')
    expect(shown).toEqual(['salmon-run'])
  })
})
