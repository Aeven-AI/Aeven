/** A kept page folder read again after its list was stored anew. */
import { createHash } from 'node:crypto'
import { mkdtemp, rm, utimes } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { PageCopies } from '../src/page-copies.ts'

const OWNER = 'owner-1'
const KEY = PageCopies.keyOf('chat', 'shop')

let dir: string
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'avn-page-copies-')) })
afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

describe('a page folder kept twice within one step of the clock', () => {
  it('is read as it was kept last', async () => {
    const copies = new PageCopies(dir)
    // Both lists are as long as each other, and the clock gives both the same time.
    const keep = async (text: string): Promise<void> => {
      await copies.keep(OWNER, KEY, [{
        path: 'index.html', hash: createHash('sha256').update(text).digest('hex'), size: Buffer.byteLength(text),
      }], () => Promise.resolve(Buffer.from(text)))
      await utimes(join(dir, OWNER, 'pages', `${KEY}.json`), 1_700_000_000, 1_700_000_000)
    }
    const read = async (): Promise<string | undefined> => {
      const file = await copies.read(OWNER, KEY, 'index.html')
      return file === undefined || file === 'directory' ? undefined : Buffer.from(file.bytes).toString('utf8')
    }
    await keep('one')
    expect(await read()).toBe('one')
    await keep('two')
    expect(await read()).toBe('two')
  })
})
