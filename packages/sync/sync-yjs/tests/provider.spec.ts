/**
 * The Yjs sync provider on Hosts with separate homes against an in-process relay: an account starts syncing when
 * one of its clients signs in, carries edits between Hosts, lists its devices, stops and resumes with the device
 * switch, coordinates leases, resumes after a restart, and handles a missing session token or relay. Shared projects
 * sync as their own scopes for the member accounts that joined them.
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context, type Fiber } from '@deepseek-ai/cordis'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { credentialRef } from '@aeven/credentials'
import { accountNow, stateServerTime, type Sync } from '@aeven/sync'
import { keyIdOf, type OpaqueId } from '@aeven/sync-vault'
import YjsSync from '../src/index.ts'
import { SyncOffload } from '../src/offload.ts'
import { SyncStore } from '../src/store.ts'
import { FakeRelay } from './fake-relay.ts'

let relay: FakeRelay
const cleanups: Array<() => Promise<void> | void> = []
let accounts = 0
beforeAll(async () => { relay = await FakeRelay.start() })
afterAll(async () => { await relay.stop() })
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
  vi.unstubAllEnvs()
})

interface Host {
  ctx: Context
  sync: Sync
  fiber: Fiber
  home: string
  documents: string[]
  signIn(owner: string): void
  /** Join a shared project from this Host's home, which the provider reads when the project's store opens. */
  join(projectId: string, member: string, key: Uint8Array): string
}

/** Owners whose token never resolves, as when no client of the account holds a session. */
const signedOut = new Set<string>()

async function host(options: {
  home?: string
  relayUrl?: string
  deviceName?: string
  presenceMs?: number
  reclaimDelayMs?: number
} = {}): Promise<Host> {
  const home = options.home ?? mkdtempSync(join(tmpdir(), 'sync-host-'))
  if (options.home === undefined) cleanups.push(() => { rmSync(home, { recursive: true, force: true }) })
  vi.stubEnv('AVN_HOME', home)
  const ctx = new Context()
  ctx.provide('credentials', {
    resolve: (_ref: unknown, owner: string) => Promise.resolve(signedOut.has(owner) ? undefined : { value: `ok-${owner}`, source: 'session' }),
  } as never)
  const documents: string[] = []
  ctx.on('sync/document', (_owner, id) => { documents.push(id) })
  const fiber = ctx.plugin(YjsSync, {
    relayUrl: options.relayUrl ?? relay.url, credentialRef: 'AEVEN_TOKEN', deviceName: options.deviceName ?? 'test-host',
    reconnectMs: 100, connectTimeoutMs: 2000, requestTimeoutMs: 2000, heartbeatMs: 0, clockToleranceMs: 5_000, silenceTimeoutMs: 1_000,
    trafficReportMs: 0, trafficReportBytes: 1,
    compactAfter: 50, openCompactAfter: 50, compactBytes: 8_388_608,
    snapshotAfter: 50, churnUpdates: 10_000, churnWindowMs: 3_600_000,
    reclaimFreeRatio: 0.5, reclaimDelayMs: options.reclaimDelayMs ?? 60_000, applyFrames: 200,
    applyPauseMs: 0, pageFrames: 500, statusMs: 0, publishFrames: 100, publishBytes: 2_097_152,
    lan: false, lanPort: 0, lanRetryMs: 100, lanMaxBytes: 65_536, keepConnected: false, presenceMs: options.presenceMs ?? 60_000,
    firstDocuments: [],
    leaveMs: 1_500, routeWindowMs: 150_000,
  })
  await fiber
  cleanups.push(() => fiber.dispose())
  const signIn = (owner: string): void => {
    // Each Host keeps its accounts under its own home, which the provider reads when an account starts.
    vi.stubEnv('AVN_HOME', home)
    ctx.emit('credentials/session-updated', credentialRef('AEVEN_TOKEN'), owner)
  }
  const joinProject = (projectId: string, member: string, key: Uint8Array): string => {
    vi.stubEnv('AVN_HOME', home)
    return ctx.sync.joinProject(projectId, member, key)
  }
  return { ctx, sync: ctx.sync, fiber, home, documents, signIn, join: joinProject }
}

const owner = (): string => `owner${String(++accounts)}`

async function online(target: Host, account: string): Promise<void> {
  await vi.waitFor(() => { expect(target.sync.status(account).state).toBe('online') })
}

describe('the Yjs sync provider', () => {
  it('takes the account\'s time from the relay when this computer\'s clock is off', async () => {
    cleanups.push(() => {
      relay.clock = undefined
      stateServerTime(Date.now(), 0)
    })
    relay.clock = () => Date.now() - 3_600_000
    const target = await host()
    const account = owner()
    target.signIn(account)
    await online(target, account)
    expect(Math.abs(Date.now() - 3_600_000 - accountNow())).toBeLessThan(3_000)
    // A relay that agrees with this computer, to the second it states, leaves the computer's clock alone.
    relay.clock = () => Date.now()
    const agreeing = owner()
    target.signIn(agreeing)
    await online(target, agreeing)
    expect(Math.abs(Date.now() - accountNow())).toBeLessThan(100)
  })

  it('reports that an account\'s shared projects changed when the relay says so', async () => {
    const first = await host()
    const account = owner()
    first.signIn(account)
    await online(first, account)
    const told: string[] = []
    first.ctx.on('sync/projects', (who) => { told.push(who) })
    relay.tellProjects(account)
    await vi.waitFor(() => { expect(told).toEqual([account]) })
  })

  it('reports an account it has never seen as starting and refuses document work for it', async () => {
    const { sync } = await host()
    expect(sync.status('nobody')).toEqual({ state: 'starting', pending: 0, queued: 0 })
    expect(() => sync.documentId('nobody', 'doc')).toThrow(/does not sync/)
    expect(() => sync.storedDocuments('nobody')).toThrow(/does not sync/)
    await expect(sync.openDocument('nobody', 'doc')).rejects.toThrow(/does not sync/)
    await expect(sync.devices('nobody')).rejects.toThrow(/does not sync/)
  })

  it('syncs an account once one of its clients signs in, and carries edits between Hosts', async () => {
    const account = owner()
    const first = await host({ deviceName: 'laptop' })
    const second = await host({ deviceName: 'desktop' })
    first.signIn(account)
    second.signIn(account)
    // A session credential for another reference is not the account's token.
    first.ctx.emit('credentials/session-updated', credentialRef('OTHER'), 'stranger')
    expect(first.sync.status('stranger').state).toBe('starting')
    await online(first, account)
    await online(second, account)

    const mine = await first.sync.openDocument(account, 'notes')
    const theirs = await second.sync.openDocument(account, 'notes')
    mine.doc.getMap('m').set('k', 'from laptop')
    await vi.waitFor(() => { expect(theirs.doc.getMap('m').get('k')).toBe('from laptop') })
    expect(second.documents).toContain(second.sync.documentId(account, 'notes'))
    theirs.doc.getMap('m').set('k', 'from desktop')
    await vi.waitFor(() => { expect(mine.doc.getMap('m').get('k')).toBe('from desktop') })
    await vi.waitFor(() => { expect(first.sync.status(account)).toMatchObject({ pending: 0, queued: 0 }) })
    expect([...first.sync.storedDocuments(account).keys()]).toContain(first.sync.documentId(account, 'notes'))
    await vi.waitFor(async () => {
      expect((await first.sync.devices(account)).map(device => [device.name, device.current])).toEqual([['laptop', true], ['desktop', false]])
    })
    mine.close()
    theirs.close()
  })

  it('receives on request what another device knows to be sent before the relay pushed it', async () => {
    const account = owner()
    const first = await host()
    const second = await host()
    await second.sync.receive(account)
    first.signIn(account)
    second.signIn(account)
    await online(first, account)
    await online(second, account)
    await first.sync.synchronize(account)
    await second.sync.synchronize(account)
    const mine = await first.sync.openDocument(account, 'sent')
    const theirs = await second.sync.openDocument(account, 'sent')
    cleanups.push(() => { mine.close(); theirs.close(); relay.pushDelayMs = 0 })
    relay.pushDelayMs = 60_000
    mine.doc.getMap('m').set('k', 'sent')
    await vi.waitFor(() => { expect(first.sync.status(account).pending).toBe(0) })
    expect(theirs.doc.getMap('m').get('k')).toBeUndefined()
    await Promise.all([second.sync.receive(account), second.sync.receive(account)])
    expect(theirs.doc.getMap('m').get('k')).toBe('sent')
  })

  it('publishes a saved change after a transient refusal without another edit', async () => {
    const account = owner()
    const first = await host()
    const second = await host()
    first.signIn(account)
    second.signIn(account)
    await online(first, account)
    await online(second, account)
    await first.sync.synchronize(account)
    await second.sync.synchronize(account)
    const sent = await first.sync.openDocument(account, 'recovery')
    const received = await second.sync.openDocument(account, 'recovery')
    cleanups.push(() => { sent.close(); received.close() })
    relay.refusals.set('publish', ['server-error'])
    sent.doc.getMap('notes').set('saved', 'survives the refusal')
    await vi.waitFor(() => { expect(received.doc.getMap('notes').get('saved')).toBe('survives the refusal') })
    await vi.waitFor(() => { expect(first.sync.status(account).pending).toBe(0) })
    expect(first.sync.status(account).error).toBeUndefined()
  })

  it('notifies status listeners only when the account status differs from the last one they heard', async () => {
    const account = owner()
    const first = await host()
    const heard: string[] = []
    first.ctx.on('sync/status', (who) => { if (who === account) heard.push(JSON.stringify(first.sync.status(account))) })
    first.signIn(account)
    await online(first, account)
    await first.sync.synchronize(account)
    const notes = await first.sync.openDocument(account, 'status-notes')
    for (let index = 0; index < 5; index++) notes.doc.getMap('m').set(`k${String(index)}`, index)
    await vi.waitFor(() => { expect(first.sync.status(account)).toMatchObject({ pending: 0, queued: 0 }) })
    notes.close()

    expect(heard.length).toBeGreaterThan(1)
    expect(heard.filter((status, index) => index > 0 && status === heard[index - 1])).toEqual([])
    expect(JSON.parse(heard.at(-1)!)).toMatchObject({ state: 'online', pending: 0, queued: 0 })
  })

  it('reports device-list changes independently of transfer status', async () => {
    const account = owner()
    const first = await host({ deviceName: 'laptop' })
    first.signIn(account)
    await online(first, account)
    const changed = vi.fn()
    first.ctx.on('sync/devices', changed)
    const second = await host({ deviceName: 'desktop' })
    second.signIn(account)
    await online(second, account)
    await vi.waitFor(() => { expect(changed).toHaveBeenCalledWith(account) })
    const listed = await first.sync.devices(account)
    expect(listed.map(device => device.name)).toContain('desktop')
    changed.mockClear()
    await first.sync.removeDevice(account, listed.find(device => !device.current)!.id)
    expect(changed).toHaveBeenCalledWith(account)
    expect((await first.sync.devices(account)).map(device => device.name)).not.toContain('desktop')
  })

  it('reports its own presence stamp as a device-list change', async () => {
    const account = owner()
    const first = await host({ deviceName: 'laptop', presenceMs: 1_000 })
    first.signIn(account)
    await online(first, account)
    const changed = vi.fn()
    first.ctx.on('sync/devices', changed)
    await vi.waitFor(() => { expect(changed).toHaveBeenCalledWith(account) }, { timeout: 3_000 })
  })

  it('reads as away while its machine sleeps and as present again on waking', async () => {
    const account = owner()
    const first = await host({ deviceName: 'laptop' })
    const second = await host({ deviceName: 'desktop' })
    first.signIn(account)
    second.signIn(account)
    await online(first, account)
    await online(second, account)
    const names = await second.sync.openDocument(account, 'devices')
    const away = (): boolean => [...names.doc.getMap<{ name: string; offline?: boolean }>('names').values()]
      .some(entry => entry.name === 'laptop' && entry.offline === true)
    first.sync.power('suspend')
    await vi.waitFor(() => { expect(away()).toBe(true) })
    first.sync.power('resume')
    await vi.waitFor(() => { expect(away()).toBe(false) })
    names.close()
  })

  it('stops syncing a device the user turned off, and exchanges both sides\' changes once it is turned on again', async () => {
    const account = owner()
    const first = await host()
    const second = await host()
    first.signIn(account)
    second.signIn(account)
    await online(first, account)
    await online(second, account)
    const held = await second.sync.openDocument(account, 'held')
    const seen: unknown[] = []
    held.doc.getMap('m').observe(() => { seen.push(held.doc.getMap('m').get('k')) })
    second.sync.setEnabled(account, false)
    expect(second.sync.status(account)).toMatchObject({ state: 'disabled', documents: true })
    // A change made meanwhile is stored and waits; a document whose update handler threw would observe nothing again.
    held.doc.getMap('m').set('k', 'changed while off')
    expect(second.sync.status(account).pending).toBeGreaterThan(0)
    // So does what a conversation writes; reading what other devices wrote needs the relay.
    await second.sync.appendStream(account, 'sessions/one', Uint8Array.of(1))
    await second.sync.appendStream(account, 'sessions/one', Uint8Array.of(2))
    expect((await second.sync.devices(account))[0]?.current).toBe(true)
    await expect(second.sync.readStream(account, 'sessions/one', 0)).rejects.toThrow('connection to the relay')
    await expect(second.sync.synchronize(account)).rejects.toThrow('online')

    const mine = await first.sync.openDocument(account, 'notes')
    mine.doc.getMap('m').set('k', 'while off')
    await vi.waitFor(() => { expect(first.sync.status(account).pending).toBe(0) })
    second.sync.setEnabled(account, true)
    await online(second, account)
    const theirs = await second.sync.openDocument(account, 'notes')
    await vi.waitFor(() => { expect(theirs.doc.getMap('m').get('k')).toBe('while off') })
    const received = await first.sync.openDocument(account, 'held')
    await vi.waitFor(() => { expect(received.doc.getMap('m').get('k')).toBe('changed while off') })
    await vi.waitFor(async () => {
      expect((await first.sync.readStream(account, 'sessions/one', 0)).batches.map(batch => [...batch.payload])).toEqual([[1], [2]])
    })
    received.doc.getMap('m').set('k', 'answered')
    await vi.waitFor(() => { expect(seen).toEqual(['changed while off', 'answered']) })
    received.close()
    held.close()
    mine.close()
    theirs.close()
  })

  it('coordinates exclusive work across Hosts without exposing its logical name', async () => {
    const account = owner()
    const first = await host()
    await expect(first.sync.acquireLease(account, 'memory/maintenance', 30_000)).rejects.toThrow(/connected/)
    await expect(first.sync.releaseLease(account, 'memory/maintenance')).rejects.toThrow(/connected/)
    const second = await host()
    first.signIn(account)
    second.signIn(account)
    await online(first, account)
    await online(second, account)

    const winner = await first.sync.acquireLease(account, 'memory/maintenance', 30_000)
    expect(winner).toMatchObject({ granted: true, holder: first.sync.status(account).device })
    expect(await second.sync.acquireLease(account, 'memory/maintenance', 30_000)).toEqual({ ...winner, granted: false })
    expect([...relay.account(account).leases.keys()]).not.toContain('memory/maintenance')
    await first.sync.releaseLease(account, 'memory/maintenance')
    expect((await second.sync.acquireLease(account, 'memory/maintenance', 30_000)).granted).toBe(true)
    relay.replies.set('lease.acquire', [{ granted: 'yes', holder: 'someone-else', expiresAt: 1 }])
    await expect(first.sync.acquireLease(account, 'memory/maintenance', 30_000)).rejects.toThrow(/invalid lease/)
  })

  it('resumes an account after a restart, offline first and online once its token resolves', async () => {
    const account = owner()
    const first = await host()
    first.signIn(account)
    await online(first, account)
    const doc = await first.sync.openDocument(account, 'notes')
    doc.doc.getMap('m').set('k', 'kept')
    doc.close()
    await vi.waitFor(() => { expect(first.sync.status(account).pending).toBe(0) })
    await first.fiber.dispose()

    signedOut.add(account)
    const again = await host({ home: first.home })
    expect(again.sync.status(account).state).toBe('offline')
    const reopened = await again.sync.openDocument(account, 'notes')
    expect(reopened.doc.getMap('m').get('k')).toBe('kept')
    reopened.close()
    signedOut.delete(account)
    await online(again, account)
  })

  it('rewrites a store without its free pages once nothing writes to it, and no write waits for the rewrite', async () => {
    const first = await host()
    const account = owner()
    first.signIn(account)
    await online(first, account)
    const doc = await first.sync.openDocument(account, 'kept')
    doc.doc.getMap('m').set('k', 1)
    doc.close()
    await first.sync.synchronize(account)
    await first.fiber.dispose()
    const path = join(first.home, 'accounts', readdirSync(join(first.home, 'accounts'))[0]!, 'sync', 'sync.db')
    const store = new SyncStore(path, account)
    for (let index = 0; index < 64; index++) store.appendDocUpdate('grown' as OpaqueId, new Uint8Array(65_536).fill(index))
    store.retireDocument('grown' as OpaqueId)
    store.close()
    const grown = statSync(path).size

    const waiting = await host({ home: first.home })
    expect(waiting.sync.status(account).device).toBeDefined()
    expect(statSync(path).size).toBe(grown)
    await waiting.fiber.dispose()

    const copying = vi.spyOn(SyncOffload.prototype, 'copy')
    const replaced = vi.spyOn(SyncStore.prototype, 'replaceFile')
    cleanups.push(() => { copying.mockRestore(); replaced.mockRestore() })
    const writable = Promise.withResolvers<(name: string) => void>()
    let written = false
    // The first copy starts, and a write lands while it is made.
    copying.mockImplementationOnce(async function (this: SyncOffload, from, into) {
      const write = await writable.promise
      // This stand-in serves one call, so the next one reaches the real copy.
      const running = this.copy(from, into).then(() => { expect(written).toBe(true) })
      write('meanwhile')
      written = true
      await running
    })
    const second = await host({ home: first.home, reclaimDelayMs: 1 })
    const again = await second.sync.openDocument(account, 'kept')
    writable.resolve((name) => { again.doc.getMap('m').set(name, true) })
    await vi.waitFor(() => { expect(statSync(path).size).toBeLessThan(grown / 4) }, { timeout: 10_000 })
    expect(replaced.mock.results.at(0)?.value).toBe(false)
    expect(replaced.mock.results.at(-1)?.value).toBe(true)
    expect(existsSync(`${path}.compact`)).toBe(false)
    again.doc.getMap('m').set('after', true)
    again.close()
    await second.fiber.dispose()
    const third = await host({ home: first.home })
    const kept = await third.sync.openDocument(account, 'kept')
    expect(kept.doc.getMap('m').toJSON()).toEqual({ k: 1, meanwhile: true, after: true })
    kept.close()
  }, 20_000)

  it('starts with every other account when one account\'s store cannot be opened', async () => {
    const account = owner()
    const first = await host()
    first.signIn(account)
    await online(first, account)
    const doc = await first.sync.openDocument(account, 'notes')
    doc.doc.getMap('m').set('k', 'kept')
    doc.close()
    await vi.waitFor(() => { expect(first.sync.status(account).pending).toBe(0) })
    await first.fiber.dispose()
    // Another account's store, created but never given its tables, as after a stop while it was being made.
    mkdirSync(join(first.home, 'accounts', 'damaged', 'sync'), { recursive: true })
    writeFileSync(join(first.home, 'accounts', 'damaged', 'sync', 'sync.db'), '')

    const again = await host({ home: first.home })
    const reopened = await again.sync.openDocument(account, 'notes')
    expect(reopened.doc.getMap('m').get('k')).toBe('kept')
    reopened.close()
  })

  it('waits for a session token and for a reachable relay', async () => {
    const account = owner()
    signedOut.add(account)
    const waiting = await host()
    waiting.signIn(account)
    await new Promise(resolve => setTimeout(resolve, 150))
    expect(waiting.sync.status(account).state).toBe('starting')
    signedOut.delete(account)
    await online(waiting, account)

    const unreachable = await host({ relayUrl: 'ws://127.0.0.1:9/sync' })
    const lonely = owner()
    unreachable.signIn(lonely)
    await new Promise(resolve => setTimeout(resolve, 250))
    expect(unreachable.sync.status(lonely).state).toBe('starting')
  })

  it('keeps its sign-in while the relay restarts behind a proxy, and asks for a new one once the relay refuses it', async () => {
    const account = owner()
    const grant = `grant-${account}`
    relay.grants.set(grant, account)
    relay.replies.set('grant.issue', [{ token: grant }])
    const first = await host()
    first.signIn(account)
    await online(first, account)
    await vi.waitFor(() => { expect(relay.replies.get('grant.issue')).toEqual([]) })
    await first.sync.synchronize(account)

    // With the app closed, the grant is the only credential. The proxy answers 502 for as long as the restart takes.
    signedOut.add(account)
    cleanups.push(() => { signedOut.delete(account); relay.handshakeStatus = undefined })
    for (const status of [502, 503, 403]) {
      relay.turnedAway = 0
      relay.handshakeStatus = status
      relay.corrupt(account)
      await vi.waitFor(() => { expect(relay.turnedAway).toBeGreaterThan(1) })
      expect(first.sync.status(account)).toMatchObject({ state: 'offline' })
      expect(first.sync.status(account).error).toBeUndefined()
      relay.handshakeStatus = undefined
      await online(first, account)
    }

    relay.grants.delete(grant)
    relay.corrupt(account)
    await vi.waitFor(() => { expect(first.sync.status(account).error).toBe('sign-in') })
  })

  it('presents the same access token again after a proxy answered for the relay', async () => {
    const account = owner()
    relay.turnedAway = 0
    relay.handshakeStatus = 502
    cleanups.push(() => { relay.handshakeStatus = undefined })
    const first = await host()
    first.signIn(account)
    await vi.waitFor(() => { expect(relay.turnedAway).toBeGreaterThan(1) })
    expect(first.sync.status(account).error).toBeUndefined()
    relay.handshakeStatus = undefined
    await online(first, account)
  })

  it('retains a refused frame and publishes it with the rest of the outbox on the next flush', async () => {
    const account = owner()
    const first = await host()
    first.signIn(account)
    await online(first, account)
    const warn = vi.spyOn(first.ctx.logger, 'warn').mockImplementation(() => {})
    relay.refusals.set('publish', ['too-large'])
    const doc = await first.sync.openDocument(account, 'notes')
    for (let i = 0; i < 250; i++) doc.doc.getMap('m').set(String(i), i)
    await vi.waitFor(() => { expect(warn).toHaveBeenCalledWith('sync: publishing frames failed; they stay queued') })
    // The public handover barrier also flushes unacknowledged changes.
    await first.sync.synchronize(account)
    // The refused frame leaves the outbox only once the retried publish is acked,
    // so wait for that ack instead of assuming the barrier already carried it.
    await vi.waitFor(() => { expect(first.sync.status(account).pending).toBe(0) })
    expect(relay.account(account).frames.length).toBeGreaterThan(0)
    doc.close()
  })
})

describe('shared projects in the Yjs sync provider', () => {
  let projects = 0
  /** A project on the relay with the given members, and its key. */
  function project(members: string[]): { id: string; key: Uint8Array } {
    const id = (++projects).toString(16).padStart(32, '0')
    const key = new Uint8Array(32).fill(projects)
    relay.projects.set(id, { keyId: keyIdOf(key), members: new Set(members) })
    return { id, key }
  }

  it('carries a project document between members on separate Hosts, announced only by the project events', async () => {
    const [olivier, elizabeth] = [owner(), owner()]
    const { id, key } = project([olivier, elizabeth])
    const first = await host()
    const second = await host()
    first.signIn(olivier)
    second.signIn(elizabeth)
    await online(first, olivier)
    await online(second, elizabeth)
    const projectDocuments: string[] = []
    second.ctx.on('sync/project-document', (scope, document) => { projectDocuments.push(`${scope}:${document}`) })
    const statuses: string[] = []
    first.ctx.on('sync/project-status', (scope) => { statuses.push(scope) })

    const scope = first.join(id, olivier, key)
    expect(scope).toBe(`project-${id}`)
    expect(second.join(id, elizabeth, key)).toBe(scope)
    await online(first, scope)
    await online(second, scope)
    expect(first.sync.status(scope).protection).toMatchObject({ mode: 'project', locked: false })
    expect(statuses).toContain(scope)

    const mine = await first.sync.openDocument(scope, 'files')
    const theirs = await second.sync.openDocument(scope, 'files')
    cleanups.push(() => { mine.close(); theirs.close() })
    mine.doc.getMap('m').set('plan', 'from Olivier')
    await vi.waitFor(() => { expect(theirs.doc.getMap('m').get('plan')).toBe('from Olivier') })
    expect(projectDocuments).toContain(`${scope}:${second.sync.documentId(scope, 'files')}`)
    expect(second.documents).not.toContain(second.sync.documentId(scope, 'files'))
    // The project is its own scope: the members' account documents are untouched and its frames sit under the scope.
    expect([...first.sync.storedDocuments(olivier).keys()]).not.toContain(first.sync.documentId(scope, 'files'))
    expect(relay.account(scope).frames.length).toBeGreaterThan(0)
    expect(existsSync(join(first.home, 'projects', id, 'sync.db'))).toBe(true)
  })

  it('waits locked under a key the relay does not name, and syncs once it joins with the current key', async () => {
    const member = owner()
    const { id, key } = project([member])
    const first = await host()
    first.signIn(member)
    await online(first, member)

    const scope = first.join(id, member, new Uint8Array(32).fill(0xee))
    await vi.waitFor(() => { expect(first.sync.status(scope).protection).toMatchObject({ mode: 'project', locked: true }) })
    expect(first.sync.status(scope).state).toBe('starting')
    first.join(id, member, key)
    await online(first, scope)
    expect(() => first.join('nope', member, key)).toThrow(/32 lowercase hex/)
    expect(() => first.join(id, member, new Uint8Array(16))).toThrow(/32 bytes/)
  })

  it('stays out of a project for a non-member without marking its own sign-in refused', async () => {
    const [member, stranger] = [owner(), owner()]
    const { id, key } = project([member])
    const first = await host()
    first.signIn(stranger)
    await online(first, stranger)

    const scope = first.join(id, stranger, key)
    await new Promise((resolve) => { setTimeout(resolve, 300) })
    expect(first.sync.status(scope).state).toBe('starting')
    expect(first.sync.status(stranger)).toMatchObject({ state: 'online' })
    expect(first.sync.status(stranger).error).toBeUndefined()
  })

  it('stops syncing and deletes its copy once the last member on the Host leaves', async () => {
    const [olivier, elizabeth] = [owner(), owner()]
    const { id, key } = project([olivier, elizabeth])
    const first = await host()
    first.signIn(olivier)
    first.signIn(elizabeth)
    await online(first, olivier)
    await online(first, elizabeth)
    const scope = first.join(id, olivier, key)
    first.join(id, elizabeth, key)
    await online(first, scope)
    const path = join(first.home, 'projects', id)
    expect(first.sync.projectMembers(id)).toEqual(new Set([olivier, elizabeth]))
    expect(first.sync.projectOf(scope)).toBe(id)
    expect(first.sync.projectOf(olivier)).toBeUndefined()
    // Listeners hear the last member leave while the scope's documents still open.
    const left: string[] = []
    first.ctx.on('sync/project-left', (leftScope) => {
      left.push(`${leftScope}:${first.sync.documentId(leftScope, 'files')}`)
      return Promise.resolve()
    })

    // A removed member's sockets close; the Host reconnects with the member still on it.
    relay.dropMember(id, olivier)
    await first.sync.leaveProject(id, olivier)
    await online(first, scope)
    expect(existsSync(path)).toBe(true)
    expect(first.sync.projectMembers(id)).toEqual(new Set([elizabeth]))
    expect(left).toEqual([])
    await first.sync.leaveProject(id, elizabeth)
    expect(left).toHaveLength(1)
    expect(left[0]).toMatch(new RegExp(`^${scope}:.+`))
    expect(first.sync.projectOf(scope)).toBeUndefined()
    expect(existsSync(path)).toBe(false)
    expect(first.sync.projectMembers(id).size).toBe(0)
    expect(first.sync.status(scope).state).toBe('starting')
    expect(() => first.sync.documentId(scope, 'files')).toThrow(/does not sync/)
  })
})
