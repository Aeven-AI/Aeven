/**
 * A workspace the account's `workspace/shared-projects` document names as a shared project syncs in the project's
 * scope: with the devices of the members its `project/members` document lists, under the folder id only the project's
 * owner describes, and receive-only for a member who views.
 */
import type { Context } from '@deepseek-ai/cordis'
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import { WorkspaceFiles, type WorkspaceFilesOptions } from '../src/files.ts'

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => { for (const cleanup of cleanups.splice(0)) await cleanup() })

const SCOPE = 'project-0123456789abcdef0123456789abcdef'
const PROJECT = '0123456789abcdef0123456789abcdef'

/** One device of `owner` with a folder workspace `w1` linked to the project, and the project's documents. */
function device(
  owner: string, role: string,
  options: { described?: boolean; accountFolder?: string; managedRoot?: string; path?: string; members?: Map<string, string> } = {},
) {
  const workspace = {
    id: 'w1', kind: 'folder', path: options.path ?? '/tmp/shared-project-w1', owner, title: 'Plan', isBuiltIn: false,
    updatedAt: '2026-12-11T00:00:00.000Z',
  }
  const bind = vi.fn(() => Promise.resolve())
  const share = vi.fn(() => Promise.resolve())
  const setPeers = vi.fn(() => Promise.resolve())
  const project = { peers: new Y.Doc(), folders: new Y.Doc(), members: new Y.Doc() }
  project.members.getMap('members').set('owner', 'owner')
  project.members.getMap('members').set(owner, role)
  project.peers.getMap('peers').set('peer-friend', { member: 'owner' })
  project.peers.getMap('peers').set('peer-gone', { member: 'removed' })
  if (options.described === true) project.folders.getMap('folders').set(PROJECT, { folder: 'f-project', bytes: 10, files: 1 })
  const documents: Record<string, Y.Doc> = { 'file-sync/peers': project.peers, 'file-sync/folders': project.folders, 'project/members': project.members }
  const ctx = {
    workspaceRegistry: { list: () => [workspace], get: () => workspace, filesPaused: () => false, bind, setFileStatus: vi.fn() },
    fileSync: { peerId: () => Promise.resolve('peer-self'), setPeers, share, status: () => undefined, unshare: vi.fn() },
    sync: {
      status: (scope: string) => (scope === SCOPE ? { state: 'online', device: 'project-device' } : { state: 'starting' }),
      openDocument: (_scope: string, name: string) => Promise.resolve({ doc: documents[name], close: () => {} }),
      projectMembers: (projectId: string) => (projectId === PROJECT
        ? options.members ?? new Map([[owner, role === 'view' ? 'read' : 'write']])
        : new Map()),
    },
    logger: () => ({ warn: () => {}, info: () => {} }),
  } as unknown as Context
  const files = new WorkspaceFiles(ctx, {
    completeDirectory: '/tmp/shared-project-complete', minFreeDiskRatio: 0.1, managedRoot: options.managedRoot,
  } as unknown as WorkspaceFilesOptions)
  const accountFolders = new Y.Doc()
  if (options.accountFolder !== undefined) accountFolders.getMap('folders').set('w1', { folder: options.accountFolder, bytes: 5, files: 1 })
  const shared = new Y.Doc()
  shared.getMap('workspaces').set('w1', { projectId: PROJECT, scope: SCOPE })
  const internals = files as unknown as { accounts: Map<string, Promise<unknown>>; reconcileNow(owner: string): Promise<void> }
  internals.accounts.set(owner, Promise.resolve({ device: 'd1', peers: { doc: new Y.Doc() }, folders: { doc: accountFolders }, shared: { doc: shared } }))
  return { pass: () => internals.reconcileNow(owner), share, setPeers, bind, project, accountFolders }
}

describe('a workspace shared as a project', () => {
  it('moves the owner\'s folder into the project under its folder id and shares it with current members\' devices', async () => {
    const { pass, share, setPeers, project, accountFolders } = device('owner', 'owner', { accountFolder: 'f-account' })
    await pass()
    expect(project.folders.getMap('folders').get(PROJECT)).toMatchObject({ folder: 'f-account' })
    expect(accountFolders.getMap('folders').has('w1')).toBe(false)
    expect(project.peers.getMap('peers').get('peer-self')).toEqual({ member: 'owner' })
    // A device of a member the project no longer lists receives nothing.
    expect(setPeers).toHaveBeenLastCalledWith(SCOPE, ['peer-friend'])
    expect(share).toHaveBeenCalledWith({ id: 'f-account', owner: SCOPE, path: '/tmp/shared-project-w1' })
  })

  it('shares a member\'s folder under the owner\'s folder id, receive-only for a member who views', async () => {
    const viewer = device('viewer', 'view', { described: true })
    await viewer.pass()
    expect(viewer.share).toHaveBeenCalledWith({ id: 'f-project', owner: SCOPE, path: '/tmp/shared-project-w1', readOnly: true })
    // A viewer writes nothing into the project; members who may write list its devices from the Aeven API.
    expect(viewer.project.peers.getMap('peers').has('peer-self')).toBe(false)
    const editor = device('editor', 'edit', { described: true })
    await editor.pass()
    expect(editor.share).toHaveBeenCalledWith({ id: 'f-project', owner: SCOPE, path: '/tmp/shared-project-w1' })
    expect(editor.project.peers.getMap('peers').get('peer-self')).toEqual({ member: 'editor' })
  })

  it('shares nothing for an account the Host does not sync the project for, whatever its link says', async () => {
    const { pass, share, project } = device('stranger', 'edit', { described: true, members: new Map([['owner', 'write']]) })
    await pass()
    expect(share).not.toHaveBeenCalled()
    expect(project.peers.getMap('peers').has('peer-self')).toBe(false)
  })

  it('on a Host of many accounts, binds every member to one copy that the first member\'s files seed', async () => {
    const root = await mkdtemp(join(tmpdir(), 'shared-project-managed-'))
    cleanups.push(() => rm(root, { recursive: true, force: true }))
    const source = join(root, 'owner', 'Projects', 'Plan')
    await mkdir(join(source, 'node_modules', 'dep'), { recursive: true })
    await writeFile(join(source, 'index.html'), '<h1>Plan</h1>')
    await writeFile(join(source, 'node_modules', 'dep', 'index.js'), 'left out')
    const members = new Map([['owner', 'write'], ['viewer', 'read']])
    const target = await realpath(root).then(real => join(real, '.projects', PROJECT))

    const first = device('owner', 'owner', { managedRoot: root, path: source, members })
    await first.pass()
    expect(first.bind).toHaveBeenCalledWith('w1', target)
    expect(await readFile(join(target, 'index.html'), 'utf8')).toBe('<h1>Plan</h1>')
    expect(await readdir(target)).toEqual(['index.html'])
    // The folder stays where it was; only the workspace moves.
    expect(await readFile(join(source, 'index.html'), 'utf8')).toBe('<h1>Plan</h1>')
    expect(first.share).not.toHaveBeenCalled()

    // Another member's workspace takes the same copy and brings none of its own files into it.
    const theirs = join(root, 'viewer', 'Projects', 'Plan')
    await mkdir(theirs, { recursive: true })
    await writeFile(join(theirs, 'stale.txt'), 'old')
    const second = device('viewer', 'view', { managedRoot: root, path: theirs, members })
    await second.pass()
    expect(second.bind).toHaveBeenCalledWith('w1', target)
    expect(await readdir(target)).toEqual(['index.html'])

    // Bound there, the folder sends changes because a member on this Host may write, though this member only views.
    const bound = device('viewer', 'view', { managedRoot: root, path: target, members, described: true })
    await bound.pass()
    expect(bound.bind).not.toHaveBeenCalled()
    expect(bound.share).toHaveBeenCalledWith({ id: 'f-project', owner: SCOPE, path: target })
  })

  it('waits for the owner to describe the folder before a member shares anything', async () => {
    const { pass, share, project } = device('editor', 'edit')
    await pass()
    expect(share).not.toHaveBeenCalled()
    expect(project.folders.getMap('folders').size).toBe(0)
  })
})
