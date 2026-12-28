/**
 * Workspaces across two devices of one account: a workspace registered on one device reaches the other without its
 * directory path, a removal travels and archives the workspace's sessions there, a workspace this device opened
 * itself keeps its own path, a received workspace binds a directory of this device, a device that has not received
 * a workspace yet never removes it, and a session another device published is filed into its workspace here.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import Storage from '@aeven/storage'
import { DomainFacility } from '@aeven/storage-domain'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import type { Doc } from 'yjs'
import { SESSION_FORMAT_VERSION, SessionId, type SessionHeader } from '@aeven/session'
import { MemorySyncNetwork, type MemorySyncDevice } from '../../../sync/sync/tests/memory.ts'
import WorkspaceRegistry, { MANAGED_PROJECTS_FOLDER, WorkspaceSessionHeldError, type WorkspaceId } from '../src/index.ts'
import { WorkspaceSync } from '../src/sync.ts'

const OWNER = 'owner-a'
const contexts: Context[] = []
const directories: string[] = []

afterEach(async () => {
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
  for (const directory of directories.splice(0)) await rm(directory, { recursive: true, force: true })
})

async function folder(label: string): Promise<string> {
  const directory = mkdtemp(join(tmpdir(), `workspace-sync-${label}-`))
  const path = await realpath(await directory)
  directories.push(path)
  return path
}

/** One device of the account: its own storage, and the account's synced document. */
async function device(
  sync: MemorySyncDevice, headers: SessionHeader[] = [], seed = false, shared: SessionId[] = [],
  config: { pathlessWorkspaces?: boolean; managedRoot?: string } = {},
  pool = new MemoryMediaPool(),
): Promise<WorkspaceRegistry> {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend(pool))
  const facility = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', facility)
  ctx.provide('storageDomain', facility)
  ctx.provide('sessionPersistence', {
    list: () => Promise.resolve(headers),
    snapshot: (id: string) => Promise.resolve(headers.map(header => ({ header, revision: 'r1' })).find(entry => entry.header.id === id)),
    load: () => { throw new Error('unused') },
    inspect: () => { throw new Error('unused') },
  } as never)
  ctx.provide('sync', sync.asSync())
  if (shared.length > 0) ctx.provide('sessionHandoff', { shared: (_owner: string, id: SessionId) => shared.includes(id) } as never)
  await ctx.plugin(WorkspaceRegistry, { seedDefaultWorkspace: seed, ...config })
  ctx.emit('sync/status', OWNER)
  return ctx.workspaceRegistry
}

/** Wait until the probe reports a value, sampling instead of sleeping for a fixed time. */
async function until<T>(probe: () => T | undefined, label: string): Promise<T> {
  for (let turn = 0; turn < 500; turn += 1) {
    const value = probe()
    if (value !== undefined) return value
    await new Promise<void>((resolve) => { setTimeout(resolve, 5) })
  }
  throw new Error(`timed out waiting for ${label}`)
}

const titles = (registry: WorkspaceRegistry) => registry.list().map(workspace => workspace.title)

describe('workspaces across devices', () => {
  it('keeps a promoted shared session in its local workspace despite the other device’s header path', async () => {
    const network = new MemorySyncNetwork()
    const header: SessionHeader = {
      version: SESSION_FORMAT_VERSION, id: SessionId('promoted'), createdAt: 1, isSeeded: false, owner: OWNER, cwd: '/other-device/project',
    }
    const registry = await device(network.device(), [header], false, [header.id])
    const workspace = await registry.create(await folder('promoted'), 'Project', OWNER)
    await workspace.attachSession(header.id)
    expect(workspace.sessionIds).toEqual([header.id])
    expect(registry.sessionHome(header.id)).toBe(workspace.id)
  })

  it('gives the account\'s other device a workspace registered here, without its path', async () => {
    const network = new MemorySyncNetwork()
    const a = await device(network.device())
    const b = await device(network.device())
    await a.create(await folder('a'), 'Research', OWNER)
    await until(() => titles(b).includes('Research') ? true : undefined, 'the workspace on the second device')
    const arrived = b.list().find(workspace => workspace.title === 'Research')
    // A directory lives on the device that opened it, so the copy here has no path of its own yet.
    expect(arrived?.kind).toBe('remote')
    expect(arrived?.path).toBeUndefined()
  })

  it('lists each workspace once after concurrent rewrites duplicated the order, and writes nothing when it is unchanged', async () => {
    const network = new MemorySyncNetwork()
    const sync = network.device()
    const a = await device(sync)
    const first = await a.create(await folder('a'), 'Research', OWNER)
    const { doc } = await sync.asSync().openDocument(OWNER, 'workspaces/2')
    const order = doc.getArray<WorkspaceId>('order')
    await until(() => order.length > 0 ? true : undefined, 'the published order')
    // Two devices that replaced the list at the same time each keep their copy.
    order.insert(order.length, [first.id, first.id, first.id])
    expect(order.toArray().filter(id => id === first.id).length).toBe(4)
    await a.create(await folder('b'), 'Writing', OWNER)
    await until(() => order.toArray().filter(id => id === first.id).length === 1 ? true : undefined, 'the order without duplicates')
    expect(new Set(order.toArray()).size).toBe(order.length)
    let updates = 0
    doc.on('update', () => { updates += 1 })
    // Publishing the same workspaces again, as every local change of any workspace does.
    ;(a as unknown as { publish: () => void }).publish()
    await new Promise<void>((resolve) => { setTimeout(resolve, 30) })
    expect(updates).toBe(0)
  })

  it('carries removal markers and archive marks over from the earlier document, then retires it', async () => {
    const network = new MemorySyncNetwork()
    const sync = network.device()
    const legacy = (await sync.asSync().openDocument(OWNER, 'workspaces')).doc
    legacy.getMap('records').set('gone', { removed: true, title: 'Old project', updatedAt: '2026-11-01T00:00:00.000Z' })
    legacy.getMap('records').set('kept', {
      title: 'Notes', owner: OWNER, createdAt: '2026-10-01T00:00:00.000Z', updatedAt: '2026-10-02T00:00:00.000Z', pathless: true,
    })
    legacy.getMap('archived').set('session-a', { archived: true, at: 1_000 })
    const registry = await device(sync)
    const { doc } = await sync.asSync().openDocument(OWNER, 'workspaces/2')
    await until(() => doc.getMap('records').has('gone') ? true : undefined, 'the carried records')
    expect(doc.getMap('records').get('gone')).toMatchObject({ removed: true, title: 'Old project' })
    expect(doc.getMap('archived').get('session-a')).toEqual({ archived: true, at: 1_000 })
    await until(() => titles(registry).includes('Notes') ? true : undefined, 'the carried workspace on this device')
    expect(titles(registry)).not.toContain('Old project')
    expect(new Set(doc.getArray('order').toArray()).size).toBe(doc.getArray('order').length)
    // Retired here: the earlier document holds nothing on this device any more.
    expect((await sync.asSync().documentEntries(OWNER, 'workspaces', ['records']))['records']).toEqual({})
    expect(sync.asSync().localValue(OWNER, 'workspace/carried-over')).toBe('1')
  })

  it('removes the workspace on the other device when it is removed here', async () => {
    const network = new MemorySyncNetwork()
    const a = await device(network.device())
    const b = await device(network.device())
    const created = await a.create(await folder('a'), 'Research', OWNER)
    await until(() => titles(b).includes('Research') ? true : undefined, 'the workspace on the second device')
    await a.delete(created.id)
    await until(() => titles(b).includes('Research') ? undefined : true, 'the removal on the second device')
    expect(titles(b)).toEqual([])
  })

  it('keeps a workspace this device opened, with its own path, when the account\'s arrive', async () => {
    const network = new MemorySyncNetwork()
    const a = await device(network.device())
    const b = await device(network.device())
    const mine = await folder('b')
    const own = await b.create(mine, 'Local notes', OWNER)
    await a.create(await folder('a'), 'Research', OWNER)
    await until(() => titles(b).includes('Research') ? true : undefined, 'the workspace on the second device')
    const kept = b.list().find(workspace => workspace.id === own.id)
    expect(kept?.kind).toBe('folder')
    expect(kept?.path).toBe(mine)
    // The account's order places its own workspaces, and a row only this device holds keeps its place beside them.
    expect(titles(b)).toHaveLength(2)
    expect(titles(b)).toEqual(expect.arrayContaining(['Local notes', 'Research']))
  })

  it('binds a received workspace to a directory of this device, refusing one it cannot use', async () => {
    const network = new MemorySyncNetwork()
    const a = await device(network.device())
    const b = await device(network.device())
    const pathA = await folder('a')
    const created = await a.create(pathA, 'Research', OWNER)
    await until(() => titles(b).includes('Research') ? true : undefined, 'the workspace on the second device')
    const pathB = await folder('b')
    const bound = await b.bind(created.id, pathB)
    expect(bound).toMatchObject({ kind: 'folder', path: pathB })
    await expect(b.bind(created.id, pathB)).resolves.toMatchObject({ kind: 'folder', path: pathB })
    await expect(b.bind('missing' as WorkspaceId, pathB)).rejects.toThrow(/no workspace/)
    const other = await b.create(await folder('other'), 'Other', OWNER)
    const third = await a.create(await folder('third'), 'Third', OWNER)
    await until(() => titles(b).includes('Third') ? true : undefined, 'the third workspace on the second device')
    await expect(b.bind(third.id, other.path!)).rejects.toThrow(/already the directory of workspace 'Other'/)
    const file = join(pathB, 'notes.txt')
    await writeFile(file, 'x')
    await expect(b.bind(third.id, file)).rejects.toThrow(/not a directory/)
    await a.get(created.id)!.setTitle('Research 2')
    await until(() => titles(b).includes('Research 2') ? true : undefined, 'the renamed workspace on the second device')
    // The directory stays on each device.
    expect(a.get(created.id)?.path).toBe(pathA)
    expect(b.get(created.id)?.path).toBe(pathB)
  })

  it('never removes a workspace it has not received yet, and archives the sessions of one removed elsewhere', async () => {
    const network = new MemorySyncNetwork()
    const writer = await network.device().asSync().openDocument(OWNER, 'workspaces/2')
    writer.doc.getMap('records').set('elsewhere', { title: 'Elsewhere', owner: OWNER, createdAt: 'x', updatedAt: '2026-01-01T00:00:00.000Z' })
    const session: SessionHeader = { version: SESSION_FORMAT_VERSION, id: SessionId('chat-1'), createdAt: 1, isSeeded: false, owner: OWNER }
    const b = await device(network.device(), [session])
    await b.create(await folder('b'), 'Mine', OWNER)
    await until(() => titles(b).includes('Elsewhere') ? true : undefined, 'the received workspace')
    expect((writer.doc.getMap('records').get('elsewhere') as { removed?: boolean }).removed).toBeUndefined()
    await b.get('elsewhere' as WorkspaceId)!.attachSession(session.id)
    writer.doc.getMap('records').set('elsewhere', { removed: true, title: 'Elsewhere', updatedAt: '2026-02-01T00:00:00.000Z' })
    await until(() => titles(b).includes('Elsewhere') ? undefined : true, 'the removal')
    expect(b.archivedSessionIds).toContain(session.id)
  })

  it('files a session another device published into its workspace, with a cwd from that device', async () => {
    const network = new MemorySyncNetwork()
    const a = await device(network.device())
    const replica: SessionHeader = {
      version: SESSION_FORMAT_VERSION, id: SessionId('from-a'), createdAt: 1, isSeeded: false, owner: OWNER, cwd: '/Users/a/research', replica: true,
    }
    const plain: SessionHeader = { version: SESSION_FORMAT_VERSION, id: SessionId('plain'), createdAt: 2, isSeeded: false, owner: OWNER }
    const b = await device(network.device(), [replica, plain], true)
    const created = await a.create(await folder('a'), 'Research', OWNER)
    await until(() => titles(b).includes('Research') ? true : undefined, 'the workspace on the second device')
    const file = async (workspaces: WorkspaceRegistry, sessionId: SessionId, home: string): Promise<boolean> =>
      (await workspaces.fileSessions([{ sessionId, home }])).has(sessionId)
    expect(await file(b, replica.id, 'unknown')).toBe(false)
    expect(await file(b, replica.id, created.id)).toBe(true)
    expect(await file(b, replica.id, created.id)).toBe(true)
    expect(b.sessionHome(replica.id)).toBe(created.id)
    await b.bind(created.id, await folder('b'))
    expect(b.get(created.id)?.sessionIds).toEqual([replica.id])
    expect(await file(b, plain.id, 'default')).toBe(true)
    expect(b.sessionHome(plain.id)).toBe('default')
    expect(b.sessionHome(SessionId('nowhere'))).toBeUndefined()
    const built = await b.builtIn('automations', 'Automations')
    const runSession: SessionHeader = { version: SESSION_FORMAT_VERSION, id: SessionId('run'), createdAt: 3, isSeeded: false, owner: OWNER }
    const c = await device(network.device(), [runSession], true)
    await c.builtIn('automations', 'Automations')
    expect(await file(c, runSession.id, 'builtin:automations')).toBe(true)
    expect(c.sessionHome(runSession.id)).toBe('builtin:automations')
    expect(await file(c, runSession.id, 'builtin:missing')).toBe(false)
    expect(built.isBuiltIn).toBe(true)
  })
})

describe('a Host that gives every workspace a folder', () => {
  it('binds a workspace without a folder to a directory, keeping its sessions that record none', async () => {
    const header: SessionHeader = { version: SESSION_FORMAT_VERSION, id: SessionId('chat'), createdAt: 1, isSeeded: false, owner: OWNER }
    const registry = await device(new MemorySyncNetwork().device(), [header])
    const workspace = await registry.createVirtual('ZenWax', OWNER)
    await workspace.attachSession(header.id)
    const path = await folder('zenwax')
    const bound = await registry.bind(workspace.id, path)
    expect(bound).toMatchObject({ kind: 'folder', path })
    expect(bound.sessionIds).toEqual([header.id])
    expect(registry.sessionHome(header.id)).toBe(workspace.id)
  })

  it('creates a workspace named here in the account\'s managed folder', async () => {
    const root = await folder('managed')
    const registry = await device(new MemorySyncNetwork().device(), [], false, [], { managedRoot: root })
    const workspace = await registry.createVirtual('Notes', OWNER)
    expect(workspace).toMatchObject({ kind: 'folder', path: join(root, OWNER, MANAGED_PROJECTS_FOLDER, workspace.id) })
  })

  it('keeps the sessions that record no directory through later writes, and still admits a new one only by its cwd', async () => {
    const listed: SessionHeader = { version: SESSION_FORMAT_VERSION, id: SessionId('listed'), createdAt: 1, isSeeded: false, owner: OWNER }
    const later: SessionHeader = { version: SESSION_FORMAT_VERSION, id: SessionId('later'), createdAt: 2, isSeeded: false, owner: OWNER }
    const registry = await device(new MemorySyncNetwork().device(), [listed, later])
    const workspace = await registry.createVirtual('ZenWax', OWNER)
    await workspace.attachSession(listed.id)
    await registry.bind(workspace.id, await folder('zenwax'))
    await workspace.setTitle('ZenWax studio')
    expect(workspace.sessionIds).toEqual([listed.id])
    await expect(workspace.attachSession(later.id)).rejects.toThrow(/cwd/)
    expect(workspace.sessionIds).toEqual([listed.id])
  })

  it('refuses to bind a folder workspace a second time as a first directory', async () => {
    const registry = await device(new MemorySyncNetwork().device())
    const workspace = await registry.create(await folder('first'), 'Project', OWNER)
    await expect((workspace as unknown as { bindDirectory: (path: string) => Promise<void> }).bindDirectory(await folder('second')))
      .rejects.toThrow(/already has its directory/)
  })

  it('gives a workspace kept without a folder one at the next start, with its sessions', async () => {
    const header: SessionHeader = { version: SESSION_FORMAT_VERSION, id: SessionId('kept'), createdAt: 1, isSeeded: false, owner: OWNER }
    const pool = new MemoryMediaPool()
    const before = await device(new MemorySyncNetwork().device(), [header], false, [], {}, pool)
    const kept = await before.createVirtual('ZenWax', OWNER)
    await kept.attachSession(header.id)
    expect(kept.kind).toBe('virtual')
    await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
    const root = await folder('managed')
    const after = await device(new MemorySyncNetwork().device(), [header], false, [], { managedRoot: root }, pool)
    const placed = await until(() => after.get(kept.id)?.kind === 'folder' ? after.get(kept.id) : undefined, 'the managed folder')
    expect(placed.path).toBe(join(root, OWNER, MANAGED_PROJECTS_FOLDER, kept.id))
    expect(placed.sessionIds).toEqual([header.id])
  })

  it('starts again with two accounts\' workspaces on one shared project folder', async () => {
    const pool = new MemoryMediaPool()
    const before = await device(new MemorySyncNetwork().device(), [], false, [], {}, pool)
    const project = await folder('project')
    const owners = await before.create(project, 'ZenWax', OWNER)
    const members = await before.create(project, 'ZenWax', 'owner-b')
    expect(members.id).not.toBe(owners.id)
    await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
    // A chat of each account in the folder that its workspace's record lost, so the restart has to file it again.
    const header = (id: string, owner: string): SessionHeader =>
      ({ version: SESSION_FORMAT_VERSION, id: SessionId(id), createdAt: 1, isSeeded: false, owner, cwd: project })
    const after = await device(new MemorySyncNetwork().device(), [header('chat-a', OWNER), header('chat-b', 'owner-b')], false, [], {}, pool)
    expect(after.list().filter(workspace => workspace.path === project).map(workspace => workspace.owner).sort()).toEqual([OWNER, 'owner-b'])
    expect(after.get(owners.id)?.sessionIds).toEqual(['chat-a'])
    expect(after.get(members.id)?.sessionIds).toEqual(['chat-b'])
  })

  it('starts again after each kind of write two accounts sharing folders make', { timeout: 30_000 }, async () => {
    const pool = new MemoryMediaPool()
    const managedRoot = await folder('managed')
    const boot = () => device(new MemorySyncNetwork().device(), [], false, [], { managedRoot }, pool)
    let registry = await boot()
    const shared = await folder('shared')
    const chat = await folder('chat')
    const moved = await folder('moved')
    const ids = { a: '' as WorkspaceId, b: '' as WorkspaceId, notesA: '' as WorkspaceId, notesB: '' as WorkspaceId }
    const writes: [string, () => Promise<unknown>][] = [
      ['each account registers the same folder', async () => {
        ids.a = (await registry.create(shared, 'Plan', OWNER)).id
        ids.b = (await registry.create(shared, 'Plan', 'owner-b')).id
      }],
      ['each account makes a workspace without a folder, which gets a managed one', async () => {
        ids.notesA = (await registry.createVirtual('Notes', OWNER)).id
        ids.notesB = (await registry.createVirtual('Notes', 'owner-b')).id
      }],
      ['each account keeps a shared chat\'s hidden folder on one directory', async () => {
        await registry.createHidden(chat, OWNER)
        await registry.createHidden(chat, 'owner-b')
      }],
      ['one account\'s folder workspace is relinked to the other\'s managed folder', () => registry.bind(ids.a, registry.get(ids.notesB)!.path!)],
      ['the other account\'s workspace is relinked to a new folder', () => registry.bind(ids.b, moved)],
      ['a workspace is renamed', () => registry.get(ids.a)!.setTitle('Plan 2')],
      ['a workspace goes to the Trash', () => registry.trashWorkspace(ids.notesA)],
      ['it comes back from the Trash', () => registry.restoreWorkspace(ids.notesA)],
      ['a workspace is deleted', () => registry.delete(ids.notesA)],
    ]
    for (const [write, run] of writes) {
      await run()
      const before = registry.list().map(workspace => [workspace.id, workspace.owner, workspace.path]).sort()
      await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
      registry = await boot().catch((error: unknown) => { throw new Error(`no start after "${write}": ${String(error)}`) })
      expect(registry.list().map(workspace => [workspace.id, workspace.owner, workspace.path]).sort(), write).toEqual(before)
    }
  })

  it('leaves built-in workspaces without a folder', async () => {
    const root = await folder('managed')
    const registry = await device(new MemorySyncNetwork().device(), [], true, [], { managedRoot: root })
    await registry.createVirtual('Notes', OWNER)
    const builtIn = registry.list().filter(workspace => workspace.isBuiltIn)
    expect(builtIn.length).toBeGreaterThan(0)
    expect(builtIn.every(workspace => workspace.kind === 'virtual' && workspace.path === undefined)).toBe(true)
  })

  it('refuses a managed root that is not absolute', async () => {
    await expect(device(new MemorySyncNetwork().device(), [], false, [], { managedRoot: 'relative/root' })).rejects.toThrow(/must be absolute/)
  })

  it('gives a workspace another device made without a folder one in the account\'s managed folder', async () => {
    const network = new MemorySyncNetwork()
    const a = await device(network.device())
    const root = await folder('managed')
    const b = await device(network.device(), [], false, [], { pathlessWorkspaces: true, managedRoot: root })
    const made = await a.createVirtual('Notes', OWNER)
    const placed = await until(() => b.get(made.id)?.kind === 'folder' ? b.get(made.id) : undefined, 'the managed folder')
    expect(placed.path).toBe(join(root, OWNER, MANAGED_PROJECTS_FOLDER, made.id))
  })
})

describe('another device\'s workspaces this device cannot trust', () => {
  it('leaves out an entry of the wrong form and one naming another account, keeps the rest, and starts again', async () => {
    const pool = new MemoryMediaPool()
    // Each account's documents apart, as the sync provider keeps them.
    const network = new MemorySyncNetwork(true)
    const sync = network.device()
    const boot = () => device(sync, [], false, [], {}, pool)
    let registry = await boot()
    const other = await registry.createVirtual('Theirs', 'owner-b')
    // Another device of the account writes the document.
    const { doc } = await network.device().asSync().openDocument(OWNER, 'workspaces/2')
    const records = doc.getMap<unknown>('records')
    const order = doc.getArray<string>('order')
    doc.transact(() => {
      records.set('w-good', { title: 'Good', owner: OWNER, createdAt: '2026-12-12T00:00:00.000Z' })
      records.set('w-bad', { title: 42, owner: OWNER })
      records.set('w-planted', { title: 'Planted', owner: 'owner-b' })
      // Another account's workspace, retitled through this account's document.
      records.set(other.id, { title: 'Hijacked', owner: OWNER, updatedAt: '2099-01-01T00:00:00.000Z' })
      order.insert(0, ['w-good', 'w-bad', 'w-planted', other.id])
    })
    await until(() => registry.get('w-good' as WorkspaceId), 'the readable workspace')
    expect(registry.get('w-bad' as WorkspaceId)).toBeUndefined()
    expect(registry.get('w-planted' as WorkspaceId)).toBeUndefined()
    expect(registry.get(other.id)?.title).toBe('Theirs')
    await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
    registry = await boot()
    expect(registry.get('w-good' as WorkspaceId)?.owner).toBe(OWNER)
    expect(registry.get(other.id)?.title).toBe('Theirs')
  })
})

describe('a workspace another device made, stopped halfway', () => {
  it('starts again after the Host stopped between storing it and listing it, and stores it again', async () => {
    const pool = new MemoryMediaPool()
    const network = new MemorySyncNetwork(true)
    const sync = network.device()
    const boot = () => device(sync, [], false, [], {}, pool)
    const registry = await boot()
    // Count this device's writes from here: the marker and the record land, and from the third on, the order that
    // lists the new workspace first, nothing does, as when the Host stops there.
    let writes = -1
    const inject = pool.consumeInjectedFailure.bind(pool)
    pool.consumeInjectedFailure = () => {
      if (writes >= 0 && ++writes >= 3) throw new Error('the Host stopped')
      inject()
    }
    writes = 0
    const { doc } = await network.device().asSync().openDocument(OWNER, 'workspaces/2')
    doc.transact(() => {
      doc.getMap<unknown>('records').set('w-new', { title: 'New', owner: OWNER, createdAt: '2026-12-12T00:00:00.000Z' })
      doc.getArray<string>('order').insert(0, ['w-new'])
    })
    await until(() => writes >= 3 ? true : undefined, 'the stopped write')
    expect(registry.get('w-new' as WorkspaceId)).toBeUndefined()
    writes = -1
    await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
    const after = await boot()
    await until(() => after.get('w-new' as WorkspaceId), 'the workspace stored again')
  })
})

describe('a session\'s one workspace', () => {
  it('refuses to file a session in a second workspace, so the registry still starts', async () => {
    const pool = new MemoryMediaPool()
    const header: SessionHeader = { version: SESSION_FORMAT_VERSION, id: SessionId('chat'), createdAt: 1, isSeeded: false, owner: OWNER }
    const boot = () => device(new MemorySyncNetwork().device(), [header], false, [], {}, pool)
    const registry = await boot()
    const first = await registry.createVirtual('First', OWNER)
    const second = await registry.createVirtual('Second', OWNER)
    await first.attachSession(header.id)
    await expect(second.attachSession(header.id)).rejects.toBeInstanceOf(WorkspaceSessionHeldError)
    const refused = await (second as unknown as { attachSessions: (ids: SessionId[]) => Promise<ReadonlyMap<SessionId, Error>> })
      .attachSessions([header.id])
    expect(refused.get(header.id)).toBeInstanceOf(WorkspaceSessionHeldError)
    expect(registry.get(second.id)?.sessionIds).toEqual([])
    await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
    const after = await boot()
    expect(after.get(first.id)?.sessionIds).toEqual([header.id])
  })

  it('files a session in another workspace once the first lets it go', async () => {
    const header: SessionHeader = { version: SESSION_FORMAT_VERSION, id: SessionId('chat'), createdAt: 1, isSeeded: false, owner: OWNER }
    const registry = await device(new MemorySyncNetwork().device(), [header])
    const first = await registry.createVirtual('First', OWNER)
    const second = await registry.createVirtual('Second', OWNER)
    await first.attachSession(header.id)
    await first.detachSession(header.id)
    await second.attachSession(header.id)
    expect(registry.sessionWorkspace(header.id)?.id).toBe(second.id)
  })
})

describe('a shared project\'s sessions', () => {
  it('names the indexed sessions of a project, leaving out its subagents and forgetting deleted ones', async () => {
    const header = (id: string, over: Partial<SessionHeader>): SessionHeader =>
      ({ version: SESSION_FORMAT_VERSION, id: SessionId(id), createdAt: 1, isSeeded: false, owner: OWNER, ...over })
    const registry = await device(new MemorySyncNetwork().device(), [
      header('group', { project: 'p-1' }),
      header('group-child', { project: 'p-1', origin: 'subagent' }),
      header('other-group', { project: 'p-2' }),
      header('private', {}),
    ])
    await until(() => registry.projectSessionIds('p-1').length > 0 ? true : undefined, 'the indexed headers')
    expect(registry.projectSessionIds('p-1')).toEqual([SessionId('group')])
    expect(registry.projectSessionIds('p-2')).toEqual([SessionId('other-group')])
    await registry.forgetSession(SessionId('group'))
    expect(registry.projectSessionIds('p-1')).toEqual([])
  })

  it('keeps a chat out of the archive when a device that still has it archived opens the account before its history', async () => {
    const network = new MemorySyncNetwork()
    const chat = (id: string): SessionHeader =>
      ({ version: SESSION_FORMAT_VERSION, id: SessionId(id), createdAt: 1, isSeeded: false, owner: OWNER })
    const headers = [chat('taken-out'), chat('archived-there')]
    const sync = network.device()
    const a = await device(sync, headers)
    const joining = network.device('starting')
    const b = await device(joining, headers)
    for (const { id } of headers) await b.archiveSession(id)
    await a.archiveSession(headers[0]!.id)
    await a.unarchiveSession(headers[0]!.id)
    const marks = (await sync.asSync().openDocument(OWNER, 'workspaces/2')).doc.getMap('archived')
    await until(() => (marks.get('taken-out') as { archived: boolean } | undefined)?.archived === false ? true : undefined, 'the mark')
    joining.state = 'offline'
    const status = (): void => { contexts.at(-1)!.emit('sync/status', OWNER) }
    status()
    await b.create(await folder('b'), 'Opened', OWNER)
    expect(b.archivedSessionIds).toEqual(headers.map(header => header.id))
    joining.setState('online')
    status()
    await until(() => a.archivedSessionIds.includes(headers[1]!.id) ? true : undefined, 'the chat archived on the other device')
    expect(a.archivedSessionIds).toEqual([headers[1]!.id])
    await until(() => b.archivedSessionIds.length === 1 ? true : undefined, 'the chat taken out of the archive')
    expect(b.archivedSessionIds).toEqual([headers[1]!.id])
  })

  it('publishes what was restored, unarchived or deleted while the account\'s document could not open', async () => {
    const network = new MemorySyncNetwork()
    const chat: SessionHeader = {
      version: SESSION_FORMAT_VERSION, id: SessionId('chat'), createdAt: 1, isSeeded: false, owner: OWNER,
    }
    const a = await device(network.device(), [chat])
    const locked = network.device()
    const b = await device(locked, [chat])
    const ctx = contexts.at(-1)!
    const restored = await a.create(await folder('restored'), 'Restored', OWNER)
    const deleted = await a.create(await folder('deleted'), 'Deleted', OWNER)
    await a.archiveSession(chat.id)
    await a.trashSession(chat.id)
    await a.trashWorkspace(restored.id)
    await until(() => b.get(restored.id)?.trashedAt !== undefined && Object.keys(b.trashedSessions).length === 1
      && b.archivedSessionIds.length === 1 && b.get(deleted.id) !== undefined ? true : undefined, 'the second device')
    locked.state = 'starting'
    ctx.emit('sync/reset', OWNER)
    await b.restoreSession(chat.id)
    await b.unarchiveSession(chat.id)
    await b.restoreWorkspace(restored.id)
    await b.delete(deleted.id)
    locked.state = 'online'
    ctx.emit('sync/status', OWNER)
    await until(() => Object.keys(a.trashedSessions).length === 0 && a.archivedSessionIds.length === 0
      && a.get(restored.id)?.trashedAt === undefined && a.get(deleted.id) === undefined ? true : undefined, 'the changes on the first device')
    expect([Object.keys(b.trashedSessions), b.archivedSessionIds]).toEqual([[], []])
    expect([b.get(restored.id)?.trashedAt, b.get(deleted.id)]).toEqual([undefined, undefined])
  })

  it('lets a later change of another device stand over one made while the document could not open', async () => {
    const network = new MemorySyncNetwork()
    const chat: SessionHeader = {
      version: SESSION_FORMAT_VERSION, id: SessionId('chat'), createdAt: 1, isSeeded: false, owner: OWNER,
    }
    const a = await device(network.device(), [chat])
    const locked = network.device('starting')
    const b = await device(locked, [chat])
    const ctx = contexts.at(-1)!
    await b.trashSession(chat.id)
    await b.restoreSession(chat.id)
    await new Promise(resolve => setTimeout(resolve, 5))
    await a.trashSession(chat.id)
    locked.state = 'online'
    ctx.emit('sync/status', OWNER)
    await until(() => Object.keys(b.trashedSessions).length === 1 ? true : undefined, 'the later move to the Trash')
    expect(Object.keys(a.trashedSessions)).toEqual([chat.id])
  })

  it('keeps a project chat out of the archive when one member\'s copy is deleted and another member\'s is still linked', async () => {
    const header = (id: string, over: Partial<SessionHeader>): SessionHeader =>
      ({ version: SESSION_FORMAT_VERSION, id: SessionId(id), createdAt: 1, isSeeded: false, owner: OWNER, ...over })
    const registry = await device(new MemorySyncNetwork().device(), [
      header('group', { project: 'p-1' }),
      header('last', { project: 'p-1' }),
      header('private', { owner: 'owner-b' }),
    ])
    const ctx = contexts.at(-1)!
    const alice = await registry.createVirtual('Plan', OWNER)
    const bob = await registry.createVirtual('Plan', 'owner-b')
    const linked = new Set<string>([alice.id, bob.id])
    ctx.on('workspace/shared-project', workspaceId => linked.has(workspaceId) ? 'p-1' : undefined)
    await until(() => registry.projectSessionIds('p-1').length === 2 ? true : undefined, 'the indexed headers')
    await bob.attachSession(SessionId('group'))
    await bob.attachSession(SessionId('private'))
    await alice.attachSession(SessionId('last'))
    // The registry publishes the very objects its callers write through.
    expect(registry.get(bob.id)?.sessionIds).toEqual([SessionId('private'), SessionId('group')])

    await registry.delete(bob.id)
    expect(registry.archivedSessionIds).toEqual([SessionId('private')])

    // The project's last copy here archives its chats as any workspace does, so they stay findable.
    linked.delete(bob.id)
    await registry.delete(alice.id)
    expect(registry.archivedSessionIds).toEqual([SessionId('private'), SessionId('last')])
  })
})

describe('the Trash of a device that was away', () => {
  const FIFTEEN_DAYS = 15 * 86_400_000

  it('does not delete a workspace another device restored, and deletes one that stayed in the Trash', async () => {
    const network = new MemorySyncNetwork()
    const phone = await device(network.device())
    const pool = new MemoryMediaPool()
    const laptopSync = network.device()
    const laptop = await device(laptopSync, [], false, [], {}, pool)
    const restored = await phone.create(await folder('restored'), 'Restored', OWNER)
    const gone = await phone.create(await folder('gone'), 'Gone', OWNER)
    await phone.trashWorkspace(restored.id)
    await phone.trashWorkspace(gone.id)
    const onLaptop = (id: WorkspaceId) => laptop.list().find(workspace => workspace.id === id)
    await until(() => onLaptop(restored.id)?.trashedAt !== undefined && onLaptop(gone.id)?.trashedAt !== undefined ? true : undefined, 'both in the Trash')
    laptopSync.setState('offline')
    await phone.restoreWorkspace(restored.id)

    // The laptop starts again after the days ran out, at first without a connection.
    const real = Date.now
    Date.now = () => real() + FIFTEEN_DAYS
    try {
      const started = await device(laptopSync, [], false, [], {}, pool)
      const sweep = () => (started as unknown as { sweepTrash: () => Promise<void> }).sweepTrash()
      await sweep()
      expect(titles(started)).toEqual(expect.arrayContaining(['Restored', 'Gone']))
      laptopSync.catchingUp = true
      laptopSync.setState('online')
      await sweep()
      expect(titles(started)).toContain('Gone')
      laptopSync.catchingUp = false
      await sweep()
      await until(() => titles(started).includes('Gone') ? undefined : true, 'the expired workspace gone')
      expect(started.list().find(workspace => workspace.id === restored.id)?.trashedAt).toBeUndefined()
      expect(titles(phone)).toContain('Restored')
    } finally {
      Date.now = real
    }
  })

  it('restores an item another device with a clock ahead of this one moved to the Trash', async () => {
    const network = new MemorySyncNetwork()
    const desktop = await device(network.device())
    const phoneSync = network.device()
    const phone = await device(phoneSync)
    const workspace = await desktop.create(await folder('ahead'), 'Ahead', OWNER)
    await until(() => titles(phone).includes('Ahead') ? true : undefined, 'the workspace on the phone')
    const real = Date.now
    Date.now = () => real() + 300_000
    await desktop.trashWorkspace(workspace.id).finally(() => { Date.now = real })
    await until(() => phone.list().find(entry => entry.id === workspace.id)?.trashedAt, 'the Trash on the phone')
    await phone.restoreWorkspace(workspace.id)
    await until(() => desktop.list().find(entry => entry.id === workspace.id)?.trashedAt === undefined ? true : undefined, 'the restore on the desktop')
    // Back to the Trash: the mark counts as later than the restore it replaces, on devices of every build.
    const marks = (await phoneSync.asSync().openDocument(OWNER, 'workspaces/2')).doc.getMap<{ trashed: boolean; at: number }>('trashedWorkspaces')
    const restoredAt = marks.get(workspace.id)?.at ?? 0
    await phone.trashWorkspace(workspace.id)
    await until(() => desktop.list().find(entry => entry.id === workspace.id)?.trashedAt, 'the Trash on the desktop again')
    expect(marks.get(workspace.id)).toEqual({ trashed: true, at: restoredAt + 1 })
  })

  it('opens with the later of the marks two devices made while apart, though the other one hid it before it opened', async () => {
    const network = new MemorySyncNetwork()
    const devices = [network.device(), network.device()] as const
    const open = async (device: MemorySyncDevice, client: number): Promise<Doc> => {
      const { doc } = await device.asSync().openDocument(OWNER, 'workspaces/2')
      doc.clientID = client
      return doc
    }
    const [later, earlier] = [await open(devices[0], 1), await open(devices[1], 2)]
    for (const device of devices) device.setState('offline')
    later.getMap('trashed').set('chat', { trashed: false, at: 2000 })
    later.getMap('archived').set('chat', { archived: false, at: 2000 })
    earlier.getMap('trashed').set('chat', { trashed: true, at: 1000 })
    earlier.getMap('archived').set('chat', { archived: true, at: 1000 })
    for (const device of devices) device.setState('online')
    expect(later.getMap('trashed').get('chat')).toEqual({ trashed: true, at: 1000 })

    const ctx = new Context()
    contexts.push(ctx)
    ctx.provide('sync', devices[0].asSync())
    const opened = new WorkspaceSync(ctx, () => {}, () => {})
    expect((await opened.trashMarks(OWNER))?.sessions.get('chat')).toEqual({ trashed: false, at: 2000 })
    expect((await opened.archiveMarks(OWNER))?.get('chat')).toBe(false)
    expect(earlier.getMap('trashed').get('chat')).toEqual({ trashed: false, at: 2000 })
  })
})

describe('a project renamed or deleted on devices that are apart', () => {
  /** Two devices that hold one project; `writers` orders their document writer ids, which settle concurrent Yjs writes. */
  async function pair(writers: readonly [number, number]) {
    const network = new MemorySyncNetwork()
    const syncs = [network.device(), network.device()] as const
    const docs: Doc[] = []
    for (const [index, sync] of syncs.entries()) {
      const { doc } = await sync.asSync().openDocument(OWNER, 'workspaces/2')
      doc.clientID = writers[index] ?? 0
      docs.push(doc)
    }
    const [a, b] = [await device(syncs[0]), await device(syncs[1])]
    const { id } = await a.create(await folder('apart'), 'Original', OWNER)
    await until(() => titles(b).includes('Original') ? true : undefined, 'the project on the second device')
    const rename = async (registry: WorkspaceRegistry, title: string): Promise<void> => {
      await registry.list().find(workspace => workspace.id === id)?.setTitle(title)
      const sync = syncs[registry === a ? 0 : 1].asSync()
      const { doc } = await sync.openDocument(OWNER, 'workspaces/2')
      await until(() => doc.getMap<{ title?: string }>('records').get(id)?.title === title ? true : undefined, `the published title ${title}`)
    }
    const remove = async (registry: WorkspaceRegistry): Promise<void> => {
      await registry.delete(id)
      const { doc } = await syncs[registry === a ? 0 : 1].asSync().openDocument(OWNER, 'workspaces/2')
      await until(() => doc.getMap<{ removed?: boolean }>('records').get(id)?.removed, 'the published removal')
    }
    const apart = async (work: () => Promise<void>): Promise<void> => {
      for (const sync of syncs) sync.setState('offline')
      await work()
      for (const sync of syncs) sync.setState('online')
    }
    const later = (): Promise<void> => new Promise((resolve) => { setTimeout(resolve, 3) })
    return { a, b, id, rename, remove, apart, later }
  }

  it('shows the last title everywhere when an earlier one came from a device with its clock ahead', async () => {
    const { a, b, rename } = await pair([1, 2])
    const real = Date.now
    const RealDate = Date
    // `new Date()` and `Date.now()` both read the clock of the device that renames.
    globalThis.Date = class extends RealDate {
      constructor(...args: [] | [string | number]) { super(args[0] ?? real() + 300_000) }
      static override now(): number { return real() + 300_000 }
    } as DateConstructor
    await rename(a, 'First').finally(() => { globalThis.Date = RealDate })
    await until(() => titles(b).includes('First') ? true : undefined, 'the first title on the second device')
    await rename(b, 'Second')
    await until(() => titles(a).includes('Second') ? true : undefined, 'the second title on the first device')
    expect(titles(b)).toEqual(['Second'])
  })

  it.each([[1, 2], [2, 1]] as const)('keeps the later of two titles, with writer ids %i and %i', async (...writers) => {
    const { a, b, rename, apart, later } = await pair(writers)
    await apart(async () => {
      await rename(b, 'Earlier')
      await later()
      await rename(a, 'Later')
    })
    await until(() => titles(b).includes('Later') ? true : undefined, 'the later title on the second device')
    expect(titles(a)).toEqual(['Later'])
  })

  it.each([[1, 2], [2, 1]] as const)('does not bring back a project deleted after a rename elsewhere, with writer ids %i and %i', async (...writers) => {
    const { a, b, rename, remove, apart, later } = await pair(writers)
    await apart(async () => {
      await rename(b, 'Renamed')
      await later()
      await remove(a)
    })
    await until(() => titles(b).length === 0 ? true : undefined, 'the removal on the second device')
    expect(titles(a)).toEqual([])
  })

  it.each([[1, 2], [2, 1]] as const)('keeps a project renamed after it was deleted elsewhere, with writer ids %i and %i', async (...writers) => {
    const { a, b, rename, remove, apart, later } = await pair(writers)
    await apart(async () => {
      await remove(a)
      await later()
      await rename(b, 'Still used')
    })
    await until(() => titles(a).includes('Still used') ? true : undefined, 'the project on the first device')
    expect(titles(b)).toEqual(['Still used'])
  })

  it('writes neither a removed project nor an earlier title over what arrived and is not stored here yet', async () => {
    const network = new MemorySyncNetwork()
    const ctx = new Context()
    contexts.push(ctx)
    ctx.provide('sync', network.device().asSync())
    const mirror = new WorkspaceSync(ctx, () => {}, () => {})
    const stale = (id: string) => ({
      id: id as WorkspaceId, title: 'Before', owner: OWNER, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
    })
    const { doc } = await network.device().asSync().openDocument(OWNER, 'workspaces/2')
    await mirror.attach(OWNER)
    const removal = { removed: true, title: 'Before', updatedAt: '2026-01-02T00:00:00.000Z' }
    doc.getMap('records').set('deleted', removal)
    doc.getMap('records').set('renamed', { ...stale('renamed'), id: undefined, title: 'After', updatedAt: '2026-01-02T00:00:00.000Z' })
    await mirror.publish(OWNER, { records: [stale('deleted'), stale('renamed')], order: ['deleted', 'renamed'] as WorkspaceId[] })
    expect(doc.getMap('records').get('deleted')).toEqual(removal)
    expect(doc.getMap<{ title: string }>('records').get('renamed')?.title).toBe('After')
  })
})
