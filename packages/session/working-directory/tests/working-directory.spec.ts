/** Working-directory service: header seed, logged override, and path resolution. */

import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import SessionStore from '@aeven/session'
import type { Session, SessionEvent, SessionHeader } from '@aeven/session'
import SessionProjectionRegistry from '@aeven/session-projection'
import WorkingDirectoryService, { sessionDirectory, sessionWorkspaceRoot } from '@aeven/working-directory'
import type { Workspace } from '@aeven/workspace'

const contexts: Context[] = []
const directories: string[] = []

afterEach(async () => {
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
  await Promise.all(directories.splice(0).map(path => rm(path, { recursive: true, force: true })))
})

interface Bench {
  ctx: Context
  session: Session
}

/**
 * Compose the session store, the projection registry, and the service.
 * @param cwd - the header working directory the session is created in.
 * @param folders - whether the Host offers local workspace folders.
 * @returns the composed context and its session.
 */
async function harness(cwd?: string, folders = true): Promise<Bench> {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(WorkingDirectoryService, { folders })
  const session = ctx.sessions.create(undefined, cwd === undefined ? {} : { meta: { cwd } })
  return { ctx, session }
}

/**
 * Create a throwaway directory tree under the OS temp directory.
 * @param names - subdirectory names to create inside it.
 * @returns the absolute root path.
 */
async function benchDirectory(names: readonly string[]): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'avn-wd-'))
  directories.push(root)
  for (const name of names) await mkdir(join(root, name), { recursive: true })
  return root
}

describe('working directory', () => {
  it('continues an imported folder conversation without a directory on a folderless Host', async () => {
    const bench = await harness('/another-device/project', false)
    bench.ctx.provide('workspaceRegistry', {
      placeSession: () => ({ state: 'filed', workspace: { kind: 'virtual' } as Workspace }),
      replicated: () => true,
    } as never)
    expect(bench.ctx.workingDirectory.local(bench.session)).toEqual({ state: 'absent' })
    expect(sessionDirectory(bench.ctx, bench.session)).toBeUndefined()
    expect(bench.session.header.cwd).toBe('/another-device/project')
  })

  it('serves the session header cwd before any logged change', async () => {
    const root = await benchDirectory(['a'])
    const bench = await harness(root)
    expect(bench.ctx.workingDirectory.of(bench.session)).toBe(root)
  })

  it('serves no directory when the header records none', async () => {
    const bench = await harness()
    expect(bench.ctx.workingDirectory.of(bench.session)).toBeUndefined()
  })

  it('records a change in the log and serves it afterwards', async () => {
    const root = await benchDirectory(['a', 'b'])
    const bench = await harness(root)
    const target = join(root, 'b')
    await expect(bench.ctx.workingDirectory.change(bench.session, target)).resolves.toBe(target)
    expect(bench.ctx.workingDirectory.of(bench.session)).toBe(target)
    expect(bench.ctx.sessionProjections.snapshot(bench.session).values)
      // `change` moves the directory and leaves the workspace root unset, so only
      // `enter` names a root in the log.
      .toEqual({ workingDirectory: { cwd: target, root: null, roots: [] } })
  })

  it('keeps every workspace root the log recorded, so a path any of its devices wrote can be found here', async () => {
    const bench = await harness()
    bench.session.append('session/cwd', { cwd: '/Users/me/Projects/site', root: '/Users/me/Projects/site' })
    bench.session.append('session/cwd', { cwd: '/srv/accounts/me/.aeven-projects/site', root: '/srv/accounts/me/.aeven-projects/site' })
    bench.session.append('session/cwd', { cwd: '/Users/me/Projects/site/docs' })
    bench.session.append('session/cwd', { cwd: '/Users/me/Projects/site', root: '/Users/me/Projects/site' })
    expect(bench.ctx.sessionProjections.snapshot(bench.session).values.workingDirectory).toEqual({
      cwd: '/Users/me/Projects/site',
      root: '/Users/me/Projects/site',
      roots: ['/Users/me/Projects/site', '/srv/accounts/me/.aeven-projects/site'],
    })
  })

  it('resolves a relative target against the directory in force', async () => {
    const root = await benchDirectory(['a', 'b'])
    const bench = await harness(root)
    await bench.ctx.workingDirectory.change(bench.session, 'a')
    expect(bench.ctx.workingDirectory.of(bench.session)).toBe(join(root, 'a'))
    await bench.ctx.workingDirectory.change(bench.session, '../b')
    expect(bench.ctx.workingDirectory.of(bench.session)).toBe(join(root, 'b'))
  })

  it('normalizes an absolute target instead of prefixing it', async () => {
    const root = await benchDirectory(['a', 'b'])
    const bench = await harness(root)
    expect(bench.ctx.workingDirectory.resolve(bench.session, join(root, 'a', '..', 'b')))
      .toBe(join(root, 'b'))
  })

  it('rejects a missing directory without logging a change', async () => {
    const root = await benchDirectory(['a'])
    const bench = await harness(root)
    await expect(bench.ctx.workingDirectory.change(bench.session, join(root, 'nope')))
      .rejects.toThrow(/does not exist/)
    expect(bench.ctx.workingDirectory.of(bench.session)).toBe(root)
  })

  it('rejects a file', async () => {
    const root = await benchDirectory(['a'])
    await writeFile(join(root, 'a', 'file.txt'), 'x\n', 'utf8')
    const bench = await harness(root)
    await expect(bench.ctx.workingDirectory.change(bench.session, join(root, 'a', 'file.txt')))
      .rejects.toThrow(/is not a directory/)
  })

  it('rejects an empty target', async () => {
    const bench = await harness()
    await expect(bench.ctx.workingDirectory.change(bench.session, '   '))
      .rejects.toThrow(/required/)
  })

  it('logs nothing when the target is already in force', async () => {
    const root = await benchDirectory(['a'])
    const bench = await harness(root)
    const before = bench.ctx.workingDirectory.of(bench.session)
    await expect(bench.ctx.workingDirectory.change(bench.session, root)).resolves.toBe(before)
    expect(bench.ctx.sessionProjections.snapshot(bench.session).values)
      .toEqual({ workingDirectory: { cwd: null, root: null, roots: [] } })
  })

  it('enters an absolute directory from a session with no header cwd', async () => {
    const root = await benchDirectory(['a'])
    const bench = await harness()
    await bench.ctx.workingDirectory.change(bench.session, join(root, 'a'))
    expect(bench.ctx.workingDirectory.of(bench.session)).toBe(join(root, 'a'))
  })

  it.each([false, true])('keeps a directory entered here in a virtual workspace (replicated: %s)', async (replicated) => {
    const root = await benchDirectory(['site'])
    const bench = await harness()
    // Only placement and provenance are read from the registry by this service.
    bench.ctx.provide('workspaceRegistry', {
      placeSession: () => ({ state: 'filed', workspace: { kind: 'virtual' } as Workspace }),
      replicated: () => replicated,
    } as never)
    const target = join(root, 'site')
    await bench.ctx.workingDirectory.change(bench.session, target)
    expect(sessionDirectory(bench.ctx, bench.session)).toBe(target)
    expect(sessionWorkspaceRoot(bench.ctx, bench.session)).toBe(target)
    expect(bench.ctx.workingDirectory.resolve(bench.session, 'index.html')).toBe(join(target, 'index.html'))
  })

  it('continues an imported chat of a folderless workspace in this device\'s default directory', async () => {
    const root = await benchDirectory([])
    const bench = await harness(root)
    bench.ctx.provide('workspaceRegistry', {
      placeSession: () => ({ state: 'filed', workspace: { kind: 'virtual' } as Workspace }),
      replicated: () => true,
    } as never)
    expect(() => sessionDirectory(bench.ctx, bench.session)).not.toThrow()
    expect(sessionWorkspaceRoot(bench.ctx, bench.session)).toBeUndefined()
  })

  it.each(['remote', 'folder'] as const)('refuses an imported directory without a local %s workspace binding', async (kind) => {
    const root = await benchDirectory([])
    const bench = await harness(root)
    bench.ctx.provide('workspaceRegistry', {
      placeSession: () => ({ state: 'filed', workspace: { kind } as Workspace }),
      replicated: () => true,
    } as never)
    expect(() => sessionDirectory(bench.ctx, bench.session)).toThrow('has no folder on this device yet')
    expect(() => sessionWorkspaceRoot(bench.ctx, bench.session)).toThrow('has no folder on this device yet')
  })

  it('restores a local chat directory from its log after the service restarts', async () => {
    const root = await benchDirectory([])
    const bench = await harness()
    bench.ctx.provide('workspaceRegistry', {
      placeSession: () => ({ state: 'filed', workspace: { kind: 'virtual' } as Workspace }),
      replicated: () => false,
    } as never)
    bench.session.append('session/cwd', { cwd: root })
    expect(sessionDirectory(bench.ctx, bench.session)).toBe(root)
  })
})

describe('an erased chat and its app folder', () => {
  /** A command result that records `path` as a page a build changed, as `tool-bash` records an app build. */
  const built = (path: string): SessionEvent[] => [
    { type: 'turn/start', seq: 1, time: 0, data: { turn: 1 } },
    { type: 'tool/call', seq: 2, time: 0, data: { turn: 1, step: 1, callId: 'c1', name: 'bash', arguments: '{"command":"aeven-build"}' } },
    {
      type: 'tool/result', seq: 3, time: 0, surfaceOp: 'append',
      data: {
        turn: 1, step: 1,
        message: { source: { callId: 'c1' }, content: [{ type: 'tool-result', isError: false, content: [{ type: 'text', text: 'ok' }] }] },
        meta: { producedFiles: [{ path, created: false }] },
      },
    },
  ] as unknown as SessionEvent[]
  const exists = (path: string): Promise<boolean> => stat(path).then(() => true, () => false)

  /** A Host with account folders, one account's chats folder holding two app folders, and the erase of one chat. */
  async function erase(folders: readonly string[], events: SessionEvent[]): Promise<string> {
    const managedRoot = await benchDirectory(['owner1/chats/mine/node_modules/pkg', 'owner1/chats/other'])
    const chats = join(managedRoot, 'owner1', 'chats')
    await writeFile(join(chats, 'mine', 'index.html'), '<p>mine</p>')
    await writeFile(join(chats, 'mine', 'node_modules', 'pkg', 'index.js'), '')
    await writeFile(join(chats, 'other', 'index.html'), '<p>other</p>')
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(SessionStore)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(WorkingDirectoryService, { folders: false, managedRoot })
    ctx.on('working-directory/erased-folders', () => folders)
    const header = { id: 'session-erased', owner: 'owner1', cwd: chats } as unknown as SessionHeader
    ctx.emit('session-persistence/erased', header, events, 'local')
    // The removal runs after the announcement; it is done once the folder it was asked to remove is gone or kept.
    await new Promise(resolve => setTimeout(resolve, 100))
    return chats
  }

  it('removes the whole folder of an app the chat built, with the files no tool call recorded', async () => {
    const chats = await erase(['mine'], built('mine/index.html'))
    expect(await exists(join(chats, 'mine'))).toBe(false)
    expect(await exists(join(chats, 'other', 'index.html'))).toBe(true)
  })

  it('keeps a folder the chat produced nothing in, and never the chats folder or a path outside it', async () => {
    const chats = await erase(['other', '', '..', '/etc'], built('mine/index.html'))
    expect(await exists(join(chats, 'other', 'index.html'))).toBe(true)
    expect(await exists(join(chats, 'mine', 'node_modules', 'pkg', 'index.js'))).toBe(true)
    expect(await exists(chats)).toBe(true)
  })

  it('keeps every folder when no listener names one', async () => {
    const chats = await erase([], built('mine/index.html'))
    expect(await exists(join(chats, 'mine', 'node_modules', 'pkg', 'index.js'))).toBe(true)
  })
})
