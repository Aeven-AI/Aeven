/**
 * Copies of listed files that no tool result stored: a film a background command made and the reply names is copied
 * into the attachment store by the device that holds it and recorded in the conversation, so a device that never held
 * the file lists it with a copy to open.
 */
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { createMessage, createToolResultMessage, ToolCallId } from '@aeven/llm'
import SessionStore, { SessionId, SessionLogOffset } from '@aeven/session'
import type { Session } from '@aeven/session'
import type {} from '@aeven/tools/types'
import ArtifactsService, { collectArtifacts, type Artifact, type Config } from '@aeven/host-artifacts'

const contexts: Context[] = []
afterEach(() => {
  for (const ctx of contexts.splice(0)) ctx.registry.delete(ArtifactsService)
})

const FILM = '/Users/me/project/tmp/promo/film-720p.mp4'
const PAGE = '/Users/me/project/tmp/promo/index.html'

/** A conversation whose background command encoded a film that only the closing reply names. */
async function filmed(extra: readonly string[] = [], meta: { id?: string } = {}): Promise<Session> {
  const ctx = new Context()
  await ctx.plugin(SessionStore)
  const { id = 'session-film', ...rest } = meta
  const target = ctx.sessions.create(SessionId(id), { meta: { owner: 'account-1', ...rest } })
  const callId = ToolCallId(`call-encode-${id}`)
  target.append('turn/start', { turn: 3 })
  target.append('tool/call', {
    turn: 3, step: 1, callId, name: 'bash',
    arguments: JSON.stringify({ command: `ffmpeg -i in.mp4 ${[FILM, ...extra].join(' ')}`, run_in_background: true }),
  })
  target.append('tool/result', {
    turn: 3, step: 1, message: createToolResultMessage({ callId, content: [{ type: 'text', text: 'Started job 1' }], isError: false }),
  }, { surfaceOp: 'append' })
  target.append('assistant/message', reply([FILM, ...extra]), { surfaceOp: 'append', sourceEventSeqs: [] })
  target.append('turn/end', { turn: 3, reason: { kind: 'completed' } })
  return target
}

/** A closing reply that names each path. */
function reply(paths: readonly string[]) {
  return {
    turn: 3,
    step: 2,
    message: createMessage({
      role: 'assistant',
      content: [{ type: 'text', text: paths.map(path => `Saved \`${path}\`.`).join(' ') }],
      source: { kind: 'model', provider: 'mock', model: 'mock' },
    }),
  }
}

interface Device {
  /** Paths this device holds, with each file's version, size, and content when it differs from the version. */
  readonly files: Map<string, { version: string; size: number; content?: string }>
  /** Folders of the account's Aeven folder on this device. */
  readonly aevenFolder?: string
  /** The folder of every conversation's workspace here; a path outside it is refused as outside the workspace. */
  readonly workspace?: string
  /** Whether the deployment confines reads to what a conversation may read. */
  readonly confinesReads?: boolean
  /** Whether another device of the account runs a turn of every conversation now; read at each change. */
  turnElsewhere?: boolean
  /** Whether opening a conversation to change its log fails now; read at each change. */
  changeFails?: boolean
  /** Whether this device stores the conversations as replicas of another device's logs. */
  readonly replica?: boolean
  readonly config?: Partial<Config>
}

/**
 * The service on one device that stores `sessions`, with an attachment store that records what it is asked to keep
 * and a session controller that changes a stored conversation's log unless a turn of it runs elsewhere.
 */
async function device(sessions: Session | readonly Session[], options: Device) {
  const { files, aevenFolder, config = {} } = options
  const stored = Array.isArray(sessions) ? sessions as readonly Session[] : [sessions as Session]
  const ctx = new Context()
  contexts.push(ctx)
  const headerOf = (session: Session) => ({ ...session.header, ...options.replica === true ? { replica: true as const } : {} })
  ctx.provide('sessionPersistence', {
    listSnapshots: async () => stored.map((session, index) => ({
      header: { ...headerOf(session), createdAt: 1000 - index }, revision: `r${String(session.snapshotEvents().length)}`,
    })),
    inspect: async (id: string) => {
      const session = stored.find(entry => entry.header.id === id) as Session
      return { meta: headerOf(session), inheritedEventCount: SessionLogOffset(0), events: session.snapshotEvents() }
    },
  })
  ctx.provide('identityUsers', {
    mayAccess: () => true, mayReach: () => true, actingUser: () => ({ id: 'account-1' }), runAs: <T>(_user: unknown, work: () => T): T => work(),
  })
  ctx.provide('sessions', { get: (id: string) => stored.find(entry => entry.header.id === id) })
  ctx.provide('sessionHandoff', { runnerOf: () => undefined, isErased: () => false })
  /** Conversations claimed for a change, in order. */
  const claimed: string[] = []
  ctx.provide('sessionController', {
    changeLog: async (id: string, change: (agent: { session: Session }) => void) => {
      if (options.turnElsewhere === true) return undefined
      if (options.changeFails === true) throw new Error('the conversation cannot be opened')
      claimed.push(id)
      change({ session: stored.find(entry => entry.header.id === id) as Session })
      return { value: undefined }
    },
  })
  ctx.provide('fs', {
    resolve: async (path: string) => ({ displayPath: path }),
    stat: async (target: { displayPath: string }) => {
      const file = files.get(target.displayPath)
      return file === undefined ? undefined : { type: 'file', ...file }
    },
    streamText: async () => (async function* () { yield '<!doctype html>' })(),
  })
  if (options.workspace !== undefined) {
    const root = options.workspace
    ctx.provide('workspaceFiles', {
      confinesReads: options.confinesReads === true,
      locateFile: async (_id: string, path: string) => {
        if (!path.startsWith(root)) throw Object.assign(new Error(`"${path}" is outside the workspace`), { code: 'workspace-file/outside-workspace' })
        const file = files.get(path)
        return file === undefined ? undefined : { target: { displayPath: path }, info: { type: 'file', ...file } }
      },
    })
  }
  if (aevenFolder !== undefined) {
    ctx.provide('aevenFolder', { localPath: async (_owner: string, path: string) => (path.startsWith(aevenFolder) ? path : undefined) })
  }
  const saved: string[] = []
  ctx.provide('attachments', {
    saveProducedFile: async (input: { path: string; mediaType: string; name: string }) => {
      saved.push(input.path)
      const file = files.get(input.path)
      const content = file?.content ?? file?.version ?? ''
      return {
        attachmentId: `sha256:${content.padEnd(64, '0')}`, mediaType: input.mediaType, bytes: files.get(input.path)?.size ?? 0,
        name: input.name, extraction: { textId: `sha256:${'f'.repeat(64)}`, chars: 1, method: 'native', extractor: 'spec', truncated: false },
      }
    },
  })
  await ctx.plugin(ArtifactsService, ArtifactsService.Config({ copyMaxBytes: 1000, ...config } as Config))
  const service = ctx.get('artifacts') as ArtifactsService
  const internals = service as unknown as { refreshing: Map<string, Promise<void>>; copying: Promise<void> }
  /** List, then wait for the copies the list started. */
  const list = async (): Promise<Record<string, Artifact>> => {
    const { items } = await service.list({}, new AbortController().signal)
    // A later visit is answered from the kept list while a scan behind it checks the files again.
    await Promise.all(internals.refreshing.values())
    await internals.copying
    return Object.fromEntries(items.map(item => [item.path, item]))
  }
  /** Append an event as the conversation's own turn does, then wait for the live list and its copies. */
  const appended = async (session: Session, event: ReturnType<typeof reply>): Promise<void> => {
    const logged = session.append('assistant/message', event, { surfaceOp: 'append', sourceEventSeqs: [] })
    ctx.emit('session/event', session, logged)
    await new Promise(resolve => setImmediate(resolve))
    await new Promise(resolve => setImmediate(resolve))
    await internals.copying
  }
  return { list, appended, saved, claimed }
}

/** The copies the conversation's log records, as `path → attachment id`. */
function recorded(session: Session): Record<string, string> {
  return Object.fromEntries(session.snapshotEvents().flatMap((event) => {
    if (event.type !== 'tool/result-file' || event.data.path === undefined) return []
    return [[event.data.path, String(event.data.file.attachmentId)]]
  }))
}

describe('copies of listed files', () => {
  it('where reads are confined, copies a file only from where the conversation may read', async () => {
    const files = new Map([[FILM, { version: 'a1', size: 900 }]])
    const outside = await filmed()
    const elsewhere = await device(outside, { files, workspace: '/accounts/account-1/', confinesReads: true })
    await elsewhere.list()
    expect(elsewhere.saved).toEqual([])
    expect(recorded(outside)).toEqual({})

    const inside = await filmed()
    const hosted = await device(inside, { files, workspace: '/Users/me/project/', confinesReads: true })
    await hosted.list()
    expect(hosted.saved).toEqual([FILM])
  })

  it('stores a copy of a film only a reply names, so a device without the file lists it with a copy to open', async () => {
    const session = await filmed()
    const desktop = await device(session, { files: new Map([[FILM, { version: 'a1', size: 900 }]]) })

    expect((await desktop.list())[FILM]?.attachmentId).toBeUndefined()
    expect(desktop.saved).toEqual([FILM])
    const copy = recorded(session)[FILM]
    expect(copy).toBe(`sha256:${'a1'.padEnd(64, '0')}`)
    // The copy belongs to the conversation's latest turn.
    expect(session.snapshotEvents().findLast(event => event.type === 'tool/result-file')?.data.turn).toBe(3)

    // The cloud never held the file: it lists the film as missing with the copy that stands for it.
    const cloud = await device(session, { files: new Map() })
    expect((await cloud.list())[FILM]).toMatchObject({ missing: true, attachmentId: copy })
    expect(cloud.saved).toEqual([])
  })

  it('claims a conversation the cloud wrote last, and waits while a turn of it runs elsewhere', async () => {
    // The reported case: the film is on the desktop, and a message sent from the web left the desktop a replica.
    const session = await filmed()
    const options: Device = { files: new Map([[FILM, { version: 'a1', size: 900 }]]), turnElsewhere: true, replica: true }
    const desktop = await device(session, options)

    await desktop.list()
    expect(recorded(session)).toEqual({})

    options.turnElsewhere = false
    await desktop.list()
    expect(desktop.claimed).toEqual(['session-film'])
    expect(recorded(session)[FILM]).toBe(`sha256:${'a1'.padEnd(64, '0')}`)
  })

  it('tries a copy again at a later scan when recording it in the conversation failed', async () => {
    const session = await filmed()
    const options: Device = { files: new Map([[FILM, { version: 'a1', size: 900 }]]), changeFails: true, replica: true }
    const desktop = await device(session, options)

    await desktop.list()
    expect(recorded(session)).toEqual({})

    options.changeFails = false
    await desktop.list()
    expect(recorded(session)[FILM]).toBe(`sha256:${'a1'.padEnd(64, '0')}`)
  })

  it('records copies in a conversation running here from its own events, without claiming it', async () => {
    const second = '/Users/me/project/tmp/promo/film-1080p.mp4'
    const files = new Map([[FILM, { version: 'a1', size: 900 }], [second, { version: 'c3', size: 900 }]])
    const running = await filmed([second])
    const desktop = await device(running, { files })
    await desktop.appended(running, reply([second]))
    expect(Object.keys(recorded(running)).sort()).toEqual([second, FILM].sort())
    expect(desktop.claimed).toEqual([])
  })

  it('changes at most the configured number of conversations per scan, newest first', async () => {
    const sessions = await Promise.all(['a', 'b', 'c'].map(name => filmed([], { id: `session-${name}` })))
    const desktop = await device(sessions, { files: new Map([[FILM, { version: 'a1', size: 900 }]]), config: { copySessionsPerScan: 2 } })
    await desktop.list()
    expect(desktop.claimed).toEqual(['session-a', 'session-b'])
    await desktop.list()
    expect(desktop.claimed).toEqual(['session-a', 'session-b', 'session-c'])
  })

  it('stores each file version once and copies a file again after it changed', async () => {
    const session = await filmed()
    const files = new Map([[FILM, { version: 'a1', size: 900 }]])
    const desktop = await device(session, { files })
    await desktop.list()
    await desktop.list()
    expect(desktop.saved).toEqual([FILM])

    files.set(FILM, { version: 'b2', size: 950 })
    await desktop.list()
    expect(desktop.saved).toEqual([FILM, FILM])
    expect(recorded(session)[FILM]).toBe(`sha256:${'b2'.padEnd(64, '0')}`)
    expect(collectArtifacts(session.header, SessionLogOffset(0), session.snapshotEvents()).find(item => item.path === FILM))
      .toMatchObject({ attachmentId: `sha256:${'b2'.padEnd(64, '0')}`, copied: 'b2:950' })
  })

  it('records no second copy of a file whose version changed but whose content did not', async () => {
    const session = await filmed()
    const files = new Map([[FILM, { version: 'a1', size: 900, content: 'c1' }]])
    const desktop = await device(session, { files })
    await desktop.list()
    // A restart renumbers the volume, or a checkout rewrites the file with the same bytes.
    files.set(FILM, { version: 'a2', size: 900, content: 'c1' })
    await desktop.list()
    await desktop.list()
    const copies = session.snapshotEvents().filter(event => event.type === 'tool/result-file')
    expect(copies).toHaveLength(1)
    expect(recorded(session)[FILM]).toBe(`sha256:${'c1'.padEnd(64, '0')}`)
  })

  it('stores no copy of a page, of a file over the limit, or of a file in the account\'s Aeven folder', async () => {
    const inFolder = '/Users/me/Aeven/exports/report.pdf'
    const large = '/Users/me/project/tmp/promo/film-4k.mp4'
    const session = await filmed([PAGE, inFolder, large])
    const desktop = await device(session, {
      aevenFolder: '/Users/me/Aeven/',
      files: new Map([
        [FILM, { version: 'a1', size: 900 }], [PAGE, { version: 'p1', size: 10 }],
        [inFolder, { version: 'r1', size: 10 }], [large, { version: 'l1', size: 1001 }],
      ]),
    })
    const listed = await desktop.list()
    expect(Object.keys(listed).sort()).toEqual([inFolder, FILM, large, PAGE].sort())
    expect(desktop.saved).toEqual([FILM])
  })

  it('stores nothing with copies turned off', async () => {
    const session = await filmed()
    const host = await device(session, { files: new Map([[FILM, { version: 'a1', size: 900 }]]), config: { copyMaxBytes: 0 } })
    await host.list()
    expect(host.saved).toEqual([])
    expect(recorded(session)).toEqual({})
  })
})

const SOURCE = '/Users/me/Projects/website/site/src/app/com/navigation/Navigation.jsx'
const STYLES = '/Users/me/Projects/website/site/src/app/com/navigation/navigation.css'

/**
 * A conversation whose turn edited source files, none of them an artifact, as the reported "Edited 2 files" turn did.
 * @param paths - the files the turn edited.
 * @param ended - whether the turn has ended.
 */
async function edited(paths: readonly string[], ended = true, id = 'session-edit', project?: string): Promise<Session> {
  const ctx = new Context()
  await ctx.plugin(SessionStore)
  const target = ctx.sessions.create(SessionId(id), { meta: { owner: 'account-1', ...project === undefined ? {} : { project } } })
  const callId = ToolCallId(`call-edit-${id}`)
  target.append('turn/start', { turn: 1 })
  target.append('tool/call', {
    turn: 1, step: 1, callId, name: 'edit',
    arguments: JSON.stringify({ files: paths.map(path => ({ file_path: path, old_string: 'a', new_string: 'b' })) }),
  })
  target.append('tool/result', {
    turn: 1, step: 1, message: createToolResultMessage({ callId, content: [{ type: 'text', text: 'Edited' }], isError: false }),
  }, { surfaceOp: 'append' })
  if (ended) target.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  return target
}

/** The `replaces` each copy of a path records, in log order. */
function replacements(session: Session, path: string): Array<string | undefined> {
  return session.snapshotEvents().flatMap(event => event.type === 'tool/result-file' && event.data.path === path ? [event.data.replaces] : [])
}

describe('copies of every file a turn produced', () => {
  it('stores a copy of each source file a turn edited, which no artifact card lists, so every device opens it', async () => {
    const session = await edited([SOURCE, STYLES])
    const desktop = await device(session, { files: new Map([[SOURCE, { version: 'n1', size: 40 }], [STYLES, { version: 's1', size: 20 }]]) })
    expect(await desktop.list()).toEqual({})
    expect(desktop.saved.sort()).toEqual([SOURCE, STYLES].sort())
    expect(recorded(session)).toEqual({ [SOURCE]: `sha256:${'n1'.padEnd(64, '0')}`, [STYLES]: `sha256:${'s1'.padEnd(64, '0')}` })
  })

  it('copies a file again only after it changed', async () => {
    const session = await edited([SOURCE])
    const files = new Map([[SOURCE, { version: 'n1', size: 40 }]])
    const desktop = await device(session, { files })
    await desktop.list()
    await desktop.list()
    expect(desktop.saved).toEqual([SOURCE])
    files.set(SOURCE, { version: 'n2', size: 41 })
    await desktop.list()
    expect(desktop.saved).toEqual([SOURCE, SOURCE])
    expect(recorded(session)[SOURCE]).toBe(`sha256:${'n2'.padEnd(64, '0')}`)
    // The new copy names the one it replaces, which every device's attachment store then removes.
    expect(replacements(session, SOURCE)).toEqual([undefined, `sha256:${'n1'.padEnd(64, '0')}`])
  })

  it('copies nothing while the turn that writes the file runs, only its settled version once the turn ended', async () => {
    const session = await edited([SOURCE], false)
    const files = new Map([[SOURCE, { version: 'n1', size: 40 }]])
    const desktop = await device(session, { files })
    await desktop.list()
    expect(desktop.saved).toEqual([])
    files.set(SOURCE, { version: 'n2', size: 41 })
    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    await desktop.list()
    expect(desktop.saved).toEqual([SOURCE])
    expect(recorded(session)[SOURCE]).toBe(`sha256:${'n2'.padEnd(64, '0')}`)
  })

  it('stores nothing for a file this device does not hold, or one in the account\'s Aeven folder', async () => {
    const inFolder = '/Users/me/Aeven/notes/plan.ts'
    const session = await edited([SOURCE, inFolder])
    const cloud = await device(session, { aevenFolder: '/Users/me/Aeven/', files: new Map([[inFolder, { version: 'f1', size: 5 }]]) })
    await cloud.list()
    expect(cloud.saved).toEqual([])
    expect(recorded(session)).toEqual({})
  })

  it('looks for a file this device does not hold once, and again only after the conversation changed', async () => {
    const session = await edited([SOURCE, STYLES])
    const looked: string[] = []
    const files = new (class extends Map<string, { version: string; size: number }> {
      override get(path: string): { version: string; size: number } | undefined {
        looked.push(path)
        return super.get(path)
      }
    })([[STYLES, { version: 's1', size: 20 }]])
    const cloud = await device(session, { files })
    // The first scan records the copy of the file held here, which changes the conversation once.
    await cloud.list()
    await cloud.list()
    const first = looked.filter(path => path === SOURCE).length
    expect(first).toBeGreaterThan(0)
    await cloud.list()
    await cloud.list()
    expect(looked.filter(path => path === SOURCE).length).toBe(first)
    session.append('turn/start', { turn: 2 })
    session.append('turn/end', { turn: 2, reason: { kind: 'completed' } })
    await cloud.list()
    expect(looked.filter(path => path === SOURCE).length).toBeGreaterThan(first)
  })

  it('does not look again after a restart for a file this device did not hold, while the conversation stands still', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'artifacts-missing-'))
    try {
      const cacheFile = join(folder, 'lists.json')
      const session = await edited([SOURCE])
      const looked: string[] = []
      const files = new (class extends Map<string, { version: string; size: number }> {
        override get(path: string): { version: string; size: number } | undefined {
          looked.push(path)
          return super.get(path)
        }
      })()
      const before = await device(session, { files, config: { cacheFile } })
      await before.list()
      // The cache file is written a moment after the change.
      await vi.waitFor(async () => { expect(await readFile(cacheFile, 'utf8')).toContain('"missing"') }, { timeout: 5_000 })
      const first = looked.length
      expect(first).toBeGreaterThan(0)

      const after = await device(session, { files, config: { cacheFile } })
      await after.list()
      await after.list()
      // The list itself still asks whether the file is here; the copies' own search for it is what a restart repeated.
      const listed = looked.length - first
      const again = await device(session, { files, config: {} })
      const start = looked.length
      await again.list()
      await again.list()
      expect(listed).toBeLessThan(looked.length - start)
    } finally {
      await rm(folder, { recursive: true, force: true })
    }
  })

  it('stores no copy of a file in a shared project\'s folder, which the project\'s file sync carries, and claims nothing for it', async () => {
    const project = '/srv/accounts/.projects/project-1'
    const inProject = `${project}/site/index.ts`
    const session = await edited([inProject, SOURCE], true, 'session-project', 'project-1')
    const cloud = await device(session, {
      workspace: project, files: new Map([[inProject, { version: 'p1', size: 30 }], [SOURCE, { version: 'n1', size: 40 }]]),
    })
    await cloud.list()
    // A file outside the project's folder reaches the members' other devices only by its copy.
    expect(cloud.saved).toEqual([SOURCE])
    expect(recorded(session)).toEqual({ [SOURCE]: `sha256:${'n1'.padEnd(64, '0')}` })
    const only = await edited([inProject], true, 'session-project-only', 'project-1')
    const scan = await device(only, { workspace: project, files: new Map([[inProject, { version: 'p1', size: 30 }]]) })
    await scan.list()
    expect(scan.saved).toEqual([])
    expect(scan.claimed).toEqual([])
  })
})
