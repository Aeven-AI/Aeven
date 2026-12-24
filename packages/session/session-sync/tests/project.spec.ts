/**
 * A shared project's chats across its members' devices: one mirror per joined project scope serves the chats whose
 * header names the project and the account mirror never does; a member's input runs only where that member is signed in, and an always-on
 * device the member is signed in on takes the chat's turns; a
 * project chat waits for this device's linked workspace; deleting it for every member takes the owner or an admin.
 */
import { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SessionHeader, SessionId } from '@aeven/session'
import { MemorySyncNetwork, type MemorySyncDevice } from '../../../sync/sync/tests/memory.ts'
import SessionSync, { type Config } from '../src/index.ts'
import { SessionMirror, type DeviceEntry, type SessionFiling, type SessionInputDelivery, type SessionSyncTuning } from '../src/mirror.ts'
import { MemoryAttachments } from './attachments.ts'
import { MemoryPersistence } from './persistence.ts'

const OWNER = 'owner-1'
const PROJECT = 'a'.repeat(32)
const SCOPE = `project-${PROJECT}`

const tuning: SessionSyncTuning = {
  publishConcurrency: 4, compressionQuality: 4,
  publishMs: 20, scanMs: 20, batchBytes: 2_000, backfillDays: 30, liveMs: 5, tailEvents: 2_000, pauseMs: 0, outboxLimit: 1000,
  publishTimeoutMs: 120_000,
  runnerLease: { ttlMs: 30_000, renewMs: 10_000 },
  inputGraceMs: 100, remoteFallbackMs: 300, presenceWindowMs: 150_000, inputExpiryMs: 1_000,
  attachmentWaitMs: 1_000, attachmentRetryMs: 10, attachmentRequestTtlMs: 60_000,
  importConcurrency: 4,
  withdrawErasures: [],
}
const mirrors: SessionMirror[] = []
const contexts: Context[] = []
afterEach(async () => {
  await Promise.all(mirrors.splice(0).map(mirror => mirror.dispose()))
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
})

/** What one device's project mirror reads from its Host. */
interface ProjectOptions {
  readonly filing?: SessionFiling
  readonly workspace?: (owner?: string) => string | undefined
  readonly device?: () => DeviceEntry | undefined
  readonly deliver?: SessionInputDelivery
  readonly eraseStored?: (sessionId: SessionId) => Promise<void>
  readonly attachments?: MemoryAttachments
}

/**
 * Join the project on a device for some members, and start its mirror there.
 * @param device - the device.
 * @param home - its stored sessions.
 * @param members - the members signed in there.
 * @param options - what the mirror reads from its Host.
 * @returns the started mirror.
 */
async function projectMirror(
  device: MemorySyncDevice, home: MemoryPersistence, members: readonly string[], options: ProjectOptions = {},
): Promise<SessionMirror> {
  for (const member of members) device.asSync().joinProject(PROJECT, member, new Uint8Array(32))
  const joined = (): ReadonlySet<string> => device.projects.get(PROJECT) ?? new Set()
  const mirror = new SessionMirror(
    SCOPE, device.asSync(), home as never, tuning, vi.fn(), options.attachments as never, options.filing, options.deliver,
    undefined, undefined, undefined, undefined, undefined, undefined, options.eraseStored,
    {
      belongs: header => header.project === PROJECT,
      project: {
        id: PROJECT,
        signedIn: member => joined().has(member),
        workspace: options.workspace ?? (() => undefined),
        device: options.device ?? (() => undefined),
        credentials: { keep: () => false, read: () => undefined, prune: () => {} },
      },
    },
  )
  mirrors.push(mirror)
  await mirror.start()
  return mirror
}

/** The project's index entry of a chat, as a device holding the project's documents reads it. */
async function projectEntry(device: MemorySyncDevice, id: string): Promise<{ header: SessionHeader; workspace?: string } | undefined> {
  const index = await device.asSync().openDocument(SCOPE, 'sessions/index')
  return index.doc.getMap<{ header: SessionHeader; workspace?: string }>('sessions').get(id)
}

/** A workspace registry that files every session into whichever workspace it is asked to. */
function filingStub(): SessionFiling & { readonly homes: Map<SessionId, string> } {
  const homes = new Map<SessionId, string>()
  return {
    homes,
    sessionHome: id => homes.get(id),
    sessionHomes: () => homes,
    fileSessions: (requests) => {
      for (const { sessionId, home } of requests) homes.set(sessionId, home)
      return Promise.resolve(new Set(requests.map(({ sessionId }) => sessionId)))
    },
    onLateFiling: () => () => {},
  }
}

describe('a shared project mirror', () => {
  it('takes project chats out of the account mirror and publishes them, without a workspace, in the project scope', async () => {
    const network = new MemorySyncNetwork()
    const deviceA = network.device()
    const homeA = new MemoryPersistence()
    homeA.start('own', Date.now(), 2)
    homeA.start('shared', Date.now(), 2, { project: PROJECT })
    // A build that mirrored project chats by owner listed this one in the account's index.
    const stale = await deviceA.asSync().openDocument(OWNER, 'sessions/index')
    stale.doc.getMap('sessions').set('shared', { header: homeA.logs.get('shared')!.header, inherited: 0, next: 2 })

    const account = new SessionMirror(OWNER, deviceA.asSync(), homeA as never, tuning, vi.fn())
    mirrors.push(account)
    await account.start()
    await account.publish()
    expect(network.streams.has('sessions/own')).toBe(true)
    expect(network.streams.has('sessions/shared')).toBe(false)
    expect(account.catalog().map(entry => entry.header.id)).toEqual(['own'])
    await expect(account.claim('shared' as SessionId)).rejects.toThrow('session does not belong to this account')

    const filing = filingStub()
    filing.homes.set('shared' as SessionId, 'ws-a')
    const project = await projectMirror(deviceA, homeA, [OWNER], { filing, workspace: () => 'ws-a' })
    await project.publish()
    expect(network.streams.has(`${SCOPE}/sessions/shared`)).toBe(true)
    expect(network.streams.has(`${SCOPE}/sessions/own`)).toBe(false)
    expect(await projectEntry(deviceA, 'shared')).toMatchObject({ header: { project: PROJECT, owner: OWNER } })
    expect(await projectEntry(deviceA, 'shared')).not.toHaveProperty('workspace')
    expect(project.catalog().map(entry => entry.header.id)).toEqual(['shared'])
    await expect(project.claim('own' as SessionId)).rejects.toThrow('session does not belong to this project')

    // Another member's device imports the chat from the project scope with the header naming the creator.
    const homeB = new MemoryPersistence()
    await projectMirror(network.device(), homeB, ['member-b'])
    await vi.waitFor(() => { expect(homeB.logs.get('shared')?.events).toHaveLength(2) })
    expect(homeB.logs.get('shared')!.header).toMatchObject({ owner: OWNER, project: PROJECT, replica: true })
    expect(homeB.logs.has('own')).toBe(false)
  })

  it('erases every member device\'s copy of a chat the project index records as erased', async () => {
    const network = new MemorySyncNetwork()
    const homeA = new MemoryPersistence()
    homeA.start('shared', Date.now(), 2, { project: PROJECT })
    const a = await projectMirror(network.device(), homeA, [OWNER])
    await a.publish()
    const homeB = new MemoryPersistence()
    const erase = vi.fn(async () => {})
    await projectMirror(network.device(), homeB, ['member-b'], { eraseStored: erase })
    await vi.waitFor(() => { expect(homeB.logs.get('shared')?.events).toHaveLength(2) })
    a.erased('shared' as SessionId, 'local')
    await vi.waitFor(() => { expect(erase).toHaveBeenCalledWith('shared', undefined) })
  })

  it('applies a member\'s input only on a device that member is signed in on, as that member', async () => {
    const network = new MemorySyncNetwork()
    const homeA = new MemoryPersistence()
    homeA.start('shared', Date.now(), 2, { project: PROJECT })
    const deliverA = vi.fn<SessionInputDelivery>(async () => {})
    const a = await projectMirror(network.device(), homeA, [OWNER], { deliver: deliverA })
    await a.publish()
    const homeB = new MemoryPersistence()
    const deliverB = vi.fn<SessionInputDelivery>(async () => {})
    await projectMirror(network.device(), homeB, ['member-b'], { deliver: deliverB })
    await vi.waitFor(() => { expect(homeB.logs.get('shared')?.events).toHaveLength(2) })

    // An input from member B waits for a device B is signed in on, even where it was queued.
    await a.forward('shared' as SessionId, { operation: 'prompt', request: { requestId: 'r1', content: [] } }, 'member-b')
    await vi.waitFor(() => {
      expect(deliverB).toHaveBeenCalledWith('shared', expect.objectContaining({ operation: 'prompt' }), 'member-b')
    })
    expect(deliverA).not.toHaveBeenCalled()
  })

  it('sends a member\'s turn to an always-on device that member is signed in on', async () => {
    const network = new MemorySyncNetwork()
    const homeA = new MemoryPersistence()
    homeA.start('shared', Date.now(), 2, { project: PROJECT })
    const deviceA = network.device()
    const desk = await projectMirror(deviceA, homeA, [OWNER], {
      device: () => ({ name: 'Desk', seenAt: Date.now(), accounts: { [OWNER]: 'account-device-a' } }),
    })
    await desk.publish()
    const cloudDevice = network.device()
    const cloud = await projectMirror(cloudDevice, new MemoryPersistence(), [OWNER, 'member-b'], {
      device: () => ({ name: 'Cloud', alwaysOn: true, accounts: { [OWNER]: 'account-cloud-1', 'member-b': 'account-cloud-2' } }),
    })
    const cloudId = cloudDevice.deviceIn(SCOPE)
    await vi.waitFor(() => { expect(desk.homeOf('shared' as SessionId, OWNER)).toEqual({ device: cloudId, name: 'Cloud' }) })
    // A member who is not signed in there has no always-on device for the chat; the always-on device runs it itself.
    expect(desk.homeOf('shared' as SessionId, 'member-c')).toBeUndefined()
    expect(cloud.homeOf('shared' as SessionId, OWNER)).toBeUndefined()
    // The project's devices document lists both devices by their project device ids, with their members.
    expect(cloud.placementOf('shared' as SessionId)?.desktops).toEqual([
      expect.objectContaining({ device: deviceA.deviceIn(SCOPE), name: 'Desk', present: true }),
    ])
  })

  it('runs a member\'s desktop turn on that desktop, then hands the chat back to the always-on device', async () => {
    const network = new MemorySyncNetwork()
    const homeA = new MemoryPersistence()
    homeA.start('shared', Date.now(), 2, { project: PROJECT })
    const deviceA = network.device()
    const deliverDesk = vi.fn<SessionInputDelivery>(async () => {})
    const desk = await projectMirror(deviceA, homeA, [OWNER], {
      deliver: deliverDesk,
      device: () => ({ name: 'Desk', seenAt: Date.now(), accounts: { [OWNER]: 'account-device-a' } }),
    })
    await desk.publish()
    const cloudDevice = network.device()
    const cloudHome = new MemoryPersistence()
    const deliverCloud = vi.fn<SessionInputDelivery>(async () => {})
    const filing = filingStub()
    const cloud = await projectMirror(cloudDevice, cloudHome, [OWNER, 'member-b'], {
      filing, workspace: () => 'ws-cloud', deliver: deliverCloud,
      device: () => ({ name: 'Cloud', alwaysOn: true, accounts: { [OWNER]: 'account-cloud-1', 'member-b': 'account-cloud-2' } }),
    })
    const deskId = deviceA.deviceIn(SCOPE)
    const cloudId = cloudDevice.deviceIn(SCOPE)
    const shared = 'shared' as SessionId
    await vi.waitFor(() => { expect(cloudHome.logs.get('shared')?.events).toHaveLength(2) })
    await vi.waitFor(() => { expect(cloud.scopedDevice('account-device-a', OWNER)).toBe(deskId) })

    // The always-on device moves the chat to the member's desktop by the desktop's account id, and then sends that
    // member's turn there while it keeps every other member's turn.
    await cloud.moveTo(shared, cloud.scopedDevice('account-device-a', OWNER))
    expect(cloud.homeOf(shared, OWNER)).toEqual({ device: deskId, name: 'Desk' })
    expect(cloud.homeOf(shared, 'member-b')).toBeUndefined()

    // The desktop's turn ends: the chat's writer is the always-on device again, unpinned.
    await vi.waitFor(async () => { expect(await desk.claim(shared)).toEqual({ claimed: true }) })
    await desk.holdRunner(shared, true)
    await desk.holdRunner(shared, false)
    await vi.waitFor(async () => {
      const entry = await projectEntry(deviceA, 'shared') as { writer?: string; pinned?: true } | undefined
      expect(entry?.writer).toBe(cloudId)
      expect(entry?.pinned).toBeUndefined()
    })
    expect(desk.homeOf(shared, OWNER)).toEqual({ device: cloudId, name: 'Cloud' })
    expect(cloud.homeOf(shared, OWNER)).toBeUndefined()

    // While the always-on device runs another member's turn, a desktop-only call waits on its own desktop: the
    // always-on device never takes it, and the desktop runs it once that turn ends.
    await vi.waitFor(async () => { expect(await cloud.claim(shared)).toEqual({ claimed: true }) })
    await cloud.holdRunner(shared, true)
    const call = { operation: 'prompt', request: { requestId: 'desk-call', content: [] }, here: true } as const
    await desk.forward(shared, call, OWNER)
    await new Promise(resolve => setTimeout(resolve, tuning.remoteFallbackMs + 100))
    expect(deliverCloud).not.toHaveBeenCalled()
    expect(deliverDesk).not.toHaveBeenCalled()
    await cloud.holdRunner(shared, false)
    await vi.waitFor(() => {
      expect(deliverDesk).toHaveBeenCalledWith('shared', expect.objectContaining({ operation: 'prompt', here: true }), OWNER)
    })
    expect(deliverCloud).not.toHaveBeenCalled()
  })

  it('runs another member\'s input on the always-on device without waiting for a desktop that member is not on', async () => {
    const network = new MemorySyncNetwork()
    const homeA = new MemoryPersistence()
    homeA.start('shared', Date.now(), 2, { project: PROJECT })
    const deviceA = network.device()
    const desk = await projectMirror(deviceA, homeA, [OWNER], {
      device: () => ({ name: 'Desk', seenAt: Date.now(), accounts: { [OWNER]: 'account-device-a' } }),
    })
    await desk.publish()
    const cloudDevice = network.device()
    const cloudHome = new MemoryPersistence()
    const deliverCloud = vi.fn<SessionInputDelivery>(async () => {})
    const cloud = await projectMirror(cloudDevice, cloudHome, ['member-b'], {
      filing: filingStub(), workspace: () => 'ws-cloud', deliver: deliverCloud,
      device: () => ({ name: 'Cloud', alwaysOn: true, accounts: { 'member-b': 'account-cloud-2' } }),
    })
    await vi.waitFor(() => { expect(cloudHome.logs.get('shared')?.events).toHaveLength(2) })

    // The desktop wrote the chat last, but member B is not signed in there: the always-on device takes B's input
    // well inside the fallback it gives a desktop that may take an input.
    const sent = Date.now()
    await cloud.forward('shared' as SessionId, { operation: 'prompt', request: { requestId: 'b1', content: [] } }, 'member-b')
    await vi.waitFor(() => { expect(deliverCloud).toHaveBeenCalledWith('shared', expect.objectContaining({ operation: 'prompt' }), 'member-b') })
    expect(Date.now() - sent).toBeLessThan(tuning.remoteFallbackMs)
  })

  it('holds a project chat back until this device has a workspace linked to the project, then files it there', async () => {
    const network = new MemorySyncNetwork()
    const homeA = new MemoryPersistence()
    homeA.start('shared', Date.now(), 2, { project: PROJECT })
    const a = await projectMirror(network.device(), homeA, [OWNER])
    await a.publish()
    const homeB = new MemoryPersistence()
    const filing = filingStub()
    const link: { id?: string } = {}
    const b = await projectMirror(network.device(), homeB, ['member-b'], { filing, workspace: () => link.id })
    await new Promise((resolve) => { setTimeout(resolve, 100) })
    expect(homeB.logs.has('shared')).toBe(false)
    expect(b.catalog()).toEqual([])
    expect(b.progress()).toEqual({ sessionsPending: 0, sessionsTotal: 0 })

    link.id = 'ws-b'
    b.workspacesChanged()
    await vi.waitFor(() => { expect(homeB.logs.get('shared')?.events).toHaveLength(2) })
    expect(filing.homes.get('shared' as SessionId)).toBe('ws-b')
    expect(b.catalog().map(entry => entry.header.id)).toEqual(['shared'])
  })

  it('files each project chat in its creator\'s linked workspace on a device where several members linked one', async () => {
    const network = new MemorySyncNetwork()
    const homeA = new MemoryPersistence()
    homeA.start('by-owner', Date.now(), 2, { project: PROJECT })
    homeA.start('by-member', Date.now(), 2, { project: PROJECT, owner: 'member-b' })
    const a = await projectMirror(network.device(), homeA, [OWNER, 'member-b'])
    await a.publish()
    // One Host serving both members links a workspace of each to the project.
    const filing = filingStub()
    const linked = new Map([[OWNER, 'ws-owner'], ['member-b', 'ws-member']])
    await projectMirror(network.device(), new MemoryPersistence(), [OWNER, 'member-b'], {
      filing, workspace: owner => linked.get(owner ?? '') ?? 'ws-owner',
    })
    await vi.waitFor(() => { expect(filing.homes.size).toBe(2) })
    expect(Object.fromEntries(filing.homes)).toEqual({ 'by-owner': 'ws-owner', 'by-member': 'ws-member' })
  })
})

const config: Config = { ...tuning, publishMs: 250, scanMs: 250, publishedRoutes: [] }

/**
 * A Host whose session sync serves accounts and the project on one device.
 * @param device - the device.
 * @param home - its stored sessions.
 * @param roles - each project member's role, as the identity service answers it.
 * @param acting - the account acting outside a turn.
 * @returns the Host.
 */
async function hostOf(
  device: MemorySyncDevice, home: MemoryPersistence, roles: Record<string, string> = {}, acting: { user?: string } = {},
  host: { attachments?: MemoryAttachments; config?: Partial<Config> } = {},
): Promise<Context> {
  const ctx = new Context()
  contexts.push(ctx)
  ctx.provide('sync', device.asSync())
  if (host.attachments !== undefined) ctx.provide('attachments', host.attachments as never)
  ctx.provide('sessionPersistence', home as never)
  ctx.provide('identityUsers', {
    actingUser: () => acting.user === undefined ? undefined : { id: acting.user },
    mayReach: (state: { project?: string }, caller: { id: string } | undefined) =>
      state.project === undefined || roles[caller?.id ?? ''] !== undefined,
    mayManage: (state: { project?: string }, caller: { id: string } | undefined) =>
      state.project === undefined || ['owner', 'admin'].includes(roles[caller?.id ?? ''] ?? ''),
  } as never)
  await ctx.plugin(SessionSync, { ...config, ...host.config })
  return ctx
}

describe('session sync for shared projects', () => {
  it('routes a project chat to the project mirror for every member signed in here, and reports to each of them', async () => {
    const network = new MemorySyncNetwork()
    const homeA = new MemoryPersistence()
    homeA.start('shared', Date.now(), 2, { project: PROJECT })
    const writer = await projectMirror(network.device(), homeA, [OWNER])
    await writer.publish()

    const device = network.device()
    const home = new MemoryPersistence()
    home.start('own', Date.now(), 1, { owner: 'member-b' })
    const ctx = await hostOf(device, home)
    const catalogs: string[] = []
    ctx.on('session-handoff/catalog', (owner) => { catalogs.push(owner) })
    const imported: string[] = []
    ctx.on('session-handoff/imported', (owner, sessionId) => { imported.push(`${owner}:${sessionId}`) })
    ctx.emit('sync/status', 'member-b')
    const scope = device.asSync().joinProject(PROJECT, 'member-b', new Uint8Array(32))
    device.asSync().joinProject(PROJECT, 'member-c', new Uint8Array(32))
    ctx.emit('sync/project-status', scope)
    await vi.waitFor(() => { expect(home.logs.get('shared')?.events).toHaveLength(2) })
    await vi.waitFor(() => { expect(imported).toEqual(expect.arrayContaining(['member-b:shared', 'member-c:shared'])) })
    expect(catalogs).toEqual(expect.arrayContaining(['member-b', 'member-c']))
    expect(ctx.sessionHandoff.catalog('member-b').map(entry => entry.header.id).sort()).toEqual(['own', 'shared'])
    expect(ctx.sessionHandoff.catalog('member-c').map(entry => entry.header.id)).toEqual(['shared'])
    expect(ctx.sessionHandoff.catalog('stranger')).toEqual([])
    expect(ctx.sessionHandoff.shared(OWNER, 'shared' as SessionId)).toBe(true)
    // An input a member forwards runs as that member wherever it is applied.
    const inputs: string[] = []
    ctx.on('session-handoff/input', (owner, sessionId, input) => {
      inputs.push(`${owner}:${sessionId}:${input.operation}`)
      return Promise.resolve()
    })
    await ctx.sessionHandoff.forward('member-c', 'shared' as SessionId, { operation: 'prompt', request: { requestId: 'r', content: [] } })
    await vi.waitFor(() => { expect(inputs).toEqual(['member-c:shared:prompt']) })
    // A turn another device runs in the project's chat counts for every member asking which chats run elsewhere.
    writer.publishLive('shared' as SessionId, { running: true })
    await vi.waitFor(() => { expect([...ctx.sessionHandoff.runElsewhere('member-b')]).toEqual(['shared']) })
    expect([...ctx.sessionHandoff.runElsewhere('member-c')]).toEqual(['shared'])
  })

  it('fetches an attachment the project scope holds without waiting out the account scope that never names it', async () => {
    const network = new MemorySyncNetwork()
    const storeA = new MemoryAttachments()
    const id = storeA.hold(new Uint8Array([5, 6, 7, 8]))
    const homeA = new MemoryPersistence()
    homeA.start('shared', Date.now(), 2, { project: PROJECT })
    homeA.logs.get('shared')!.events[0]!.data = { attachment: { attachmentId: id } } as never
    const writer = await projectMirror(network.device(), homeA, [OWNER], { attachments: storeA })
    await writer.publish()

    const device = network.device()
    const home = new MemoryPersistence()
    const storeB = new MemoryAttachments()
    // The download during import fails, so the attachment is still missing when a reader asks for it.
    let failing = true
    const importObjectStream = storeB.importObjectStream.bind(storeB)
    storeB.importObjectStream = (object, chunks) => failing ? Promise.reject(new Error('disk full')) : importObjectStream(object, chunks)
    const ctx = await hostOf(device, home, {}, {}, { attachments: storeB, config: { attachmentWaitMs: 60_000 } })
    ctx.emit('sync/status', OWNER)
    ctx.emit('sync/project-status', device.asSync().joinProject(PROJECT, OWNER, new Uint8Array(32)))
    await vi.waitFor(() => { expect(home.logs.get('shared')?.events).toHaveLength(2) })
    failing = false
    await expect(ctx.sessionHandoff.fetchAttachment(id, OWNER)).resolves.toBe(true)
    expect(storeB.objects.get(id)).toEqual(storeA.objects.get(id))
  })

  it('stops waiting for an attachment no scope names once the reader cancels', async () => {
    const network = new MemorySyncNetwork()
    const device = network.device()
    const ctx = await hostOf(device, new MemoryPersistence(), {}, {}, {
      attachments: new MemoryAttachments(), config: { attachmentWaitMs: 60_000 },
    })
    ctx.emit('sync/status', OWNER)
    ctx.emit('sync/project-status', device.asSync().joinProject(PROJECT, OWNER, new Uint8Array(32)))
    const missing = `sha256:${'0'.repeat(64)}`
    await expect(ctx.sessionHandoff.fetchAttachment(missing, OWNER, AbortSignal.timeout(50))).resolves.toBe(false)
  })

  it('records a local erasure of a project chat for every member only when the caller manages the project', async () => {
    const network = new MemorySyncNetwork()
    const home = new MemoryPersistence()
    home.start('first', Date.now(), 2, { project: PROJECT })
    home.start('second', Date.now(), 2, { project: PROJECT })
    const acting: { user?: string } = {}
    const ctx = await hostOf(network.device(), home, { [OWNER]: 'member', 'admin-1': 'admin' }, acting)
    const scope = network.devices[0]!.asSync().joinProject(PROJECT, OWNER, new Uint8Array(32))
    ctx.emit('sync/project-status', scope)
    const reader = new MemoryPersistence()
    const other = await projectMirror(network.device(), reader, ['member-b'])
    await vi.waitFor(() => { expect(other.catalog().map(entry => entry.header.id).sort()).toEqual(['first', 'second']) })
    const warn = vi.spyOn(ctx.logger, 'warn')

    acting.user = OWNER
    ctx.emit('session-persistence/erased', home.logs.get('first')!.header, [], 'local', undefined)
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('erased on this device only'))
    acting.user = 'admin-1'
    ctx.emit('session-persistence/erased', home.logs.get('second')!.header, [], 'local', undefined)
    await vi.waitFor(() => { expect(other.isErased('second')).toBe(true) })
    expect(other.isErased('first')).toBe(false)
  })

  it('stops the project mirror and erases this device\'s copies of its chats once the last member here left', async () => {
    const network = new MemorySyncNetwork()
    const device = network.device()
    const home = new MemoryPersistence()
    home.start('shared', Date.now(), 2, { project: PROJECT })
    home.start('own', Date.now(), 2)
    const ctx = await hostOf(device, home)
    const scope = device.asSync().joinProject(PROJECT, OWNER, new Uint8Array(32))
    ctx.emit('sync/project-status', scope)
    await vi.waitFor(() => { expect(network.streams.has(`${SCOPE}/sessions/shared`)).toBe(true) })
    await device.asSync().leaveProject(PROJECT, OWNER)
    await ctx.parallel('sync/project-left', scope)
    expect([...home.logs.keys()]).toEqual(['own'])
    expect(ctx.sessionHandoff.catalog(OWNER).map(entry => entry.header.id)).not.toContain('shared')
    expect(ctx.sessionHandoff.shared(OWNER, 'shared' as SessionId)).toBe(false)
  })
})
