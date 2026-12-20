/**
 * When a repository is free again and when a shared project opens: a turn that was stopped or failed leaves its
 * repository as an ended one does, a steered turn keeps it until the agent is idle, and a project's status reported
 * again, as on every reconnection, withdraws no copy request that is under way.
 */
import type { Context } from '@deepseek-ai/cordis'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import { SessionId } from '@aeven/session'
import { apply, Config } from '../src/index.ts'
import type { Git } from '../src/git.ts'
import { WorkspaceRepositories } from '../src/repositories.ts'

const SCOPE = 'project-p1'
const roots: string[] = []
const disposers: Array<() => unknown> = []
afterEach(async () => {
  for (const dispose of disposers.splice(0)) await dispose()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
  vi.restoreAllMocks()
})

/** The plugin on a device whose documents are in memory, and a way to raise the events it listens to. */
function plugin(services: Record<string, unknown> = {}, config: Record<string, unknown> = {}, subprocess?: unknown) {
  const root = mkdtempSync(join(tmpdir(), 'avn-git-lifecycle-'))
  roots.push(root)
  const listeners = new Map<string, Array<(...args: unknown[]) => unknown>>()
  const opened: string[] = []
  const docs = new Map<string, Y.Doc>()
  const ctx = {
    get: (name: string) => services[name],
    subprocess,
    bail: () => undefined,
    logger: () => ({ warn: () => {}, info: () => {} }),
    on: (event: string, listener: (...args: unknown[]) => unknown) => {
      listeners.set(event, [...listeners.get(event) ?? [], listener])
      return () => {}
    },
    effect: (start: () => () => unknown) => { disposers.push(start()) },
    workspaceRegistry: { list: () => [], filesPaused: () => false, placeSession: () => ({ state: 'unfiled' }) },
    sync: {
      status: () => ({ state: 'online', device: 'here' }),
      openDocument: (scope: string, name: string) => {
        if (name === 'file-sync/folders') return Promise.resolve({ doc: new Y.Doc(), close: () => {} })
        opened.push(scope)
        const doc = docs.get(scope) ?? new Y.Doc()
        docs.set(scope, doc)
        return Promise.resolve({ doc, close: () => {} })
      },
    },
  }
  apply(ctx as unknown as Context, Config({
    transferRoot: join(root, 'transfer'), checkpointStateFile: join(root, 'applied.json'), startDelayMs: 0, ...config,
  } as never))
  const raise = async (event: string, ...args: unknown[]): Promise<void> => {
    for (const listener of listeners.get(event) ?? []) await listener(...args)
  }
  const requests = (): Y.Map<unknown> => {
    const doc = docs.get(SCOPE) ?? new Y.Doc()
    docs.set(SCOPE, doc)
    return doc.getMap('requests')
  }
  return { raise, opened, requests }
}

describe('a session\'s repository', () => {
  const agent = { session: { id: SessionId('s1') } }

  it('is free once the agent is idle, however the turn ended, and not at a stop the agent runs on from', async () => {
    const ended = vi.spyOn(WorkspaceRepositories.prototype, 'turnEnded').mockReturnValue(undefined)
    const { raise } = plugin()
    await raise('agent/turn-stopping', { agent, turn: 1 })
    await raise('agent/status', { agent, status: 'running' })
    expect(ended).not.toHaveBeenCalled()
    await raise('agent/status', { agent, status: 'idle' })
    expect(ended).toHaveBeenCalledWith('s1')
  })

  it('is free once the agent is gone', async () => {
    const ended = vi.spyOn(WorkspaceRepositories.prototype, 'turnEnded').mockReturnValue(undefined)
    const { raise } = plugin()
    await raise('agent/disposed', { agent })
    expect(ended).toHaveBeenCalledWith('s1')
  })
})

describe('Git on a Host serving many accounts', () => {
  it('runs as the Host\'s upkeep of the folder, which a shared project\'s folder admits', async () => {
    const confine = vi.fn((argv: readonly string[], _policy: unknown) => ({ argv: [...argv] }))
    const spawn = vi.fn(() => ({ done: Promise.resolve({ exitCode: 0, signal: null }), collected: {} }))
    let git: Git | undefined
    vi.spyOn(WorkspaceRepositories.prototype, 'attach').mockImplementation(function (this: WorkspaceRepositories) {
      git = (this as unknown as { git: Git }).git
      return Promise.resolve()
    })
    const { raise } = plugin({ sandbox: { confine } }, { managedRoot: '/managed' }, { spawn })
    await raise('sync/status', 'o1')
    await vi.waitFor(() => { expect(git).toBeDefined() })
    await git?.tool(['true'], { cwd: '/managed/.projects/p1', roots: ['/managed/.projects/p1/.transfer'] })
    expect(confine).toHaveBeenCalledWith(expect.arrayContaining(['true']), {
      mode: 'workspace-write', workspaceRoot: '/managed/.projects/p1', additionalWritableRoots: ['/managed/.projects/p1/.transfer'], upkeep: true,
    })
  })
})

describe('a shared project', () => {
  it('withdraws the copy requests of an earlier run once, and none when its status is reported again', async () => {
    const { raise, opened, requests } = plugin()
    requests().set('p1/here', { folder: 'old', state: 'requested' })
    await raise('sync/project-status', SCOPE)
    await vi.waitFor(() => { expect(requests().has('p1/here')).toBe(false) })
    requests().set('p1/here', { folder: 'new', state: 'requested' })
    await raise('sync/project-status', SCOPE)
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(requests().has('p1/here')).toBe(true)
    expect(opened).toEqual([SCOPE])
  })

  it('opens again after it started over under a new key', async () => {
    const { raise, opened } = plugin()
    await raise('sync/project-status', SCOPE)
    await vi.waitFor(() => { expect(opened).toEqual([SCOPE]) })
    await raise('sync/project-reset', SCOPE)
    await raise('sync/project-status', SCOPE)
    await vi.waitFor(() => { expect(opened).toEqual([SCOPE, SCOPE]) })
  })
})
