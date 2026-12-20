/**
 * The former chats folder: its files are copied once into the Aeven folder's `chats/`, never replacing a file and
 * leaving tooling out, not at all when another account's chat names it, and a path a device wrote into it resolves to
 * the copy on every device.
 */
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import * as Y from 'yjs'
import AevenFolder from '@aeven/aeven-folder-sync'

const dirs: string[] = []
const contexts: Context[] = []
afterEach(async () => {
  for (const ctx of contexts.splice(0)) ctx.registry.delete(AevenFolder)
  await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
})
async function scratch(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'aeven-folder-'))
  dirs.push(dir)
  return dir
}

const OWNER = 'account-1'

/** The service on a device whose sync is ready, with the given stored Sessions and paths document entries. */
async function mount(
  folder: string, legacy: string, sessions: Array<{ owner: string; text: string }>, entries: Record<string, unknown> = {},
) {
  const ctx = new Context()
  contexts.push(ctx)
  const doc = new Y.Doc()
  for (const [device, entry] of Object.entries(entries)) doc.getMap('aeven-folder/paths').set(device, entry)
  ctx.provide('sync', {
    status: () => ({ state: 'ready', device: 'this-mac' }),
    openDocument: async () => ({ doc, close: () => {} }),
  })
  ctx.provide('sessionPersistence', {
    listSnapshots: async () => sessions.map((session, index) => ({ header: { id: `s${String(index)}`, owner: session.owner }, revision: 'r' })),
    inspect: async (id: string) => ({ events: [{ type: 'user/message', data: { text: sessions[Number(id.slice(1))]?.text } }] }),
  })
  await ctx.plugin(AevenFolder, AevenFolder.Config({ path: folder, legacyChats: legacy, legacyCopyDelayMs: 0 }))
  const service = ctx.get('aevenFolder') as AevenFolder
  return { ctx, doc, service }
}

describe('former chats folder', () => {
  it('copies its files once into the Aeven folder\'s chats, never replacing a file and leaving tooling out', async () => {
    const root = await scratch()
    const folder = join(root, 'Aeven')
    const legacy = join(root, 'legacy-chats')
    await mkdir(join(legacy, 'site', 'node_modules', 'lib'), { recursive: true })
    await writeFile(join(legacy, 'site', 'index.html'), 'old site')
    await writeFile(join(legacy, 'site', 'node_modules', 'lib', 'x.js'), 'tooling')
    await writeFile(join(legacy, 'notes.md'), 'legacy notes')
    await mkdir(join(folder, 'chats'), { recursive: true })
    await writeFile(join(folder, 'chats', 'notes.md'), 'newer notes')

    const { ctx, service, doc } = await mount(folder, legacy, [{ owner: OWNER, text: `wrote ${legacy}/notes.md and ${legacy}/site/index.html` }])
    await service.folderOf(OWNER)
    ctx.emit('sync/status', OWNER)
    await vi.waitFor(() => { expect(existsSync(join(legacy, '.copied-to-aeven-folder'))).toBe(true) })

    expect(await readFile(join(folder, 'chats', 'site', 'index.html'), 'utf8')).toBe('old site')
    expect(await readFile(join(folder, 'chats', 'notes.md'), 'utf8')).toBe('newer notes')
    expect(existsSync(join(folder, 'chats', 'site', 'node_modules'))).toBe(false)
    expect(existsSync(join(legacy, 'site', 'index.html'))).toBe(true)
    expect((doc.getMap('aeven-folder/paths').get('this-mac') as { legacyChats?: string }).legacyChats).toBe(legacy)
  })

  it('copies only what the account\'s own chats name, never what another account\'s chat names', async () => {
    const root = await scratch()
    const folder = join(root, 'Aeven')
    const legacy = join(root, 'legacy-chats')
    await mkdir(legacy, { recursive: true })
    for (const name of ['mine.md', 'theirs.md', 'shared.md', 'unnamed.md']) await writeFile(join(legacy, name), name)
    const { ctx, service } = await mount(folder, legacy, [
      { owner: OWNER, text: `wrote ${legacy}/mine.md and ${legacy}/shared.md` },
      { owner: 'someone-else', text: `worked in ${legacy} and wrote ${legacy}/theirs.md and ${legacy}/shared.md` },
    ])
    await service.folderOf(OWNER)
    ctx.emit('sync/status', OWNER)
    await vi.waitFor(() => { expect(existsSync(join(legacy, '.copied-to-aeven-folder'))).toBe(true) })
    expect(existsSync(join(folder, 'chats', 'mine.md'))).toBe(true)
    for (const name of ['theirs.md', 'shared.md', 'unnamed.md']) expect(existsSync(join(folder, 'chats', name))).toBe(false)
  })

  it('reads no chat when it holds nothing to copy', async () => {
    const root = await scratch()
    const legacy = join(root, 'legacy-chats')
    await mkdir(join(legacy, 'node_modules'), { recursive: true })
    const { ctx, service } = await mount(join(root, 'Aeven'), legacy, [{ owner: OWNER, text: `wrote ${legacy}/gone.md` }])
    const inspect = vi.spyOn(ctx.get('sessionPersistence')!, 'inspect')
    await service.folderOf(OWNER)
    ctx.emit('sync/status', OWNER)
    await vi.waitFor(() => { expect(existsSync(join(legacy, '.copied-to-aeven-folder'))).toBe(true) })
    expect(inspect).not.toHaveBeenCalled()
  })

  it('resolves a path another device wrote into its former chats folder to the copy here', async () => {
    const root = await scratch()
    const folder = join(root, 'Aeven')
    const legacy = join(root, 'legacy-chats')
    const { service } = await mount(folder, legacy, [], {
      desktop: { path: '/Users/me/Documents/Aeven', legacyChats: '/Users/me/.aeven/chats' },
    })
    expect(await service.localPath(OWNER, '/Users/me/.aeven/chats/pls-website/index.html')).toBe(join(folder, 'chats', 'pls-website', 'index.html'))
    expect(await service.localPath(OWNER, '/Users/me/.aeven/chats/../secret')).toBeUndefined()
    expect(await service.localPath(OWNER, '/Users/me/elsewhere/file.md')).toBeUndefined()
  })

  it('finds a file this device wrote in its former workspaces folder where it was moved to', async () => {
    const folder = join(await scratch(), 'Aeven')
    const { service } = await mount(folder, join(folder, '..', 'legacy-chats'), [])
    await mkdir(join(folder, 'chats', 'heart'), { recursive: true })
    await writeFile(join(folder, 'chats', 'heart', 'heart.png'), 'picture')
    await mkdir(join(folder, 'workspaces', 'w1', 'kept'), { recursive: true })
    await writeFile(join(folder, 'workspaces', 'w1', 'kept', 'here.png'), 'picture')
    const written = (name: string): string => join(folder, 'workspaces', 'w1', name)
    expect(await service.localPath(OWNER, written('heart/heart.png'))).toBe(join(folder, 'chats', 'heart', 'heart.png'))
    expect(await service.localPath(OWNER, written('kept/here.png'))).toBe(written('kept/here.png'))
    expect(await service.localPath(OWNER, written('nowhere.png'))).toBe(written('nowhere.png'))
  })

  it('resolves a former chats path to the copy here before any device has published its path', async () => {
    const root = await scratch()
    const folder = join(root, 'Aeven')
    await mkdir(join(folder, 'chats', 'pls-website'), { recursive: true })
    await writeFile(join(folder, 'chats', 'pls-website', 'index.html'), 'site')
    const { service } = await mount(folder, join(root, 'legacy-chats'), [])
    expect(await service.localPath(OWNER, '/Users/me/.aeven/chats/pls-website/index.html')).toBe(join(folder, 'chats', 'pls-website', 'index.html'))
    expect(await service.localPath(OWNER, '/home/me/.aeven/chats/pls-website/index.html')).toBe(join(folder, 'chats', 'pls-website', 'index.html'))
    expect(await service.localPath(OWNER, '/Users/me/.aeven/chats/not-copied.md')).toBeUndefined()
    expect(await service.localPath(OWNER, '/Users/me/.aeven/chats/../secret')).toBeUndefined()
  })
})
