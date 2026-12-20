/**
 * The published copies of a site change one after another: a publish asked for while another still writes replaces that
 * one's copy whole, a removal asked for meanwhile holds, and a change that fails leaves nothing behind.
 */
import { mkdir, mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { PublishedCopies } from '../src/published.ts'

let dir: string
let copies: PublishedCopies

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'avn-published-'))
  copies = new PublishedCopies(dir)
})
afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

/** The page a site's visitors read, or undefined while it serves none. */
const page = async (name: string): Promise<string | undefined> => {
  const file = await copies.read(name, ['index.html'], 1024)
  return file === undefined || file === 'directory' ? undefined : Buffer.from(file.bytes).toString('utf8')
}

/** A publish that has begun to write and waits: `begun` settles once it did, and `finish` lets it write its page. */
function slow(name: string, text: string): { readonly begun: Promise<void>; readonly finish: () => void; readonly done: Promise<void> } {
  const begun = Promise.withResolvers<undefined>()
  const gate = Promise.withResolvers<undefined>()
  const done = copies.replace(name, async (root) => {
    begun.resolve(undefined)
    await gate.promise
    await writeFile(join(root, 'index.html'), text)
  })
  return { begun: begun.promise, finish: () => { gate.resolve(undefined) }, done }
}

describe('two changes of one site at once', () => {
  it('serve the publish that was asked for last, whichever wrote faster', async () => {
    const first = slow('shop', 'first')
    await first.begun
    const order: string[] = []
    const second = copies.replace('shop', async (root) => {
      order.push('second writes')
      await writeFile(join(root, 'index.html'), 'second')
    })
    // Another site's publish waits for neither.
    await copies.replace('other', root => writeFile(join(root, 'index.html'), 'other'))
    order.push('first ends')
    first.finish()
    await Promise.all([first.done, second])
    expect(order).toEqual(['first ends', 'second writes'])
    expect(await page('shop')).toBe('second')
    expect(await page('other')).toBe('other')
    // Only the copy being served stays on the disk.
    expect(await readdir(join(dir, 'shop'))).toHaveLength(2)
  })

  it('leave nothing of a site that was removed while its publish still wrote', async () => {
    const publish = slow('shop', 'first')
    await publish.begun
    const removed = copies.remove('shop')
    publish.finish()
    await publish.done
    await removed
    expect(await stat(join(dir, 'shop')).catch(() => undefined)).toBeUndefined()
  })

  it('follow a site that is renamed while its publish still writes', async () => {
    const publish = slow('shop', 'first')
    await publish.begun
    const moved = copies.move('shop', 'bakery')
    publish.finish()
    await publish.done
    await moved
    expect(await page('bakery')).toBe('first')
    expect(await page('shop')).toBeUndefined()
  })
})

describe('a publish that fails', () => {
  it('keeps the copy served before, and lets the next one through', async () => {
    await copies.replace('shop', root => writeFile(join(root, 'index.html'), 'before'))
    const failed = copies.replace('shop', () => Promise.reject(new Error('a file cannot be read')))
    const next = copies.replace('shop', root => writeFile(join(root, 'index.html'), 'after'))
    await expect(failed).rejects.toThrow('a file cannot be read')
    await next
    expect(await page('shop')).toBe('after')
  })

  it('removes its link with its copy when the copy cannot take the served one\'s place', async () => {
    // A folder where the link belongs, which no rename replaces.
    await mkdir(join(dir, 'shop', 'current', 'inside'), { recursive: true })
    await expect(copies.replace('shop', root => writeFile(join(root, 'index.html'), 'page'))).rejects.toThrow()
    expect(await readdir(join(dir, 'shop'))).toEqual(['current'])
  })
})
