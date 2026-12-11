/**
 * Sending a copy end to end, against an in-memory Aeven API: the copy is encrypted on the sender's device, its
 * content key reaches the recipient only sealed to the recipient's public key, at once or once the recipient has
 * one, and accepting lands the files in a new workspace of the recipient's Aeven folder. Working together shares a
 * workspace as a project whose key reaches each member only sealed to that member, and each member's device joins
 * the project's sync scope with it. Every refusal the Remote names is reached here.
 */
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { ProfileSource, ProjectRoleSource } from '@aeven/identity-user'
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
  /** The Aeven folder of each account. */
  readonly folders: Map<string, string>
  readonly created: { path: string; title: string; owner: string }[]
  /** The workspaces moved to the Trash, in order. */
  readonly trashed: string[]
  /** Each account's synced documents' maps, by `owner/document/map`. */
  readonly documents: Map<string, Map<string, unknown>>
  /** The project key each member joined each project's sync scope with, by `projectId/member`, until it left. */
  readonly joined: Map<string, string>
  /** What each joined member may do, by `projectId/member`. */
  readonly accesses: Map<string, string>
  /** The role the registered project role sources give an account in a project. */
  role(projectId: string, userId: string): string | undefined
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
  const created: Bench['created'] = []
  const trashed: string[] = []
  const documents = new Map<string, Map<string, unknown>>()
  const joined = new Map<string, string>()
  const accesses = new Map<string, string>()
  let acting: { userId: string } | undefined = SENDER

  const ctx = new Context()
  ctx.provide('credentials', {
    resolve: async (_ref: unknown, owner: string) => ({ value: owner === SENDER.userId ? 'token-a' : owner === RECIPIENT.userId ? 'token-b' : '' }),
  } as never)
  const roleSources = new Set<ProjectRoleSource>()
  const profileSources = new Set<ProfileSource>()
  ctx.provide('identityUsers', {
    actingUser: () => (acting === undefined ? undefined : { id: acting.userId }),
    registerProjectRoles: (source: ProjectRoleSource) => {
      roleSources.add(source)
      return () => { roleSources.delete(source) }
    },
    registerProfiles: (source: ProfileSource) => {
      profileSources.add(source)
      return () => { profileSources.delete(source) }
    },
  } as never)
  const workspaces = [
    { id: 'ws-plan', kind: 'folder', path: project, owner: SENDER.userId, title: 'Plan' },
    { id: 'ws-chats', kind: 'virtual', owner: SENDER.userId, title: 'Chats' },
    { id: 'ws-other', kind: 'folder', path: project, owner: RECIPIENT.userId, title: 'Theirs' },
  ]
  ctx.provide('workspaceRegistry', {
    get: (id: string) => workspaces.find(workspace => workspace.id === id),
    create: async (path: string, title: string, owner: string) => {
      created.push({ path, title, owner })
      return { id: `ws-new-${created.length}` }
    },
    trashWorkspace: async (id: string) => { trashed.push(id) },
  } as never)
  ctx.provide('sync', {
    secret: (owner: string, label: string) => {
      if (locked.has(owner)) throw new Error('no account key on this device')
      return `account-key-of-${owner}/${label}`
    },
    openDocument: async (owner: string, name: string) => {
      const getMap = (map: string) => {
        const key = `${owner}/${name}/${map}`
        if (!documents.has(key)) documents.set(key, new Map())
        return documents.get(key)
      }
      return { doc: { getMap, transact: (change: () => void) => { change() } }, close: () => {} }
    },
    // A project scope holds its key once joined; the accounts' own scopes are ready throughout.
    status: () => ({ state: 'online', device: 'device-1' }),
    joinProject: (projectId: string, member: string, key: Uint8Array, access: string) => {
      joined.set(`${projectId}/${member}`, Buffer.from(key).toString('base64url'))
      accesses.set(`${projectId}/${member}`, access)
      return `project-${projectId}`
    },
    leaveProject: async (projectId: string, member: string) => { joined.delete(`${projectId}/${member}`) },
  } as never)
  // Each account acts from its own device, with its own file-sync peer id.
  ctx.provide('fileSync', { peerId: async () => (acting === RECIPIENT ? 'PEER-B' : 'PEER-A') } as never)
  if (options.aevenFolder !== false) ctx.provide('aevenFolder', { folderOf: async (owner: string) => folders.get(owner) } as never)
  await ctx.plugin(ProjectOfferService, ProjectOfferService.Config({
    apiUrl: api.url,
    appUrl: 'https://chat.aeven.io',
    scratchPath: join(await folder(), 'scratch'),
    ...config,
  } as Config))
  const service = ctx.get('projectOffer') as ProjectOfferService
  cleanups.push(async () => { ctx.registry.delete(ProjectOfferService) })
  return {
    ctx, service, api, project, locked, folders, created, trashed, documents, joined, accesses,
    as: (account) => { acting = account },
    role: (projectId, userId) => [...roleSources].map(source => source.role(projectId, userId)).find(role => role !== undefined),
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
    valueOf(await b.service.accept({ offerId: first.offerId }))
    valueOf(await b.service.accept({ offerId: second.offerId }))
    expect(b.created.map(entry => entry.path)).toEqual([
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
    await writeFile(join(b.project, 'bakery', '.env'), env)
    await writeFile(join(b.project, 'bakery', '.aeven', 'functions', 'pay.mjs'), 'export default () => new Response("ok")')
    // An app on a database of another account: its lines go, and it gets no copy files.
    await mkdir(join(b.project, 'borrowed'))
    await writeFile(join(b.project, 'borrowed', '.env.local'), 'VITE_AEVEN_DB_KEY=zzzzzzzzzz012345\n')
    b.api.appCopies.set('abcdefghij012345', {
      userId: SENDER.userId, sql: 'CREATE TABLE public.orders (id bigint);\n', functions: ['pay'], secrets: ['STRIPE_SECRET_KEY'],
    })
    b.api.appCopies.set('zzzzzzzzzz012345', { userId: RECIPIENT.userId, sql: 'secret', functions: [], secrets: [] })
    b.as(RECIPIENT)
    await b.service.notifications()

    b.as(SENDER)
    const sent = valueOf(await b.service.sendCopy({ workspaceId: 'ws-plan' as never, email: RECIPIENT.email }))
    for (const body of b.api.offers.get(sent.offerId)!.bodies.values()) expect(body.includes(Buffer.from('CREATE TABLE'))).toBe(false)
    expect(b.api.requests).toContain('GET /app-databases/copies/abcdefghij012345')
    // The sender's own folder is untouched.
    expect(await readFile(join(b.project, 'bakery', '.env'), 'utf8')).toBe(env)

    b.as(RECIPIENT)
    valueOf(await b.service.accept({ offerId: sent.offerId }))
    const target = join(b.folders.get(RECIPIENT.userId)!, 'Projects', 'Plan')
    expect(await readFile(join(target, 'bakery', '.env'), 'utf8')).toBe('VITE_TITLE=Bakery\n')
    expect(await readFile(join(target, 'bakery', '.aeven', 'copy', 'structure.sql'), 'utf8')).toBe('CREATE TABLE public.orders (id bigint);\n')
    expect(JSON.parse(await readFile(join(target, 'bakery', '.aeven', 'copy', 'app.json'), 'utf8')))
      .toEqual({ functions: ['pay'], secrets: ['STRIPE_SECRET_KEY'] })
    expect(await readFile(join(target, 'bakery', '.aeven', 'functions', 'pay.mjs'), 'utf8')).toBe('export default () => new Response("ok")')
    expect(await readFile(join(target, 'borrowed', '.env.local'), 'utf8')).toBe('')
    expect((await readdir(join(target, 'borrowed'))).sort()).toEqual(['.env.local'])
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
    await mkdir(join(b.project, 'bakery'))
    await writeFile(join(b.project, 'bakery', '.env'), env)
    await mkdir(join(b.project, 'borrowed'))
    await writeFile(join(b.project, 'borrowed', '.env'), 'VITE_AEVEN_DB_KEY=zzzzzzzzzz012345\nVITE_TITLE=Borrowed\n')
    b.api.appSites.set('abcdefghij012345', { userId: SENDER.userId, siteId: 'site-bakery', name: 'bakery', secrets: ['STRIPE_SECRET_KEY'] })
    b.api.appSites.set('zzzzzzzzzz012345', { userId: RECIPIENT.userId, siteId: 'site-theirs', name: 'theirs', secrets: [] })
    b.as(RECIPIENT)
    await b.service.notifications()
    b.as(SENDER)
    return { b, env }
  }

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
    expect(b.created).toEqual([])
    expect(await readdir(join(b.folders.get(RECIPIENT.userId)!, 'Projects'))).toEqual([])
    expect(b.api.offers.get(sent.offerId)?.status).toBe('pending')
    expect(b.api.appSites.get('abcdefghij012345')?.userId).toBe(SENDER.userId)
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

  it('shares a workspace once, and an invited member joins with the key the owner\'s device seals to it', async () => {
    const b = await bench()
    const projectId = await shared(b)
    const ownerKey = b.joined.get(`${projectId}/${SENDER.userId}`)
    expect(ownerKey).toMatch(/^[\w-]{43}$/)
    expect(b.api.projects.get(projectId)).toMatchObject({ title: 'Plan', workspaceId: 'ws-plan' })
    // The server holds the key only sealed to the owner's public key.
    expect(b.api.projects.get(projectId)!.keys.get(SENDER.userId)!.sealed).not.toContain(ownerKey)
    expect(valueOf(await b.service.share({ workspaceId: 'ws-plan' as never })).projectId).toBe(projectId)

    const invited = valueOf(await b.service.invite({ projectId: projectId as never, email: ' Friend@Example.com ', role: 'edit' }))
    expect(invited.mailed).toBe(true)
    b.as(RECIPIENT)
    const notices = valueOf(await b.service.notifications())
    expect(notices.items).toEqual([expect.objectContaining({ kind: 'offer', offerKind: 'invite', title: 'Plan', offerId: invited.offerId })])
    expect(valueOf(await b.service.accept({ offerId: invited.offerId }))).toEqual({ projectId })
    // No member's device sealed the key to the new member yet, so the project does not sync on its devices.
    expect(valueOf(await b.service.projects()).projects).toEqual([expect.objectContaining({ projectId, role: 'edit', syncing: false })])
    expect(b.joined.has(`${projectId}/${RECIPIENT.userId}`)).toBe(false)

    b.as(SENDER)
    const [mine] = valueOf(await b.service.projects()).projects
    expect(mine!.members.map(member => [member.name, member.role])).toEqual([[SENDER.email, 'owner'], [RECIPIENT.email, 'edit']])
    b.as(RECIPIENT)
    expect(valueOf(await b.service.projects()).projects[0]!.syncing).toBe(true)
    expect(b.joined.get(`${projectId}/${RECIPIENT.userId}`)).toBe(ownerKey)
    // Accepting gave the member an empty folder workspace for the members' files to fill.
    expect(b.created).toEqual([{ path: join(b.folders.get(RECIPIENT.userId)!, 'Projects', 'Plan'), title: 'Plan', owner: RECIPIENT.userId }])
  })

  it('links each member\'s workspace to the project and keeps the project\'s members and devices in step', async () => {
    const b = await bench()
    const projectId = await shared(b)
    const scope = `project-${projectId}`
    const links = (owner: string) => Object.fromEntries(b.documents.get(`${owner}/workspace/shared-projects/workspaces`) ?? [])
    const members = () => Object.fromEntries(b.documents.get(`${scope}/project/members/members`) ?? [])
    const devices = () => b.documents.get(`${scope}/file-sync/peers/peers`) ?? new Map()
    expect(links(SENDER.userId)).toEqual({ 'ws-plan': { projectId, scope } })

    const invited = valueOf(await b.service.invite({ projectId: projectId as never, email: RECIPIENT.email, role: 'edit' }))
    b.as(RECIPIENT)
    valueOf(await b.service.accept({ offerId: invited.offerId }))
    // Linked before any of the member's devices holds the key, so its folder shares nothing yet.
    expect(links(RECIPIENT.userId)).toEqual({ 'ws-new-1': { projectId } })

    b.as(SENDER)
    valueOf(await b.service.projects())
    expect(b.api.projects.get(projectId)!.peers).toEqual([{ userId: SENDER.userId, peer: 'PEER-A' }])
    expect(members()).toEqual({ [SENDER.userId]: 'owner', [RECIPIENT.userId]: 'edit' })
    b.as(RECIPIENT)
    valueOf(await b.service.projects())
    expect(links(RECIPIENT.userId)).toEqual({ 'ws-new-1': { projectId, scope } })
    // Sessions created in either member's linked workspace are the project's, and its roles decide who reaches them.
    expect(['ws-plan', 'ws-new-1', 'ws-chats'].map(id => b.ctx.bail('workspace/shared-project', id as never)))
      .toEqual([projectId, projectId, undefined])
    expect([SENDER.userId, RECIPIENT.userId, 'stranger'].map(id => b.role(projectId, id))).toEqual(['owner', 'edit', undefined])
    // Each member's name and picture, as the Aeven API lists them, label the messages it sends in the project's chats.
    expect(b.profile(RECIPIENT.userId)).toEqual({ displayName: RECIPIENT.email, avatarUrl: `https://cdn.test/${RECIPIENT.userId}.png` })
    expect(b.profile('stranger')).toBeUndefined()
    expect(Object.fromEntries(devices())).toEqual({ 'PEER-A': { member: SENDER.userId }, 'PEER-B': { member: RECIPIENT.userId } })

    // A viewer's device lists itself on the Aeven API but writes nothing into the project's documents.
    b.as(SENDER)
    valueOf(await b.service.setRole({ projectId: projectId as never, userId: RECIPIENT.userId as never, role: 'view' }))
    devices().clear()
    b.as(RECIPIENT)
    valueOf(await b.service.projects())
    expect(devices().size).toBe(0)
    expect(b.accesses.get(`${projectId}/${RECIPIENT.userId}`)).toBe('read')
    expect(b.accesses.get(`${projectId}/${SENDER.userId}`)).toBe('write')
    b.as(SENDER)
    valueOf(await b.service.projects())
    expect(Object.fromEntries(devices())).toEqual({ 'PEER-A': { member: SENDER.userId }, 'PEER-B': { member: RECIPIENT.userId } })
    expect(members()[RECIPIENT.userId]).toBe('view')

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

  it('leaves an invitation unanswered on a Host without an Aeven folder', async () => {
    const b = await bench({}, { aevenFolder: false })
    const projectId = await shared(b)
    const invited = valueOf(await b.service.invite({ projectId: projectId as never, email: RECIPIENT.email, role: 'edit' }))
    b.as(RECIPIENT)
    expect(codeOf(await b.service.accept({ offerId: invited.offerId }))).toBe('unavailable')
    expect(b.api.offers.get(invited.offerId)!.status).toBe('pending')
    expect(b.created).toEqual([])
  })

  it('refuses what the caller\'s role does not allow, and stops syncing for a member who leaves', async () => {
    const b = await bench()
    const projectId = (await shared(b)) as never
    expect(codeOf(await b.service.invite({ projectId, email: 'friend', role: 'edit' }))).toBe('invalid-email')
    expect(codeOf(await b.service.invite({ projectId, email: RECIPIENT.email, role: 'owner' as never }))).toBe('not-allowed')
    const invited = valueOf(await b.service.invite({ projectId, email: RECIPIENT.email, role: 'edit' }))
    b.as(RECIPIENT)
    valueOf(await b.service.accept({ offerId: invited.offerId }))
    b.as(SENDER)
    expect(codeOf(await b.service.invite({ projectId, email: RECIPIENT.email, role: 'view' }))).toBe('already-member')
    valueOf(await b.service.projects())

    b.as(RECIPIENT)
    valueOf(await b.service.projects())
    expect(codeOf(await b.service.invite({ projectId, email: 'someone@example.com', role: 'view' }))).toBe('not-allowed')
    expect(codeOf(await b.service.removeMember({ projectId, userId: SENDER.userId as never }))).toBe('not-allowed')
    expect(codeOf(await b.service.setRole({ projectId, userId: SENDER.userId as never, role: 'view' }))).toBe('project-not-found')
    b.as(SENDER)
    const promoted = valueOf(await b.service.setRole({ projectId, userId: RECIPIENT.userId as never, role: 'admin' }))
    expect(promoted.projects[0]!.members[1]!.role).toBe('admin')
    // An admin invites people who edit or view.
    b.as(RECIPIENT)
    expect(valueOf(await b.service.invite({ projectId, email: 'someone@example.com', role: 'view' })).mailed).toBe(true)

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
