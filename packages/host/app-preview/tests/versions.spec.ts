/**
 * The version store keeps a folder's files only when they differ from its newest version, reads a file again only
 * when its token changed, and drops the oldest versions with the contents no kept version lists.
 */
import { cp, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { AppVersions, VersionContentMissingError, type AppVersionFile } from '../src/versions.ts'

const dirs: string[] = []
afterEach(async () => { for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true }) })

async function store(maxVersions = 3): Promise<{ versions: AppVersions; root: string }> {
  const root = await mkdtemp(join(tmpdir(), 'avn-app-versions-'))
  dirs.push(root)
  return { versions: new AppVersions(root, maxVersions), root }
}

/** A folder's files from their texts, each read counted, with the text itself as its token. */
function folder(texts: Record<string, string>, reads: string[] = []): AppVersionFile[] {
  return Object.entries(texts).map(([place, text]) => ({
    place,
    token: text,
    read: () => {
      reads.push(place)
      return Promise.resolve(new TextEncoder().encode(text))
    },
  }))
}

/** Every file under a folder, by its place in it. */
async function filesIn(root: string): Promise<Map<string, string>> {
  const entries = await readdir(root, { recursive: true, withFileTypes: true })
  return new Map(await Promise.all(entries.filter(entry => entry.isFile()).map(async (entry) => {
    const path = join(entry.parentPath, entry.name)
    return [relative(root, path), await readFile(path, 'utf8')] as const
  })))
}

/** Bring two devices' folders together as file sync does, answering the files both hold with other content. */
async function exchange(left: string, right: string): Promise<string[]> {
  const [ours, theirs] = [await filesIn(left), await filesIn(right)]
  const conflicts = [...ours].filter(([place, text]) => theirs.has(place) && theirs.get(place) !== text).map(([place]) => place)
  await cp(left, right, { recursive: true, force: false })
  await cp(right, left, { recursive: true, force: false })
  return conflicts
}

describe('AppVersions on two devices', () => {
  it('never writes one file differently on two devices, and lists the versions of both', async () => {
    const desktop = await store()
    const cloud = await store()
    // The devices walk one folder in different orders, and each keeps a version of its own before they meet.
    await desktop.versions.keep('site', folder({ 'a.js': 'a', 'index.html': 'one' }), 'agent', 1_000)
    await cloud.versions.keep('site', folder({ 'index.html': 'one', 'a.js': 'a' }), 'agent', 1_500)
    await desktop.versions.keep('site', folder({ 'index.html': 'desktop' }), 'agent', 2_000)
    await cloud.versions.keep('site', folder({ 'index.html': 'cloud' }), 'editor', 3_000)
    expect(await exchange(desktop.root, cloud.root)).toEqual([])

    const listed = await desktop.versions.list('site')
    expect(listed.map(entry => [entry.by, entry.at])).toEqual([['editor', 3_000], ['agent', 2_000], ['agent', 1_500]])
    expect(await cloud.versions.list('site')).toEqual(listed)
    const files = await desktop.versions.files('site', listed[0]!.version)
    expect(new TextDecoder().decode(await desktop.versions.content('site', files!['index.html']!))).toBe('cloud')
  })

  it('lists the versions an earlier build kept in one index, and those of a conflict copy of it', async () => {
    const { versions, root } = await store()
    await versions.keep('site', folder({ 'index.html': 'one' }), 'agent', 1_000)
    await versions.keep('site', folder({ 'index.html': 'two' }), 'agent', 2_000)
    const [newer, older] = await versions.list('site')
    const [site] = await readdir(root)
    await rm(join(root, site!, 'kept'), { recursive: true })
    const dropped = { version: 'f'.repeat(64), at: 500, by: 'agent' }
    await writeFile(join(root, site!, 'index.json'), JSON.stringify({ entries: [newer, dropped] }))
    await writeFile(join(root, site!, 'index.sync-conflict-20261219-174336-FTE3XRS.json'), JSON.stringify({ entries: [older] }))
    expect(await versions.list('site')).toEqual([newer, older])
  })

  it('leaves a content whose version has yet to arrive from the other device', async () => {
    const { versions, root } = await store(1)
    await versions.keep('site', folder({ 'index.html': 'one' }), 'agent', 1_000)
    const [site] = await readdir(root)
    const arriving = join(root, site!, 'files', 'e'.repeat(64))
    await writeFile(arriving, 'arriving')
    await versions.keep('site', folder({ 'index.html': 'two' }), 'agent', 2_000)
    expect(await readFile(arriving, 'utf8')).toBe('arriving')
    expect(await readdir(join(root, site!, 'files'))).toHaveLength(2)
  })
})

describe('AppVersions', () => {
  it('keeps a folder only when it differs from the newest version, and reads it back', async () => {
    const { versions } = await store()
    await versions.keep('site', folder({ 'index.html': 'one', 'a.js': 'a' }), 'agent', 1_000)
    await versions.keep('site', folder({ 'index.html': 'one', 'a.js': 'a' }), 'agent', 2_000)
    await versions.keep('site', folder({ 'index.html': 'two' }), 'editor', 3_000)

    const entries = await versions.list('site')
    expect(entries.map(entry => [entry.by, entry.at])).toEqual([['editor', 3_000], ['agent', 1_000]])
    const files = await versions.files('site', entries[1]!.version)
    expect(Object.keys(files ?? {}).sort()).toEqual(['a.js', 'index.html'])
    expect(new TextDecoder().decode(await versions.content('site', files!['index.html']!))).toBe('one')
  })

  it('reads again only the files whose token changed', async () => {
    const { versions } = await store()
    await versions.keep('site', folder({ 'index.html': 'one', 'a.js': 'a' }), 'agent', 1_000)
    const reads: string[] = []
    await versions.keep('site', folder({ 'index.html': 'two', 'a.js': 'a' }, reads), 'agent', 2_000)

    expect(reads).toEqual(['index.html'])
  })

  it('keeps the newest versions and removes the contents only dropped versions listed', async () => {
    const { versions, root } = await store(2)
    for (const [index, text] of ['v1', 'v2', 'v3'].entries()) {
      await versions.keep('site', folder({ 'index.html': text, 'shared.js': 'same' }), 'agent', index * 1_000)
    }

    expect(await versions.list('site')).toHaveLength(2)
    const [site] = await readdir(root)
    expect(await readdir(join(root, site!, 'files'))).toHaveLength(3)
    expect(await readdir(join(root, site!, 'versions'))).toHaveLength(2)
  })

  it('waits for in-flight reads to settle before rejecting a failed keep, so a queued keep never overlaps it', async () => {
    const { versions } = await store()
    let slowStarted!: () => void
    const started = new Promise<void>((resolve) => { slowStarted = resolve })
    let releaseSlow!: () => void
    const slowGate = new Promise<void>((resolve) => { releaseSlow = resolve })
    let slowSettled = false
    let secondStarted = false
    let overlapped = false

    const failing: AppVersionFile[] = [
      {
        place: 'a.js',
        token: 'a1',
        read: async () => {
          await started
          throw new Error('read failed')
        },
      },
      {
        place: 'b.js',
        token: 'b1',
        read: async () => {
          slowStarted()
          await slowGate
          slowSettled = true
          return new TextEncoder().encode('b')
        },
      },
    ]
    const queued: AppVersionFile[] = [
      {
        place: 'c.js',
        token: 'c1',
        read: async () => {
          secondStarted = true
          overlapped = !slowSettled
          return new TextEncoder().encode('c')
        },
      },
    ]

    let firstSettled = false
    const first = versions.keep('site', failing, 'agent', 1_000).finally(() => { firstSettled = true })
    const second = versions.keep('site', queued, 'agent', 2_000)
    // Attach rejection handler before awaiting other work so Node never reports an unhandled rejection.
    const firstResult = first.then(() => undefined, (error: unknown) => error)

    await started
    await new Promise<void>((resolve) => { setImmediate(resolve) })
    expect(firstSettled).toBe(false)
    expect(secondStarted).toBe(false)

    releaseSlow()
    expect(await firstResult).toBeInstanceOf(Error)
    expect((await firstResult as Error).message).toBe('read failed')
    await second

    expect(slowSettled).toBe(true)
    expect(secondStarted).toBe(true)
    expect(overlapped).toBe(false)
    const entries = await versions.list('site')
    expect(entries).toHaveLength(1)
    expect(entries[0]?.at).toBe(2_000)
  })

  it('refuses a content that arrived cut short, and stores it whole again at the next keeping', async () => {
    const { versions, root } = await store()
    await versions.keep('site', folder({ 'index.html': 'one' }), 'agent', 1_000)
    const place = [...(await filesIn(root)).keys()].find(name => /files[/\\][0-9a-f]{64}$/.test(name))!
    const hash = place.slice(-64)
    await writeFile(join(root, place), 'o')
    await expect(versions.content('site', hash)).rejects.toThrow(VersionContentMissingError)
    await new AppVersions(root, 3).keep('site', folder({ 'index.html': 'one', 'a.js': 'a' }), 'agent', 2_000)
    expect(new TextDecoder().decode(await versions.content('site', hash))).toBe('one')
    expect([...(await filesIn(root)).keys()].filter(name => name.endsWith('.tmp'))).toEqual([])
  })
})
