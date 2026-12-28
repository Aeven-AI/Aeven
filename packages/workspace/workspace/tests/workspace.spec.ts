import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { Context, Service } from '@deepseek-ai/cordis'
import Storage from '@aeven/storage'
import type { StorageBackend } from '@aeven/storage'
import { DomainFacility } from '@aeven/storage-domain'
import type { DomainChanged } from '@aeven/storage-domain'
import SessionStore, { SessionId } from '@aeven/session'
import type { SessionHeader } from '@aeven/session'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import WorkspaceRegistry, {
  DEFAULT_DEFAULT_WORKSPACE_TITLE,
  WorkspaceDefaultImmutableError,
  WorkspaceId,
  WorkspaceMoveInvalidError,
  WorkspaceOrderInvalidError,
} from '../src/index.ts'
import type { WorkspaceDomainState, WorkspaceRecord } from '../src/index.ts'
import { defaultWorkspaceTitle, fullyQualifiedWorkspacePath } from '../src/paths.ts'

const DOMAIN_VERSION = 2

const header = (id: string, cwd?: string, createdAt = 0): SessionHeader => ({
  version: 0,
  id: SessionId(id),
  createdAt,
  isSeeded: false,
  ...(cwd === undefined ? {} : { cwd }),
})

interface HarnessOptions {
  pool?: MemoryMediaPool
  sessions?: SessionHeader[]
  liveSessions?: SessionHeader[]
  sessionStore?: boolean
  backend?: StorageBackend
  /**
   * Registry configuration. Seeding is off by default here: these cases assert
   * the registry's own semantics, and an unasked-for built-in workspace would
   * add a row and four durable writes to every expectation. The seeding
   * behaviour has its own suite below and asks for it explicitly.
   */
  config?: { seedDefaultWorkspace?: boolean; defaultWorkspaceTitle?: string }
  /** Runs on the assembled context immediately before the registry mounts. */
  beforeRegistry?: (ctx: Context) => void
}

/** Boot the real storage/domain/registry composition over controllable header-only peers. */
async function harness(options: HarnessOptions = {}) {
  const pool = options.pool ?? new MemoryMediaPool()
  const ctx = new Context()
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', options.backend ?? new MemoryStorageBackend(pool))
  const facility = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', facility)
  ctx.provide('storageDomain', facility)

  let listed = options.sessions ?? []
  const list = vi.fn(async () => listed)
  const load = vi.fn(() => { throw new Error('event bodies must not be loaded') })
  const inspect = vi.fn(() => { throw new Error('event bodies must not be inspected') })
  /** One session read where it is stored, as the registry reads a header it has not seen. */
  const snapshot = async (id: SessionId) => {
    const header = listed.find(candidate => candidate.id === id)
    return header === undefined ? undefined : { header, revision: 'r1' }
  }
  ctx.provide('sessionPersistence', { list, snapshot, load, inspect } as never)

  if (options.sessionStore === true) {
    await ctx.plugin(SessionStore)
  } else if (options.liveSessions !== undefined) {
    const live = new Map(options.liveSessions.map(meta => [meta.id, { header: meta }]))
    ctx.provide('sessions', {
      get: (id: SessionId) => live.get(id),
      list: () => [...live.values()],
    } as never)
  }

  const changes: DomainChanged[] = []
  ctx.on('domain/changed', (change) => { changes.push(change) })
  options.beforeRegistry?.(ctx)
  const fiber = await ctx.plugin(WorkspaceRegistry, {
    seedDefaultWorkspace: false,
    ...options.config,
  })
  const initChanges = [...changes]
  changes.length = 0
  return {
    ctx,
    fiber,
    pool,
    registry: ctx.workspaceRegistry,
    changes,
    initChanges,
    list,
    load,
    inspect,
    setSessions: (headers: SessionHeader[]) => { listed = headers },
  }
}

/** Boot only the storage side, for dependency-pending and startup-failure cases. */
async function storageContext(pool: MemoryMediaPool, backend: StorageBackend = new MemoryStorageBackend(pool)) {
  const ctx = new Context()
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', backend)
  const facility = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', facility)
  ctx.provide('storageDomain', facility)
  return ctx
}

/** Backend wrapper that injects one selected bootstrap write failure. */
function selectiveFailureBackend(
  pool: MemoryMediaPool,
  failure: { putAt?: number; deleteAt?: number; globalAt?: number | readonly number[] },
): StorageBackend {
  const inner = new MemoryStorageBackend(pool)
  let puts = 0
  let deletes = 0
  let globals = 0
  return {
    kv: {
      open: async (descriptor) => {
        const unit = await inner.kv.open(descriptor)
        return {
          loadAll: () => unit.loadAll(),
          putRecord: async (table, key, value) => {
            puts += 1
            if (puts === failure.putAt) throw new Error('selected bootstrap put failure')
            await unit.putRecord(table, key, value)
          },
          deleteRecord: async (table, key) => {
            deletes += 1
            if (deletes === failure.deleteAt) throw new Error('selected rollback delete failure')
            await unit.deleteRecord(table, key)
          },
          setGlobal: async (value) => {
            globals += 1
            const failAt = Array.isArray(failure.globalAt) ? failure.globalAt : [failure.globalAt]
            if (failAt.includes(globals)) throw new Error('selected bootstrap marker failure')
            await unit.setGlobal(value)
          },
          close: () => unit.close(),
        }
      },
    },
    close: () => inner.close(),
  }
}

function record(path: string, sessionIds: string[], createdAt = '2026-07-24T00:00:00.000Z'): WorkspaceRecord {
  return {
    kind: 'folder',
    path,
    title: basename(path),
    sessionIds: sessionIds.map(SessionId),
    createdAt,
    updatedAt: createdAt,
  }
}

/**
 * A durable record with no directory binding — the shape the built-in Chats
 * workspace will use. Written without `path` at all rather than with an
 * explicit `undefined`, so the fixture proves the optional field parses when
 * the key is absent, exactly as a synced or freshly seeded record would.
 */
function virtualRecord(title: string, sessionIds: string[], createdAt = '2026-07-24T00:00:00.000Z'): WorkspaceRecord {
  return {
    kind: 'virtual',
    title,
    sessionIds: sessionIds.map(SessionId),
    createdAt,
    updatedAt: createdAt,
  }
}

/**
 * Media written before archivedSessionIds existed omit the field; keeping the
 * fixtures in that shape continuously proves the schema default upgrades them.
 */
type StoredDomainState = Omit<WorkspaceDomainState, 'archivedSessionIds' | 'trashedSessions'>
  & Partial<Pick<WorkspaceDomainState, 'archivedSessionIds' | 'trashedSessions'>>

function storedPool(
  entries: Array<[string, WorkspaceRecord]>,
  state: StoredDomainState,
): MemoryMediaPool {
  const pool = new MemoryMediaPool()
  pool.versions.set('workspace', DOMAIN_VERSION)
  pool.media.set('workspace', {
    tables: new Map([['workspaces', new Map<string, unknown>(entries)]]),
    global: state,
  })
  return pool
}

function storedRecord(pool: MemoryMediaPool, id: string): WorkspaceRecord {
  return pool.media.get('workspace')!.tables.get('workspaces')!.get(id) as WorkspaceRecord
}

function storedState(pool: MemoryMediaPool): WorkspaceDomainState {
  return pool.media.get('workspace')!.global as WorkspaceDomainState
}

let base: string
const tempDirs: string[] = []

async function makeDir(name: string): Promise<string> {
  base ??= await realpath(await mkdtemp(join(tmpdir(), 'avn-workspace-')))
  if (tempDirs.length === 0) tempDirs.push(base)
  const dir = join(base, name)
  await mkdir(dir, { recursive: true })
  return dir
}

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true })
  base = undefined as never
})

describe('WorkspaceRegistry lifecycle and bootstrap', () => {
  it('stays pending without sessionPersistence and never opens or marks the domain', async () => {
    const pool = new MemoryMediaPool()
    const ctx = await storageContext(pool)
    const fiber = await ctx.plugin(WorkspaceRegistry, { seedDefaultWorkspace: false })
    expect(ctx.get('workspaceRegistry')).toBeUndefined()
    expect(pool.media.has('workspace')).toBe(false)

    const list = vi.fn(async () => [] as SessionHeader[])
    ctx.provide('sessionPersistence', { list } as never)
    await fiber.await()
    expect(ctx.workspaceRegistry.list()).toEqual([])
    expect(list).toHaveBeenCalledTimes(1)
    expect(storedState(pool)).toEqual({ initialized: true, workspaceIds: [], archivedSessionIds: [], trashedSessions: {} })
  })

  it('bootstraps once from list headers only, in workspace/session createdAt order', async () => {
    const older = await makeDir('older')
    const newer = await makeDir('newer')
    const alias = join(base, 'older-link')
    const plain = join(base, 'plain.txt')
    await symlink(older, alias)
    await writeFile(plain, 'not a directory')
    const missing = join(base, 'missing')
    const result = await harness({
      sessions: [
        header('older-first', older, 100),
        header('newer-only', newer, 500),
        header('older-latest', alias, 300),
        header('no-cwd', undefined, 900),
        header('missing-dir', missing, 800),
        header('plain-file', plain, 700),
      ],
    })

    expect(result.list).toHaveBeenCalledTimes(1)
    expect(result.load).not.toHaveBeenCalled()
    expect(result.inspect).not.toHaveBeenCalled()
    expect(result.registry.list().map(workspace => workspace.path)).toEqual([newer, older])
    expect(result.registry.list().map(workspace => workspace.sessionIds)).toEqual([
      ['newer-only'],
      ['older-latest', 'older-first'],
    ])
    expect(storedState(result.pool)).toEqual({
      initialized: true,
      workspaceIds: result.registry.list().map(workspace => workspace.id),
      archivedSessionIds: [],
      trashedSessions: {},
    })
  })

  it('breaks equal bootstrap timestamps by session id and canonical path', async () => {
    const first = await makeDir('tie-first')
    const second = await makeDir('tie-second')
    const result = await harness({
      sessions: [
        header('z-session', first, 100),
        header('a-session', first, 100),
        header('second-session', second, 100),
      ],
    })
    expect(new Set(result.registry.list().map(workspace => workspace.path))).toEqual(new Set([first, second]))
    expect(result.registry.list().find(workspace => workspace.path === first)!.sessionIds)
      .toEqual(['a-session', 'z-session'])
  })

  it('does not rerun bootstrap for a genuinely initialized empty registry', async () => {
    const late = await makeDir('late-cwd-only')
    const pool = new MemoryMediaPool()
    const first = await harness({ pool, sessions: [] })
    expect(first.list).toHaveBeenCalledTimes(1)
    await first.fiber.dispose()

    const second = await harness({ pool, sessions: [header('late', late, 100)] })
    // The listing starts while the domain opens; an initialized registry leaves its headers unread.
    expect(second.registry.list()).toEqual([])
    expect(storedState(pool)).toEqual({ initialized: true, workspaceIds: [], archivedSessionIds: [], trashedSessions: {} })
  })

  it('reuses partial records after a bootstrap record write fails', async () => {
    const firstDir = await makeDir('partial-first')
    const secondDir = await makeDir('partial-second')
    const sessions = [header('first', firstDir, 200), header('second', secondDir, 100)]
    const pool = new MemoryMediaPool()
    await expect(harness({
      pool,
      sessions,
      backend: selectiveFailureBackend(pool, { putAt: 2 }),
    })).rejects.toThrow(/selected bootstrap put failure/)
    expect(pool.media.get('workspace')!.tables.get('workspaces')!.size).toBe(1)
    expect(pool.media.get('workspace')!.global).toBeNull()

    const retried = await harness({ pool, sessions })
    expect(retried.registry.list()).toHaveLength(2)
    expect(pool.media.get('workspace')!.tables.get('workspaces')!.size).toBe(2)
    expect(storedState(pool).initialized).toBe(true)
  })

  it('reuses durable order when the final initialized marker write fails', async () => {
    const dir = await makeDir('marker-retry')
    const sessions = [header('session', dir, 100)]
    const pool = new MemoryMediaPool()
    await expect(harness({
      pool,
      sessions,
      backend: selectiveFailureBackend(pool, { globalAt: 2 }),
    })).rejects.toThrow(/selected bootstrap marker failure/)
    expect(storedState(pool)).toMatchObject({ initialized: false })
    expect(storedState(pool).workspaceIds).toHaveLength(1)

    const retried = await harness({ pool, sessions })
    expect(retried.registry.list()).toHaveLength(1)
    expect(pool.media.get('workspace')!.tables.get('workspaces')!.size).toBe(1)
    expect(storedState(pool).initialized).toBe(true)
  })

  it('merges partial records and leaves an already-accounted cwd drift ungrouped', async () => {
    const owned = await makeDir('partial-owned')
    const prior = await makeDir('partial-prior')
    const drifted = await makeDir('partial-drifted')
    const ownedId = WorkspaceId('00000000-0000-4000-8000-000000000010')
    const priorId = WorkspaceId('00000000-0000-4000-8000-000000000011')
    const pool = storedPool(
      [
        [ownedId, record(owned, ['old'], '2026-07-24T00:00:00.000Z')],
        [priorId, record(prior, ['drift'], '2026-07-23T00:00:00.000Z')],
      ],
      { initialized: false, workspaceIds: [] },
    )
    const result = await harness({
      pool,
      sessions: [header('new', owned, 200), header('old', owned, 100), header('drift', drifted, 300)],
    })
    expect(result.registry.list().map(workspace => workspace.id)).toContain(ownedId)
    expect(result.registry.get(ownedId)!.sessionIds).toEqual(['new', 'old'])
    expect(result.registry.list().some(workspace => workspace.path === drifted)).toBe(false)
  })

  it('orders headerless partial records by prior order, then stable id', async () => {
    const first = await makeDir('fallback-first')
    const second = await makeDir('fallback-second')
    const firstId = WorkspaceId('00000000-0000-4000-8000-000000000020')
    const secondId = WorkspaceId('00000000-0000-4000-8000-000000000021')
    const entries: Array<[string, WorkspaceRecord]> = [
      [secondId, record(second, [], '2026-07-24T00:00:00.000Z')],
      [firstId, record(first, [], '2026-07-24T00:00:00.000Z')],
    ]
    const prior = await harness({
      pool: storedPool(entries, { initialized: false, workspaceIds: [secondId, firstId] }),
    })
    expect(prior.registry.list().map(workspace => workspace.id)).toEqual([secondId, firstId])

    const byId = await harness({
      pool: storedPool(entries, { initialized: false, workspaceIds: [] }),
    })
    expect(byId.registry.list().map(workspace => workspace.id)).toEqual([firstId, secondId])
  })

  it('prepares a new workspace before any reader sees it, and makes none when that fails', async () => {
    const dir = await makeDir('prepared')
    const { registry } = await harness()
    await expect(registry.create(dir, 'Refused', undefined, async () => { throw new Error('no link') })).rejects.toThrow('no link')
    expect(registry.list()).toEqual([])

    const seen: unknown[] = []
    const made = await registry.create(dir, 'Prepared', undefined, async (id) => { seen.push(id, registry.list().length) })
    expect(seen).toEqual([made.id, 0])
    // The directory's workspace exists already, so the call prepares that one.
    const again = await registry.createHidden(dir, undefined as never, async (id) => { seen.push(id) })
    expect(again.id).toBe(made.id)
    expect(seen).toEqual([made.id, 0, made.id])
  })

  it('closes its domain on disposal and reloads the persisted stable order', async () => {
    const dir = await makeDir('replug')
    const result = await harness()
    const first = await result.registry.create(dir)
    await result.fiber.dispose()
    const nextFiber = await result.ctx.plugin(WorkspaceRegistry, { seedDefaultWorkspace: false })
    expect(result.ctx.workspaceRegistry.list().map(workspace => workspace.id)).toEqual([first.id])
    await nextFiber.dispose()
  })
})

describe('WorkspaceRegistry create and lookup', () => {
  it('accepts fully qualified roots and directories without accepting drive-relative paths', () => {
    expect(fullyQualifiedWorkspacePath('C:\\', 'win32')).toBe(true)
    expect(fullyQualifiedWorkspacePath('C:\\work', 'win32')).toBe(true)
    expect(fullyQualifiedWorkspacePath('\\\\server\\share', 'win32')).toBe(true)
    expect(defaultWorkspaceTitle('C:\\', 'win32')).toBe('C:\\')
    expect(defaultWorkspaceTitle('C:\\work', 'win32')).toBe('work')
    expect(defaultWorkspaceTitle('\\\\server\\share', 'win32')).toBe('share')
    expect(fullyQualifiedWorkspacePath('C:', 'win32')).toBe(false)
    expect(fullyQualifiedWorkspacePath('C:work', 'win32')).toBe(false)
    expect(fullyQualifiedWorkspacePath('\\work', 'win32')).toBe(false)
    expect(fullyQualifiedWorkspacePath('.', 'win32')).toBe(false)
    expect(fullyQualifiedWorkspacePath('/', 'linux')).toBe(true)
    expect(fullyQualifiedWorkspacePath('/work', 'darwin')).toBe(true)
    expect(defaultWorkspaceTitle('/', 'linux')).toBe('/')
    expect(defaultWorkspaceTitle('/work', 'darwin')).toBe('work')
    expect(fullyQualifiedWorkspacePath('work', 'linux')).toBe(false)
  })

  it('creates newest-first and idempotently reuses a canonical path without retitling', async () => {
    const firstDir = await makeDir('first')
    const secondDir = await makeDir('second')
    const alias = join(base, 'first-link')
    await symlink(firstDir, alias)
    const { registry, pool } = await harness()
    const first = await registry.create(firstDir, 'Original')
    const second = await registry.create(secondDir)
    const reused = await registry.create(alias, 'Ignored')
    expect(reused).toBe(first)
    expect(first.title).toBe('Original')
    expect(registry.list()).toEqual([second, first])
    expect(storedState(pool).workspaceIds).toEqual([second.id, first.id])
    expect(await registry.resolveByPath(alias)).toBe(first)
    expect(await registry.resolveByPath(await makeDir('unowned'))).toBeUndefined()
  })

  it('serializes concurrent same-path creates into one entity', async () => {
    const dir = await makeDir('concurrent')
    const { registry, pool } = await harness()
    const [left, right] = await Promise.all([
      registry.create(dir, 'Winner'),
      registry.create(dir, 'Loser'),
    ])
    expect(left).toBe(right)
    expect(registry.list()).toEqual([left])
    expect(pool.media.get('workspace')!.tables.get('workspaces')!.size).toBe(1)
  })

  it('allows a duplicate display name on a different canonical path', async () => {
    const firstDir = await makeDir('named-first')
    const secondDir = await makeDir('named-second')
    const { registry } = await harness()
    const first = await registry.create(firstDir, 'Shared')
    const second = await registry.create(secondDir, 'Shared')
    expect(first.title).toBe('Shared')
    expect(second.title).toBe('Shared')
    expect(registry.list()).toEqual([second, first])
  })

  it('rejects nonexistent and non-directory paths without changing order', async () => {
    const parent = await makeDir('invalid')
    const file = join(parent, 'plain.txt')
    await writeFile(file, 'file')
    const { registry } = await harness()
    await expect(registry.create(join(parent, 'missing'))).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(registry.create(file)).rejects.toThrow(/not a directory/)
    await expect(registry.resolveByPath(join(parent, 'missing'))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(registry.list()).toEqual([])
  })

  it('rejects a resolvable relative path instead of adopting it from the Host cwd', async () => {
    const { registry } = await harness()
    const fromHostCwd = '.'
    await expect(registry.create(fromHostCwd)).rejects.toThrow(/fully qualified/)
    await expect(registry.resolveByPath(fromHostCwd)).rejects.toThrow(/fully qualified/)
    expect(registry.list()).toEqual([])
  })

  it('rolls back the provisional cache when the record write fails', async () => {
    const dir = await makeDir('write-failure')
    const pool = new MemoryMediaPool()
    const result = await harness({
      pool,
      backend: selectiveFailureBackend(pool, { putAt: 1 }),
    })
    await expect(result.registry.create(dir)).rejects.toThrow(/selected bootstrap put failure/)
    expect(result.registry.list()).toEqual([])
    expect(await result.registry.create(dir)).toBeDefined()
  })

  it('does not publish a Workspace when its pending marker cannot be written', async () => {
    const dir = await makeDir('pending-marker-write-failure')
    const pool = new MemoryMediaPool()
    const result = await harness({
      pool,
      backend: selectiveFailureBackend(pool, { globalAt: 2 }),
    })
    await expect(result.registry.create(dir)).rejects.toThrow(/selected bootstrap marker failure/)
    expect(result.registry.list()).toEqual([])
    expect(pool.media.get('workspace')!.tables.get('workspaces')?.size ?? 0).toBe(0)
  })

  it('rolls back a record when registry-order persistence fails', async () => {
    const dir = await makeDir('order-write-failure')
    const pool = new MemoryMediaPool()
    const result = await harness({
      pool,
      backend: selectiveFailureBackend(pool, { globalAt: 3 }),
    })
    await expect(result.registry.create(dir)).rejects.toThrow(/marker failure/)
    expect(result.registry.list()).toEqual([])
    expect(pool.media.get('workspace')!.tables.get('workspaces')!.size).toBe(0)
  })

  it('reports both order and rollback failures while retaining the recoverable record', async () => {
    const dir = await makeDir('rollback-write-failure')
    const pool = new MemoryMediaPool()
    const result = await harness({
      pool,
      backend: selectiveFailureBackend(pool, { globalAt: 3, deleteAt: 1 }),
    })
    await expect(result.registry.create(dir)).rejects.toBeInstanceOf(AggregateError)
    expect(pool.media.get('workspace')!.tables.get('workspaces')!.size).toBe(1)
  })

  it('reports a record write and pending-marker rollback failure together', async () => {
    const dir = await makeDir('record-marker-rollback-failure')
    const pool = new MemoryMediaPool()
    const result = await harness({
      pool,
      backend: selectiveFailureBackend(pool, { putAt: 1, globalAt: 3 }),
    })
    await expect(result.registry.create(dir)).rejects.toBeInstanceOf(AggregateError)
    expect(storedState(pool)).toMatchObject({
      pendingMutation: { operation: 'create' },
    })
  })

  it('reports an order write and pending-marker rollback failure together', async () => {
    const dir = await makeDir('order-marker-rollback-failure')
    const pool = new MemoryMediaPool()
    const result = await harness({
      pool,
      backend: selectiveFailureBackend(pool, { globalAt: [3, 4] }),
    })
    await expect(result.registry.create(dir)).rejects.toBeInstanceOf(AggregateError)
    expect(storedState(pool)).toMatchObject({
      pendingMutation: { operation: 'create' },
    })
  })

  it('deletes only the registration and leaves its directory and session headers untouched', async () => {
    const dir = await makeDir('delete-registration')
    const result = await harness({ sessions: [header('kept-session', dir)] })
    const workspace = await result.registry.create(dir)
    await workspace.attachSession(SessionId('kept-session'))

    await expect(result.registry.delete(workspace.id)).resolves.toBe(true)
    await expect(result.registry.delete(workspace.id)).resolves.toBe(false)
    expect(result.registry.get(workspace.id)).toBeUndefined()
    expect(result.registry.list()).toEqual([])
    // The sessions the registration still held are archived, so they do not
    // reappear as unassigned; their directory and headers are untouched.
    expect(storedState(result.pool)).toEqual({
      initialized: true,
      workspaceIds: [],
      archivedSessionIds: ['kept-session'],
      trashedSessions: {},
    })
    expect(result.pool.media.get('workspace')!.tables.get('workspaces')!.has(workspace.id)).toBe(false)
    await expect(realpath(dir)).resolves.toBe(dir)
    expect(result.list).toHaveBeenCalledTimes(1)
    expect(result.load).not.toHaveBeenCalled()
    expect(result.inspect).not.toHaveBeenCalled()

    const reregistered = await result.registry.create(dir)
    expect(reregistered.id).not.toBe(workspace.id)
    expect(reregistered.path).toBe(dir)
    expect(reregistered.sessionIds).toEqual([])
  })

  it('rolls registry order and cache back when record deletion fails', async () => {
    const dir = await makeDir('delete-rollback')
    const pool = new MemoryMediaPool()
    const result = await harness({
      pool,
      backend: selectiveFailureBackend(pool, { deleteAt: 1 }),
    })
    const workspace = await result.registry.create(dir)

    await expect(result.registry.delete(workspace.id)).rejects.toThrow(/selected rollback delete failure/)
    expect(result.registry.get(workspace.id)).toBe(workspace)
    expect(result.registry.list()).toEqual([workspace])
    expect(storedState(pool).workspaceIds).toEqual([workspace.id])
    expect(storedRecord(pool, workspace.id)).toMatchObject({ path: dir })
  })

  it('commits deletion and leaves a recoverable marker when marker cleanup fails', async () => {
    const dir = await makeDir('delete-marker-cleanup')
    const pool = new MemoryMediaPool()
    const first = await harness({
      pool,
      backend: selectiveFailureBackend(pool, { globalAt: 5 }),
    })
    const workspace = await first.registry.create(dir)

    await expect(first.registry.delete(workspace.id)).resolves.toBe(true)
    expect(first.registry.list()).toEqual([])
    expect(storedState(pool)).toEqual({
      initialized: true,
      workspaceIds: [],
      archivedSessionIds: [],
      trashedSessions: {},
      pendingMutation: { operation: 'delete', workspaceId: workspace.id },
    })
    const reregistered = await first.registry.create(dir)
    expect(reregistered.id).not.toBe(workspace.id)
    expect(storedState(pool)).toEqual({
      initialized: true,
      workspaceIds: [reregistered.id],
      archivedSessionIds: [],
      trashedSessions: {},
    })
    await first.fiber.dispose()

    const restarted = await harness({ pool })
    expect(restarted.registry.list().map(item => item.id)).toEqual([reregistered.id])
  })

  it('keeps the failed deletion unpublished when record and order rollback both fail', async () => {
    const dir = await makeDir('delete-double-failure')
    const pool = new MemoryMediaPool()
    const result = await harness({
      pool,
      backend: selectiveFailureBackend(pool, { deleteAt: 1, globalAt: 5 }),
    })
    const workspace = await result.registry.create(dir)

    await expect(result.registry.delete(workspace.id)).rejects.toBeInstanceOf(AggregateError)
    expect(result.registry.get(workspace.id)).toBeUndefined()
    expect(storedState(pool)).toMatchObject({
      workspaceIds: [],
      pendingMutation: { operation: 'delete', workspaceId: workspace.id },
    })
  })

  it('rejects table access before the registry has started', async () => {
    const dir = await makeDir('unstarted')
    const registry = new WorkspaceRegistry(new Context())
    await expect(registry.create(dir)).rejects.toThrow(/not started/)
    expect(() => registry.list()).toThrow(/not started/)
    const internals = registry as unknown as { requireTable(): unknown }
    expect(() => internals.requireTable()).toThrow(/not started/)
  })
})

describe('Workspace registry ordering', () => {
  it('moves a workspace before an anchor or to the end and restores that order after restart', async () => {
    const firstDir = await makeDir('order-first')
    const secondDir = await makeDir('order-second')
    const thirdDir = await makeDir('order-third')
    const result = await harness()
    const first = await result.registry.create(firstDir)
    const second = await result.registry.create(secondDir)
    const third = await result.registry.create(thirdDir)
    expect(result.registry.list().map(item => item.id)).toEqual([third.id, second.id, first.id])

    await expect(result.registry.insertBefore(first.id, second.id))
      .resolves.toEqual([third.id, first.id, second.id])
    await expect(result.registry.insertBefore(third.id))
      .resolves.toEqual([first.id, second.id, third.id])
    expect(storedState(result.pool).workspaceIds).toEqual([first.id, second.id, third.id])

    const restarted = await harness({ pool: result.pool })
    expect(restarted.registry.list().map(item => item.id)).toEqual([first.id, second.id, third.id])
  })

  it('keeps self-anchored and already-positioned moves write-free and rejects unknown ids', async () => {
    const firstDir = await makeDir('order-noop-first')
    const secondDir = await makeDir('order-noop-second')
    const result = await harness()
    const first = await result.registry.create(firstDir)
    const second = await result.registry.create(secondDir)
    const written = result.changes.length

    await result.registry.insertBefore(second.id, second.id)
    await result.registry.insertBefore(second.id, first.id)
    await result.registry.insertBefore(first.id)
    expect(result.changes).toHaveLength(written)
    expect(result.registry.list().map(item => item.id)).toEqual([second.id, first.id])

    await expect(result.registry.insertBefore(WorkspaceId('missing')))
      .rejects.toBeInstanceOf(WorkspaceOrderInvalidError)
    await expect(result.registry.insertBefore(second.id, WorkspaceId('missing-anchor')))
      .rejects.toMatchObject({ workspaceId: 'missing-anchor' })
    expect(result.changes).toHaveLength(written)
  })
})

describe('Workspace session ordering', () => {
  it('prepends new attaches and keeps repeat attach idempotent', async () => {
    const dir = await makeDir('attach-order')
    const result = await harness()
    result.setSessions([
      header('s1', dir, 1),
      header('s2', dir, 2),
    ])
    const workspace = await result.registry.create(dir)
    await workspace.attachSession(SessionId('s1'))
    await workspace.attachSession(SessionId('s2'))
    expect(workspace.sessionIds).toEqual(['s2', 's1'])
    await workspace.attachSession(SessionId('s1'))
    expect(workspace.sessionIds).toEqual(['s2', 's1'])
    expect(storedRecord(result.pool, workspace.id).sessionIds).toEqual(['s2', 's1'])
  })

  it('reads a session it has not seen where it is stored, without listing every stored session', async () => {
    const dir = await makeDir('attach-unseen')
    const result = await harness()
    const workspace = await result.registry.create(dir)
    // Stored after the registry started, as a conversation another device wrote arrives.
    result.setSessions([header('s1', dir, 1), header('s2', dir, 2)])
    const listings = result.list.mock.calls.length
    await workspace.attachSession(SessionId('s2'))
    expect(workspace.sessionIds).toEqual(['s2'])
    expect(result.list.mock.calls.length).toBe(listings)
  })

  it('moves one id before an anchor or to the end, durably', async () => {
    const dir = await makeDir('insert-before')
    const result = await harness()
    result.setSessions([header('s1', dir, 1), header('s2', dir, 2), header('s3', dir, 3)])
    const workspace = await result.registry.create(dir)
    await workspace.attachSession(SessionId('s1'))
    await workspace.attachSession(SessionId('s2'))
    await workspace.attachSession(SessionId('s3'))
    expect(workspace.sessionIds).toEqual(['s3', 's2', 's1'])

    await workspace.insertSessionBefore(SessionId('s1'), SessionId('s2'))
    expect(workspace.sessionIds).toEqual(['s3', 's1', 's2'])
    await workspace.insertSessionBefore(SessionId('s3'))
    expect(workspace.sessionIds).toEqual(['s1', 's2', 's3'])
    expect(storedRecord(result.pool, workspace.id).sessionIds).toEqual(['s1', 's2', 's3'])
  })

  it('treats self-anchored and already-in-place moves as no-ops without writing', async () => {
    const dir = await makeDir('insert-noop')
    const result = await harness()
    result.setSessions([header('s1', dir, 1), header('s2', dir, 2)])
    const workspace = await result.registry.create(dir)
    await workspace.attachSession(SessionId('s1'))
    await workspace.attachSession(SessionId('s2'))
    const written = result.changes.length

    await workspace.insertSessionBefore(SessionId('s1'), SessionId('s1'))
    await workspace.insertSessionBefore(SessionId('s2'), SessionId('s1'))
    await workspace.insertSessionBefore(SessionId('s1'))
    await workspace.detachSession(SessionId('absent'))
    expect(result.changes).toHaveLength(written)
    expect(workspace.sessionIds).toEqual(['s2', 's1'])
  })

  it('rejects moves naming an unaccounted session or anchor', async () => {
    const dir = await makeDir('insert-invalid')
    const result = await harness()
    result.setSessions([header('s1', dir, 1)])
    const workspace = await result.registry.create(dir)
    await workspace.attachSession(SessionId('s1'))
    const written = result.changes.length

    await expect(workspace.insertSessionBefore(SessionId('ghost')))
      .rejects.toBeInstanceOf(WorkspaceMoveInvalidError)
    await expect(workspace.insertSessionBefore(SessionId('s1'), SessionId('ghost')))
      .rejects.toThrow(/anchor session is not accounted/)
    expect(result.changes).toHaveLength(written)
    expect(workspace.sessionIds).toEqual(['s1'])
  })

  it('validates a lazy live session without requiring it in persistence.list()', async () => {
    const dir = await makeDir('live')
    const result = await harness({ sessions: [], liveSessions: [header('live', dir, 1)] })
    const workspace = await result.registry.create(dir)
    await workspace.attachSession(SessionId('live'))
    expect(workspace.sessionIds).toEqual(['live'])
    expect(result.list).toHaveBeenCalledTimes(1)
  })

  it('rejects mismatched, missing, unresolved, non-directory, and unknown cwd facts', async () => {
    const dir = await makeDir('strict')
    const elsewhere = await makeDir('elsewhere')
    const gone = await makeDir('gone')
    const file = join(base, 'cwd-file')
    await writeFile(file, 'file')
    const result = await harness()
    result.setSessions([
      header('mismatch', elsewhere),
      header('no-cwd'),
      header('gone', gone),
      header('file', file),
    ])
    await rm(gone, { recursive: true })
    const workspace = await result.registry.create(dir)
    await expect(workspace.attachSession(SessionId('mismatch'))).rejects.toThrow(/resolves to/)
    await expect(workspace.attachSession(SessionId('no-cwd'))).rejects.toThrow(/no cwd/)
    await expect(workspace.attachSession(SessionId('gone'))).rejects.toThrow(/does not resolve/)
    await expect(workspace.attachSession(SessionId('file'))).rejects.toThrow(/not a directory/)
    await expect(workspace.attachSession(SessionId('unknown'))).rejects.toThrow(/no such session/)
    expect(workspace.sessionIds).toEqual([])
  })

  it('decides detach/attach membership at domain write-chain slots', async () => {
    const dir = await makeDir('race')
    const result = await harness({ sessions: [header('s1', dir)] })
    const workspace = await result.registry.create(dir)
    await workspace.attachSession(SessionId('s1'))
    const detached = workspace.detachSession(SessionId('s1'))
    const attached = workspace.attachSession(SessionId('s1'))
    await Promise.all([detached, attached])
    expect(workspace.sessionIds).toEqual(['s1'])
  })

})

describe('header-validated membership projection', () => {
  it('requires both candidate id and matching canonical cwd without re-reading on list()', async () => {
    const owned = await makeDir('owned')
    const elsewhere = await makeDir('projection-elsewhere')
    const id = WorkspaceId('00000000-0000-4000-8000-000000000001')
    const pool = storedPool(
      [[id, record(owned, ['good', 'mismatch', 'missing'])]],
      { initialized: true, workspaceIds: [id] },
    )
    const result = await harness({
      pool,
      sessions: [
        header('good', owned),
        header('mismatch', elsewhere),
        header('cwd-only', owned),
      ],
    })
    const workspace = result.registry.list()[0]!
    // `mismatch` and `missing` project nothing. `cwd-only` states a cwd this
    // Workspace owns, so startup admits it instead of leaving it ungrouped.
    expect(workspace.sessionIds).toEqual(['cwd-only', 'good'])
    expect(result.registry.list()[0]!.sessionIds).toEqual(['cwd-only', 'good'])
    expect(result.list).toHaveBeenCalledTimes(1)
    // Admitting `cwd-only` is itself a mutation, so the invalid candidates are
    // pruned durably here rather than waiting for the next write.
    expect(storedRecord(pool, id).sessionIds).toEqual(['cwd-only', 'good'])

    await workspace.setTitle('pruned')
    expect(storedRecord(pool, id).sessionIds).toEqual(['cwd-only', 'good'])
  })

  it('rejects duplicate candidate ownership, duplicate paths, and initialized order drift', async () => {
    const first = await makeDir('corrupt-first')
    const second = await makeDir('corrupt-second')
    const firstId = '00000000-0000-4000-8000-000000000002'
    const secondId = '00000000-0000-4000-8000-000000000003'
    const duplicateSession = storedPool(
      [[firstId, record(first, ['dup'])], [secondId, record(second, ['dup'])]],
      { initialized: true, workspaceIds: [WorkspaceId(firstId), WorkspaceId(secondId)] },
    )
    await expect(harness({ pool: duplicateSession })).rejects.toThrow(/accounted/)

    const duplicatePath = storedPool(
      [[firstId, record(first, [])], [secondId, record(first, [])]],
      { initialized: true, workspaceIds: [WorkspaceId(firstId), WorkspaceId(secondId)] },
    )
    await expect(harness({ pool: duplicatePath })).rejects.toThrow(/claimed/)

    const orphan = storedPool(
      [[firstId, record(first, [])], [secondId, record(second, [])]],
      { initialized: true, workspaceIds: [WorkspaceId(firstId)] },
    )
    await expect(harness({ pool: orphan })).rejects.toThrow(/absent from registry order/)

    const repeated = storedPool(
      [[firstId, record(first, [])]],
      { initialized: true, workspaceIds: [WorkspaceId(firstId), WorkspaceId(firstId)] },
    )
    await expect(harness({ pool: repeated })).rejects.toThrow(/repeats workspace/)

    const missing = storedPool(
      [],
      { initialized: true, workspaceIds: [WorkspaceId(firstId)] },
    )
    await expect(harness({ pool: missing })).rejects.toThrow(/references missing workspace/)
  })

  it('fails list if the durable order and entity cache are externally diverged', async () => {
    const dir = await makeDir('cache-diverged')
    const result = await harness()
    const workspace = await result.registry.create(dir)
    const internals = result.registry as unknown as { entities: Map<WorkspaceId, unknown> }
    internals.entities.delete(workspace.id)
    expect(() => result.registry.list()).toThrow(/references missing workspace/)
  })

  it('recovers only an explicitly marked interrupted create or delete', async () => {
    const createDir = await makeDir('pending-create')
    const deleteDir = await makeDir('pending-delete')
    const createId = WorkspaceId('00000000-0000-4000-8000-000000000004')
    const deleteId = WorkspaceId('00000000-0000-4000-8000-000000000005')

    const interruptedCreate = storedPool(
      [[createId, record(createDir, [])]],
      {
        initialized: true,
        workspaceIds: [],
        pendingMutation: { operation: 'create', workspaceId: createId },
      },
    )
    const createRecovery = await harness({ pool: interruptedCreate })
    expect(createRecovery.registry.list()).toEqual([])
    expect(interruptedCreate.media.get('workspace')!.tables.get('workspaces')!.has(createId)).toBe(false)
    expect(storedState(interruptedCreate)).toEqual({ initialized: true, workspaceIds: [], archivedSessionIds: [], trashedSessions: {} })

    const interruptedDelete = storedPool(
      [[deleteId, record(deleteDir, [])]],
      {
        initialized: true,
        workspaceIds: [],
        pendingMutation: { operation: 'delete', workspaceId: deleteId },
      },
    )
    const deleteRecovery = await harness({ pool: interruptedDelete })
    expect(deleteRecovery.registry.list()).toEqual([])
    expect(interruptedDelete.media.get('workspace')!.tables.get('workspaces')!.has(deleteId)).toBe(false)
    expect(storedState(interruptedDelete)).toEqual({ initialized: true, workspaceIds: [], archivedSessionIds: [], trashedSessions: {} })

    const corruptPending = storedPool(
      [[deleteId, record(deleteDir, [])]],
      {
        initialized: true,
        workspaceIds: [deleteId],
        pendingMutation: { operation: 'delete', workspaceId: deleteId },
      },
    )
    await expect(harness({ pool: corruptPending })).rejects.toThrow(/still present in registry order/)
  })
})

describe('workspace mutation and status', () => {
  it('keeps createdAt stable, advances updatedAt, and preserves snapshot on write failure', async () => {
    const dir = await makeDir('timestamps')
    const result = await harness()
    const workspace = await result.registry.create(dir)
    const createdAt = workspace.createdAt
    expect(workspace.updatedAt).toBe(createdAt)
    await workspace.setTitle('kept')
    expect(workspace.createdAt).toBe(createdAt)
    expect(Date.parse(workspace.updatedAt)).toBeGreaterThanOrEqual(Date.parse(createdAt))
    result.pool.failNextWrites = 1
    await expect(workspace.setTitle('lost')).rejects.toThrow(/injected/)
    expect(workspace.title).toBe('kept')
  })

  it('reports directory disappearance without mutating the workspace', async () => {
    const dir = await makeDir('vanishing')
    const { registry } = await harness()
    const workspace = await registry.create(dir)
    expect(await workspace.status()).toBe('ok')
    await rm(dir, { recursive: true })
    expect(await workspace.status()).toBe('missing-dir')
    await writeFile(dir, 'now a file')
    expect(await workspace.status()).toBe('missing-dir')
    expect(registry.get(workspace.id)).toBe(workspace)
  })
})

describe('registry-global session archive', () => {
  it('archives durably in order, idempotently skips repeats, and leaves accounting untouched', async () => {
    const dir = await makeDir('archive-home')
    const result = await harness({ sessions: [header('kept', dir, 100), header('gone', dir, 200)] })
    const workspace = result.registry.list()[0]!
    expect(result.registry.archivedSessionIds).toEqual([])

    await result.registry.archiveSession(SessionId('gone'))
    expect(result.registry.archivedSessionIds).toEqual(['gone'])
    // Archiving is a display-set write: the workspace account keeps the id.
    expect(workspace.sessionIds).toContain('gone')
    expect(storedState(result.pool).archivedSessionIds).toEqual(['gone'])
    const changesAfterFirst = result.changes.filter(change => change.table === '').length

    await result.registry.archiveSession(SessionId('gone'))
    expect(result.registry.archivedSessionIds).toEqual(['gone'])
    // The idempotent repeat neither rewrites the medium nor emits a change.
    expect(result.changes.filter(change => change.table === '').length).toBe(changesAfterFirst)

    await result.registry.archiveSession(SessionId('kept'))
    expect(result.registry.archivedSessionIds).toEqual(['gone', 'kept'])
  })

  it('accepts unaccounted and live sessions but rejects unknown ids without writing', async () => {
    const dir = await makeDir('archive-strays')
    const live = await makeDir('archive-live')
    const result = await harness({
      sessions: [header('stray', dir, 100)],
      liveSessions: [header('live-only', live, 200)],
    })
    await result.registry.archiveSession(SessionId('stray'))
    await result.registry.archiveSession(SessionId('live-only'))
    expect(result.registry.archivedSessionIds).toEqual(['stray', 'live-only'])

    await expect(result.registry.archiveSession(SessionId('ghost')))
      .rejects.toThrow(/cannot archive session 'ghost'/)
    expect(storedState(result.pool).archivedSessionIds).toEqual(['stray', 'live-only'])
  })

  it('propagates a persistence-listing failure instead of reporting an unknown session', async () => {
    const result = await harness({ sessions: [] })
    result.list.mockRejectedValueOnce(new Error('persistence backend down'))
    // The storage fault is the error — never WorkspaceUnknownSessionError,
    // which the API layer would misreport as session-not-found.
    await expect(result.registry.archiveSession(SessionId('unlisted')))
      .rejects.toThrow(/persistence backend down/)
    expect(storedState(result.pool).archivedSessionIds).toEqual([])
  })

  it('restores the archive set across restarts and defaults it for pre-field media', async () => {
    const dir = await makeDir('archive-restart')
    const pool = new MemoryMediaPool()
    const first = await harness({ pool, sessions: [header('s1', dir, 100)] })
    await first.registry.archiveSession(SessionId('s1'))
    await first.fiber.dispose()

    const second = await harness({ pool, sessions: [header('s1', dir, 100)] })
    expect(second.registry.archivedSessionIds).toEqual(['s1'])
    await second.fiber.dispose()

    // A medium written before the field existed parses through the schema default.
    const legacyId = WorkspaceId('00000000-0000-4000-8000-00000000000a')
    const legacy = storedPool(
      [[legacyId, record(dir, [])]],
      { initialized: true, workspaceIds: [legacyId] },
    )
    const upgraded = await harness({ pool: legacy })
    expect(upgraded.registry.archivedSessionIds).toEqual([])
  })
})

/**
 * A cwd that canonically equals an existing Workspace's path is the one
 * membership fact that survives on its own. The durable record is a whole
 * document a second Host sharing the storage root can replace with a snapshot
 * that never saw these Sessions, so every start and every birth re-derives what
 * that record may have lost.
 */
describe('membership re-derived from cwd', () => {
  it('re-admits a Session the durable record lost, durably', async () => {
    const owned = await makeDir('lost-membership')
    const id = WorkspaceId('00000000-0000-4000-8000-000000000030')
    const pool = storedPool([[id, record(owned, [])]], { initialized: true, workspaceIds: [id] })
    const result = await harness({ pool, sessions: [header('recovered', owned)] })
    expect(result.registry.list()[0]!.sessionIds).toEqual(['recovered'])
    expect(storedRecord(pool, id).sessionIds).toEqual(['recovered'])
  })

  it('adopts a Session announced after startup by its own cwd', async () => {
    const owned = await makeDir('adopt-announced')
    const result = await harness({ sessionStore: true })
    const workspace = await result.registry.create(owned)
    result.ctx.sessions.create(SessionId('late'), { meta: { cwd: owned } })
    await vi.waitFor(() => { expect(workspace.sessionIds).toEqual(['late']) })
    expect(storedRecord(result.pool, workspace.id).sessionIds).toEqual(['late'])
  })

  it('groups only cwds an existing Workspace already owns', async () => {
    const owned = await makeDir('owner-kept')
    const unowned = await makeDir('owner-absent')
    const id = WorkspaceId('00000000-0000-4000-8000-000000000031')
    const result = await harness({
      pool: storedPool([[id, record(owned, [])]], { initialized: true, workspaceIds: [id] }),
      sessions: [header('loose', unowned)],
    })
    expect(result.registry.list()[0]!.sessionIds).toEqual([])
    expect(result.registry.list().some(workspace => workspace.path === unowned)).toBe(false)
  })

  it('adopts an announced Session by its cwd, and leaves unowned and cwd-less ones alone', async () => {
    const owned = await makeDir('adopt-live')
    const unowned = await makeDir('adopt-unowned')
    const canonical = await realpath(owned)
    const result = await harness({ sessionStore: true })
    const workspace = await result.registry.create(owned)

    // Announced inside its owner's cwd: indexed, matched by path, attached.
    result.ctx.sessions.create(SessionId('owned'), { meta: { cwd: canonical } })
    await vi.waitFor(() => { expect(workspace.sessionIds).toEqual(['owned']) })

    // A second Session in the same cwd attaches to the Workspace that already
    // owns the path, ahead of the one already accounted.
    result.ctx.sessions.create(SessionId('owned-too'), { meta: { cwd: canonical } })
    await vi.waitFor(() => { expect(workspace.sessionIds).toEqual(['owned-too', 'owned']) })

    // Announced in a directory no Workspace owns: indexed, and left ungrouped
    // because the product offers no way to belong to a Workspace that does not
    // exist.
    result.ctx.sessions.create(SessionId('unowned'), { meta: { cwd: await realpath(unowned) } })
    // Announced with no cwd at all: nothing to match, so the adoption pass
    // stops before it can reach a Workspace.
    result.ctx.sessions.create(SessionId('cwdless'))
    await new Promise(resolve => setTimeout(resolve, 50))

    expect(result.registry.list().map(entry => entry.path)).toEqual([canonical])
    expect(workspace.sessionIds).toEqual(['owned-too', 'owned'])
    expect(storedRecord(result.pool, workspace.id).sessionIds).toEqual(['owned-too', 'owned'])
    await result.fiber.dispose()
  })

  it('leaves a Session ungrouped when its directory no longer resolves', async () => {
    const owned = await makeDir('adopt-vanished')
    const canonical = await realpath(owned)
    const result = await harness({ sessionStore: true })
    const workspace = await result.registry.create(owned)
    result.ctx.logger.warn = () => {}
    try {
      // The workspace exists on the record but not on the medium, so the
      // adoption pass indexes the Session under "cwd does not resolve" and
      // never reaches a Workspace to attach it to.
      await rm(owned, { recursive: true, force: true })
      result.ctx.sessions.create(SessionId('vanished'), { meta: { cwd: canonical } })
      await new Promise(resolve => setTimeout(resolve, 100))
      expect(workspace.sessionIds).toEqual([])
      expect(storedRecord(result.pool, workspace.id).sessionIds).toEqual([])
    } finally {
      await result.fiber.dispose()
    }
  })

  it('warns and leaves the Session ungrouped when its own attach refuses', async () => {
    const owned = await makeDir('adopt-attach-fails')
    const canonical = await realpath(owned)
    const result = await harness({ sessionStore: true })
    const workspace = await result.registry.create(owned)
    const warnings: string[] = []
    result.ctx.logger.warn = ((value: unknown) => { warnings.push(String(value)) }) as typeof result.ctx.logger.warn
    // The one refusal this path can meet that the startup pass cannot: the
    // attach itself fails after the cwd already resolved. Patching the
    // published entity face leaves the adoption listener's own error handling
    // — the branch under test — as the code that runs.
    const attach = vi.spyOn(workspace, 'attachSession').mockRejectedValue(new Error('attach refused'))
    try {
      result.ctx.sessions.create(SessionId('refused'), { meta: { cwd: canonical } })
      await vi.waitFor(() => {
        expect(warnings.some(warning => warning.includes('by its cwd'))).toBe(true)
      })
      expect(workspace.sessionIds).toEqual([])
    } finally {
      attach.mockRestore()
      await result.fiber.dispose()
    }
  })

  it('warns and keeps a Session ungrouped when its adoption cannot be written', async () => {
    const owned = await makeDir('adopt-fails')
    const canonical = await realpath(owned)
    const id = WorkspaceId('00000000-0000-4000-8000-000000000032')
    // A workspace record already on the medium with no membership, so the one
    // write the startup performs is the adoption — and the domain refuses it.
    const pool = storedPool([[id, record(owned, [])]], { initialized: true, workspaceIds: [id] })
    const warnings: string[] = []
    const result = await harness({
      pool,
      sessions: [header('lost', canonical)],
      backend: selectiveFailureBackend(pool, { putAt: 1 }),
      beforeRegistry: (ctx) => {
        ctx.logger.warn = ((value: unknown) => { warnings.push(String(value)) }) as typeof ctx.logger.warn
      },
    })
    // The refusal is contained: the registry still lists the Workspace and
    // leaves the Session out of it rather than failing to boot.
    expect(result.registry.list().map(workspace => workspace.id)).toEqual([id])
    expect(result.registry.list()[0]!.sessionIds).toEqual([])
    expect(warnings.join('\n')).toContain("could not re-admit session 'lost'")
    await result.fiber.dispose()
  })

  it('re-admits every Session one Workspace lost in one write', async () => {
    const dir = await makeDir('readmit-batch')
    const id = WorkspaceId('00000000-0000-4000-8000-0000000000b1')
    const pool = storedPool([[id, record(dir, ['kept'])]], { initialized: true, workspaceIds: [id] })
    const result = await harness({
      pool,
      sessions: [header('kept', dir, 1), ...[2, 3, 4].map(at => header(`lost-${String(at)}`, dir, at))],
    })
    expect(storedRecord(pool, id).sessionIds).toEqual(['lost-4', 'lost-3', 'lost-2', 'kept'])
    expect(result.initChanges.filter(change => change.table === 'workspaces')).toHaveLength(1)
  })

  it('re-admits lost memberships oldest-first, so the newest Session ends up on top', async () => {
    const older = await makeDir('readmit-older')
    const newer = await makeDir('readmit-newer')
    const olderId = WorkspaceId('00000000-0000-4000-8000-000000000040')
    const newerId = WorkspaceId('00000000-0000-4000-8000-000000000041')
    const pool = storedPool(
      [[olderId, record(older, [])], [newerId, record(newer, [])]],
      { initialized: true, workspaceIds: [olderId, newerId] },
    )
    const result = await harness({
      pool,
      sessions: [
        header('old-session', await realpath(older), 100),
        header('new-session', await realpath(newer), 200),
      ],
    })
    // Attach prepends, so the older Session has to be written first for the
    // newest one to land on top — the sort the startup pass runs.
    expect(result.registry.list().map(workspace => [...workspace.sessionIds])).toEqual([
      ['old-session'],
      ['new-session'],
    ])
    await result.fiber.dispose()
  })

  it('reports a member whose header is missing as filtered, naming that reason', async () => {
    const owned = await makeDir('filtered-missing')
    const id = WorkspaceId('00000000-0000-4000-8000-000000000042')
    // A durable record naming a Session this Host holds no header for: with no
    // indexed cwd fact the member is filtered out, and the startup account
    // says which of the two reasons applied.
    const pool = storedPool([[id, record(owned, ['ghost'])]], { initialized: true, workspaceIds: [id] })
    const warnings: string[] = []
    const result = await harness({
      pool,
      sessions: [],
      beforeRegistry: (ctx) => {
        ctx.logger.warn = ((value: unknown) => { warnings.push(String(value)) }) as typeof ctx.logger.warn
      },
    })
    expect(result.registry.list()[0]!.sessionIds).toEqual([])
    expect(warnings.join('\n')).toContain(`workspace '${id}' filtered session 'ghost' from membership: session header is missing`)
    await result.fiber.dispose()
  })

  it('keeps a session replicated from another device as a member and reports nothing for it', async () => {
    const owned = await makeDir('replicated-member')
    const id = WorkspaceId('00000000-0000-4000-8000-000000000043')
    const pool = storedPool([[id, record(owned, ['from-other-device'])]], { initialized: true, workspaceIds: [id] })
    const warnings: string[] = []
    const result = await harness({
      pool,
      // Its cwd names the directory the workspace has on the device that ran it, which does not exist here.
      sessions: [{ ...header('from-other-device', '/Users/elsewhere/project', 100), replica: true }],
      beforeRegistry: (ctx) => {
        ctx.logger.warn = ((value: unknown) => { warnings.push(String(value)) }) as typeof ctx.logger.warn
      },
    })
    expect(result.registry.list()[0]!.sessionIds).toEqual(['from-other-device'])
    expect(warnings.filter(warning => warning.includes('from membership'))).toEqual([])
    await result.fiber.dispose()
  })
})

describe('workspace kind and its pathless records', () => {
  it('defaults a stored record written before the field to folder kind', async () => {
    const owned = await makeDir('legacy-kind')
    const id = WorkspaceId('00000000-0000-4000-8000-000000000060')
    // The exact stored shape an older writer produced: no `kind` key at all.
    // The default must reconstruct the only thing such a deployment could have
    // created — a directory workspace.
    const legacy = {
      path: owned,
      title: basename(owned),
      sessionIds: [],
      createdAt: '2026-07-24T00:00:00.000Z',
      updatedAt: '2026-07-24T00:00:00.000Z',
    } as unknown as WorkspaceRecord
    const result = await harness({
      pool: storedPool([[id, legacy]], { initialized: true, workspaceIds: [id] }),
    })
    expect(result.registry.list()[0]!.kind).toBe('folder')
    expect(result.registry.list()[0]!.path).toBe(owned)
  })

  it('stamps a newly created workspace as folder kind', async () => {
    const dir = await makeDir('created-kind')
    const result = await harness()
    const workspace = await result.registry.create(dir)
    expect(workspace.kind).toBe('folder')
    expect(workspace.path).toBe(dir)
  })

  it('refuses a folder record with no path, and a pathless record carrying one', async () => {
    const owned = await makeDir('kind-path-mismatch')
    const id = WorkspaceId('00000000-0000-4000-8000-000000000061')
    const order = { initialized: true, workspaceIds: [id] }

    // `folder` is defined by its directory: without one the record cannot say
    // which sessions belong to it.
    const { path: _omitted, ...folderWithoutPath } = record(owned, [])
    await expect(harness({
      pool: storedPool([[id, folderWithoutPath]], order),
    })).rejects.toThrow(/kind 'folder' but records no path/)

    // The inverse: a path on a pathless record would be a machine-local fact
    // sitting inside a record that is expected to travel between machines.
    await expect(harness({
      pool: storedPool([[id, { ...virtualRecord('Chats', []), path: owned }]], order),
    })).rejects.toThrow(/kind 'virtual' but records path/)
  })

  it('keeps a pathless workspace members without any cwd match', async () => {
    const elsewhere = await makeDir('kind-elsewhere')
    const id = WorkspaceId('00000000-0000-4000-8000-000000000062')
    const result = await harness({
      pool: storedPool([[id, virtualRecord('Chats', ['chat-one', 'chat-two'])]], {
        initialized: true,
        workspaceIds: [id],
      }),
      // Neither session names this workspace, and one carries a cwd belonging
      // to no workspace at all. Membership must come from the record alone —
      // that is what makes a pathless workspace survive a restart and a sync.
      sessions: [header('chat-one'), header('chat-two', elsewhere)],
    })
    const workspace = result.registry.list()[0]!
    expect(workspace.kind).toBe('virtual')
    expect(workspace.path).toBeUndefined()
    expect(workspace.sessionIds).toEqual(['chat-one', 'chat-two'])
  })

  it('lets two pathless workspaces coexist without claiming a shared path', async () => {
    const first = WorkspaceId('00000000-0000-4000-8000-000000000063')
    const second = WorkspaceId('00000000-0000-4000-8000-000000000064')
    // Keying uniqueness on `undefined` would report these as colliding on a
    // path neither of them has.
    const result = await harness({
      pool: storedPool(
        [[first, virtualRecord('Chats', [])], [second, virtualRecord('Archive', [])]],
        { initialized: true, workspaceIds: [first, second] },
      ),
    })
    expect(result.registry.list().map(workspace => workspace.kind)).toEqual(['virtual', 'virtual'])
  })

  it('admits a cwd-less session into a pathless workspace and refuses one carrying a cwd', async () => {
    const elsewhere = await makeDir('kind-admit-elsewhere')
    const id = WorkspaceId('00000000-0000-4000-8000-000000000065')
    const result = await harness({
      pool: storedPool([[id, virtualRecord('Chats', [])]], { initialized: true, workspaceIds: [id] }),
      sessions: [header('cwdless'), header('carries-cwd', elsewhere)],
    })
    const workspace = result.registry.get(id)!

    await expect(workspace.attachSession(SessionId('carries-cwd')))
      .rejects.toThrow(/has no directory, but the session records cwd/)
    expect(workspace.sessionIds).toEqual([])

    await workspace.attachSession(SessionId('cwdless'))
    expect(workspace.sessionIds).toEqual(['cwdless'])
  })

  it('reports a pathless workspace as ok rather than missing-dir', async () => {
    const id = WorkspaceId('00000000-0000-4000-8000-000000000066')
    const result = await harness({
      pool: storedPool([[id, virtualRecord('Chats', [])]], { initialized: true, workspaceIds: [id] }),
    })
    // There is no directory to lose, so the check can never fail.
    await expect(result.registry.get(id)!.status()).resolves.toBe('ok')
  })

  it('reports no filtered candidates for a pathless workspace', async () => {
    const id = WorkspaceId('00000000-0000-4000-8000-000000000067')
    const warnings: string[] = []
    const result = await harness({
      pool: storedPool([[id, virtualRecord('Chats', ['chat-one'])]], {
        initialized: true,
        workspaceIds: [id],
      }),
      sessions: [header('chat-one')],
      beforeRegistry: (ctx) => {
        ctx.logger.warn = ((value: unknown) => { warnings.push(String(value)) }) as typeof ctx.logger.warn
      },
    })
    expect(result.registry.list()[0]!.sessionIds).toEqual(['chat-one'])
    expect(warnings.join('\n')).not.toContain('filtered session')
  })
})

describe('built-in workspace seeding', () => {
  it('seeds one durable pathless workspace and publishes it as the built-in', async () => {
    const result = await harness({ config: { seedDefaultWorkspace: true } })
    const builtIn = result.registry.list()[0]!
    expect(result.registry.list()).toHaveLength(1)
    expect(builtIn.kind).toBe('virtual')
    expect(builtIn.path).toBeUndefined()
    expect(builtIn.title).toBe('Chats')
    expect(builtIn.isDefault).toBe(true)
    expect(result.registry.defaultWorkspaceId).toBe(builtIn.id)

    // Durable in the same three writes as any other create: the marker names the
    // built-in, the record carries no `path` key at all, and the order holds it.
    const state = storedState(result.pool)
    expect(state.defaultWorkspaceId).toBe(builtIn.id)
    expect(state.workspaceIds).toEqual([builtIn.id])
    expect(state.pendingMutation).toBeUndefined()
    expect(storedRecord(result.pool, builtIn.id)).toEqual({
      kind: 'virtual',
      title: 'Chats',
      sessionIds: [],
      createdAt: expect.any(String) as string,
      updatedAt: expect.any(String) as string,
    })

    // Three global writes and one table write reached the medium during startup:
    // the bootstrap marker, the pending marker, the record itself, and the order
    // that names it as the built-in. Nothing re-derives membership afterwards.
    expect(result.initChanges.map(change => change.table)).toEqual(['', '', 'workspaces', ''])
  })

  it('honours a configured title and keeps the recorded marker on a later mount', async () => {
    const first = await harness({
      config: { seedDefaultWorkspace: true, defaultWorkspaceTitle: 'Conversations' },
    })
    const seeded = first.registry.list()[0]!
    expect(seeded.title).toBe('Conversations')

    // A registry that already carries a marker performs no seeding write at all:
    // the recorded id is the fast path, and the durable title is not retitled to
    // a later configuration.
    const remounted = await harness({
      pool: first.pool,
      config: { seedDefaultWorkspace: true, defaultWorkspaceTitle: 'Renamed' },
    })
    expect(remounted.registry.defaultWorkspaceId).toBe(seeded.id)
    expect(remounted.registry.list()).toHaveLength(1)
    expect(remounted.registry.list()[0]!.title).toBe('Conversations')
    expect(remounted.changes).toEqual([])
  })

  it('adopts an existing pathless registration instead of seeding a second one', async () => {
    const id = WorkspaceId('00000000-0000-4000-8000-000000000070')
    const pool = storedPool([[id, virtualRecord('Archive', [])]], { initialized: true, workspaceIds: [id] })
    const result = await harness({ pool, config: { seedDefaultWorkspace: true } })

    // A registry with no marker adopts before it seeds: the global and the table
    // are written separately, so a peer can republish a snapshot that predates
    // the marker while the record itself survives. Creating a second built-in
    // workspace would be the wrong answer to that.
    expect(result.registry.defaultWorkspaceId).toBe(id)
    expect(result.registry.list().map(workspace => workspace.id)).toEqual([id])
    expect(result.registry.list()[0]!.title).toBe('Archive')
    expect(pool.media.get('workspace')!.tables.get('workspaces')!.size).toBe(1)
    // One write: the adopted marker. No record and no order change.
    expect(storedState(pool).workspaceIds).toEqual([id])
  })

  it('falls back to a folder registration it cannot adopt, and seeds a fresh one', async () => {
    const dir = await makeDir('seed-with-folder')
    const id = WorkspaceId('00000000-0000-4000-8000-000000000071')
    // A folder record is not adoptable: the built-in is defined by having no
    // directory, so a directory-backed registration cannot become it.
    const result = await harness({
      pool: storedPool([[id, record(dir, [])]], { initialized: true, workspaceIds: [id] }),
      config: { seedDefaultWorkspace: true },
    })
    expect(result.registry.list()).toHaveLength(2)
    const builtIn = result.registry.list()[0]!
    expect(builtIn.kind).toBe('virtual')
    expect(builtIn.title).toBe('Chats')
    expect(result.registry.defaultWorkspaceId).toBe(builtIn.id)
    expect(result.registry.get(id)!.isDefault).toBe(false)
  })

  it('bootstraps an uninitialized registry that already holds a pathless record', async () => {
    const first = WorkspaceId('00000000-0000-4000-8000-000000000072')
    const second = WorkspaceId('00000000-0000-4000-8000-000000000076')
    // A pathless record claims no directory, so bootstrap can neither group it
    // under a header cwd nor rank it by one; its own account and creation
    // instant are the whole answer, which is also how the two are ordered.
    const result = await harness({
      pool: storedPool(
        [
          [first, virtualRecord('Older', ['kept'], '2026-07-23T00:00:00.000Z')],
          [second, virtualRecord('Newer', [], '2026-07-25T00:00:00.000Z')],
        ],
        { initialized: false, workspaceIds: [] },
      ),
    })
    expect(result.registry.list().map(workspace => workspace.id)).toEqual([second, first])
    expect(result.registry.get(first)!.sessionIds).toEqual(['kept'])
    expect(result.registry.defaultWorkspaceId).toBeUndefined()
    expect(storedState(result.pool).workspaceIds).toEqual([second, first])
  })

  it('reports a stored marker that names no ordered registration', async () => {
    const id = WorkspaceId('00000000-0000-4000-8000-000000000073')
    const gone = WorkspaceId('00000000-0000-4000-8000-000000000074')
    await expect(harness({
      pool: storedPool([[id, virtualRecord('Chats', [])]], {
        initialized: true,
        workspaceIds: [id],
        defaultWorkspaceId: gone,
      }),
      config: { seedDefaultWorkspace: true },
    })).rejects.toThrow(/default workspace .* is absent from registry order/)
  })

  it('pins the built-in workspace against deletion, renaming, and a move off the head', async () => {
    const result = await harness({ config: { seedDefaultWorkspace: true } })
    const builtIn = result.registry.list()[0]!

    const deletion = result.registry.delete(builtIn.id)
    await expect(deletion).rejects.toThrow(WorkspaceDefaultImmutableError)
    await expect(result.registry.delete(builtIn.id)).rejects.toThrow(/cannot delete the built-in workspace/)
    await expect(builtIn.setTitle('Conversations')).rejects.toThrow(/cannot rename the built-in workspace/)
    await expect(result.registry.insertBefore(builtIn.id)).rejects.toThrow(/cannot move the built-in workspace/)

    // The refusals left the registration exactly as it was.
    expect(result.registry.get(builtIn.id)).toBe(builtIn)
    expect(builtIn.title).toBe('Chats')
    expect(storedState(result.pool).workspaceIds).toEqual([builtIn.id])
  })

  it('lets an ordinary workspace be renamed, moved, and deleted below the built-in', async () => {
    const dir = await makeDir('seed-ordinary')
    const secondDir = await makeDir('seed-ordinary-second')
    const result = await harness({ config: { seedDefaultWorkspace: true } })
    const builtIn = result.registry.list()[0]!
    const ordinary = await result.registry.create(dir)
    expect(ordinary.kind).toBe('folder')
    expect(ordinary.isDefault).toBe(false)

    // `create` places the new registration directly below the built-in, which
    // keeps the head — and with it the first screen — where the reader left it.
    expect(result.registry.list().map(workspace => workspace.id)).toEqual([builtIn.id, ordinary.id])
    await ordinary.setTitle('Renamed')
    expect(ordinary.title).toBe('Renamed')

    // The built-in refuses a move from any position, and an anchor of it lands
    // the moved workspace directly below rather than above.
    const second = await result.registry.create(secondDir)
    expect(result.registry.list().map(workspace => workspace.id)).toEqual([builtIn.id, second.id, ordinary.id])
    await expect(result.registry.insertBefore(ordinary.id, builtIn.id))
      .resolves.toEqual([builtIn.id, ordinary.id, second.id])
    await expect(result.registry.insertBefore(builtIn.id)).rejects.toThrow(/cannot move the built-in workspace/)
    expect(result.registry.list().map(workspace => workspace.id)).toEqual([builtIn.id, ordinary.id, second.id])

    await expect(result.registry.delete(ordinary.id)).resolves.toBe(true)
    expect(result.registry.list().map(workspace => workspace.id)).toEqual([builtIn.id, second.id])
  })

  it('repairs a stored order that a pre-pin create left above the built-in', async () => {
    const dir = await makeDir('seed-repair')
    const pool = new MemoryMediaPool()
    const seeding = await harness({ pool, config: { seedDefaultWorkspace: true } })
    const builtIn = seeding.registry.list()[0]!
    const ordinary = await seeding.registry.create(dir)
    expect(ordinary.isDefault).toBe(false)
    // The order a create used to write: the new registration ahead of the
    // head-pinned one, which the next mount has to put back.
    pool.media.get('workspace')!.global = {
      ...storedState(pool),
      workspaceIds: [ordinary.id, builtIn.id],
    }

    const restarted = await harness({ pool, config: { seedDefaultWorkspace: true } })
    expect(restarted.registry.list().map(workspace => workspace.id)).toEqual([builtIn.id, ordinary.id])
    expect(storedState(pool).workspaceIds).toEqual([builtIn.id, ordinary.id])
  })

  it('rolls the seeding back when its order write fails, and republishes nothing', async () => {
    const pool = new MemoryMediaPool()
    await expect(harness({
      pool,
      backend: selectiveFailureBackend(pool, { globalAt: 3 }),
      config: { seedDefaultWorkspace: true },
    })).rejects.toThrow(/selected bootstrap marker failure/)
    // The marker wrote, so the record and the order rolled back to the empty
    // registry bootstrap left: no built-in is published and none is durable.
    expect(storedState(pool).defaultWorkspaceId).toBeUndefined()
    expect(storedState(pool).workspaceIds).toEqual([])
    expect(pool.media.get('workspace')!.tables.get('workspaces')!.size).toBe(0)

    // Recovery is the ordinary pending-marker path: the next mount resolves it
    // and seeds once.
    const retried = await harness({ pool, config: { seedDefaultWorkspace: true } })
    expect(retried.registry.list()).toHaveLength(1)
    expect(retried.registry.list()[0]!.isDefault).toBe(true)
  })

  it('reports both the seeding order failure and its record rollback failure', async () => {
    const pool = new MemoryMediaPool()
    await expect(harness({
      pool,
      backend: selectiveFailureBackend(pool, { globalAt: 3, deleteAt: 1 }),
      config: { seedDefaultWorkspace: true },
    })).rejects.toThrow(/built-in workspace .* order write and record rollback both failed/)
  })

  it('reports both the seeding order failure and its marker rollback failure', async () => {
    const pool = new MemoryMediaPool()
    await expect(harness({
      pool,
      backend: selectiveFailureBackend(pool, { globalAt: [3, 4] }),
      config: { seedDefaultWorkspace: true },
    })).rejects.toThrow(/built-in workspace .* order write and pending-marker rollback both failed/)
  })

  it('carries the built-in marker across every later write', async () => {
    const dir = await makeDir('seed-carry')
    const result = await harness({
      sessions: [header('carried', dir)],
      config: { seedDefaultWorkspace: true },
    })
    const builtIn = result.registry.list()[0]!
    const created = await result.registry.create(dir)
    expect(storedState(result.pool).defaultWorkspaceId).toBe(builtIn.id)

    // A Session attach write, a detach, and the delete of the ordinary
    // registration all funnel through `carryState`, which must republish the
    // marker rather than drop it on the way past.
    await created.attachSession(SessionId('carried'))
    expect(created.sessionIds).toEqual(['carried'])
    await created.detachSession(SessionId('carried'))
    await result.registry.delete(created.id)
    expect(storedState(result.pool).defaultWorkspaceId).toBe(builtIn.id)
    expect(result.registry.defaultWorkspaceId).toBe(builtIn.id)
  })

  it('reports a pathless workspace by id when an insertSessionBefore move is invalid', async () => {
    const id = WorkspaceId('00000000-0000-4000-8000-000000000075')
    const result = await harness({
      pool: storedPool([[id, virtualRecord('Chats', [])]], { initialized: true, workspaceIds: [id] }),
    })
    const workspace = result.registry.get(id)!
    // A pathless record has no directory to be named by, so the id is the label.
    await expect(workspace.insertSessionBefore(SessionId('unaccounted')))
      .rejects.toThrow(new RegExp(`in workspace '${id}': the session is not accounted`))
    await expect(workspace.insertSessionBefore(SessionId('unaccounted'), SessionId('anchor')))
      .rejects.toThrow(/the session is not accounted/)
  })

  it('applies the documented defaults when no loader resolved a configuration', async () => {
    // A directly constructed registry carries the raw config object: nothing
    // applied `static Config`, which is the case the fallbacks exist for, so the
    // two exported constants are the single statement of the defaults. Startup
    // is driven by hand because `ctx.plugin` is precisely the path that would
    // have resolved the schema.
    const pool = new MemoryMediaPool()
    const ctx = await storageContext(pool)
    ctx.provide('sessionPersistence', { list: () => Promise.resolve([]) } as never)
    const registry = new WorkspaceRegistry(ctx, {})
    await (registry as unknown as { [Service.init](): Promise<void> })[Service.init]()

    expect(registry.list()).toHaveLength(1)
    expect(registry.list()[0]!.title).toBe(DEFAULT_DEFAULT_WORKSPACE_TITLE)
    expect(registry.list()[0]!.isDefault).toBe(true)
    expect(registry.defaultWorkspaceId).toBeDefined()
  })
})

describe('session files wanted by a reader', () => {
  it('runs every Consumer that syncs workspace files and settles once they have', async () => {
    const { ctx, registry } = await harness()
    const order: string[] = []
    ctx.on('workspace/session-files-wanted', async (sessionId) => {
      await Promise.resolve()
      order.push(`folder ${sessionId}`)
    })
    ctx.on('workspace/session-files-wanted', async (sessionId, signal) => {
      order.push(`repository ${sessionId} ${String(signal.aborted)}`)
    })
    await registry.wantSessionFiles(SessionId('s1'), new AbortController().signal)
    expect(order.sort()).toEqual(['folder s1', 'repository s1 false'])
  })
})

describe('workspaces received from another device', () => {
  const at = '2026-07-24T00:00:00.000Z'
  const ids = [1, 2, 3].map(index => WorkspaceId(`00000000-0000-4000-8000-00000000010${String(index)}`))
  const projection = { records: ids.map((id, index) => ({ id, title: `Received ${String(index)}`, createdAt: at, updatedAt: at })), order: ids }
  const receive = (registry: WorkspaceRegistry): Promise<void> =>
    (registry as unknown as { applySynced(owner: string, received: typeof projection): Promise<void> }).applySynced('owner-a', projection)

  it('stores each with one record write and one order write after the first marker', async () => {
    const result = await harness()
    await receive(result.registry)
    expect(result.registry.list().map(workspace => workspace.id)).toEqual(ids)
    expect(result.changes.filter(change => change.table === 'workspaces')).toHaveLength(ids.length)
    expect(result.changes.filter(change => change.table === '')).toHaveLength(ids.length + 1)
    expect(storedState(result.pool).pendingMutation).toBeUndefined()
  })

  it('keeps the stored ones and receives the rest again after a restart between a record and the order that lists it', async () => {
    const pool = new MemoryMediaPool()
    // The first global write marks workspace 1, the second lists it and marks 2, and the third, listing 2, fails.
    const interrupted = await harness({ pool, backend: selectiveFailureBackend(pool, { globalAt: 4 }) })
    await receive(interrupted.registry)
    expect(storedState(pool).workspaceIds).toEqual([ids[0]])
    expect(storedState(pool).pendingMutation).toEqual({ operation: 'create', workspaceId: ids[1] })
    await interrupted.fiber.dispose()

    const restarted = await harness({ pool })
    expect(restarted.registry.list().map(workspace => workspace.id)).toEqual([ids[0]])
    expect(storedState(pool).pendingMutation).toBeUndefined()
    await receive(restarted.registry)
    expect(restarted.registry.list().map(workspace => workspace.id)).toEqual(ids)
  })
})
