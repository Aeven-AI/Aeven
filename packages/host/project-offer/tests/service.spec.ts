/**
 * Sending a copy end to end, against an in-memory Aeven API: the copy is encrypted on the sender's device, its
 * content key reaches the recipient only sealed to the recipient's public key, at once or once the recipient has
 * one, and accepting lands the files in a new workspace of the recipient's Aeven folder. Working together shares a
 * workspace as a project whose key reaches each member only sealed to that member, and each member's device joins
 * the project's sync scope with it. Every refusal the Remote names is reached here.
 */
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { ProfileSource, ProjectRoleSource } from '@aeven/identity-user'
import { RemoteError } from '@aeven/typert-protocol'
import ProjectOfferService, { type Config } from '../src/index.ts'
import { startFakeApi, type FakeApi } from './fake-api.ts'

const SENDER = { userId: 'a'.repeat(32), email: 'sender@example.com' }
const RECIPIENT = { userId: 'b'.repeat(32), email: 'friend@example.com' }

const cleanups: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

async function folder(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'project-offer-service-'))
  cleanups.push(() => rm(root, { recursive: true, force: true }))
  return root
}

interface Bench {
  readonly ctx: Context
  readonly service: ProjectOfferService
  readonly api: FakeApi
  /** The sender's project folder. */
  readonly project: string
  /** Run calls as this account. */
  as(account: { userId: string } | undefined): void
  /** Accounts whose account key this device cannot read. */
  readonly locked: Set<string>
  /** Accounts whose synced documents cannot be opened yet. */
  readonly unready: Set<string>
  /** Holds `history` while this Host still receives what the accounts' other devices wrote. */
  readonly arriving: Set<string>
  /** Accounts whose access token this Host does not hold, as after a restart before any of their pages published one. */
  readonly signedOut: Set<string>
  /** The Aeven folder of each account. */
  readonly folders: Map<string, string>
  readonly created: { path: string; title: string; owner: string; hidden?: true }[]
  /** Each session's owner, for sessions the registry knows. */
  readonly sessionOwners: Map<string, string>
  /** The moves the session controller was asked for, and whether the next one fails. */
  readonly moves: { sessionId: string; workspaceId: string; shared?: boolean }[]
  /** The account each move ran as. */
  readonly movers: string[]
  /** Sessions another device of the account writes. */
  readonly writtenElsewhere: Set<string>
  failNextMove(error: Error): void
  /** The workspaces moved to the Trash, in order. */
  readonly trashed: string[]
  /** The workspaces deleted, in order. */
  readonly deleted: string[]
  /** The sessions taken out of a workspace, in order. */
  readonly detached: string[]
  /** The workspaces the registry holds; a created one lists the sessions filed in it. */
  readonly workspaces: { id: string; path?: string; sessionIds?: string[] }[]
  /** The shared project of each session that has one. */
  readonly sessionProjects: Map<string, string>
  /** Each account's synced documents' maps, by `owner/document/map`. */
  readonly documents: Map<string, Map<string, unknown>>
  /** The project key each member joined each project's sync scope with, by `projectId/member`, until it left. */
  readonly joined: Map<string, string>
  /** The role the registered project role sources give an account in a project. */
  role(projectId: string, userId: string): string | undefined
  /** When the registered project role sources say an account joined a project. */
  joinedAt(projectId: string, userId: string): number | undefined
  /** The profile the registered profile sources give an account. */
  profile(userId: string): unknown
}

/** One Host serving both accounts, with a project `Plan` in the sender's folder workspace `ws-plan`. */
async function bench(config: Partial<Config> = {}, options: { aevenFolder?: boolean } = {}): Promise<Bench> {
  const api = await startFakeApi({ 'token-a': SENDER, 'token-b': RECIPIENT })
  cleanups.push(() => api.close())
  const project = await folder()
  await mkdir(join(project, 'src'))
  await writeFile(join(project, 'README.md'), '# Plan')
  await writeFile(join(project, 'src', 'app.js'), 'console.log("plan")')
  await mkdir(join(project, 'node_modules', 'dep'), { recursive: true })
  await writeFile(join(project, 'node_modules', 'dep', 'index.js'), 'left out')
  const folders = new Map([[SENDER.userId, await folder()], [RECIPIENT.userId, await folder()]])
  const locked = new Set<string>()
  const unready = new Set<string>()
  const arriving = new Set<string>()
  const signedOut = new Set<string>()
  const created: Bench['created'] = []
  const trashed: string[] = []
  const deleted: string[] = []
  const documents = new Map<string, Map<string, unknown>>()
  const joined = new Map<string, string>()
  let acting: { userId: string } | undefined = SENDER

  const ctx = new Context()
  ctx.provide('credentials', {
    resolve: async (_ref: unknown, owner: string) => signedOut.has(owner)
      ? undefined
      : ({ value: owner === SENDER.userId ? 'token-a' : owner === RECIPIENT.userId ? 'token-b' : '' }),
  } as never)
  const roleSources = new Set<ProjectRoleSource>()
  const profileSources = new Set<ProfileSource>()
  ctx.provide('identityUsers', {
    actingUser: () => (acting === undefined ? undefined : { id: acting.userId }),
    runAs: <T>(user: { id: string }, work: () => T): T => {
      const before = acting
      acting = { userId: user.id }
      try {
        return work()
      } finally {
        acting = before
      }
    },
    registerProjectRoles: (source: ProjectRoleSource) => {
      roleSources.add(source)
      return () => { roleSources.delete(source) }
    },
    registerProfiles: (source: ProfileSource) => {
      profileSources.add(source)
      return () => { profileSources.delete(source) }
    },
    mayReach: () => true,
    historyStart: () => undefined,
    profileOf: (userId: string) => (userId === SENDER.userId ? { displayName: 'Olivier' } : undefined),
  } as never)
  const sessionProjects = new Map<string, string>()
  const sessionOwners = new Map<string, string>()
  const moves: Bench['moves'] = []
  const movers: string[] = []
  const writtenElsewhere = new Set<string>()
  let moveFailure: Error | undefined
  const detached: string[] = []
  const workspaces: {
    id: string
    kind: string
    path?: string
    owner: string
    title: string
    sessionIds?: string[]
    detachSession?: (id: string) => Promise<void>
  }[] = [
    { id: 'ws-plan', kind: 'folder', path: project, owner: SENDER.userId, title: 'Plan' },
    { id: 'ws-chats', kind: 'virtual', owner: SENDER.userId, title: 'Chats', sessionIds: ['s-rain'] },
    { id: 'ws-other', kind: 'folder', path: project, owner: RECIPIENT.userId, title: 'Theirs' },
  ]
  ctx.provide('workspaceRegistry', {
    defaultWorkspaceId: 'ws-chats',
    fileStatus: () => undefined,
    filesPaused: () => false,
    get: (id: string) => workspaces.find(workspace => workspace.id === id),
    create: async (path: string, title: string, owner: string, prepare?: (id: string) => Promise<void>) => {
      created.push({ path, title, owner })
      const sessionIds: string[] = []
      const id = `ws-new-${created.length}`
      await prepare?.(id)
      workspaces.push({
        id, kind: 'folder', path: await realpath(path), owner, title, sessionIds,
        detachSession: async (sessionId: string) => { detached.push(sessionId); sessionIds.splice(sessionIds.indexOf(sessionId), 1) },
      })
      return { id }
    },
    createHidden: async (path: string, owner: string, prepare?: (id: string) => Promise<void>) => {
      created.push({ path, title: basename(path), owner, hidden: true })
      const id = `ws-hidden-${created.length}`
      await prepare?.(id)
      workspaces.push({ id, kind: 'folder', path: await realpath(path), owner, title: basename(path), sessionIds: [] })
      return { id }
    },
    resolveByPath: async (path: string, owner: string) => {
      const canonical = await realpath(path)
      return workspaces.find(workspace => workspace.path === canonical && workspace.owner === owner)
    },
    sessionProject: (sessionId: string) => sessionProjects.get(sessionId),
    sessionOwner: (sessionId: string) => sessionOwners.get(sessionId),
    sessionWorkspace: (sessionId: string) => workspaces.find(workspace => workspace.sessionIds?.includes(sessionId)),
    trashWorkspace: async (id: string) => { trashed.push(id) },
    delete: async (id: string) => {
      deleted.push(id)
      const at = workspaces.findIndex(workspace => workspace.id === id)
      if (at !== -1) workspaces.splice(at, 1)
      return at !== -1
    },
  } as never)
  ctx.provide('sync', {
    secret: (owner: string, label: string) => {
      if (locked.has(owner)) throw new Error('no account key on this device')
      return `account-key-of-${owner}/${label}`
    },
    openDocument: async (owner: string, name: string) => {
      if (unready.has(owner)) throw new Error('account sync is not ready')
      const getMap = (map: string) => {
        const key = `${owner}/${name}/${map}`
        if (!documents.has(key)) documents.set(key, new Map())
        return documents.get(key)
      }
      return { doc: { getMap, transact: (change: () => void) => { change() } }, close: () => {} }
    },
    // A project scope holds its key once joined; the accounts' own scopes are ready throughout.
    status: () => ({ state: 'online', device: 'device-1', ...arriving.has('history') ? { catchingUp: true } : {} }),
    joinProject: (projectId: string, member: string, key: Uint8Array) => {
      joined.set(`${projectId}/${member}`, Buffer.from(key).toString('base64url'))
      return `project-${projectId}`
    },
    leaveProject: async (projectId: string, member: string) => { joined.delete(`${projectId}/${member}`) },
  } as never)
  ctx.provide('sessionController', {
    move: async (request: { sessionId: string; workspaceId: string; shared?: boolean }) => {
      moves.push(request)
      movers.push(acting?.userId ?? '')
      if (moveFailure !== undefined) {
        const failure = moveFailure
        moveFailure = undefined
        throw failure
      }
      const movedId = `${request.sessionId}-moved`
      const project = request.shared === true ? ctx.bail('workspace/shared-project', request.workspaceId as never) : undefined
      if (project !== undefined) sessionProjects.set(movedId, project)
      sessionOwners.set(movedId, sessionOwners.get(request.sessionId)!)
      workspaces.find(workspace => workspace.id === request.workspaceId)?.sessionIds?.push(movedId)
      return { sessionId: movedId }
    },
  } as never)
  // Another device of the account writes the sessions listed in `writtenElsewhere`.
  ctx.provide('sessionHandoff', {
    runnerOf: (_owner: string, sessionId: string) => (writtenElsewhere.has(sessionId) ? { device: 'device-2', name: 'Laptop' } : undefined),
  } as never)
  // Each account acts from its own device, with its own file-sync peer id.
  ctx.provide('fileSync', { peerId: async () => (acting === RECIPIENT ? 'PEER-B' : 'PEER-A') } as never)
  if (options.aevenFolder !== false) ctx.provide('aevenFolder', { folderOf: async (owner: string) => folders.get(owner) } as never)
  await ctx.plugin(ProjectOfferService, ProjectOfferService.Config({
    apiUrl: api.url,
    appUrl: 'https://chat.aeven.io',
    scratchPath: join(await folder(), 'scratch'),
    knownPath: join(await folder(), 'known'),
    ...config,
  } as Config))
  const service = ctx.get('projectOffer') as ProjectOfferService
  cleanups.push(async () => { ctx.registry.delete(ProjectOfferService) })
  return {
    ctx, service, api, project, locked, unready, arriving, signedOut, folders, created, trashed, deleted, detached, workspaces,
    sessionProjects, documents, joined,
    sessionOwners, moves, movers, writtenElsewhere,
    failNextMove: (error) => { moveFailure = error },
    as: (account) => { acting = account },
    role: (projectId, userId) => [...roleSources].map(source => source.role(projectId, userId)).find(role => role !== undefined),
    joinedAt: (projectId, userId) => [...roleSources].map(source => source.joinedAt(projectId, userId)).find(time => time !== undefined),
    profile: userId => [...profileSources].map(source => source.profile(userId)).find(profile => profile !== undefined),
  }
}

/** The value of a successful call. */
function valueOf<T>(result: { ok: true; value: T } | { ok: false; error: { code: string } }): T {
  if (!result.ok) throw new Error(`refused: ${result.error.code}`)
  return result.value
}

/** The failure code of a refused call. */
function codeOf(result: { ok: true } | { ok: false; error: { code: string } }): string | undefined {
  return result.ok ? undefined : result.error.code
}

describe('sending a copy to someone who already uses Æven', () => {
  it('blocks copies and transfers until files are present and conflicts resolved', async () => {
    const b = await bench()
    const status = vi.spyOn(b.ctx.workspaceRegistry, 'fileStatus')
    const request = { workspaceId: 'ws-plan' as never, email: RECIPIENT.email }
    for (const state of ['syncing', 'failed', 'conflict', 'waiting', 'paused'] as const) {
      status.mockReturnValue({ state })
      expect(codeOf(await b.service.sendCopy(request))).toBe('unavailable')
      expect(codeOf(await b.service.transfer(request))).toBe('unavailable')
    }
    status.mockReturnValueOnce(undefined).mockReturnValue({ state: 'syncing' })
    expect(codeOf(await b.service.transfer(request))).toBe('unavailable')
    expect(b.api.offers.size).toBe(0)
  })

  it('seals the content key at once, and accepting lands the files in a new workspace', async () => {
    const b = await bench()
    // The recipient opened Notifications once, which published their public key.
    b.as(RECIPIENT)
    valueOf(await b.service.notifications())
    expect(b.api.keys.get(RECIPIENT.userId)).toMatch(/^[\w-]{43}$/)

    b.as(SENDER)
    const sent = valueOf(await b.service.sendCopy({ workspaceId: 'ws-plan' as never, email: ' Friend@Example.com ' }))
    expect(sent.mailed).toBe(true)
    const offer = b.api.offers.get(sent.offerId)!
    expect(offer.email).toBe(RECIPIENT.email)
    expect(offer.key?.publicKey).toBe(b.api.keys.get(RECIPIENT.userId))
    // Only ciphertext reached the API: no stored blob holds the project's text.
    for (const body of offer.bodies.values()) expect(body.includes(Buffer.from('plan'))).toBe(false)

    b.as(RECIPIENT)
    const notices = valueOf(await b.service.notifications())
    expect(notices.unread).toBe(1)
    expect(notices.items[0]).toMatchObject({ kind: 'offer', title: 'Plan', from: SENDER.email, offerId: sent.offerId, read: false })
    expect(valueOf(await b.service.markRead({ ids: [notices.items[0]!.id] })).unread).toBe(0)

    const accepted = valueOf(await b.service.accept({ offerId: sent.offerId }))
    expect(accepted).toEqual({ workspaceId: 'ws-new-1' })
    const target = join(b.folders.get(RECIPIENT.userId)!, 'Projects', 'Plan')
    expect(b.created).toEqual([{ path: target, title: 'Plan', owner: RECIPIENT.userId }])
    expect(await readFile(join(target, 'README.md'), 'utf8')).toBe('# Plan')
    expect(await readFile(join(target, 'src', 'app.js'), 'utf8')).toBe('console.log("plan")')
    expect((await readdir(target)).sort()).toEqual(['README.md', 'src'])
    expect(offer.status).toBe('accepted')
  })

  it('places a second copy of the same title beside the first', async () => {
    const b = await bench()
    b.as(RECIPIENT)
    await b.service.notifications()
    b.as(SENDER)
    const first = valueOf(await b.service.sendCopy({ workspaceId: 'ws-plan' as never, email: RECIPIENT.email }))
    const second = valueOf(await b.service.sendCopy({ workspaceId: 'ws-plan' as never, email: RECIPIENT.email }))
    b.as(RECIPIENT)
    const [one, two, repeated] = await Promise.all([first, second, first].map(offer =>
      b.service.accept({ offerId: offer.offerId }).then(valueOf)))
    expect(one).toEqual(repeated)
    expect(two).not.toEqual(one)
    for (const entry of b.created) expect(await readdir(entry.path)).not.toHaveLength(0)
    expect(b.created.map(entry => entry.path).sort()).toEqual([
      join(b.folders.get(RECIPIENT.userId)!, 'Projects', 'Plan'),
      join(b.folders.get(RECIPIENT.userId)!, 'Projects', 'Plan 2'),
    ])
  })
})

describe('sending a copy of a project with apps', () => {
  it('carries each app\'s structure, functions and secret names, and no line naming the sender\'s database', async () => {
    const b = await bench()
    const env = 'VITE_AEVEN_DB_URL=https://db.aeven.app/abcdefghij012345\nVITE_AEVEN_DB_KEY=abcdefghij012345\nVITE_TITLE=Bakery\n'
    await mkdir(join(b.project, 'bakery', '.aeven', 'functions'), { recursive: true })
    await writeFile(join(b.project, 'bakery', '.env.production.local'), env)
    await writeFile(join(b.project, 'bakery', '.aeven', 'functions', 'pay.mjs'), 'export default () => new Response("ok")')
    // Each app's build names its database, so it stays behind with the database lines.
    await mkdir(join(b.project, 'bakery', 'dist'))
    await writeFile(join(b.project, 'bakery', 'dist', 'index.js'), 'https://db.aeven.app/abcdefghij012345')
    await writeFile(join(b.project, '.aeven-workspace'), '{"workspaceId":"ws-plan"}')
    // An app on a database of another account: its lines go, and it gets no copy files.
    await mkdir(join(b.project, 'borrowed', 'dist'), { recursive: true })
    await writeFile(join(b.project, 'borrowed', '.env.local'), 'VITE_AEVEN_DB_KEY=zzzzzzzzzz012345\n')
    await writeFile(join(b.project, 'borrowed', 'dist', 'index.js'), 'zzzzzzzzzz012345')
    b.api.appCopies.set('abcdefghij012345', {
      userId: SENDER.userId, sql: 'CREATE TABLE public.orders (id bigint);\n', functions: ['pay'], secrets: ['STRIPE_SECRET_KEY'],
      schedules: [{ function: 'pay', cron: '0 9 * * *', timeZone: 'Europe/Amsterdam' }],
    })
    b.api.appCopies.set('zzzzzzzzzz012345', { userId: RECIPIENT.userId, sql: 'secret', functions: [], secrets: [], schedules: [] })
    b.as(RECIPIENT)
    await b.service.notifications()

    b.as(SENDER)
    const sent = valueOf(await b.service.sendCopy({ workspaceId: 'ws-plan' as never, email: RECIPIENT.email }))
    for (const body of b.api.offers.get(sent.offerId)!.bodies.values()) expect(body.includes(Buffer.from('CREATE TABLE'))).toBe(false)
    expect(b.api.requests).toContain('GET /app-databases/copies/abcdefghij012345')
    // The sender's own folder is untouched.
    expect(await readFile(join(b.project, 'bakery', '.env.production.local'), 'utf8')).toBe(env)

    b.as(RECIPIENT)
    valueOf(await b.service.accept({ offerId: sent.offerId }))
    const target = join(b.folders.get(RECIPIENT.userId)!, 'Projects', 'Plan')
    expect(await readFile(join(target, 'bakery', '.env.production.local'), 'utf8')).toBe('VITE_TITLE=Bakery\n')
    expect(await readFile(join(target, 'bakery', '.aeven', 'copy', 'structure.sql'), 'utf8')).toBe('CREATE TABLE public.orders (id bigint);\n')
    expect(JSON.parse(await readFile(join(target, 'bakery', '.aeven', 'copy', 'app.json'), 'utf8')))
      .toEqual({
        functions: ['pay'], secrets: ['STRIPE_SECRET_KEY'],
        schedules: [{ function: 'pay', cron: '0 9 * * *', timeZone: 'Europe/Amsterdam' }],
      })
    expect(await readFile(join(target, 'bakery', '.aeven', 'functions', 'pay.mjs'), 'utf8')).toBe('export default () => new Response("ok")')
    expect((await readdir(join(target, 'bakery'))).sort()).toEqual(['.aeven', '.env.production.local'])
    expect(await readFile(join(target, 'borrowed', '.env.local'), 'utf8')).toBe('')
    expect((await readdir(join(target, 'borrowed'))).sort()).toEqual(['.env.local'])
    expect(await readdir(target)).not.toContain('.aeven-workspace')
  })

  it('fails the send as unavailable while app databases cannot be asked, and uploads nothing', async () => {
    const b = await bench()
    await mkdir(join(b.project, 'bakery'))
    await writeFile(join(b.project, 'bakery', '.env'), 'VITE_AEVEN_DB_KEY=abcdefghij012345\n')
    b.api.refuseNext(/copies/, 503, { error: 'app-databases-unavailable' })
    expect(codeOf(await b.service.sendCopy({ workspaceId: 'ws-plan' as never, email: RECIPIENT.email }))).toBe('unavailable')
    expect(b.api.offers.size).toBe(0)
  })
})

describe('transferring a project with apps', () => {
  /** A bench whose project holds the sender's app `bakery` and an app `borrowed` on another account's database. */
  async function transferBench() {
    const b = await bench()
    const env = 'VITE_AEVEN_DB_URL=https://db.aeven.app/abcdefghij012345\nVITE_AEVEN_DB_KEY=abcdefghij012345\n'
    await mkdir(join(b.project, 'bakery', 'dist'), { recursive: true })
    await writeFile(join(b.project, 'bakery', '.env'), env)
    await writeFile(join(b.project, 'bakery', 'dist', 'index.js'), 'abcdefghij012345')
    await mkdir(join(b.project, 'borrowed', 'dist'), { recursive: true })
    await writeFile(join(b.project, 'borrowed', '.env'), 'VITE_AEVEN_DB_KEY=zzzzzzzzzz012345\nVITE_TITLE=Borrowed\n')
    await writeFile(join(b.project, 'borrowed', 'dist', 'index.js'), 'zzzzzzzzzz012345')
    b.api.appSites.set('abcdefghij012345', { userId: SENDER.userId, siteId: 'site-bakery', name: 'bakery', secrets: ['STRIPE_SECRET_KEY'] })
    b.api.appSites.set('zzzzzzzzzz012345', { userId: RECIPIENT.userId, siteId: 'site-theirs', name: 'theirs', secrets: [] })
    b.as(RECIPIENT)
    await b.service.notifications()
    b.as(SENDER)
    return { b, env }
  }

  it('keeps a transfer pending if registration fails and can accept it again', async () => {
    const { b } = await transferBench()
    const sent = valueOf(await b.service.transfer({ workspaceId: 'ws-plan' as never, email: RECIPIENT.email }))
    b.as(RECIPIENT)
    vi.spyOn(b.ctx.workspaceRegistry, 'create').mockRejectedValueOnce(new Error('storage busy'))
    expect(codeOf(await b.service.accept(sent))).toBe('unavailable')
    expect(b.api.offers.get(sent.offerId)?.status).toBe('pending')
    expect(b.api.appSites.get('abcdefghij012345')?.userId).toBe(SENDER.userId)
    valueOf(await b.service.accept(sent))
    expect(basename(b.created[0]!.path)).toBe('Plan')
  })

  it('defers retirement until a device actually holds the sender workspace', async () => {
    const { b } = await transferBench()
    const sent = valueOf(await b.service.transfer({ workspaceId: 'ws-plan' as never, email: RECIPIENT.email }))
    b.as(RECIPIENT)
    valueOf(await b.service.accept(sent))
    b.as(SENDER)
    const get = vi.spyOn(b.ctx.workspaceRegistry, 'get').mockReturnValue(undefined)
    valueOf(await b.service.notifications())
    expect(b.trashed).toEqual([])
    get.mockRestore()
    valueOf(await b.service.notifications())
    expect(b.trashed).toEqual(['ws-plan'])
  })

  it('moves the app sites on accept, keeps their .env, tells the recipient\'s Æven to take them over, and retires the sender\'s workspace once', async () => {
    const { b, env } = await transferBench()
    const sent = valueOf(await b.service.transfer({ workspaceId: 'ws-plan' as never, email: RECIPIENT.email }))
    const offer = b.api.offers.get(sent.offerId)!
    expect(offer).toMatchObject({ kind: 'transfer', sites: ['site-bakery'], workspaceId: 'ws-plan' })

    b.as(RECIPIENT)
    expect(valueOf(await b.service.notifications()).items[0]).toMatchObject({ kind: 'offer', offerKind: 'transfer', title: 'Plan' })
    expect(valueOf(await b.service.accept({ offerId: sent.offerId }))).toEqual({ workspaceId: 'ws-new-1' })
    expect(b.api.appSites.get('abcdefghij012345')?.userId).toBe(RECIPIENT.userId)
    const target = join(b.folders.get(RECIPIENT.userId)!, 'Projects', 'Plan')
    expect(await readFile(join(target, 'bakery', '.env'), 'utf8')).toBe(env)
    // The app keeps its database, so its build stays valid and travels with it.
    expect(await readFile(join(target, 'bakery', 'dist', 'index.js'), 'utf8')).toBe('abcdefghij012345')
    expect(JSON.parse(await readFile(join(target, 'bakery', '.aeven', 'transfer', 'app.json'), 'utf8')))
      .toEqual({ name: 'bakery', secrets: ['STRIPE_SECRET_KEY'] })
    expect(await readFile(join(target, 'borrowed', '.env'), 'utf8')).toBe('VITE_TITLE=Borrowed\n')
    expect((await readdir(join(target, 'borrowed'))).sort()).toEqual(['.env'])

    b.as(SENDER)
    expect(valueOf(await b.service.notifications()).items[0]).toMatchObject({ kind: 'accepted', offerKind: 'transfer' })
    expect(b.trashed).toEqual(['ws-plan'])
    expect(b.documents.get(`${SENDER.userId}/project-offer/keys/retired`)?.has(sent.offerId)).toBe(true)
    // A workspace the sender restores from the Trash stays listed.
    await b.service.notifications()
    expect(b.trashed).toEqual(['ws-plan'])
  })

  it('leaves the offer pending and removes the imported folder when the recipient holds too many databases', async () => {
    const { b } = await transferBench()
    const sent = valueOf(await b.service.transfer({ workspaceId: 'ws-plan' as never, email: RECIPIENT.email }))
    b.api.databaseLimit.add(RECIPIENT.userId)

    b.as(RECIPIENT)
    expect(codeOf(await b.service.accept({ offerId: sent.offerId }))).toBe('database-limit')
    expect(b.deleted).toEqual(['ws-new-1'])
    expect(await readdir(join(b.folders.get(RECIPIENT.userId)!, 'Projects'))).toEqual([])
    expect(b.api.offers.get(sent.offerId)?.status).toBe('pending')
    expect(b.api.appSites.get('abcdefghij012345')?.userId).toBe(SENDER.userId)
  })

  it('leaves a restored workspace out of the Trash on a device that reads the notifications before the account\'s history', async () => {
    const { b } = await transferBench()
    const sent = valueOf(await b.service.transfer({ workspaceId: 'ws-plan' as never, email: RECIPIENT.email }))
    b.as(RECIPIENT)
    valueOf(await b.service.accept({ offerId: sent.offerId }))
    b.as(SENDER)
    b.arriving.add('history')
    expect(valueOf(await b.service.notifications()).items[0]).toMatchObject({ kind: 'accepted', offerKind: 'transfer' })
    b.ctx.emit('sync/status', SENDER.userId)
    expect(b.trashed).toEqual([])
    // Another device retired it, and the person restored it there.
    const retired = b.documents.get(`${SENDER.userId}/project-offer/keys/retired`) ?? new Map<string, unknown>()
    b.documents.set(`${SENDER.userId}/project-offer/keys/retired`, retired.set(sent.offerId, 1))
    b.arriving.delete('history')
    b.ctx.emit('sync/status', SENDER.userId)
    await b.service.notifications()
    expect(b.trashed).toEqual([])
  })

  it('retires an accepted transfer once the account\'s history arrived, without another read of the notifications', async () => {
    const { b } = await transferBench()
    const sent = valueOf(await b.service.transfer({ workspaceId: 'ws-plan' as never, email: RECIPIENT.email }))
    b.as(RECIPIENT)
    valueOf(await b.service.accept({ offerId: sent.offerId }))
    b.as(SENDER)
    b.arriving.add('history')
    await b.service.notifications()
    expect(b.trashed).toEqual([])
    b.arriving.delete('history')
    b.ctx.emit('sync/status', SENDER.userId)
    b.ctx.emit('sync/status', SENDER.userId)
    await vi.waitFor(() => { expect(b.trashed).toEqual(['ws-plan']) })
    await b.service.notifications()
    expect(b.trashed).toEqual(['ws-plan'])
  })

  it('does not retire the workspace from a device that cannot read the sender\'s account key', async () => {
    const { b } = await transferBench()
    const sent = valueOf(await b.service.transfer({ workspaceId: 'ws-plan' as never, email: RECIPIENT.email }))
    b.as(RECIPIENT)
    valueOf(await b.service.accept({ offerId: sent.offerId }))

    b.as(SENDER)
    b.locked.add(SENDER.userId)
    expect(valueOf(await b.service.notifications()).items).toHaveLength(1)
    expect(b.trashed).toEqual([])
    b.locked.delete(SENDER.userId)
    await b.service.notifications()
    expect(b.trashed).toEqual(['ws-plan'])
  })
})

describe('sending a copy to someone without a key yet', () => {
  it('waits for the sender until a device of the sender seals the key, then accepts', async () => {
    const b = await bench()
    b.as(SENDER)
    const sent = valueOf(await b.service.sendCopy({ workspaceId: 'ws-plan' as never, email: RECIPIENT.email }))
    expect(b.api.offers.get(sent.offerId)?.key).toBeNull()
    // The content key stays in the sender's own synced document until it can be sealed.
    expect(b.documents.get(`${SENDER.userId}/project-offer/keys/keys`)?.has(sent.offerId)).toBe(true)

    b.as(RECIPIENT)
    expect(codeOf(await b.service.accept({ offerId: sent.offerId }))).toBe('waiting-for-sender')
    // Accepting published the recipient's key; the sender's next Notifications read seals the offer to it.
    b.as(SENDER)
    valueOf(await b.service.notifications())
    expect(b.api.offers.get(sent.offerId)?.key?.publicKey).toBe(b.api.keys.get(RECIPIENT.userId))

    b.as(RECIPIENT)
    valueOf(await b.service.accept({ offerId: sent.offerId }))
    expect(await readFile(join(b.folders.get(RECIPIENT.userId)!, 'Projects', 'Plan', 'README.md'), 'utf8')).toBe('# Plan')
  })

  it('lists a locked account\'s notifications without publishing or sealing, and seals once it unlocks', async () => {
    const b = await bench()
    b.as(SENDER)
    const sent = valueOf(await b.service.sendCopy({ workspaceId: 'ws-plan' as never, email: RECIPIENT.email }))
    b.as(RECIPIENT)
    await b.service.notifications()
    b.as(SENDER)
    b.locked.add(SENDER.userId)
    expect(valueOf(await b.service.notifications()).items).toEqual([])
    expect(b.api.offers.get(sent.offerId)?.key).toBeNull()
    b.locked.delete(SENDER.userId)
    await b.service.notifications()
    expect(b.api.offers.get(sent.offerId)?.key).not.toBeNull()
  })

  it('retries a seal the API refused on the next read', async () => {
    const b = await bench()
    b.as(SENDER)
    const sent = valueOf(await b.service.sendCopy({ workspaceId: 'ws-plan' as never, email: RECIPIENT.email }))
    b.as(RECIPIENT)
    await b.service.notifications()
    b.as(SENDER)
    b.api.refuseNext(/\/key$/, 409, { error: 'key-changed' })
    valueOf(await b.service.notifications())
    expect(b.api.offers.get(sent.offerId)?.key).toBeNull()
    valueOf(await b.service.notifications())
    expect(b.api.offers.get(sent.offerId)?.key).not.toBeNull()
  })
})

describe('refusals', () => {
  it('refuses every call while nobody is signed in', async () => {
    const b = await bench()
    b.as(undefined)
    expect(codeOf(await b.service.notifications())).toBe('signed-out')
    expect(codeOf(await b.service.sendCopy({ workspaceId: 'ws-plan' as never, email: RECIPIENT.email }))).toBe('signed-out')
  })

  it('refuses a workspace that is not the caller\'s folder workspace', async () => {
    const b = await bench()
    for (const workspaceId of ['ws-missing', 'ws-chats', 'ws-other']) {
      expect(codeOf(await b.service.sendCopy({ workspaceId: workspaceId as never, email: RECIPIENT.email }))).toBe('workspace-not-found')
    }
  })

  it('refuses an address that is not one, without calling the API', async () => {
    const b = await bench()
    expect(codeOf(await b.service.sendCopy({ workspaceId: 'ws-plan' as never, email: 'not an address' }))).toBe('invalid-email')
    expect(b.api.requests).toEqual([])
  })

  it('refuses to send while this device cannot read the account key', async () => {
    const b = await bench()
    b.locked.add(SENDER.userId)
    expect(codeOf(await b.service.sendCopy({ workspaceId: 'ws-plan' as never, email: RECIPIENT.email }))).toBe('locked')
  })

  it('refuses a project larger than maxBytes before anything is uploaded', async () => {
    const b = await bench({ maxBytes: 10 })
    expect(codeOf(await b.service.sendCopy({ workspaceId: 'ws-plan' as never, email: RECIPIENT.email }))).toBe('too-large')
    expect(b.api.requests).toEqual([])
  })

  it('cancels an offer whose send failed and forgets its key', async () => {
    const b = await bench()
    b.api.refuseNext(/\/send$/, 429, { error: 'mail-limit' })
    expect(codeOf(await b.service.sendCopy({ workspaceId: 'ws-plan' as never, email: RECIPIENT.email }))).toBe('limit')
    const [offer] = [...b.api.offers.values()]
    expect(offer?.status).toBe('cancelled')
    expect(b.documents.get(`${SENDER.userId}/project-offer/keys/keys`)?.size).toBe(0)
  })

  it('refuses to accept without an Aeven folder on this device', async () => {
    const b = await bench({}, { aevenFolder: false })
    b.as(RECIPIENT)
    await b.service.notifications()
    b.as(SENDER)
    const sent = valueOf(await b.service.sendCopy({ workspaceId: 'ws-plan' as never, email: RECIPIENT.email }))
    b.as(RECIPIENT)
    expect(codeOf(await b.service.accept({ offerId: sent.offerId }))).toBe('unavailable')
    expect(b.created).toEqual([])
  })

  it('declines an offer, after which it is gone', async () => {
    const b = await bench()
    const sent = valueOf(await b.service.sendCopy({ workspaceId: 'ws-plan' as never, email: RECIPIENT.email }))
    b.as(RECIPIENT)
    expect(valueOf(await b.service.decline({ offerId: sent.offerId }))).toEqual({ declined: true })
    expect(b.api.offers.get(sent.offerId)?.status).toBe('declined')
    expect(codeOf(await b.service.accept({ offerId: sent.offerId }))).toBe('offer-not-found')
  })

  it('reports an unexpected failure as unavailable and logs it', async () => {
    const b = await bench()
    const warn = vi.fn()
    Object.defineProperty(b.ctx, 'logger', { value: () => ({ warn }), configurable: true })
    b.api.refuseNext(/^GET \/notifications$/, 200, { unexpected: true })
    b.as(RECIPIENT)
    expect(codeOf(await b.service.notifications())).toBe('unavailable')
    expect(warn).toHaveBeenCalled()
  })
})

describe('configuration', () => {
  it('refuses an API or app address that is neither HTTPS nor loopback HTTP, and a folder that is not a plain name', async () => {
    await expect(bench({ apiUrl: 'http://api.example.com' })).rejects.toThrow(/apiUrl requires HTTPS/)
    await expect(bench({ appUrl: 'https://user:pass@chat.aeven.io' })).rejects.toThrow(/appUrl requires HTTPS/)
    await expect(bench({ folder: '../Projects' })).rejects.toThrow(/plain folder name/)
  })
})

describe('working on a project together', () => {
  /** The sender's workspace shared as a project, with the recipient's public key published. */
  async function shared(b: Bench): Promise<string> {
    b.as(RECIPIENT)
    valueOf(await b.service.notifications())
    b.as(SENDER)
    return valueOf(await b.service.share({ workspaceId: 'ws-plan' as never })).projectId
  }

  it('refuses live sharing for an account-only repository', async () => {
    const b = await bench()
    await mkdir(join(b.project, '.git'))
    expect(codeOf(await b.service.share({ workspaceId: 'ws-plan' as never }))).toBe('not-allowed')
  })

  it('refuses to transfer a shared project\'s workspace and uploads nothing, while a copy of it still goes', async () => {
    const b = await bench()
    await shared(b)
    expect(codeOf(await b.service.transfer({ workspaceId: 'ws-plan' as never, email: RECIPIENT.email }))).toBe('not-allowed')
    expect(b.api.offers.size).toBe(0)
    expect(b.trashed).toEqual([])
    valueOf(await b.service.sendCopy({ workspaceId: 'ws-plan' as never, email: RECIPIENT.email }))
    expect(b.api.offers.size).toBe(1)
  })

  it('hands a shared workspace to a member, who owns it from the accept on while the sender stays an admin and keeps it', async () => {
    const b = await bench()
    const projectId = await shared(b)
    const invited = valueOf(await b.service.invite({ projectId: projectId as never, email: RECIPIENT.email, role: 'member' }))
    b.as(RECIPIENT)
    valueOf(await b.service.accept({ offerId: invited.offerId }))
    const joinedFolders = b.created.length

    b.as(SENDER)
    const handed = valueOf(await b.service.transfer({ workspaceId: 'ws-plan' as never, memberId: RECIPIENT.userId as never }))
    expect(handed.mailed).toBe(true)
    // Every member holds the project already, so nothing is uploaded.
    expect(b.api.offers.get(handed.offerId)).toMatchObject({ kind: 'transfer', projectId, blobs: [], manifest: null, status: 'pending' })

    b.as(RECIPIENT)
    expect(valueOf(await b.service.notifications()).items).toContainEqual(expect.objectContaining({ kind: 'offer', offerKind: 'transfer', offerId: handed.offerId }))
    expect(valueOf(await b.service.accept({ offerId: handed.offerId }))).toEqual({ projectId })
    expect(b.created).toHaveLength(joinedFolders)
    // Each member keeps its own workspace of the project, whoever owns it.
    expect(valueOf(await b.service.projects()).projects).toEqual([expect.objectContaining({ projectId, role: 'owner', linkedWorkspaceId: 'ws-new-1' })])

    b.as(SENDER)
    valueOf(await b.service.notifications())
    expect(valueOf(await b.service.projects()).projects).toEqual([expect.objectContaining({ projectId, role: 'admin', linkedWorkspaceId: 'ws-plan' })])
    expect(b.trashed).toEqual([])
    // Sharing the workspace again answers the project it is linked to, rather than making a second one.
    expect(valueOf(await b.service.share({ workspaceId: 'ws-plan' as never })).projectId).toBe(projectId)
    expect(b.api.projects.size).toBe(1)
  })

  it('lets only the owner hand a shared workspace over, and only to a member', async () => {
    const b = await bench()
    const projectId = await shared(b)
    expect(codeOf(await b.service.transfer({ workspaceId: 'ws-plan' as never, memberId: RECIPIENT.userId as never }))).toBe('not-allowed')
    const invited = valueOf(await b.service.invite({ projectId: projectId as never, email: RECIPIENT.email, role: 'admin' }))
    b.as(RECIPIENT)
    valueOf(await b.service.accept({ offerId: invited.offerId }))
    // The admin's own workspace of the project, made by accepting.
    expect(codeOf(await b.service.transfer({ workspaceId: 'ws-new-1' as never, memberId: SENDER.userId as never }))).toBe('not-allowed')
    expect(codeOf(await b.service.transfer({ workspaceId: 'ws-plan' as never, memberId: SENDER.userId as never }))).toBe('workspace-not-found')
    expect([...b.api.offers.values()].filter(offer => offer.kind === 'transfer')).toEqual([])
  })

  it('shares a workspace once, and an invited member joins with the key the owner\'s device seals to it', async () => {
    const b = await bench()
    const projectId = await shared(b)
    const ownerKey = b.joined.get(`${projectId}/${SENDER.userId}`)
    expect(ownerKey).toMatch(/^[\w-]{43}$/)
    expect(b.api.projects.get(projectId)).toMatchObject({ title: 'Plan', workspaceId: 'ws-plan' })
    // The server holds the key only sealed to the owner's public key.
    expect(b.api.projects.get(projectId)!.keys.get(SENDER.userId)!.sealed).not.toContain(ownerKey)
    expect(valueOf(await b.service.share({ workspaceId: 'ws-plan' as never })).projectId).toBe(projectId)

    const invited = valueOf(await b.service.invite({ projectId: projectId as never, email: ' Friend@Example.com ', role: 'member' }))
    expect(invited.mailed).toBe(true)
    b.as(RECIPIENT)
    const notices = valueOf(await b.service.notifications())
    expect(notices.items).toEqual([expect.objectContaining({ kind: 'offer', offerKind: 'invite', title: 'Plan', offerId: invited.offerId })])
    expect(valueOf(await b.service.accept({ offerId: invited.offerId }))).toEqual({ projectId })
    // No member's device sealed the key to the new member yet, so the project does not sync on its devices.
    expect(valueOf(await b.service.projects()).projects).toEqual([expect.objectContaining({ projectId, role: 'member', syncing: false })])
    expect(b.joined.has(`${projectId}/${RECIPIENT.userId}`)).toBe(false)

    b.as(SENDER)
    const [mine] = valueOf(await b.service.projects()).projects
    expect(mine!.members.map(member => [member.name, member.role])).toEqual([[SENDER.email, 'owner'], [RECIPIENT.email, 'member']])
    b.as(RECIPIENT)
    expect(valueOf(await b.service.projects()).projects[0]!.syncing).toBe(true)
    expect(b.joined.get(`${projectId}/${RECIPIENT.userId}`)).toBe(ownerKey)
    // Accepting gave the member an empty folder workspace for the members' files to fill.
    expect(b.created).toEqual([{ path: join(b.folders.get(RECIPIENT.userId)!, 'Projects', 'Plan'), title: 'Plan', owner: RECIPIENT.userId }])
  })

  it('links an accepted invitation\'s workspace to the project before anybody sees the workspace', async () => {
    const b = await bench()
    const projectId = await shared(b)
    const invited = valueOf(await b.service.invite({ projectId: projectId as never, email: RECIPIENT.email, role: 'member' }))
    const { workspaceRegistry: registry, sync } = b.ctx
    const create = registry.create.bind(registry)
    let linked: unknown
    vi.spyOn(registry, 'create').mockImplementation(async (path, title, owner, prepare) => await create(path, title, owner, async (id) => {
      await prepare?.(id)
      const links = await sync.openDocument(owner!, 'workspace/shared-projects')
      linked = links.doc.getMap('workspaces').get(id)
      links.close()
    }))
    b.as(RECIPIENT)
    valueOf(await b.service.accept({ offerId: invited.offerId }))
    expect(linked).toEqual({ projectId })
  })

  it('seals the key for an invited account that has one, so the project syncs there the moment it accepts', async () => {
    const b = await bench()
    const projectId = await shared(b)
    b.as(RECIPIENT)
    // Any earlier read on the recipient's device published its account key.
    valueOf(await b.service.projects())
    b.as(SENDER)
    const invited = valueOf(await b.service.invite({ projectId: projectId as never, email: RECIPIENT.email, role: 'member' }))
    valueOf(await b.service.projects())
    const sealed = b.api.offers.get(invited.offerId)!.key
    expect(sealed).toMatchObject({ keyId: b.api.projects.get(projectId)!.keyId })
    const key = b.joined.get(`${projectId}/${SENDER.userId}`)
    expect(sealed!.sealed).not.toContain(key)

    b.as(RECIPIENT)
    valueOf(await b.service.accept({ offerId: invited.offerId }))
    expect(valueOf(await b.service.projects()).projects).toEqual([
      expect.objectContaining({ projectId, syncing: true, linkedWorkspaceId: 'ws-new-1', sessionId: null }),
    ])
    expect(b.joined.get(`${projectId}/${RECIPIENT.userId}`)).toBe(key)
  })

  it('seals a key to a new member when the relay says the projects changed, without any page reading them', async () => {
    const b = await bench()
    const projectId = await shared(b)
    const invited = valueOf(await b.service.invite({ projectId: projectId as never, email: RECIPIENT.email, role: 'member' }))
    b.as(RECIPIENT)
    valueOf(await b.service.accept({ offerId: invited.offerId }))
    expect(valueOf(await b.service.projects()).projects[0]!.syncing).toBe(false)
    b.ctx.emit('sync/projects', SENDER.userId)
    await vi.waitFor(() => { expect(b.api.projects.get(projectId)!.keys.has(RECIPIENT.userId)).toBe(true) })
    expect(valueOf(await b.service.projects()).projects[0]!.syncing).toBe(true)
  })

  it('links each member\'s workspace to the project and keeps the project\'s members and devices in step', async () => {
    const b = await bench()
    const projectId = await shared(b)
    const scope = `project-${projectId}`
    const links = (owner: string) => Object.fromEntries(b.documents.get(`${owner}/workspace/shared-projects/workspaces`) ?? [])
    const members = () => Object.fromEntries(b.documents.get(`${scope}/project/members/members`) ?? [])
    const devices = () => b.documents.get(`${scope}/file-sync/peers/peers`) ?? new Map()
    expect(links(SENDER.userId)).toEqual({ 'ws-plan': { projectId, scope } })

    const invited = valueOf(await b.service.invite({ projectId: projectId as never, email: RECIPIENT.email, role: 'member' }))
    b.as(RECIPIENT)
    valueOf(await b.service.accept({ offerId: invited.offerId }))
    // Linked before any of the member's devices holds the key, so its folder shares nothing yet.
    expect(links(RECIPIENT.userId)).toEqual({ 'ws-new-1': { projectId } })

    b.as(SENDER)
    valueOf(await b.service.projects())
    expect(b.api.projects.get(projectId)!.peers).toEqual([{ userId: SENDER.userId, peer: 'PEER-A' }])
    expect(members()).toEqual({ [SENDER.userId]: 'owner', [RECIPIENT.userId]: 'member' })
    b.as(RECIPIENT)
    valueOf(await b.service.projects())
    expect(links(RECIPIENT.userId)).toEqual({ 'ws-new-1': { projectId, scope } })
    // Sessions created in either member's linked workspace are the project's, and its roles decide who reaches them.
    expect(['ws-plan', 'ws-new-1', 'ws-chats'].map(id => b.ctx.bail('workspace/shared-project', id as never)))
      .toEqual([projectId, projectId, undefined])
    expect([SENDER.userId, RECIPIENT.userId, 'stranger'].map(id => b.role(projectId, id))).toEqual(['owner', 'member', undefined])
    // Each member's name and picture, as the Aeven API lists them, label the messages it sends in the project's chats.
    expect(b.profile(RECIPIENT.userId)).toEqual({ displayName: RECIPIENT.email, avatarUrl: `https://cdn.test/${RECIPIENT.userId}.png` })
    expect(b.profile('stranger')).toBeUndefined()
    expect(Object.fromEntries(devices())).toEqual({ 'PEER-A': { member: SENDER.userId }, 'PEER-B': { member: RECIPIENT.userId } })

    // An owner promotes a member to admin; its devices stay in the project.
    b.as(SENDER)
    valueOf(await b.service.setRole({ projectId: projectId as never, userId: RECIPIENT.userId as never, role: 'admin' }))
    expect(members()[RECIPIENT.userId]).toBe('admin')
    expect(Object.fromEntries(devices())).toEqual({ 'PEER-A': { member: SENDER.userId }, 'PEER-B': { member: RECIPIENT.userId } })

    // A removed member's role and devices leave the project, and its link goes, so its folder syncs as its own again.
    valueOf(await b.service.removeMember({ projectId: projectId as never, userId: RECIPIENT.userId as never }))
    expect(members()).toEqual({ [SENDER.userId]: 'owner' })
    expect(Object.fromEntries(devices())).toEqual({ 'PEER-A': { member: SENDER.userId } })
    expect(b.role(projectId, RECIPIENT.userId)).toBeUndefined()
    b.as(RECIPIENT)
    valueOf(await b.service.projects())
    expect(links(RECIPIENT.userId)).toEqual({})
    expect(b.ctx.bail('workspace/shared-project', 'ws-new-1' as never)).toBeUndefined()
  })

  it('announces a workspace each time this device learns its link or its project\'s roles, with the accounts whose reach changed', async () => {
    const b = await bench()
    const announced: string[] = []
    b.ctx.on('workspace/sharing', (workspace, accounts) => { announced.push(`${workspace}:${[...accounts].sort().join(',')}`) })
    const projectId = await shared(b)
    expect(announced).toEqual([`ws-plan:${SENDER.userId}`])
    valueOf(await b.service.projects())
    expect(announced).toHaveLength(1)

    const invited = valueOf(await b.service.invite({ projectId: projectId as never, email: RECIPIENT.email, role: 'member' }))
    b.as(RECIPIENT)
    valueOf(await b.service.accept({ offerId: invited.offerId }))
    // The member's folder is linked before the Aeven API lists the member, so its link names only the owner; the read
    // that follows names the member on both workspaces.
    expect(announced[1]).toBe(`ws-new-1:${SENDER.userId}`)
    expect(announced.slice(2).sort()).toEqual([`ws-new-1:${RECIPIENT.userId}`, `ws-plan:${RECIPIENT.userId}`])
    b.as(SENDER)
    valueOf(await b.service.setRole({ projectId: projectId as never, userId: RECIPIENT.userId as never, role: 'admin' }))
    expect(announced.slice(4).sort()).toEqual([`ws-new-1:${RECIPIENT.userId}`, `ws-plan:${RECIPIENT.userId}`])
    valueOf(await b.service.removeMember({ projectId: projectId as never, userId: RECIPIENT.userId as never }))
    expect(announced.slice(6)).toContain(`ws-plan:${RECIPIENT.userId}`)
  })

  it('reads an account\'s projects once its sync is online, before anyone opens the app, and only once', async () => {
    const b = await bench()
    const projectId = await shared(b)
    const invited = valueOf(await b.service.invite({ projectId: projectId as never, email: RECIPIENT.email, role: 'member' }))
    b.as(RECIPIENT)
    valueOf(await b.service.accept({ offerId: invited.offerId }))
    b.as(undefined)
    // The owner's device seals the key to the new member as soon as the owner's sync is online.
    b.ctx.emit('sync/status', SENDER.userId)
    await vi.waitFor(() => { expect(b.api.projects.get(projectId)!.keys.has(RECIPIENT.userId)).toBe(true) })
    b.ctx.emit('sync/status', RECIPIENT.userId)
    await vi.waitFor(() => { expect(b.joined.has(`${projectId}/${RECIPIENT.userId}`)).toBe(true) })
    expect(b.role(projectId, RECIPIENT.userId)).toBe('member')

    const reads = b.api.requests.filter(request => request === 'GET /projects').length
    b.ctx.emit('sync/status', SENDER.userId)
    b.ctx.emit('sync/status', RECIPIENT.userId)
    expect(b.api.requests.filter(request => request === 'GET /projects').length).toBe(reads)
  })

  it('reads an account\'s projects once one of its pages publishes its access token after its sync came online', async () => {
    const b = await bench()
    const projectId = await shared(b)
    b.as(undefined)
    b.signedOut.add(SENDER.userId)
    const reads = (): number => b.api.requests.filter(request => request === 'GET /projects').length
    const before = reads()
    b.ctx.emit('sync/status', SENDER.userId)
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(reads()).toBe(before)

    b.signedOut.delete(SENDER.userId)
    b.ctx.emit('credentials/session-updated', 'OTHER_TOKEN' as never, SENDER.userId)
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(reads()).toBe(before)
    b.ctx.emit('credentials/session-updated', 'AEVEN_TOKEN' as never, SENDER.userId)
    await vi.waitFor(() => { expect(reads()).toBe(before + 1) })
    expect(b.ctx.bail('workspace/shared-project', 'ws-plan' as never)).toBe(projectId)
  })

  it('lets members reach their projects from the moment a restarted Host starts, by the newest read it kept', async () => {
    const knownPath = join(await folder(), 'known')
    const before = await bench({ knownPath })
    const projectId = await shared(before)
    const invited = valueOf(await before.service.invite({ projectId: projectId as never, email: RECIPIENT.email, role: 'member' }))
    before.as(RECIPIENT)
    valueOf(await before.service.accept({ offerId: invited.offerId }))
    before.as(SENDER)
    valueOf(await before.service.setRole({ projectId: projectId as never, userId: RECIPIENT.userId as never, role: 'admin' }))
    // A file this Host cannot read is skipped, as is one kept under another account's name.
    await writeFile(join(knownPath, 'broken.json'), '{"owner":')
    await writeFile(join(knownPath, 'stranger.json'), await readFile(join(knownPath, (await readdir(knownPath)).find(name => name.endsWith('.json') && name !== 'broken.json')!), 'utf8'))

    const after = await bench({ knownPath })
    // Nothing read the projects on this Host yet: the roles are the ones kept, the sender's newer read naming `admin`.
    expect(after.api.requests.filter(request => request === 'GET /projects')).toEqual([])
    expect(after.role(projectId, SENDER.userId)).toBe('owner')
    expect(after.role(projectId, RECIPIENT.userId)).toBe('admin')
    // And so is when each member joined, which a member's readable history in a shared chat starts from.
    const joinedAt = before.api.projects.get(projectId)!.members.map(member => Date.parse(member.joinedAt))
    expect([SENDER.userId, RECIPIENT.userId].map(id => after.joinedAt(projectId, id))).toEqual(joinedAt)
    expect(after.profile(RECIPIENT.userId)).toMatchObject({ displayName: expect.any(String) as unknown })
    // And so is each account's workspace linked to the project, which files the project's chats for that account.
    expect(after.ctx.bail('workspace/shared-project', 'ws-plan' as never)).toBe(projectId)
    expect(after.ctx.bail('workspace/shared-project', 'ws-new-1' as never)).toBe(projectId)
  })

  it('counts no member a restarted Host kept in an older list of another member when the member\'s own newer list drops the project', async () => {
    const knownPath = join(await folder(), 'known')
    const before = await bench({ knownPath })
    const projectId = await shared(before)
    const invited = valueOf(await before.service.invite({ projectId: projectId as never, email: RECIPIENT.email, role: 'member' }))
    before.as(RECIPIENT)
    valueOf(await before.service.accept({ offerId: invited.offerId }))
    const fileOf = async (owner: string): Promise<string> => {
      for (const name of await readdir(knownPath)) {
        const text = await readFile(join(knownPath, name), 'utf8')
        if ((JSON.parse(text) as { owner: string }).owner === owner) return join(knownPath, name)
      }
      throw new Error(`no list kept for ${owner}`)
    }
    // The owner's list as this Host kept it while the recipient was a member.
    before.as(SENDER)
    expect(valueOf(await before.service.projects()).projects[0]?.members).toHaveLength(2)
    const ownerFile = await fileOf(SENDER.userId)
    const ownerList = await readFile(ownerFile, 'utf8')
    await new Promise(resolve => setTimeout(resolve, 5))
    // The owner removes the recipient from another device; this Host reads only the recipient's list after that.
    before.as(SENDER)
    valueOf(await before.service.removeMember({ projectId: projectId as never, userId: RECIPIENT.userId as never }))
    await writeFile(ownerFile, ownerList)
    before.as(RECIPIENT)
    expect(valueOf(await before.service.projects()).projects).toEqual([])

    const after = await bench({ knownPath })
    expect(after.role(projectId, SENDER.userId)).toBe('owner')
    expect(after.role(projectId, RECIPIENT.userId)).toBeUndefined()
    expect(after.joinedAt(projectId, RECIPIENT.userId)).toBeUndefined()
  })

  it('retries failed workspace cleanup without restoring membership', async () => {
    const b = await bench()
    const projectId = await shared(b)
    const invited = valueOf(await b.service.invite({ projectId: projectId as never, email: RECIPIENT.email, role: 'member' }))
    b.as(RECIPIENT)
    valueOf(await b.service.accept({ offerId: invited.offerId }))
    vi.spyOn(b.ctx.workspaceRegistry, 'delete').mockRejectedValueOnce(new Error('busy'))
    valueOf(await b.service.removeMember({ projectId: projectId as never, userId: RECIPIENT.userId as never }))
    expect(b.role(projectId, RECIPIENT.userId)).toBeUndefined()
    expect(b.deleted).toEqual([])
    valueOf(await b.service.projects())
    expect(b.deleted).toEqual(['ws-new-1'])
  })

  it('removes the copy of a member who leaves, keeping the project\'s chats, so joining again makes one folder', async () => {
    const b = await bench()
    const projectId = await shared(b)
    const accept = async () => {
      b.as(SENDER)
      const invited = valueOf(await b.service.invite({ projectId: projectId as never, email: RECIPIENT.email, role: 'member' }))
      b.as(RECIPIENT)
      valueOf(await b.service.accept({ offerId: invited.offerId }))
    }
    await accept()
    const first = b.workspaces.find(workspace => workspace.id === 'ws-new-1')!
    // The workspace files a chat of the project and two of the member's own, one written by another of its devices.
    first.sessionIds!.push('session-shared', 'session-own', 'session-own-elsewhere')
    b.sessionProjects.set('session-shared', projectId)
    b.writtenElsewhere.add('session-own-elsewhere')
    await writeFile(join(first.path!, 'notes.md'), 'synced from the project')

    valueOf(await b.service.removeMember({ projectId: projectId as never, userId: RECIPIENT.userId as never }))
    expect(b.detached).toEqual(['session-shared'])
    // The member's own chat continues under its Chats, moved as that member; the device writing the other one moves it.
    expect(b.moves).toEqual([{ sessionId: 'session-own', workspaceId: 'ws-chats' }])
    expect(b.movers).toEqual([RECIPIENT.userId])
    expect(b.deleted).toEqual(['ws-new-1'])
    await expect(stat(first.path!)).rejects.toThrow()
    expect(b.ctx.bail('workspace/shared-project', 'ws-new-1' as never)).toBeUndefined()

    await accept()
    expect(b.created.map(entry => basename(entry.path))).toEqual(['Plan', 'Plan'])
    // The owner's own workspace never goes, whatever happens to the project.
    expect(b.deleted).not.toContain('ws-plan')
  })

  it('removes the copy of a member an owner removed, though the owner\'s read came before the member\'s', async () => {
    const b = await bench()
    const projectId = await shared(b)
    const invited = valueOf(await b.service.invite({ projectId: projectId as never, email: RECIPIENT.email, role: 'member' }))
    b.as(RECIPIENT)
    valueOf(await b.service.accept({ offerId: invited.offerId }))
    const copy = b.workspaces.find(workspace => workspace.id === 'ws-new-1')!

    b.as(SENDER)
    valueOf(await b.service.removeMember({ projectId: projectId as never, userId: RECIPIENT.userId as never }))
    expect(b.deleted).toEqual([])
    b.as(RECIPIENT)
    valueOf(await b.service.projects())
    expect(b.deleted).toEqual(['ws-new-1'])
    await expect(stat(copy.path!)).rejects.toThrow()
  })

  it('joins again in the empty folder an earlier membership left, and beside a folder of the name that holds files', async () => {
    const b = await bench()
    const projectId = await shared(b)
    const parent = join(b.folders.get(RECIPIENT.userId)!, 'Projects')
    await mkdir(join(parent, 'Plan'), { recursive: true })
    const invited = valueOf(await b.service.invite({ projectId: projectId as never, email: RECIPIENT.email, role: 'member' }))
    b.as(RECIPIENT)
    valueOf(await b.service.accept({ offerId: invited.offerId }))
    expect(b.created.map(entry => basename(entry.path))).toEqual(['Plan'])

    const other = await bench()
    const otherProject = await shared(other)
    const otherParent = join(other.folders.get(RECIPIENT.userId)!, 'Projects')
    await mkdir(join(otherParent, 'Plan'), { recursive: true })
    await writeFile(join(otherParent, 'Plan', 'mine.md'), 'not the project\'s')
    const again = valueOf(await other.service.invite({ projectId: otherProject as never, email: RECIPIENT.email, role: 'member' }))
    other.as(RECIPIENT)
    valueOf(await other.service.accept({ offerId: again.offerId }))
    expect(other.created.map(entry => basename(entry.path))).toEqual(['Plan 2'])
  })

  it('keeps an account\'s workspace links through a read while its documents cannot be opened', async () => {
    const b = await bench()
    const projectId = await shared(b)
    const invited = valueOf(await b.service.invite({ projectId: projectId as never, email: RECIPIENT.email, role: 'member' }))
    b.as(RECIPIENT)
    valueOf(await b.service.accept({ offerId: invited.offerId }))
    expect(b.ctx.bail('workspace/shared-project', 'ws-new-1' as never)).toBe(projectId)

    b.unready.add(RECIPIENT.userId)
    valueOf(await b.service.projects())
    expect(b.ctx.bail('workspace/shared-project', 'ws-new-1' as never)).toBe(projectId)
  })

  it('reads an account\'s projects once for calls that overlap, then once more for those made while it ran', async () => {
    const b = await bench()
    await shared(b)
    const count = (): number => b.api.requests.filter(request => request === 'GET /projects').length
    const before = count()

    const answers = await Promise.all([b.service.projects(), b.service.projects(), b.service.notifications(), b.service.projects()])
    expect(answers.every(answer => answer.ok)).toBe(true)
    // The first call's read, and one read after it for the three calls that arrived while it ran.
    expect(count() - before).toBe(2)

    valueOf(await b.service.projects())
    expect(count() - before).toBe(3)
  })

  it('links the account\'s app sites in the shared folder, scanning again only after the interval', async () => {
    const b = await bench()
    await mkdir(join(b.project, 'bakery'))
    await writeFile(join(b.project, 'bakery', '.env'), 'VITE_AEVEN_DB_KEY=abcdefghij012345\n')
    await mkdir(join(b.project, 'borrowed'))
    await writeFile(join(b.project, 'borrowed', '.env'), 'VITE_AEVEN_DB_KEY=zzzzzzzzzz012345\n')
    b.api.appSites.set('abcdefghij012345', { userId: SENDER.userId, siteId: 'site-bakery', name: 'bakery', secrets: [] })
    // Another account's site: the Aeven API answers it only to that account, whose Host links it.
    b.api.appSites.set('zzzzzzzzzz012345', { userId: RECIPIENT.userId, siteId: 'site-theirs', name: 'theirs', secrets: [] })
    vi.useFakeTimers({ toFake: ['Date'] })
    cleanups.push(() => { vi.useRealTimers(); return Promise.resolve() })
    const projectId = await shared(b)
    expect(b.api.projects.get(projectId)!.sites).toEqual(['site-bakery'])

    await mkdir(join(b.project, 'shop'))
    await writeFile(join(b.project, 'shop', '.env'), 'VITE_AEVEN_DB_KEY=shop0123456789ab\n')
    b.api.appSites.set('shop0123456789ab', { userId: SENDER.userId, siteId: 'site-shop', name: 'shop', secrets: [] })
    valueOf(await b.service.projects())
    expect(b.api.projects.get(projectId)!.sites).toEqual(['site-bakery'])
    vi.setSystemTime(Date.now() + 10 * 60_000)
    valueOf(await b.service.projects())
    expect(b.api.projects.get(projectId)!.sites).toEqual(['site-bakery', 'site-shop'])
  })

  it('works on an account\'s projects at once in one read, so one slow project does not hold up the others', async () => {
    const b = await bench()
    const workspaceProject = await shared(b)
    b.sessionOwners.set('s-rain', SENDER.userId)
    const chatProject = valueOf(await b.service.shareChat({ sessionId: 's-rain' as never, title: 'Rain plan' })).projectId
    // Neither project lists this device any more, so the next read lists it on each.
    for (const projectId of [workspaceProject, chatProject]) b.api.projects.get(projectId)!.peers.length = 0
    const listings = () => b.api.requests.filter(request => /^PUT \/projects\/[^/]+\/peers$/.test(request))
    const before = listings().length
    const first = b.api.holdNext(/^PUT \/projects\/[^/]+\/peers$/)
    const reading = b.service.projects()
    await first.arrived
    // While the first project's request is held, the other project's goes out.
    await vi.waitFor(() => { expect(listings().length - before).toBe(2) }, { timeout: 1000 })
    first.release()
    expect(valueOf(await reading).projects.map(project => project.syncing)).toEqual([true, true])
    for (const projectId of [workspaceProject, chatProject]) expect(b.api.projects.get(projectId)!.peers).toHaveLength(1)
  })

  it('keeps the link of an accepted invitation that a read of the account\'s projects reaches before the answer', async () => {
    const b = await bench()
    const projectId = await shared(b)
    const invited = valueOf(await b.service.invite({ projectId: projectId as never, email: RECIPIENT.email, role: 'member' }))
    b.as(RECIPIENT)
    const answer = b.api.holdNext(/^POST \/offers\/[^/]+\/accept$/)
    const accepting = b.service.accept({ offerId: invited.offerId })
    await answer.arrived
    // The Aeven API does not list the project for the account yet, so a read now would take the new link. The read
    // waits for the account's turn; one that does not reaches the API while the answer is held.
    const listing = b.api.holdNext(/^GET \/projects$/)
    const reading = b.service.projects()
    const early = await Promise.race([
      listing.arrived.then(() => true),
      new Promise<false>((resolve) => { setTimeout(() => { resolve(false) }, 100) }),
    ])
    listing.release()
    answer.release()
    expect(early).toBe(false)
    valueOf(await accepting)
    valueOf(await reading)
    expect(Object.fromEntries(b.documents.get(`${RECIPIENT.userId}/workspace/shared-projects/workspaces`) ?? []))
      .toMatchObject({ 'ws-new-1': { projectId } })
    expect(b.ctx.bail('workspace/shared-project', 'ws-new-1' as never)).toBe(projectId)
  })

  it('takes the folder and its link back when the Aeven API refuses to answer an invitation', async () => {
    const b = await bench()
    const projectId = await shared(b)
    const invited = valueOf(await b.service.invite({ projectId: projectId as never, email: RECIPIENT.email, role: 'member' }))
    b.as(RECIPIENT)
    b.api.refuseNext(/^POST \/offers\/[^/]+\/accept$/, 500, { error: 'unavailable' })
    expect(codeOf(await b.service.accept({ offerId: invited.offerId }))).toBe('unavailable')
    expect(b.api.offers.get(invited.offerId)!.status).toBe('pending')
    expect(b.deleted).toEqual(['ws-new-1'])
    expect(Object.keys(Object.fromEntries(b.documents.get(`${RECIPIENT.userId}/workspace/shared-projects/workspaces`) ?? []))).toEqual([])
    expect(b.ctx.bail('workspace/shared-project', 'ws-new-1' as never)).toBeUndefined()
    await expect(stat(b.created[0]!.path)).rejects.toThrow()
  })

  it('leaves an invitation unanswered on a Host without an Aeven folder', async () => {
    const b = await bench({}, { aevenFolder: false })
    const projectId = await shared(b)
    const invited = valueOf(await b.service.invite({ projectId: projectId as never, email: RECIPIENT.email, role: 'member' }))
    b.as(RECIPIENT)
    expect(codeOf(await b.service.accept({ offerId: invited.offerId }))).toBe('unavailable')
    expect(b.api.offers.get(invited.offerId)!.status).toBe('pending')
    expect(b.created).toEqual([])
  })

  it('lists a shared chat\'s members for the @ menu, and reports the members a message mentions to the Aeven API', async () => {
    const b = await bench()
    const projectId = (await shared(b)) as never
    const invited = valueOf(await b.service.invite({ projectId, email: RECIPIENT.email, role: 'member' }))
    b.as(RECIPIENT)
    valueOf(await b.service.accept({ offerId: invited.offerId }))
    b.as(SENDER)
    valueOf(await b.service.projects())
    b.sessionProjects.set('session-chat', projectId)
    expect(valueOf(await b.service.chatMembers({ sessionId: 'session-chat' as never }))).toEqual({
      self: SENDER.userId,
      members: [{ userId: SENDER.userId, name: SENDER.email }, { userId: RECIPIENT.userId, name: RECIPIENT.email }],
    })
    expect(valueOf(await b.service.chatMembers({ sessionId: 'session-own' as never }))).toEqual({ self: null, members: [] })

    const said = (text: string, extra: Record<string, unknown> = {}) => ({
      type: 'group/message',
      data: { content: [{ type: 'text', text }], source: { kind: 'user', sender: { account: SENDER.userId }, ...extra } },
    })
    const chat = { id: 'session-chat', header: { project: projectId } }
    // The writer's own name and an address inside another word mention nobody; a replica and a resent message are
    // reported by the device that wrote them first.
    b.ctx.emit('session/event', chat as never, said(`me @${SENDER.email}, and mail x@${RECIPIENT.email}`) as never)
    b.ctx.emit('session/event', { ...chat, header: { ...chat.header, replica: true } } as never, said(`@${RECIPIENT.email}`) as never)
    b.ctx.emit('session/event', chat as never, said(`@${RECIPIENT.email}`, { resent: true }) as never)
    b.ctx.emit('session/event', chat as never, said(`Can you water them, @${RECIPIENT.email.toUpperCase()}?`) as never)
    await vi.waitFor(() => { expect(b.api.mentions).toHaveLength(1) })
    expect(b.api.mentions[0]).toMatchObject({ recipientId: RECIPIENT.userId, fromUserId: SENDER.userId, projectId, sessionId: 'session-chat' })

    b.as(RECIPIENT)
    const [notice] = valueOf(await b.service.notifications()).items.filter(item => item.kind === 'mention')
    expect(notice).toMatchObject({ kind: 'mention', from: SENDER.email, sessionId: 'session-chat', projectId, read: false })
    const marked = valueOf(await b.service.markRead({ ids: [notice!.id] }))
    expect(marked.items.find(item => item.id === notice!.id)).toMatchObject({ read: true })
  })

  it('lists a project\'s pending invitations to its owner and admins, who may cancel them', async () => {
    const b = await bench()
    const projectId = (await shared(b)) as never
    const invited = valueOf(await b.service.invite({ projectId, email: RECIPIENT.email, role: 'admin' }))
    const pending = valueOf(await b.service.invite({ projectId, email: 'someone@example.com', role: 'member' }))
    b.as(RECIPIENT)
    valueOf(await b.service.accept({ offerId: invited.offerId }))
    // A member that manages nobody sees no invitations; an admin sees them and cancels one it did not send.
    b.as(SENDER)
    valueOf(await b.service.setRole({ projectId, userId: RECIPIENT.userId as never, role: 'member' }))
    b.as(RECIPIENT)
    expect(valueOf(await b.service.projects()).projects[0]!.invites).toEqual([])
    b.as(SENDER)
    expect(valueOf(await b.service.projects()).projects[0]!.invites)
      .toEqual([{ offerId: pending.offerId, email: 'someone@example.com', role: 'member' }])
    valueOf(await b.service.setRole({ projectId, userId: RECIPIENT.userId as never, role: 'admin' }))
    b.as(RECIPIENT)
    expect(valueOf(await b.service.cancelInvite({ offerId: pending.offerId })).projects[0]!.invites).toEqual([])
    expect(b.api.offers.get(pending.offerId)!.status).toBe('cancelled')
  })

  it('refuses what the caller\'s role does not allow, and stops syncing for a member who leaves', async () => {
    const b = await bench()
    const projectId = (await shared(b)) as never
    expect(codeOf(await b.service.invite({ projectId, email: 'friend', role: 'member' }))).toBe('invalid-email')
    expect(codeOf(await b.service.invite({ projectId, email: RECIPIENT.email, role: 'owner' as never }))).toBe('not-allowed')
    const invited = valueOf(await b.service.invite({ projectId, email: RECIPIENT.email, role: 'member' }))
    b.as(RECIPIENT)
    valueOf(await b.service.accept({ offerId: invited.offerId }))
    b.as(SENDER)
    expect(codeOf(await b.service.invite({ projectId, email: RECIPIENT.email, role: 'member' }))).toBe('already-member')
    valueOf(await b.service.projects())

    b.as(RECIPIENT)
    valueOf(await b.service.projects())
    expect(codeOf(await b.service.invite({ projectId, email: 'someone@example.com', role: 'member' }))).toBe('not-allowed')
    expect(codeOf(await b.service.removeMember({ projectId, userId: SENDER.userId as never }))).toBe('not-allowed')
    expect(codeOf(await b.service.setRole({ projectId, userId: SENDER.userId as never, role: 'member' }))).toBe('project-not-found')
    b.as(SENDER)
    const promoted = valueOf(await b.service.setRole({ projectId, userId: RECIPIENT.userId as never, role: 'admin' }))
    expect(promoted.projects[0]!.members[1]!.role).toBe('admin')
    // An admin invites members.
    b.as(RECIPIENT)
    expect(valueOf(await b.service.invite({ projectId, email: 'someone@example.com', role: 'member' })).mailed).toBe(true)

    expect(b.joined.has(`${projectId}/${RECIPIENT.userId}`)).toBe(true)
    expect(valueOf(await b.service.removeMember({ projectId, userId: RECIPIENT.userId as never })).projects).toEqual([])
    expect(b.joined.has(`${projectId}/${RECIPIENT.userId}`)).toBe(false)
    expect(codeOf(await b.service.projects())).toBeUndefined()
    b.as(SENDER)
    expect(codeOf(await b.service.removeMember({ projectId, userId: SENDER.userId as never }))).toBe('not-allowed')
  })

  it('lists a locked account\'s projects without syncing them, and shares only its own folder workspaces', async () => {
    const b = await bench()
    const projectId = await shared(b)
    expect(codeOf(await b.service.share({ workspaceId: 'ws-chats' as never }))).toBe('workspace-not-found')
    expect(codeOf(await b.service.share({ workspaceId: 'ws-other' as never }))).toBe('workspace-not-found')
    b.locked.add(SENDER.userId)
    expect(codeOf(await b.service.share({ workspaceId: 'ws-plan' as never }))).toBe('locked')
    expect(valueOf(await b.service.projects()).projects).toEqual([expect.objectContaining({ projectId, role: 'owner', syncing: false })])
  })
})

describe('sharing one chat on its own', () => {
  it('makes the chat a hidden folder and a chat project, moves it in shared, and a member joins with a hidden folder of its own', async () => {
    const b = await bench()
    b.sessionOwners.set('s-rain', SENDER.userId)
    expect(valueOf(await b.service.chatSharing({ sessionId: 's-rain' as never }))).toEqual({ shareable: true, projectId: null })

    const shared = valueOf(await b.service.shareChat({ sessionId: 's-rain' as never, title: ' Rain plan ' }))
    expect(shared.sessionId).toBe('s-rain-moved')
    const project = b.api.projects.get(shared.projectId)!
    expect(project).toMatchObject({ title: 'Rain plan', kind: 'chat', workspaceId: 'ws-hidden-1' })
    expect(b.created).toEqual([{ path: join(b.folders.get(SENDER.userId)!, 'Shared chats', 'Rain plan'), title: 'Rain plan', owner: SENDER.userId, hidden: true }])
    expect(b.moves).toEqual([{ sessionId: 's-rain', workspaceId: 'ws-hidden-1', shared: true }])
    expect(b.sessionProjects.get('s-rain-moved')).toBe(shared.projectId)
    // Asking again names the project and keeps the chat's id.
    expect(valueOf(await b.service.chatSharing({ sessionId: 's-rain-moved' as never }))).toEqual({ shareable: true, projectId: shared.projectId })
    expect(valueOf(await b.service.shareChat({ sessionId: 's-rain-moved' as never, title: 'Rain plan' })))
      .toEqual({ projectId: shared.projectId, sessionId: 's-rain-moved' })
    expect(b.moves).toHaveLength(1)

    b.as(RECIPIENT)
    valueOf(await b.service.notifications())
    b.as(SENDER)
    const invited = valueOf(await b.service.invite({ projectId: shared.projectId, email: RECIPIENT.email, role: 'member' }))
    b.as(RECIPIENT)
    valueOf(await b.service.accept({ offerId: invited.offerId }))
    expect(b.created[1]).toEqual({ path: join(b.folders.get(RECIPIENT.userId)!, 'Shared chats', 'Rain plan'), title: 'Rain plan', owner: RECIPIENT.userId, hidden: true })
    expect(b.ctx.bail('workspace/shared-project', 'ws-hidden-2' as never)).toBe(shared.projectId)
    // A member opens the chat's members too; the dialog leaves roles and invitations to the owner and admins.
    expect(valueOf(await b.service.chatSharing({ sessionId: 's-rain-moved' as never }))).toEqual({ shareable: true, projectId: shared.projectId })
    expect(valueOf(await b.service.projects()).projects.find(entry => entry.projectId === shared.projectId)?.kind).toBe('chat')
  })

  it('takes back the folder, the link and the project when the move fails, so the chat stays as it was', async () => {
    const b = await bench()
    b.sessionOwners.set('s-rain', SENDER.userId)
    b.failNextMove(new RemoteError('session/agent-busy', 'move rejected', { reason: 'the session is running a turn' }))

    expect(codeOf(await b.service.shareChat({ sessionId: 's-rain' as never, title: 'Rain plan' }))).toBe('busy')
    expect(b.api.projects.size).toBe(0)
    expect(b.deleted).toEqual(['ws-hidden-1'])
    await expect(stat(join(b.folders.get(SENDER.userId)!, 'Shared chats', 'Rain plan'))).rejects.toThrow()
    expect([...b.documents.get(`${SENDER.userId}/workspace/shared-projects/workspaces`)!.keys()]).toEqual([])
    expect([...b.joined.keys()]).toEqual([])
  })

  it('refuses another account\'s chat', async () => {
    const b = await bench()
    b.sessionOwners.set('s-rain', RECIPIENT.userId)
    expect(valueOf(await b.service.chatSharing({ sessionId: 's-rain' as never })).shareable).toBe(false)
    expect(codeOf(await b.service.shareChat({ sessionId: 's-rain' as never, title: 'Rain' }))).toBe('session-not-found')
    expect(b.moves).toEqual([])
  })

  it('shares a chat made before its workspace was shared with that workspace\'s project, in place', async () => {
    const b = await bench()
    b.sessionOwners.set('s-plan', SENDER.userId)
    b.workspaces.find(workspace => workspace.id === 'ws-plan')!.sessionIds = ['s-plan']
    const { projectId } = valueOf(await b.service.share({ workspaceId: 'ws-plan' as never }))
    expect(valueOf(await b.service.chatSharing({ sessionId: 's-plan' as never }))).toEqual({ shareable: true, projectId: null })

    const shared = valueOf(await b.service.shareChat({ sessionId: 's-plan' as never, title: 'Plan' }))
    expect(shared).toEqual({ projectId, sessionId: 's-plan-moved' })
    expect(b.moves).toEqual([{ sessionId: 's-plan', workspaceId: 'ws-plan', shared: true }])
    expect(b.created).toEqual([])
    expect(b.sessionProjects.get('s-plan-moved')).toBe(projectId)
    expect(valueOf(await b.service.chatSharing({ sessionId: 's-plan-moved' as never }))).toEqual({ shareable: true, projectId })
  })
})

describe('a copy with its brief, the chats the sender picked, and a first chat', () => {
  const header = (id: string) => ({ id, version: 0, createdAt: 1, isSeeded: false })
  const said = (seq: number, text: string, images: { attachmentId: string; mediaType: string }[] = []) => ({
    type: 'user/message', seq, time: seq, data: {
      role: 'user', source: { kind: 'user' },
      content: [{ type: 'text', text }, ...images.map(attachment => ({ type: 'image', attachment }))],
    },
  })
  const replied = (seq: number, text: string) => ({
    type: 'assistant/message', seq, time: seq, data: { turn: 0, step: 0, message: { role: 'assistant', content: [{ type: 'text', text }] } },
  })
  const logs = new Map<string, unknown[]>([
    ['s-colours', [
      { type: 'session/title', seq: 0, time: 0, data: { title: 'Font colours' } },
      said(1, 'Make the hero blue', [{ attachmentId: 'att-1', mediaType: 'image/png' }]),
      { type: 'request/header', seq: 2, time: 2, data: { header: { config: { provider: 'deepseek', model: 'deepseek-chat' } } } },
      replied(3, 'Done: the hero is blue.'),
    ]],
    ['s-old', [
      { type: 'session/title', seq: 0, time: 0, data: { title: 'Old idea' } },
      said(1, 'Try a red hero'),
    ]],
  ])

  /** A bench whose project `Plan` holds two chats, with a model, stored pictures, and a session controller. */
  async function withChats(stream: (options: Record<string, unknown>) => AsyncIterable<unknown>) {
    const b = await bench()
    b.workspaces.find(workspace => workspace.id === 'ws-plan')!.sessionIds = ['s-old', 's-colours']
    await mkdir(join(b.project, 'docs'))
    await writeFile(join(b.project, 'docs', 'offer.pdf'), 'pdf')
    const llm = { stream: vi.fn(stream) }
    const agent = {
      session: { append: vi.fn() },
      followup: vi.fn((_message: { source: unknown; content: { text: string }[] }) => {}),
    }
    const renamed: string[] = []
    b.ctx.provide('sessionPersistence', {
      inspect: async (id: string) => ({ meta: header(id), inheritedEventCount: 0, events: logs.get(id) ?? [] }),
    } as never)
    b.ctx.provide('llm', llm as never)
    b.ctx.provide('attachments', { readObject: async (id: string) => new TextEncoder().encode(`picture ${id}`) } as never)
    b.ctx.provide('agents', { get: (id: string) => (id === 's-first' ? agent : undefined) } as never)
    b.ctx.provide('sessionTitle', { rename: (_session: unknown, title: string) => { renamed.push(title) } } as never)
    const controller = (b.ctx as unknown as { get: (name: string) => unknown }).get('sessionController') as {
      create?: (request: { workspaceId: string }) => Promise<{ sessionId: string }>
    }
    const creates: string[] = []
    controller.create = async ({ workspaceId }) => {
      creates.push(workspaceId)
      return { sessionId: 's-first' }
    }
    b.as(RECIPIENT)
    await b.service.notifications()
    b.as(SENDER)
    return { b, llm, agent, renamed, creates }
  }

  const answering = (text: string) => async function* () {
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text }
    yield { type: 'block-end', index: 0, block: { type: 'text', text } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }

  it('writes the brief into the sender\'s folder from every chat, also when no transcript is picked', async () => {
    const { b, llm } = await withChats(answering('# Plan\n\nA bakery site.'))
    await writeFile(join(b.project, 'PROJECT-BRIEF.md'), 'old brief')
    valueOf(await b.service.sendCopy({ workspaceId: 'ws-plan' as never, email: RECIPIENT.email }))
    expect(await readFile(join(b.project, 'PROJECT-BRIEF.md'), 'utf8')).toBe('# Plan\n\nA bakery site.\n')
    expect((await readdir(b.project)).filter(name => name.includes('PROJECT-BRIEF'))).toEqual(['PROJECT-BRIEF.md'])
    const [options] = llm.stream.mock.calls[0]!
    expect(options).toMatchObject({ provider: 'deepseek', model: 'deepseek-chat', purpose: 'project-brief', sessionId: 's-colours' })
    const asked = JSON.stringify(options['messages'])
    expect(asked).toContain('Make the hero blue')
    expect(asked).toContain('Try a red hero')
  })

  it('omits earlier history, removed messages and obsolete edits from transcripts and briefs', async () => {
    const { b, llm } = await withChats(answering('# Plan'))
    vi.spyOn(b.ctx.identityUsers, 'historyStart').mockReturnValue(2)
    const group = (seq: number, text: string) => ({ ...said(seq, text), type: 'group/message' })
    vi.spyOn(b.ctx.sessionPersistence, 'inspect').mockResolvedValue({
      meta: { ...header('s-colours'), project: 'shared' },
      events: [
        { type: 'group/history', seq: 0, time: 0, data: { shared: false } },
        group(1, 'hidden'), group(2, 'removed'), group(3, 'obsolete'),
        { type: 'group/delete', seq: 4, time: 4, data: { seq: 2 } },
        { type: 'group/edit', seq: 5, time: 5, data: { seq: 3, content: said(5, 'current').data.content } },
        { type: 'request/header', seq: 6, time: 6, data: { header: { config: { provider: 'deepseek', model: 'deepseek-chat' } } } },
      ],
    } as never)
    const sent = valueOf(await b.service.sendCopy({ workspaceId: 'ws-plan' as never, email: RECIPIENT.email, chats: ['s-colours' as never] }))
    b.as(RECIPIENT)
    valueOf(await b.service.accept(sent))
    const transcript = await readFile(join(b.created[0]!.path, 'Chats from Olivier', 'Chat', 'transcript.md'), 'utf8')
    for (const text of [transcript, JSON.stringify(llm.stream.mock.calls[0]![0]['messages'])]) {
      expect(text).toContain('current')
      expect(text).not.toMatch(/hidden|removed|obsolete/)
    }
  })

  it('sends a picked chat whose picture the store no longer holds, without the picture or a link to it', async () => {
    const { b } = await withChats(answering('# Plan'))
    const attachments = (b.ctx as unknown as { get: (name: string) => { readObject: () => Promise<Uint8Array> } }).get('attachments')
    vi.spyOn(attachments, 'readObject').mockRejectedValue(new Error('attachment gone'))
    const sent = valueOf(await b.service.sendCopy({ workspaceId: 'ws-plan' as never, email: RECIPIENT.email, chats: ['s-colours' as never] }))
    b.as(RECIPIENT)
    valueOf(await b.service.accept(sent))
    const chat = join(b.folders.get(RECIPIENT.userId)!, 'Projects', 'Plan', 'Chats from Olivier', 'Font colours')
    expect(await readdir(chat)).toEqual(['transcript.md'])
    expect(await readFile(join(chat, 'transcript.md'), 'utf8')).toBe(
      '# Font colours\n\n**Olivier:**\n\nMake the hero blue\n\n**Æven:**\n\nDone: the hero is blue.\n',
    )
  })

  it('carries the picked chats as transcripts with their pictures, and opens the copy on a chat where Æven introduces it', async () => {
    const { b, agent, renamed, creates } = await withChats(answering('# Plan'))
    const sent = valueOf(await b.service.sendCopy({ workspaceId: 'ws-plan' as never, email: RECIPIENT.email, chats: ['s-colours' as never] }))
    b.as(RECIPIENT)
    expect(valueOf(await b.service.accept({ offerId: sent.offerId }))).toEqual({ workspaceId: 'ws-new-1', sessionId: 's-first' })
    const target = join(b.folders.get(RECIPIENT.userId)!, 'Projects', 'Plan')
    const chats = join(target, 'Chats from Olivier')
    expect(await readdir(chats)).toEqual(['Font colours'])
    expect(await readFile(join(chats, 'Font colours', 'transcript.md'), 'utf8')).toBe(
      '# Font colours\n\n**Olivier:**\n\nMake the hero blue\n\n![](image-1.png)\n\n**Æven:**\n\nDone: the hero is blue.\n',
    )
    expect(await readFile(join(chats, 'Font colours', 'image-1.png'), 'utf8')).toBe('picture att-1')
    expect(await readFile(join(target, 'PROJECT-BRIEF.md'), 'utf8')).toBe('# Plan\n')
    expect(creates).toEqual(['ws-new-1'])
    expect(agent.session.append).toHaveBeenCalledWith('project-offer/received', { from: SENDER.email, title: 'Plan', files: ['docs/offer.pdf'] })
    expect(renamed).toEqual(['Plan'])
    const [message] = agent.followup.mock.calls[0]!
    expect(message.source).toMatchObject({ kind: 'plugin', plugin: 'project-offer', form: 'notice' })
    const text = message.content[0]?.text ?? ''
    expect(text).toContain('Read PROJECT-BRIEF.md first')
    expect(text).toContain('"Chats from Olivier"')
  })

  it('sends the copy without a new brief when the model call fails', async () => {
    const { b } = await withChats(() => { throw new Error('model down') })
    valueOf(await b.service.sendCopy({ workspaceId: 'ws-plan' as never, email: RECIPIENT.email, chats: ['s-colours' as never] }))
    await expect(stat(join(b.project, 'PROJECT-BRIEF.md'))).rejects.toThrow()
  })

  it('refuses a picked chat that is not one of the project\'s', async () => {
    const { b } = await withChats(answering('# Plan'))
    expect(codeOf(await b.service.sendCopy({ workspaceId: 'ws-plan' as never, email: RECIPIENT.email, chats: ['s-rain' as never] })))
      .toBe('session-not-found')
  })
})
