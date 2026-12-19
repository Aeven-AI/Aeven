/**
 * A holder serving a repository copy to another device of an account: one account's pass leaves another account's
 * copies alone, and a copy the holder could not write goes back to the account's other holders at once.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { afterEach, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import { WorkspaceRepositories, type WorkspaceRepositoriesOptions } from '../src/repositories.ts'
import type { Git } from '../src/git.ts'
import type { CheckoutDiscovery } from '../src/discovery.ts'

const roots: string[] = []
const fleet: WorkspaceRepositories[] = []
afterEach(async () => {
  for (const repositories of fleet.splice(0)) await repositories.dispose()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

/** A Host holding one repository workspace for each of two accounts, each with a copy request from its other device. */
function host(
  bundle: (args: readonly string[]) => Promise<string>,
  tuning: { copyTimeoutMs?: number; unshare?: () => Promise<void> } = {},
) {
  const root = mkdtempSync(join(tmpdir(), 'avn-git-serving-'))
  roots.push(root)
  const owners = ['alice', 'bob']
  const workspaces = owners.map((owner) => {
    const path = join(root, owner, 'site')
    mkdirSync(join(path, '.git'), { recursive: true })
    return { id: `w-${owner}`, kind: 'folder', path, owner, isBuiltIn: false }
  })
  const unshare = vi.fn(tuning.unshare ?? (() => Promise.resolve()))
  const ctx = {
    workspaceRegistry: { list: () => workspaces, filesPaused: () => false, setFileStatus: () => {} },
    sync: { acquireLease: () => Promise.resolve({ granted: true }), releaseLease: () => Promise.resolve() },
    get: (name: string) => name === 'fileSync'
      ? { share: () => Promise.resolve(), unshare, peerId: () => Promise.resolve('host-peer') }
      : undefined,
    logger: () => ({ warn: () => {}, info: () => {} }),
  } as unknown as Context
  const git = { output: (args: readonly string[]) => bundle(args) } as unknown as Git
  const options = {
    transferRoot: join(root, 'transfer'), startDelayMs: 0, copyLeaseMs: 60_000, copyTimeoutMs: tuning.copyTimeoutMs ?? 600_000,
    envFiles: { patterns: [], exclude: [] },
  } as unknown as WorkspaceRepositoriesOptions
  const repositories = new WorkspaceRepositories(ctx, git, {} as CheckoutDiscovery, options)
  fleet.push(repositories)
  const docs = new Map(owners.map(owner => [owner, new Y.Doc()]))
  const internals = repositories as unknown as {
    accounts: Map<string, Promise<unknown>>
    serveNow(owner: string): Promise<void>
  }
  for (const owner of owners) {
    internals.accounts.set(owner, Promise.resolve({
      device: 'host', document: { doc: docs.get(owner), close: () => {} }, folders: { doc: new Y.Doc(), close: () => {} },
    }))
    docs.get(owner)?.getMap('requests').set(`w-${owner}/laptop`, { peer: `${owner}-laptop`, folder: `f-${owner}`, state: 'requested' })
  }
  const request = (owner: string): unknown => docs.get(owner)?.getMap('requests').get(`w-${owner}/laptop`)
  return { serve: (owner: string) => internals.serveNow(owner), unshare, request }
}

it('keeps serving one account\'s copy while another account\'s requests are answered', async () => {
  const { serve, unshare, request } = host((args) => {
    writeFileSync(args[2] ?? '', 'bundle')
    return Promise.resolve('')
  })
  await serve('alice')
  expect(request('alice')).toMatchObject({ state: 'ready' })
  await serve('bob')
  expect(unshare).not.toHaveBeenCalledWith('f-alice')
  expect(request('bob')).toMatchObject({ state: 'ready' })
})

it('hands a copy it could not write back to the account\'s other holders, and removes its folder', async () => {
  const { serve, unshare, request } = host(() => Promise.reject(new Error('bundle failed')))
  await serve('alice')
  expect(request('alice')).toMatchObject({ state: 'requested' })
  expect(unshare).toHaveBeenCalledWith('f-alice')
})

it('ends a copy whose time ran out even when the file sync refuses to stop sharing it', async () => {
  const { serve, unshare } = host((args) => {
    writeFileSync(args[2] ?? '', 'bundle')
    return Promise.resolve('')
  }, { copyTimeoutMs: 1, unshare: () => Promise.reject(new Error('Syncthing answered 500')) })
  await serve('alice')
  // The timer drops the promise, so a refusal must be reported rather than left as a rejection.
  await vi.waitFor(() => { expect(unshare).toHaveBeenCalledWith('f-alice') })
  await new Promise<void>((resolve) => { setImmediate(resolve) })
})
