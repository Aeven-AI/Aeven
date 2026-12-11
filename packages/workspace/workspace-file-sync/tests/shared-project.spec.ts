/**
 * A workspace the account's `workspace/shared-projects` document names as a shared project syncs in the project's
 * scope: with the devices of the members its `project/members` document lists, under the folder id only the project's
 * owner describes, and receive-only for a member who views.
 */
import type { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import { WorkspaceFiles, type WorkspaceFilesOptions } from '../src/files.ts'

const SCOPE = 'project-0123456789abcdef0123456789abcdef'
const PROJECT = '0123456789abcdef0123456789abcdef'

/** One device of `owner` with a folder workspace `w1` linked to the project, and the project's documents. */
function device(owner: string, role: string, options: { described?: boolean; accountFolder?: string } = {}) {
  const workspace = { id: 'w1', kind: 'folder', path: '/tmp/shared-project-w1', owner, title: 'Plan', isBuiltIn: false, updatedAt: '2026-12-11T00:00:00.000Z' }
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
    workspaceRegistry: { list: () => [workspace], get: () => workspace, filesPaused: () => false, bind: vi.fn(), setFileStatus: vi.fn() },
    fileSync: { peerId: () => Promise.resolve('peer-self'), setPeers, share, status: () => undefined, unshare: vi.fn() },
    sync: {
      status: (scope: string) => (scope === SCOPE ? { state: 'online', device: 'project-device' } : { state: 'starting' }),
      openDocument: (_scope: string, name: string) => Promise.resolve({ doc: documents[name], close: () => {} }),
    },
    logger: () => ({ warn: () => {}, info: () => {} }),
  } as unknown as Context
  const files = new WorkspaceFiles(ctx, { completeDirectory: '/tmp/shared-project-complete', minFreeDiskRatio: 0.1 } as unknown as WorkspaceFilesOptions)
  const accountFolders = new Y.Doc()
  if (options.accountFolder !== undefined) accountFolders.getMap('folders').set('w1', { folder: options.accountFolder, bytes: 5, files: 1 })
  const shared = new Y.Doc()
  shared.getMap('workspaces').set('w1', { projectId: PROJECT, scope: SCOPE })
  const internals = files as unknown as { accounts: Map<string, Promise<unknown>>; reconcileNow(owner: string): Promise<void> }
  internals.accounts.set(owner, Promise.resolve({ device: 'd1', peers: { doc: new Y.Doc() }, folders: { doc: accountFolders }, shared: { doc: shared } }))
  return { pass: () => internals.reconcileNow(owner), share, setPeers, project, accountFolders }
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

  it('waits for the owner to describe the folder before a member shares anything', async () => {
    const { pass, share, project } = device('editor', 'edit')
    await pass()
    expect(share).not.toHaveBeenCalled()
    expect(project.folders.getMap('folders').size).toBe(0)
  })
})
