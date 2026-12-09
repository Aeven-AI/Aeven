/**
 * The version store keeps a folder's files only when they differ from its newest version, reads a file again only
 * when its token changed, and drops the oldest versions with the contents no kept version lists.
 */
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { AppVersions, type AppVersionFile } from '../src/versions.ts'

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
    expect(await versions.current('site', folder({ 'index.html': 'two' }))).toBe(entries[0]!.version)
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
})
