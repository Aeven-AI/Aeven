/** The two tools that touch local files, under `TELEGRAM_MCP_READ_ROOTS`: what `send_file` reads and where `download_media` writes. */

import { existsSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

/** The account's own folder, another account's folder, and the daemon's home, set before the configuration module loads. */
const folders = await vi.hoisted(async () => {
  const { mkdirSync, mkdtempSync, realpathSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'telegram-mcp-paths-')))
  const own = join(scratch, 'own')
  const other = join(scratch, 'other')
  const home = join(scratch, 'home')
  for (const folder of [own, other, home]) mkdirSync(folder)
  process.env['TELEGRAM_MCP_HOME'] = home
  process.env['TELEGRAM_MCP_READ_ROOTS'] = own
  delete process.env['TELEGRAM_MCP_DOWNLOAD_DIR']
  delete process.env['TELEGRAM_MCP_READ_ONLY']
  return { scratch, own, other, home }
})

/** Paths the fake Telegram client was asked to send and to write. */
const telegram = vi.hoisted(() => ({ sent: [] as string[], written: [] as string[] }))

vi.mock('../source/src/client.ts', () => {
  const client = {
    connected: true,
    sendFile: (_entity: unknown, options: { file: string }) => { telegram.sent.push(options.file); return Promise.resolve({ id: 7 }) },
    getMessages: () => Promise.resolve([{ id: 5, date: 0, media: { className: 'MessageMediaPhoto' } }]),
    downloadMedia: (_media: unknown, options: { outputFile: string }) => {
      telegram.written.push(options.outputFile)
      writeFileSync(options.outputFile, 'media')
      return Promise.resolve(options.outputFile)
    },
  }
  return {
    Api: {},
    getClient: () => Promise.resolve(client),
    ensureConnected: () => Promise.resolve(),
    resolveChat: () => Promise.resolve({ entity: { className: 'User', id: 1 }, title: 'Spec chat' }),
  }
})

const { registerMediaTools } = await import('../source/src/tools/media.ts')

/** Call one media tool on a fresh server. */
async function call(name: string, args: Record<string, unknown>): Promise<{ failed: boolean, text: string }> {
  const server = new McpServer({ name: 'telegram-spec', version: '0.0.0' })
  registerMediaTools(server)
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  const client = new Client({ name: 'telegram-mcp-spec', version: '0.0.0' })
  await Promise.all([client.connect(clientTransport), server.connect(serverTransport)])
  const result = await client.callTool({ name, arguments: args })
  await client.close()
  const content = result.content as { text?: string }[]
  return { failed: result.isError === true, text: content.map(block => block.text ?? '').join('\n') }
}

beforeEach(() => {
  telegram.sent.length = 0
  telegram.written.length = 0
})

afterAll(() => {
  rmSync(folders.scratch, { recursive: true, force: true })
})

describe('send_file', () => {
  it('sends a file from the account\'s folder and refuses one outside it, also through a link', async () => {
    writeFileSync(join(folders.own, 'mine.txt'), 'mine')
    writeFileSync(join(folders.other, 'theirs.txt'), 'theirs')
    symlinkSync(join(folders.other, 'theirs.txt'), join(folders.own, 'linked.txt'))

    for (const file of [join(folders.other, 'theirs.txt'), join(folders.own, 'linked.txt')]) {
      const refused = await call('send_file', { chat: 'me', file })
      expect(refused).toEqual({ failed: true, text: 'Only files in your own Æven folder can be sent.' })
    }
    expect(telegram.sent).toEqual([])

    expect((await call('send_file', { chat: 'me', file: join(folders.own, 'mine.txt') })).failed).toBe(false)
    expect(telegram.sent).toEqual([join(folders.own, 'mine.txt')])
  })

  it('leaves an address to Telegram', async () => {
    expect((await call('send_file', { chat: 'me', file: 'https://example.com/a.png' })).failed).toBe(false)
    expect(telegram.sent).toEqual(['https://example.com/a.png'])
  })
})

describe('download_media', () => {
  it('saves into the daemon\'s download folder and the account\'s folder', async () => {
    expect((await call('download_media', { chat: 'me', message_id: 5 })).failed).toBe(false)
    expect((await call('download_media', { chat: 'me', message_id: 5, dir: join(folders.own, 'saved', 'deep') })).failed).toBe(false)
    expect(telegram.written).toEqual([join(folders.home, 'downloads', '5_0.jpg'), join(folders.own, 'saved', 'deep', '5_0.jpg')])
  })

  it('refuses a folder outside both and creates nothing there, also through a link', async () => {
    symlinkSync(folders.other, join(folders.own, 'escape'))
    for (const dir of [join(folders.other, 'new'), join(folders.own, 'escape', 'new'), join(folders.own, '..', 'other', 'new')]) {
      const refused = await call('download_media', { chat: 'me', message_id: 5, dir })
      expect(refused).toEqual({ failed: true, text: 'Media can be saved only in your own Æven folder.' })
    }
    expect(telegram.written).toEqual([])
    expect(existsSync(join(folders.other, 'new'))).toBe(false)
  })
})
