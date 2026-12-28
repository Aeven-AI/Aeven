/**
 * The Artifacts list over stored Sessions: a file here carries its card picture's id, a file that should be here and
 * is gone is left out, a file another device holds is listed once that device's picture has arrived, and a later
 * visit, also the first after a restart, is answered at once from the last complete answer while a scan behind it
 * announces what changed.
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { createToolResultMessage, ToolCallId } from '@aeven/llm'
import SessionStore, { SessionId, SessionLogOffset } from '@aeven/session'
import type { Session, SessionEvent } from '@aeven/session'
import ArtifactsService, { type Artifact, type Config } from '@aeven/host-artifacts'
import type { PresentFile } from '@aeven/host-artifact-previews'
import type {} from '@aeven/host-app-preview/types'

const contexts: Context[] = []
const folders: string[] = []
afterEach(async () => {
  for (const ctx of contexts.splice(0)) ctx.registry.delete(ArtifactsService)
  for (const folder of folders.splice(0)) await rm(folder, { recursive: true, force: true })
})

let calls = 0

/** A stored Session, created at `createdAt`, that wrote each path with the `write` tool. */
interface Stored {
  readonly session: Session
  readonly createdAt: number
  readonly owner?: string | undefined
  readonly cwd?: string | undefined
}

async function made(id: string, createdAt: number, paths: readonly string[], owner?: string): Promise<Stored> {
  const ctx = new Context()
  await ctx.plugin(SessionStore)
  const target = ctx.sessions.create(SessionId(id))
  target.append('turn/start', { turn: 1 })
  for (const path of paths) {
    const callId = ToolCallId(`call-${String(++calls)}`)
    target.append('tool/call', { turn: 1, step: 1, callId, name: 'write', arguments: JSON.stringify({ file_path: path, content: 'Body text quagga' }) })
    target.append('tool/result', {
      turn: 1,
      step: 1,
      message: createToolResultMessage({ callId, content: [{ type: 'text', text: `Created file ${path}` }], isError: false }),
    }, { surfaceOp: 'append' })
  }
  return { session: target, createdAt, owner }
}

/**
 * The service mounted on stored Sessions, a filesystem holding `here`, a picture service that knows `pictured`, and
 * a preview service whose published sites hold the pages in `publishedPages`.
 */
async function mount(
  sessions: Stored[], here: Set<string>, pictured: Set<string> = new Set(), others?: Map<string, PresentFile>, config: Partial<Config> = {},
  publishedPages: ReadonlySet<string> = new Set(), projectPages: ReadonlySet<string> = new Set(),
) {
  const ctx = new Context()
  contexts.push(ctx)
  const header = (stored: Stored) => ({
    ...stored.session.header, createdAt: stored.createdAt, owner: stored.owner, ...stored.cwd === undefined ? {} : { cwd: stored.cwd },
  })
  const storedNow = async () => sessions.map(stored => ({ header: header(stored), revision: `r${String(stored.session.snapshotEvents().length)}` }))
  const listSnapshots = vi.fn(storedNow)
  ctx.provide('sessionPersistence', {
    listSnapshots,
    snapshot: async (id: string) => (await storedNow()).find(entry => entry.header.id === id),
    inspect: async (id: string) => {
      const stored = sessions.find(entry => entry.session.header.id === id) as Stored
      return { meta: header(stored), inheritedEventCount: SessionLogOffset(0), events: stored.session.snapshotEvents() }
    },
  })
  const acting = new AsyncLocalStorage<{ id: string }>()
  ctx.provide('identityUsers', {
    enforcing: true,
    mayAccess: (owner: string | undefined) => acting.getStore() === undefined || owner === acting.getStore()?.id,
    mayReach: (state: { owner?: string }) => acting.getStore() === undefined || state.owner === acting.getStore()?.id,
    actingUser: () => acting.getStore() ?? { id: 'account-1' },
    runAs: <T>(user: { id: string }, work: () => T): T => acting.run(user, work),
  })
  ctx.provide('fs', {
    resolve: async (path: string) => ({ displayPath: path }),
    stat: async (target: { displayPath: string }) => (here.has(target.displayPath) ? { version: 'v1', type: 'file', size: 1 } : undefined),
    streamText: async () => (async function* () { yield '<!doctype html>' })(),
  })
  ctx.provide('appProjects', {
    // The registry keys a folder outside the workspace from the filesystem root without its leading slash.
    published: (_session: string, paths: readonly string[]) =>
      paths.some(path => [...publishedPages].some(page => page.replace(/^\/+/u, '') === path.replace(/^\/+/u, ''))),
    projectAt: async (page: string) => (projectPages.has(page) ? { built: undefined } : undefined),
    keepCopy: (session: string, path: string, owner: string | undefined, stamp?: string) => { kept.push([session, path, owner, stamp]) },
  })
  const kept: Array<[string, string, string | undefined, string | undefined]> = []
  ctx.provide('artifactThumbs', {
    idOf: async (_session: string, path: string, locate: (path: string) => Promise<unknown>) => (await locate(path) === undefined ? undefined : `here:${path}`),
    idOfCopy: (_path: string, attachmentId: string) => `copy:${attachmentId}`,
    known: async (_session: string, path: string) => (pictured.has(path) ? `elsewhere:${path}` : undefined),
    publishPresent: async (files: readonly unknown[]) => { published.push(files); publishedBy.push(acting.getStore()?.id) },
    presentElsewhere: async () => others,
  })
  const published: Array<readonly unknown[]> = []
  const publishedBy: Array<string | undefined> = []
  const changes: Array<[string, readonly Artifact[]]> = []
  /** The account each change was addressed to, in the order of `changes`; undefined for every reader. */
  const addressed: Array<string | undefined> = []
  ctx.on('artifacts/change', (sessionId, items, account) => { changes.push([sessionId, items]); addressed.push(account) })
  // The schema fills every setting the spec leaves out.
  await ctx.plugin(ArtifactsService, ArtifactsService.Config(config as Config))
  const service = ctx.get('artifacts') as ArtifactsService
  const list = () => service.list({}, new AbortController().signal)
  const search = (query: string) => service.search({ query }, new AbortController().signal)
  /** Search as one signed-in account, as a Host that stores several accounts answers it. */
  const searchAs = (account: string, query: string) => acting.run({ id: account }, () => search(query))
  /** List as one signed-in account. */
  const listAs = (account: string) => acting.run({ id: account }, () => list())
  return { ctx, list, listAs, search, searchAs, listSnapshots, changes, addressed, published, publishedBy, kept }
}

const byPath = (items: readonly Artifact[]) => Object.fromEntries(items.map(item => [item.path, item]))

describe('what another device did reaches an open page', () => {
  it('announces an app published or unpublished elsewhere, without a visit', async () => {
    const page = '/work/live/index.html'
    const publishedPages = new Set<string>()
    const { ctx, listAs, changes } = await mount([await made('s1', 1000, [page], 'account-1')], new Set([page]), new Set(), undefined, {}, publishedPages)
    expect((await listAs('account-1')).items[0]?.published).toBe(false)

    publishedPages.add(page)
    ctx.emit('app-preview/published', SessionId('s1'), ['work/live'], { owner: 'account-1' })
    expect(changes.map(([id, items]) => [id, items.map(item => item.published)])).toEqual([['s1', [true]]])

    publishedPages.clear()
    ctx.emit('app-preview/published', SessionId('s1'), [], { owner: 'account-1' })
    expect(changes.at(-1)?.[1].map(item => item.published)).toEqual([false])
  })

  it('announces what a conversation that ran elsewhere made, once its messages pause', async () => {
    const sessions = [await made('s1', 1000, ['/work/a.md'], 'account-1')]
    const { ctx, listAs, changes } = await mount(sessions, new Set(['/work/a.md', '/work/b.md']), new Set(), undefined, { followDelayMs: 20 })
    await listAs('account-1')
    sessions.unshift(await made('s2', 2000, ['/work/b.md'], 'account-1'))
    ctx.emit('session-handoff/imported', 'account-1', SessionId('s2'))
    ctx.emit('session-handoff/imported', 'account-1', SessionId('s2'))
    await vi.waitFor(() => { expect(changes.map(([id, items]) => [id, items.map(item => item.path)])).toEqual([['s2', ['/work/b.md']]]) })
    expect((await listAs('account-1')).items.map(item => item.path)).toEqual(['/work/b.md', '/work/a.md'])
  })

  it('makes a conversation that ran elsewhere searchable without listing every stored conversation again', async () => {
    const sessions = [await made('s1', 1000, ['/work/a.md'], 'account-1')]
    const { ctx, listAs, searchAs, listSnapshots, changes } = await mount(sessions, new Set(['/work/a.md', '/work/b.md']), new Set(), undefined, { followDelayMs: 20 })
    await listAs('account-1')
    await vi.waitFor(async () => { expect((await searchAs('account-1', 'a.md')).complete).toBe(true) })
    sessions.unshift(await made('s2', 2000, ['/work/b.md'], 'account-1'))
    const listings = listSnapshots.mock.calls.length
    ctx.emit('session-handoff/imported', 'account-1', SessionId('s2'))
    await vi.waitFor(() => { expect(changes.map(([id]) => id)).toEqual(['s2']) })
    // The index update the arrival started has had its turns by now.
    await new Promise((resolve) => { setTimeout(resolve, 50) })
    expect(listSnapshots.mock.calls.length).toBe(listings)
    expect((await searchAs('account-1', 'b.md')).ids).toHaveLength(1)
  })

  it('announces the files another device now holds when its record arrives', async () => {
    const others = new Map<string, PresentFile>([['s1\0/remote/kept.md', { sessionId: 's1', path: '/remote/kept.md' }]])
    const { ctx, listAs, changes } = await mount(
      [await made('s1', 1000, ['/remote/kept.md', '/remote/later.md'], 'account-1')], new Set(), new Set(), others, { followDelayMs: 20 })
    expect((await listAs('account-1')).items.map(item => item.path)).toEqual(['/remote/kept.md'])
    others.set('s1\0/remote/later.md', { sessionId: 's1', path: '/remote/later.md' })
    ctx.emit('artifact-previews/present', 'account-1')
    await vi.waitFor(() => { expect(changes.at(-1)?.[1].map(item => item.path).sort()).toEqual(['/remote/kept.md', '/remote/later.md']) })
  })
})

describe('artifacts list', () => {
  it('gives a file here its picture id, leaves out one gone from this device, and lists another device\'s with or without a picture', async () => {
    const mine = join(homedir(), 'Documents', 'gone.md')
    const stored = await made('s1', 1000, ['/work/here.md', mine, '/remote/theirs.md', '/remote/unpictured.md'])
    const { list } = await mount([stored], new Set(['/work/here.md']), new Set(['/remote/theirs.md', mine]))

    const items = byPath((await list()).items)
    expect(Object.keys(items).sort()).toEqual(['/remote/theirs.md', '/remote/unpictured.md', '/work/here.md'])
    expect(items['/remote/unpictured.md']?.missing).toBe(true)
    expect(items['/remote/unpictured.md']?.thumb).toBeUndefined()
    expect(items['/work/here.md']).toMatchObject({ thumb: 'here:/work/here.md', version: 'v1:1' })
    expect(items['/work/here.md']?.missing).toBeUndefined()
    expect(items['/remote/theirs.md']).toMatchObject({ missing: true, thumb: 'elsewhere:/remote/theirs.md' })
  })

  it('says of each page here whether its site is published, and nothing of other files', async () => {
    const stored = await made('s1', 1000, ['/work/live/index.html', '/work/draft/index.html', '/work/notes.md'])
    const here = new Set(['/work/live/index.html', '/work/draft/index.html', '/work/notes.md'])
    const { list } = await mount([stored], here, new Set(), undefined, {}, new Set(['/work/live/index.html']))

    const items = byPath((await list()).items)
    expect(items['/work/live/index.html']?.published).toBe(true)
    expect(items['/work/draft/index.html']?.published).toBe(false)
    expect(items['/work/notes.md']?.published).toBeUndefined()
  })

  it("lists only the pages a Session's results name, never a page a site was published from on its own", async () => {
    const stored = await made('s1', 1000, ['/work/live/index.html'])
    const here = new Set(['/work/live/index.html', '/work/shop/index.html'])
    const { list } = await mount([stored], here, new Set(), undefined, {}, new Set(['/work/live/index.html', '/work/shop/index.html']))

    const items = (await list()).items
    expect(items.map(item => item.path)).toEqual(['/work/live/index.html'])
    expect(items[0]).toMatchObject({ kind: 'page', published: true, version: 'v1:1' })
  })

  it('leaves out a published app whose page is on no device that recorded it, and never links a card to a published site', async () => {
    const stored = await made('s1', 1000, ['/remote/mirror/index.html', '/remote/held/index.html'])
    const others = new Map([[`${stored.session.header.id}\0/remote/held/index.html`, { sessionId: stored.session.header.id, path: '/remote/held/index.html' }]])
    const published = new Set(['/remote/shop/index.html', '/remote/mirror/index.html', '/remote/held/index.html'])
    const { list } = await mount([stored], new Set(), new Set(), others, {}, published)

    const items = (await list()).items
    expect(items.map(item => item.path)).toEqual(['/remote/held/index.html'])
    expect(items[0]).toMatchObject({ kind: 'page', missing: true, published: true })
    expect(items[0]).not.toHaveProperty('site')
  })

  it("says a page another device holds inside the conversation's folder is published, by the site of its workspace folder", async () => {
    const stored = { ...await made('s1', 1000, ['/chats/s1/zenwax/index.html']), cwd: '/chats/s1' }
    const others = new Map([[`${stored.session.header.id}\0/chats/s1/zenwax/index.html`, { sessionId: stored.session.header.id, path: '/chats/s1/zenwax/index.html' }]])
    // The site registry keys the folder relative to the conversation's workspace.
    const { list } = await mount([stored], new Set(), new Set(), others, {}, new Set(['zenwax/index.html']))

    expect((await list()).items).toEqual([expect.objectContaining({ path: '/chats/s1/zenwax/index.html', missing: true, published: true })])
  })

  it('shows a published app another device holds once, opening in its conversation with its picture', async () => {
    const stored = await made('s1', 1000, ['/Users/Mac/Documents/Aeven/vase-reassembly/index.html'])
    const others = new Map([[`${stored.session.header.id}\0/Users/Mac/Documents/Aeven/vase-reassembly/index.html`, {
      sessionId: stored.session.header.id,
      path: '/Users/Mac/Documents/Aeven/vase-reassembly/index.html',
      thumb: '76602cf518de1c2dcde48e5b499ef125b184bb49',
    }]])
    const { list } = await mount(
      [stored],
      new Set(),
      new Set(),
      others,
      {},
      new Set(['Users/Mac/Documents/Aeven/vase-reassembly/index.html']),
    )

    const items = (await list()).items
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({
      path: '/Users/Mac/Documents/Aeven/vase-reassembly/index.html',
      missing: true,
      published: true,
      thumb: '76602cf518de1c2dcde48e5b499ef125b184bb49',
    })
    expect(items[0]).not.toHaveProperty('site')
  })

  it("has the folder of each page here kept for the account's other devices, and no other file's", async () => {
    const stored = await made('s1', 1000, ['/work/live/index.html', '/work/notes.md', '/remote/site/index.html'])
    const { list, kept } = await mount([stored], new Set(['/work/live/index.html', '/work/notes.md']))

    await list()
    expect(kept).toEqual([[stored.session.header.id, '/work/live/index.html', stored.owner, expect.stringMatching(/^v1:1:/)]])
  })

  it('lists a generated picture the Session also saved as a file once, as that file', async () => {
    const stored = await made('s1', 1000, ['/work/pictures/goal.jpg'])
    const attachmentId = `sha256:${'d'.repeat(64)}`
    const callId = ToolCallId(`call-${String(++calls)}`)
    stored.session.append('tool/call', { turn: 1, step: 1, callId, name: 'generate_image', arguments: JSON.stringify({ prompt: 'a goal' }) })
    stored.session.append('tool/result', {
      turn: 1, step: 1, message: createToolResultMessage({
        callId, content: [{ type: 'image', attachment: { attachmentId, mediaType: 'image/jpeg', bytes: 1 } }] as never, isError: false,
      }),
    }, { surfaceOp: 'append' })
    stored.session.append('tool/result-file', {
      turn: 1, path: '/work/pictures/goal.jpg', file: { attachmentId, mediaType: 'image/jpeg', name: 'goal.jpg', bytes: 1 },
    } as never)
    const { list } = await mount([stored], new Set(), new Set())

    const items = (await list()).items.filter(item => item.attachmentId === attachmentId)
    expect(items.map(item => item.path)).toEqual(['/work/pictures/goal.jpg'])
  })

  it('gives a generated clip the picture id of its stored copy, and lists a film whose call stored a page without one', async () => {
    const stored = await made('s1', 1000, [])
    type Content = Parameters<typeof createToolResultMessage>[0]['content']
    const result = (name: string, content: Content, meta?: NonNullable<SessionEvent<'tool/result'>['data']['meta']>): void => {
      const callId = ToolCallId(`call-${String(++calls)}`)
      stored.session.append('tool/call', { turn: 1, step: 1, callId, name, arguments: '{}' })
      stored.session.append('tool/result', {
        turn: 1, step: 1, message: createToolResultMessage({ callId, content, isError: false }), ...meta === undefined ? {} : { meta },
      }, { surfaceOp: 'append' })
    }
    // The list reads a result's stored copy from the logged JSON, so the copy's id carries no brand here.
    const clip = [{ type: 'file', attachment: { attachmentId: 'sha256:clip', mediaType: 'video/mp4', name: 'clip.mp4', bytes: 1 } }]
    result('generate_video', clip as unknown as Content)
    result('show_motion', [{ type: 'text', text: 'shown' }], { compositionDir: '/work/page-film', film: { attachmentId: 'sha256:page' } })
    const { list } = await mount([stored], new Set(), new Set())

    const items = byPath((await list()).items)
    expect(items['clip.mp4']).toMatchObject({ stored: true, thumb: 'copy:sha256:clip' })
    expect(items['/work/page-film/renders/page-film.mp4']).toMatchObject({ kind: 'video', pending: true, missing: true })
    expect(items['/work/page-film/renders/page-film.mp4']?.thumb).toBeUndefined()
  })

  it('answers a later visit from the last complete answer and announces what the scan behind it found', async () => {
    const sessions = [await made('s1', 1000, ['/work/a.md'])]
    const here = new Set(['/work/a.md', '/work/b.md'])
    const { list, listSnapshots, changes } = await mount(sessions, here)
    const first = await list()
    expect(first.items.map(item => item.path)).toEqual(['/work/a.md'])

    sessions.unshift(await made('s2', 2000, ['/work/b.md']))
    const scans = listSnapshots.mock.calls.length
    const second = await list()
    expect(second).toBe(first)
    await vi.waitFor(() => { expect(changes.map(([id]) => id)).toEqual(['s2']) })
    expect(changes[0]?.[1].map(item => item.path)).toEqual(['/work/b.md'])
    expect(listSnapshots.mock.calls.length).toBeGreaterThan(scans)

    await vi.waitFor(async () => { expect((await list()).items.map(item => item.path)).toEqual(['/work/b.md', '/work/a.md']) })
  })

  it('answers the first visit after a restart from the last complete answer and announces what the scan behind it found', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'avn-artifacts-'))
    folders.push(folder)
    const cacheFile = join(folder, 'lists.json')
    const sessions = [await made('s1', 1000, ['/work/a.md']), await made('s0', 500, ['/work/z.md'])]
    const here = new Set(['/work/a.md', '/work/b.md', '/work/z.md'])
    const before = await mount(sessions, here, new Set(), undefined, { cacheFile })
    expect((await before.list()).items.map(item => item.path).sort()).toEqual(['/work/a.md', '/work/z.md'])
    before.ctx.registry.delete(ArtifactsService)
    await vi.waitFor(async () => { expect(JSON.parse(await readFile(cacheFile, 'utf8'))).toHaveProperty('answers.account-1') })

    sessions.unshift(await made('s2', 2000, ['/work/b.md']))
    const after = await mount(sessions, here, new Set(), undefined, { cacheFile, readsPerPage: 1 })
    const answer = await after.list()
    expect(answer.nextCursor).toBeNull()
    expect(answer.items.map(item => item.path).sort()).toEqual(['/work/a.md', '/work/z.md'])
    await vi.waitFor(() => { expect(after.changes.map(([id]) => id)).toEqual(['s2']) })
    // The stopping service writes the answer that scan found; the folder goes only once that write has landed.
    after.ctx.registry.delete(ArtifactsService)
    await vi.waitFor(async () => { expect(JSON.stringify(JSON.parse(await readFile(cacheFile, 'utf8')))).toContain('/work/b.md') })
  })

  it('announces a Session whose files are all gone with an empty list', async () => {
    const mine = join(homedir(), 'work', 'a.md')
    const here = new Set([mine])
    const { list, changes } = await mount([await made('s1', 1000, [join(homedir(), 'a.md')]), await made('s2', 900, [mine])], here)
    expect((await list()).items.map(item => item.path)).toEqual([mine])
    here.delete(mine)
    await list()
    await vi.waitFor(() => { expect(changes).toEqual([['s2', []]]) })
  })
})

describe('a shared project\'s chat that hides its earlier history', () => {
  it('lists and sends a member who joined later only the images Æven generated from their join on', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      const ctx = new Context()
      await ctx.plugin(SessionStore)
      const chat = ctx.sessions.create(SessionId('chat'), { meta: { owner: 'owner', project: 'p-1' } })
      chat.append('turn/start', { turn: 1 })
      type Content = Parameters<typeof createToolResultMessage>[0]['content']
      const generate = (name: string): SessionEvent[] => {
        const callId = ToolCallId(`call-${String(++calls)}`)
        const image = [{ type: 'image', attachment: { attachmentId: `sha256:${name}`, mediaType: 'image/png', name: `${name}.png`, bytes: 1, width: 1, height: 1 } }]
        return [
          chat.append('tool/call', { turn: 1, step: 1, callId, name: 'generate_image', arguments: JSON.stringify({ prompt: name }) }),
          chat.append('tool/result', {
            turn: 1, step: 1, message: createToolResultMessage({ callId, content: image as unknown as Content, isError: false }),
          }, { surfaceOp: 'append' }),
        ]
      }
      vi.setSystemTime(1_000)
      generate('before')
      const { ctx: host, listAs, changes, addressed } = await mount([{ session: chat, createdAt: 1_000, owner: 'owner' }], new Set())
      Object.assign(host.get('identityUsers') as object, {
        mayAccess: () => true,
        mayReach: () => true,
        historyStart: (_state: unknown, caller: { id: string } | undefined) => (caller?.id === 'late' ? 2_000 : undefined),
        projectMembers: () => ['owner', 'late'],
      })
      const names = (items: readonly Artifact[]) => items.map(item => item.name).sort()

      // Shown by default: the member who joined later lists what was made before they joined.
      expect(names((await listAs('late')).items)).toEqual(['before.png'])
      ;(chat.append as unknown as (type: string, data: unknown) => void)('group/history', { shared: false, changedBy: { account: 'owner' } })
      vi.setSystemTime(2_000)
      for (const event of generate('after')) host.emit('session/event', chat, event)
      await vi.waitFor(() => { expect(addressed).toEqual(['owner', 'late']) })
      expect(changes.map(([id, items]) => [id, names(items)])).toEqual([['chat', ['after.png', 'before.png']], ['chat', ['after.png']]])

      // A fresh Host lists from the stored log as each account reads it.
      const fresh = await mount([{ session: chat, createdAt: 1_000, owner: 'owner' }], new Set())
      Object.assign(fresh.ctx.get('identityUsers') as object, {
        mayAccess: () => true,
        mayReach: () => true,
        historyStart: (_state: unknown, caller: { id: string } | undefined) => (caller?.id === 'late' ? 2_000 : undefined),
        projectMembers: () => ['owner', 'late'],
      })
      expect(names((await fresh.listAs('late')).items)).toEqual(['after.png'])
      expect(names((await fresh.listAs('owner')).items)).toEqual(['after.png', 'before.png'])
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('apps a Session scaffolded', () => {
  /** A project folder on disk whose `package.json` is written now, and the Session that wrote it with a file tool. */
  async function project(createdAt: number): Promise<{ stored: Stored; page: string }> {
    const root = await mkdtemp(join(tmpdir(), 'avn-artifacts-app-'))
    folders.push(root)
    const folder = join(root, 'shop')
    await mkdir(folder)
    await writeFile(join(folder, 'package.json'), '{}')
    return { stored: await made('app', createdAt, [join(folder, 'package.json')]), page: join(folder, 'index.html') }
  }

  it('lists the page of a project made since the Session began, without the candidate mark', async () => {
    const { stored, page } = await project(1000)
    const { list } = await mount([stored], new Set([page]), new Set(), undefined, {}, new Set(), new Set([page]))

    const items = (await list()).items
    expect(items.map(item => item.path)).toEqual([page])
    expect(items[0]).toMatchObject({ kind: 'page', version: 'v1:1' })
    expect(items[0]).not.toHaveProperty('project')
  })

  it('lists an app whose project has no page file by its folder page, versioned by its package.json', async () => {
    const { stored, page } = await project(1000)
    const manifest = join(page, '..', 'package.json')
    const { list } = await mount([stored], new Set([manifest]), new Set(), undefined, {}, new Set(), new Set([page]))

    const items = (await list()).items
    expect(items.map(item => item.path)).toEqual([page])
    expect(items[0]).toMatchObject({ kind: 'page', version: 'v1:1', published: false })
    expect(items[0]?.missing).toBeUndefined()
  })

  it('lists an app with no page file that a Session without a working directory names relative to its own folder', async () => {
    const { page } = await project(1000)
    const root = join(page, '..', '..')
    const stored = await made('web', 1000, ['shop/index.html'])
    const { ctx, list, kept } = await mount([stored], new Set([join(root, 'shop', 'package.json')]), new Set(), undefined, {}, new Set(), new Set([page]))
    const files = ctx.get('fs') as unknown as { resolve: (path: string) => Promise<{ displayPath: string }> }
    files.resolve = async path => ({ displayPath: isAbsolute(path) ? path : join(root, path) })

    const items = (await list()).items
    expect(items.map(item => item.path)).toEqual(['shop/index.html'])
    expect(items[0]).toMatchObject({ kind: 'page', version: 'v1:1' })
    expect(items[0]?.missing).toBeUndefined()
    expect(kept.map(([, path]) => path).sort()).toEqual([page, 'shop/index.html'].sort())
  })

  it('lists an app with no page file that another device named by its own absolute path', async () => {
    const { page } = await project(1000)
    const written = '/Users/someone/Documents/Aeven/chats/shop'
    const stored = await made('synced', 1000, [`${written}/index.html`])
    const { ctx, list } = await mount([stored], new Set([join(page, '..', 'package.json')]), new Set(), undefined, {}, new Set(), new Set([page]))
    ctx.provide('aevenFolder', {
      localPath: async (_owner: string, path: string) => path.replace(written, join(page, '..')),
    } as never)

    const items = (await list()).items
    expect(items.map(item => item.path)).toEqual([`${written}/index.html`])
    expect(items[0]).toMatchObject({ kind: 'page', version: 'v1:1' })
    expect(items[0]?.missing).toBeUndefined()
  })

  it('leaves out a page whose project was on disk before the Session began', async () => {
    const { stored, page } = await project(Date.now() + 3_600_000)
    const { list } = await mount([stored], new Set([page]), new Set(), undefined, {}, new Set(), new Set([page]))

    expect((await list()).items).toEqual([])
  })

  it('leaves out a page whose folder is not a project the preview runs, with or without a page file', async () => {
    const { stored, page } = await project(1000)
    const unrecognized = await mount([stored], new Set([page]))
    expect((await unrecognized.list()).items).toEqual([])

    const elsewhere = await mount([stored], new Set(), new Set(), undefined, {}, new Set(), new Set())
    expect((await elsewhere.list()).items).toEqual([])
  })
})

describe('files other devices hold', () => {
  it('records what this device holds after a full scan, without the files it lacks', async () => {
    const { list, published } = await mount([await made('s1', 1000, ['/work/here.md', '/remote/theirs.md'])], new Set(['/work/here.md']))
    await list()
    expect(published.at(-1)).toEqual([expect.objectContaining({ sessionId: 's1', path: '/work/here.md', thumb: 'here:/work/here.md', kind: 'document' })])
  })

  it('lists exactly the files another device recorded, with its picture, once one has recorded any', async () => {
    const mine = join(homedir(), 'Documents', 'Aeven', 'deck.pdf')
    const others = new Map<string, PresentFile>([
      ['s1\0/remote/kept.md', { sessionId: 's1', path: '/remote/kept.md', thumb: 'their-picture' }],
      [`s1\0${mine}`, { sessionId: 's1', path: mine }],
    ])
    const stored = await made('s1', 1000, ['/remote/kept.md', '/remote/deleted.md', mine])
    const { list } = await mount([stored], new Set(), new Set(), others)

    const items = byPath((await list()).items)
    expect(Object.keys(items).sort()).toEqual(['/remote/kept.md', mine].sort())
    expect(items['/remote/kept.md']).toMatchObject({ missing: true, thumb: 'their-picture' })
    expect(items[mine]).toMatchObject({ missing: true })
  })

  it('lists a file another device recorded even where this Host\'s copy of the log does not name it yet', async () => {
    const recorded = (sessionId: string, path: string): PresentFile => ({
      id: `${sessionId}:${path}`, sessionId, path, name: path.split('/').pop(), title: 'Pitch', kind: 'slides', createdAt: 5000,
      version: 'their-version', thumb: 'their-picture',
    })
    const others = new Map<string, PresentFile>([
      ['s1\0/Users/me/Pitch.key', recorded('s1', '/Users/me/Pitch.key')],
      ['s9\0/Users/me/Other.key', recorded('s9', '/Users/me/Other.key')],
      ['s1\0/Users/me/broken.key', { sessionId: 's1', path: '/Users/me/broken.key', kind: 'spreadsheet' }],
    ])
    const { list } = await mount([await made('s1', 1000, ['/work/here.md'])], new Set(['/work/here.md']), new Set(), others)

    const items = byPath((await list()).items)
    expect(Object.keys(items).sort()).toEqual(['/Users/me/Other.key', '/Users/me/Pitch.key', '/work/here.md'])
    expect(items['/Users/me/Pitch.key']).toMatchObject({ kind: 'slides', title: 'Pitch', missing: true, thumb: 'their-picture' })
    expect(items['/Users/me/Pitch.key']?.version).toBeUndefined()
  })

  it('lists an app another device recorded by its source page and its build page by the build page alone', async () => {
    const recorded = (sessionId: string, path: string): PresentFile => ({
      id: `${sessionId}:${path}`, sessionId, path, name: 'index.html', title: 'Zen', kind: 'page', createdAt: 5000,
    })
    const others = new Map<string, PresentFile>([
      ['s1\0zen/index.html', recorded('s1', 'zen/index.html')],
      ['s1\0zen/dist/index.html', recorded('s1', 'zen/dist/index.html')],
      ['s9\0shop/index.html', recorded('s9', 'shop/index.html')],
      ['s9\0shop/build/index.html', recorded('s9', 'shop/build/index.html')],
      ['s9\0blog/index.html', recorded('s9', 'blog/index.html')],
    ])
    const stored = { ...await made('s1', 1000, ['zen/dist/index.html']), cwd: '/work' }
    const { list } = await mount([stored], new Set(['zen/dist/index.html']), new Set(), others)

    expect((await list()).items.map(item => `${item.sessionId} ${item.path}`).sort()).toEqual([
      's1 zen/dist/index.html', 's9 blog/index.html', 's9 shop/build/index.html',
    ])
  })
})

describe('background scans', () => {
  it('scans every account in the background, each as that account, and records each one\'s files', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval'] })
    try {
      const sessions = [await made('a1', 1000, ['/work/a.md'], 'alice'), await made('b1', 900, ['/work/b.md'], 'bob')]
      const here = new Set(['/work/a.md', '/work/b.md'])
      const { publishedBy, published } = await mount(sessions, here, new Set(), undefined, { backgroundScanMs: 60_000 })
      expect(published).toEqual([])
      await vi.advanceTimersByTimeAsync(6_000)
      await vi.waitFor(() => { expect([...publishedBy].sort()).toEqual(['alice', 'bob']) })
      const pathsOf = (index: number): string[] => (published[index] as Array<{ path: string }>).map(file => file.path)
      const byAccount: Record<string, string[]> = Object.fromEntries(publishedBy.map((account, index) => [account ?? '', pathsOf(index)]))
      expect(byAccount).toEqual({ alice: ['/work/a.md'], bob: ['/work/b.md'] })
    } finally {
      vi.useRealTimers()
    }
  })

  it('scans in a later pass only the account whose Session changed since its last scan', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval'] })
    try {
      const alice = await made('a1', 1000, ['/work/a.md'], 'alice')
      const sessions = [alice, await made('b1', 900, ['/work/b.md'], 'bob')]
      const { publishedBy } = await mount(sessions, new Set(['/work/a.md', '/work/b.md']), new Set(), undefined, { backgroundScanMs: 60_000 })
      await vi.advanceTimersByTimeAsync(6_000)
      await vi.waitFor(() => { expect([...publishedBy].sort()).toEqual(['alice', 'bob']) })

      await vi.advanceTimersByTimeAsync(60_000)
      // The pass yields to the event loop after each account; it ends before the next one is due.
      for (let turn = 0; turn < 4; turn++) await new Promise(resolve => setImmediate(resolve))
      expect([...publishedBy].sort()).toEqual(['alice', 'bob'])

      alice.session.append('turn/start', { turn: 2 })
      await vi.advanceTimersByTimeAsync(60_000)
      await vi.waitFor(() => { expect([...publishedBy].sort()).toEqual(['alice', 'alice', 'bob']) })
    } finally {
      vi.useRealTimers()
    }
  })

  it('reports a background pass whose listing fails instead of leaving a rejection, and scans at the next pass', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval'] })
    try {
      const { listSnapshots, publishedBy } = await mount([await made('a1', 1000, ['/work/a.md'], 'alice')], new Set(['/work/a.md']), new Set(), undefined, { backgroundScanMs: 60_000 })
      listSnapshots.mockRejectedValueOnce(new Error('duplicate JSONL session id "s" appears in multiple project directories'))
      await vi.advanceTimersByTimeAsync(6_000)
      await vi.waitFor(() => { expect(listSnapshots).toHaveBeenCalled() })
      expect(publishedBy).toEqual([])
      await vi.advanceTimersByTimeAsync(60_000)
      await vi.waitFor(() => { expect(publishedBy).toEqual(['alice']) })
    } finally {
      vi.useRealTimers()
    }
  })

  it('scans nothing in the background when the deployment turns it off', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval'] })
    try {
      const { published } = await mount([await made('a1', 1000, ['/work/a.md'], 'alice')], new Set(['/work/a.md']))
      await vi.advanceTimersByTimeAsync(3_600_000)
      expect(published).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('scans that need several pages', () => {
  it('reads every page in the background before recording the account\'s files', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval'] })
    try {
      const sessions = [await made('a1', 2000, ['/work/a.md'], 'alice'), await made('a2', 1000, ['/work/b.md'], 'alice')]
      const here = new Set(['/work/a.md', '/work/b.md'])
      const { published } = await mount(sessions, here, new Set(), undefined, { backgroundScanMs: 60_000, readsPerPage: 1 })
      await vi.advanceTimersByTimeAsync(6_000)
      await vi.waitFor(() => { expect(published).toHaveLength(1) })
      expect((published[0] as Array<{ path: string }>).map(file => file.path).sort()).toEqual(['/work/a.md', '/work/b.md'])
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('background pass listings', () => {
  it('lists the stored Sessions once for a pass over every account and every page', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval'] })
    try {
      const owners = ['alice', 'bob', 'carol']
      const sessions = await Promise.all(owners.flatMap((owner, index) => [
        made(`${owner}-1`, 3000 - index * 10, [`/work/${owner}-1.md`], owner),
        made(`${owner}-2`, 2000 - index * 10, [`/work/${owner}-2.md`], owner),
      ]))
      const here = new Set(owners.flatMap(owner => [`/work/${owner}-1.md`, `/work/${owner}-2.md`]))
      const config = { backgroundScanMs: 60_000, readsPerPage: 1 }
      const { publishedBy, published, listSnapshots } = await mount(sessions, here, new Set(), undefined, config)
      await vi.advanceTimersByTimeAsync(6_000)
      await vi.waitFor(() => { expect([...publishedBy].sort()).toEqual(['alice', 'bob', 'carol']) })
      expect(listSnapshots).toHaveBeenCalledTimes(1)
      const byAccount = Object.fromEntries(publishedBy.map((account, index) => [
        account ?? '', (published[index] as Array<{ path: string }>).map(file => file.path).sort(),
      ]))
      expect(byAccount).toEqual({
        alice: ['/work/alice-1.md', '/work/alice-2.md'],
        bob: ['/work/bob-1.md', '/work/bob-2.md'],
        carol: ['/work/carol-1.md', '/work/carol-2.md'],
      })
    } finally {
      vi.useRealTimers()
    }
  })

  it('locates synced files of a shared project session whose header cwd is another device path via workspaceFiles', async () => {
    const foreignCwd = '/datadrive/apps/aeven-hosted/home/sandbox/accounts/.projects/p1'
    const foreignFile = `${foreignCwd}/shots/clients-loading.png`
    const stored = { ...await made('s-shared', 2000, [foreignFile, 'shots/agenda-loading.png'], 'account-1'), cwd: foreignCwd }
    const others = new Map<string, PresentFile>([
      [`s-shared\0${foreignCwd}/shots/agenda-loading.png`, {
        id: 's-shared:/datadrive/apps/aeven-hosted/home/sandbox/accounts/.projects/p1/shots/agenda-loading.png',
        sessionId: 's-shared',
        path: `${foreignCwd}/shots/agenda-loading.png`,
        name: 'agenda-loading.png',
        title: 'agenda-loading.png',
        kind: 'image',
        createdAt: 2000,
        thumb: 'remote-thumb',
      }],
    ])
    const { ctx, list } = await mount([stored], new Set(), new Set(), others)
    ctx.provide('workspaceFiles', {
      locateFile: async (_sessionId: string, path: string) => {
        if (path === foreignFile) return { target: { displayPath: '/Users/me/Aeven/ZenWax/shots/clients-loading.png' }, info: { version: 'v2', type: 'file', size: 33 } }
        if (path === 'shots/agenda-loading.png') return { target: { displayPath: '/Users/me/Aeven/ZenWax/shots/agenda-loading.png' }, info: { version: 'v3', type: 'file', size: 24 } }
        return undefined
      },
    })

    const { items } = await list()
    // Both files resolve on this device via workspaceFiles (not missing), and the peer's duplicate absolute record is deduplicated.
    expect(items).toHaveLength(2)
    expect(items.find(item => item.path === foreignFile)).toMatchObject({ version: 'v2:33' })
    expect(items.find(item => item.path === foreignFile)?.missing).toBeUndefined()
    expect(items.find(item => item.path === 'shots/agenda-loading.png')).toMatchObject({ version: 'v3:24' })
    expect(items.find(item => item.path === 'shots/agenda-loading.png')?.missing).toBeUndefined()
  })
})

describe('search', () => {
  it('gives an account the same results on a Host that also stores other accounts as on a device that stores only its own', async () => {
    const mine = [
      await made('mine-1', 3000, ['/remote/letter.md', '/remote/plan.md'], 'account-1'),
      await made('mine-2', 2000, ['/remote/recipe.md'], 'account-1'),
    ]
    // Another account's files match the same word, and by name, which ranks above the text the account's own match by.
    const theirs = await Promise.all(Array.from({ length: 6 }, (_, n) => made(`theirs-${String(n)}`, 1000 + n, [`/remote/quagga-${String(n)}.md`], 'account-2')))
    const device = await mount(mine, new Set(), new Set(), undefined, { searchLimit: 3 })
    const hosted = await mount([...theirs, ...mine], new Set(), new Set(), undefined, { searchLimit: 3 })

    await vi.waitFor(async () => { expect((await device.searchAs('account-1', 'quagga')).complete).toBe(true) })
    await vi.waitFor(async () => { expect((await hosted.searchAs('account-1', 'quagga')).complete).toBe(true) })
    const onDevice = (await device.searchAs('account-1', 'quagga')).ids
    expect(onDevice).toHaveLength(3)
    expect((await hosted.searchAs('account-1', 'quagga')).ids).toEqual(onDevice)
  })

  it('finds the files a stored Session gained since it was indexed, as when another device\'s events arrive', async () => {
    const stored = await made('s1', 1000, ['/remote/first.md'])
    const { search } = await mount([stored], new Set())
    await vi.waitFor(async () => { expect((await search('quagga')).ids).toHaveLength(1) })

    const callId = ToolCallId(`call-${String(++calls)}`)
    stored.session.append('tool/call', { turn: 1, step: 2, callId, name: 'write', arguments: JSON.stringify({ file_path: '/remote/second.md', content: 'Body text quagga' }) })
    stored.session.append('tool/result', {
      turn: 1,
      step: 2,
      message: createToolResultMessage({ callId, content: [{ type: 'text', text: 'Created file /remote/second.md' }], isError: false }),
    }, { surfaceOp: 'append' })

    await vi.waitFor(async () => {
      const found = await search('quagga')
      expect(found.complete).toBe(true)
      expect(found.ids.map(id => id.slice(id.indexOf(':') + 1)).sort()).toEqual(['/remote/first.md', '/remote/second.md'])
    })
  })

  it('finds a file by its stored copy once the copy another device stored arrives, not by a text kept empty', async () => {
    const stored = await made('s1', 1000, ['/remote/notes.txt'])
    const attachmentId = `sha256:${'c'.repeat(64)}`
    stored.session.append('tool/result-file', {
      turn: 1, path: '/remote/notes.txt', file: { attachmentId, mediaType: 'text/plain', name: 'notes.txt', bytes: 16 },
    } as never)
    const folder = await mkdtemp(join(tmpdir(), 'avn-artifacts-copy-'))
    folders.push(folder)
    const path = join(folder, 'copy')
    let arrived = false
    const { ctx, search } = await mount([stored], new Set())
    ctx.provide('attachments', {
      fileHostPath: () => path,
      hasObject: async () => arrived,
      retrieveObject: async () => {
        await writeFile(path, 'Copied text zebracopy')
        arrived = true
        return true
      },
    } as never)

    await vi.waitFor(async () => {
      const found = await search('zebracopy')
      expect(found.complete).toBe(true)
      expect(found.ids).toEqual(['s1:/remote/notes.txt'])
    })
  })

  it('finds a text file another device holds by the text its log wrote', async () => {
    const { list, search } = await mount([await made('s1', 1000, ['/remote/zebra-notes.md'])], new Set())
    const listed = (await list()).items
    expect(listed.map(item => item.path)).toEqual(['/remote/zebra-notes.md'])
    await vi.waitFor(async () => { expect((await search('quagga')).complete).toBe(true) })
    expect((await search('quagga')).ids).toEqual([listed[0]?.id])
  })
})
