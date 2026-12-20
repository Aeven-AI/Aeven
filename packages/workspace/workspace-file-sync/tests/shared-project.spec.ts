/**
 * A workspace the account's `workspace/shared-projects` document names as a shared project syncs in the project's
 * scope: with the devices of the members its `project/members` document lists, under the folder id only the project's
 * owner describes.
 */
import type { Context } from '@deepseek-ai/cordis'
import { mkdir, mkdtemp, readFile, readdir, readlink, realpath, rm, symlink, writeFile } from 'node:fs/promises'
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
  options: {
    described?: boolean
    accountFolder?: string
    managedRoot?: string
    path?: string
    /** The workspace arrived from another device and has no directory here. */
    arriving?: boolean
    members?: ReadonlySet<string>
    paused?: boolean
    /** The account's Aeven folder here. */
    aevenFolder?: string
    keeper?: string
    root?: string
  } = {},
) {
  const workspace = {
    id: 'w1', owner,
    ...options.arriving === true ? { kind: 'remote' } : { kind: 'folder', path: options.path ?? '/tmp/shared-project-w1' }, title: 'Plan', isBuiltIn: false,
    updatedAt: '2026-12-11T00:00:00.000Z',
  }
  const bind = vi.fn(() => Promise.resolve())
  const share = vi.fn(() => Promise.resolve())
  const unshare = vi.fn(() => Promise.resolve())
  const setPaused = vi.fn(() => Promise.resolve())
  const setPeers = vi.fn(() => Promise.resolve())
  const project = { peers: new Y.Doc(), folders: new Y.Doc(), members: new Y.Doc() }
  project.members.getMap('members').set('owner', 'owner')
  project.members.getMap('members').set(owner, role)
  project.peers.getMap('peers').set('peer-friend', { member: 'owner' })
  project.peers.getMap('peers').set('peer-gone', { member: 'removed' })
  if (options.described === true) project.folders.getMap('folders').set(PROJECT, {
    folder: 'f-project', bytes: 10, files: 1, ...options.keeper === undefined ? {} : { keeper: options.keeper },
  })
  const documents: Record<string, Y.Doc> = { 'file-sync/peers': project.peers, 'file-sync/folders': project.folders, 'project/members': project.members }
  const ctx = {
    bail: () => options.aevenFolder,
    workspaceRegistry: {
      list: () => [workspace], get: () => workspace, filesPaused: () => options.paused === true, bind, setFileStatus: vi.fn(),
    },
    fileSync: { peerId: () => Promise.resolve('peer-self'), setPeers, setPaused, share, status: () => undefined, unshare },
    sync: {
      status: (scope: string) => (scope === SCOPE ? { state: 'online', device: 'project-device' } : { state: 'starting' }),
      openDocument: (_scope: string, name: string) => Promise.resolve({ doc: documents[name], close: () => {} }),
      projectMembers: (projectId: string) => (projectId === PROJECT
        ? options.members ?? new Set([owner])
        : new Set()),
    },
    logger: () => ({ warn: () => {}, info: () => {} }),
  } as unknown as Context
  const files = new WorkspaceFiles(ctx, {
    completeDirectory: '/tmp/shared-project-complete', minFreeDiskRatio: 0.1, managedRoot: options.managedRoot, root: options.root,
  } as unknown as WorkspaceFilesOptions)
  const accountFolders = new Y.Doc()
  if (options.accountFolder !== undefined) accountFolders.getMap('folders').set('w1', { folder: options.accountFolder, bytes: 5, files: 1 })
  const shared = new Y.Doc()
  shared.getMap('workspaces').set('w1', { projectId: PROJECT, scope: SCOPE })
  const internals = files as unknown as { accounts: Map<string, Promise<unknown>>; reconcileNow(owner: string): Promise<void> }
  internals.accounts.set(owner, Promise.resolve({ device: 'd1', peers: { doc: new Y.Doc() }, folders: { doc: accountFolders }, shared: { doc: shared } }))
  return { pass: () => internals.reconcileNow(owner), share, unshare, setPeers, setPaused, bind, project, accountFolders, shared }
}

describe('a workspace shared as a project', () => {
  it('reports a peer change the file sync refuses instead of leaving a rejection', async () => {
    const { pass, setPeers, project } = device('owner', 'owner', { accountFolder: 'f-account' })
    await pass()
    setPeers.mockImplementation(() => Promise.reject(new Error('Syncthing answered 500')))
    // Another member's device joins: the change arrives from the relay, not from this device.
    const remote = new Y.Doc()
    remote.getMap('peers').set('peer-new', { member: 'owner' })
    Y.applyUpdate(project.peers, Y.encodeStateAsUpdate(remote))
    await vi.waitFor(() => { expect(setPeers).toHaveBeenCalledTimes(2) })
    await new Promise<void>((resolve) => { setImmediate(resolve) })
  })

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

  it('keeps a project in the Aeven folder on one of the owner\'s devices only', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'shared-project-keeper-')))
    cleanups.push(() => rm(root, { recursive: true, force: true }))
    const options = { described: true, aevenFolder: root, path: join(root, 'chats/plan'), root: join(root, '.placed') }
    const first = device('owner', 'owner', options)
    await first.pass()
    expect(first.project.folders.getMap('folders').get(PROJECT)).toMatchObject({ keeper: 'd1' })
    expect(first.bind).not.toHaveBeenCalled()
    const second = device('owner', 'owner', { ...options, keeper: 'd0' })
    await second.pass()
    expect(second.bind).toHaveBeenCalledWith('w1', join(root, '.placed', 'Plan'))
    expect(second.share).not.toHaveBeenCalled()
  })

  it('shares a member\'s folder under the owner\'s folder id and publishes the member\'s device', async () => {
    const member = device('member', 'member', { described: true })
    await member.pass()
    expect(member.share).toHaveBeenCalledWith({ id: 'f-project', owner: SCOPE, path: '/tmp/shared-project-w1' })
    expect(member.project.peers.getMap('peers').get('peer-self')).toEqual({ member: 'member' })
  })

  it('stops syncing the folder a member\'s workspace synced as before it became the project\'s', async () => {
    const root = await mkdtemp(join(tmpdir(), 'shared-project-superseded-'))
    cleanups.push(() => rm(root, { recursive: true, force: true }))
    const member = device('member', 'member', { described: true, accountFolder: 'f-account', path: root })
    const link = member.shared.getMap('workspaces').get('w1')
    member.shared.getMap('workspaces').delete('w1')
    await member.pass()
    expect(member.share).toHaveBeenCalledWith({ id: 'f-account', owner: 'member', path: root })

    member.shared.getMap('workspaces').set('w1', link)
    await member.pass()
    expect(member.share).toHaveBeenLastCalledWith({ id: 'f-project', owner: SCOPE, path: root })
    expect(member.unshare).toHaveBeenCalledWith('f-account')
  })

  it('shares the project\'s folder paused for an account that paused file sync, and syncing for one that did not', async () => {
    const paused = device('member', 'member', { described: true, paused: true })
    await paused.pass()
    expect(paused.setPaused).toHaveBeenCalledWith(SCOPE, true)
    expect(paused.setPaused.mock.invocationCallOrder[0]).toBeLessThan(paused.share.mock.invocationCallOrder[0] ?? 0)
    const syncing = device('member', 'member', { described: true })
    await syncing.pass()
    expect(syncing.setPaused).toHaveBeenLastCalledWith(SCOPE, false)
  })

  it('shares nothing for an account the Host does not sync the project for, whatever its link says', async () => {
    const { pass, share, project } = device('stranger', 'member', { described: true, members: new Set(['owner']) })
    await pass()
    expect(share).not.toHaveBeenCalled()
    expect(project.peers.getMap('peers').has('peer-self')).toBe(false)
  })

  it('seeds a metadata-only folder and resumes an interrupted seed without replacing committed files', async () => {
    const root = await mkdtemp(join(tmpdir(), 'shared-project-seed-'))
    cleanups.push(() => rm(root, { recursive: true, force: true }))
    const source = join(root, 'owner')
    const target = join(root, '.projects', PROJECT)
    await mkdir(join(target, '.stfolder'), { recursive: true })
    await mkdir(source)
    await writeFile(join(source, 'index.html'), 'first')
    await writeFile(join(source, '.aeven-workspace'), 'local')
    const owner = device('owner', 'owner', { managedRoot: root, path: source })
    await owner.pass()
    expect(await readFile(join(target, 'index.html'), 'utf8')).toBe('first')
    expect(await readdir(target)).not.toContain('.aeven-workspace')
    await writeFile(target + '.seeding', source)
    await writeFile(join(target, 'index.html'), 'edited')
    await writeFile(join(source, 'app.js'), 'second')
    await owner.pass()
    expect(await readFile(join(target, 'index.html'), 'utf8')).toBe('edited')
    expect(await readFile(join(target, 'app.js'), 'utf8')).toBe('second')
    expect(await readdir(join(root, '.projects'))).toEqual([PROJECT])
  })

  it('finishes an interrupted seed from the workspace folder once the folder it started from is gone', async () => {
    const root = await mkdtemp(join(tmpdir(), 'shared-project-moved-'))
    cleanups.push(() => rm(root, { recursive: true, force: true }))
    const source = join(root, 'moved')
    const target = join(root, '.projects', PROJECT)
    await mkdir(target, { recursive: true })
    await writeFile(join(target, 'index.html'), 'committed')
    await writeFile(target + '.seeding', join(root, 'before-move'))
    await mkdir(source)
    await writeFile(join(source, 'index.html'), 'moved copy')
    await writeFile(join(source, 'app.js'), 'rest')
    await device('owner', 'owner', { managedRoot: root, path: source }).pass()
    expect(await readFile(join(target, 'index.html'), 'utf8')).toBe('committed')
    expect(await readFile(join(target, 'app.js'), 'utf8')).toBe('rest')
    expect(await readdir(join(root, '.projects'))).toEqual([PROJECT])
  })

  it('on a Host of many accounts, binds every member to one copy that the first member\'s files seed', async () => {
    const root = await mkdtemp(join(tmpdir(), 'shared-project-managed-'))
    cleanups.push(() => rm(root, { recursive: true, force: true }))
    const source = join(root, 'owner', 'Projects', 'Plan')
    await mkdir(join(source, 'node_modules', 'dep'), { recursive: true })
    await writeFile(join(source, 'index.html'), '<h1>Plan</h1>')
    await writeFile(join(source, 'node_modules', 'dep', 'index.js'), 'left out')
    const members = new Set(['owner', 'member'])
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
    const theirs = join(root, 'member', 'Projects', 'Plan')
    await mkdir(theirs, { recursive: true })
    await writeFile(join(theirs, 'stale.txt'), 'old')
    const second = device('member', 'member', { managedRoot: root, path: theirs, members })
    await second.pass()
    expect(second.bind).toHaveBeenCalledWith('w1', target)
    expect(await readdir(target)).toEqual(['index.html'])

    // Bound there, the member's workspace shares the one copy.
    const bound = device('member', 'member', { managedRoot: root, path: target, members, described: true })
    await bound.pass()
    expect(bound.bind).not.toHaveBeenCalled()
    expect(bound.share).toHaveBeenCalledWith({ id: 'f-project', owner: SCOPE, path: target })
  })

  it('on a Host of many accounts, binds an arriving workspace only once the project is described as a folder', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'shared-project-arriving-')))
    cleanups.push(() => rm(root, { recursive: true, force: true }))
    const members = new Set(['owner', 'member'])
    // Git sync clones a project's repository only for a workspace bound to no directory.
    const repository = device('member', 'member', { managedRoot: root, arriving: true, members })
    await repository.pass()
    expect(repository.bind).not.toHaveBeenCalled()
    const folder = device('member', 'member', { managedRoot: root, arriving: true, members, described: true })
    await folder.pass()
    expect(folder.bind).toHaveBeenCalledWith('w1', join(root, '.projects', PROJECT))
  })

  it('on a Host of many accounts, seeds the copy with an app\'s link to its packages', async () => {
    const root = await mkdtemp(join(tmpdir(), 'shared-project-linked-'))
    cleanups.push(() => rm(root, { recursive: true, force: true }))
    const template = join(root, 'template', 'node_modules')
    await mkdir(join(template, 'vite'), { recursive: true })
    const source = join(root, 'owner', 'Projects', 'Site')
    await mkdir(join(source, 'app'), { recursive: true })
    await writeFile(join(source, 'app', 'package.json'), '{}')
    await symlink(template, join(source, 'app', 'node_modules'))
    const target = await realpath(root).then(real => join(real, '.projects', PROJECT))

    const owner = device('owner', 'owner', { managedRoot: root, path: source, members: new Set(['owner']) })
    await owner.pass()
    expect(owner.bind).toHaveBeenCalledWith('w1', target)
    expect(await readlink(join(target, 'app', 'node_modules'))).toBe(template)
  })

  it('waits for the owner to describe the folder before a member shares anything', async () => {
    const { pass, share, project } = device('member', 'member')
    await pass()
    expect(share).not.toHaveBeenCalled()
    expect(project.folders.getMap('folders').size).toBe(0)
  })
})

/**
 * One Host serving the accounts `owner` and `member`, each with its own workspace bound to the project's one folder,
 * and the project's documents, counting each time they are opened and closed.
 */
function host(setup: { described: boolean; arriving?: string } = { described: true }) {
  const path = '/tmp/shared-project-managed-copy'
  const workspaces = ['owner', 'member'].map(owner => ({
    id: `w-${owner}`, owner, title: 'Plan', isBuiltIn: false, updatedAt: '2026-12-11T00:00:00.000Z',
    ...setup.arriving === owner ? { kind: 'remote' } : { kind: 'folder', path },
  }))
  let present = new Set(['owner', 'member'])
  const members = new Set(['owner', 'member'])
  const opened = vi.fn()
  const closed = vi.fn()
  const project = { peers: new Y.Doc(), folders: new Y.Doc(), members: new Y.Doc() }
  project.members.getMap('members').set('owner', 'owner')
  project.members.getMap('members').set('member', 'member')
  if (setup.described) project.folders.getMap('folders').set(PROJECT, { folder: 'f-project', bytes: 10, files: 1 })
  const documents: Record<string, Y.Doc> = { 'file-sync/peers': project.peers, 'file-sync/folders': project.folders, 'project/members': project.members }
  const unshare = vi.fn(() => Promise.resolve())
  const ctx = {
    bail: () => undefined,
    workspaceRegistry: {
      list: () => workspaces.filter(workspace => present.has(workspace.owner)),
      get: (id: string) => workspaces.find(workspace => workspace.id === id),
      filesPaused: () => false, bind: vi.fn(), setFileStatus: vi.fn(),
    },
    fileSync: {
      peerId: () => Promise.resolve('peer-self'), setPeers: vi.fn(), setPaused: vi.fn(), share: vi.fn(), status: () => undefined, unshare,
    },
    sync: {
      status: () => ({ state: 'online', device: 'project-device' }),
      openDocument: (_scope: string, name: string) => {
        opened(name)
        return Promise.resolve({ doc: documents[name], close: () => { closed(name) } })
      },
      projectMembers: (projectId: string) => (projectId === PROJECT ? members : new Set()),
    },
    logger: () => ({ warn: () => {}, info: () => {} }),
  } as unknown as Context
  const files = new WorkspaceFiles(ctx, {
    completeDirectory: '/tmp/shared-project-complete', minFreeDiskRatio: 0.1, managedRoot: '/tmp',
  } as unknown as WorkspaceFilesOptions)
  const internals = files as unknown as {
    accounts: Map<string, Promise<unknown>>
    reconcileNow(owner: string): Promise<void>
    bindManagedProject(workspace: { id: string; kind: string }): Promise<boolean>
    indexLinks(owner: string, scopes: ReadonlySet<string>): void
    sharedOf(workspace: string): unknown
  }
  // A workspace with a directory is bound to the Host's one copy already.
  const bound: string[] = []
  internals.bindManagedProject = (workspace) => {
    if (workspace.kind === 'remote') bound.push(workspace.id)
    return Promise.resolve(workspace.kind === 'remote')
  }
  for (const owner of ['owner', 'member']) {
    const shared = new Y.Doc()
    shared.getMap('workspaces').set(`w-${owner}`, { projectId: PROJECT, scope: SCOPE })
    internals.accounts.set(owner, Promise.resolve({ device: 'd1', peers: { doc: new Y.Doc() }, folders: { doc: new Y.Doc() }, shared: { doc: shared } }))
    internals.indexLinks(owner, new Set([SCOPE]))
  }
  return {
    files, unshare, opened, closed, members, bound,
    pass: (owner: string) => internals.reconcileNow(owner),
    sharedOf: (workspace: string) => internals.sharedOf(workspace),
    remove: (owner: string) => { present = new Set([...present].filter(entry => entry !== owner)) },
  }
}

describe('a shared project\'s folder on a Host serving many accounts', () => {
  it('stays shared for the members still here when one member\'s workspace goes, and stops once the last one goes', async () => {
    const h = host()
    await h.pass('owner')
    await h.pass('member')
    expect(h.sharedOf('w-owner')).toBeDefined()
    expect(h.sharedOf('w-member')).toBeDefined()
    h.remove('member')
    await h.pass('member')
    expect(h.unshare).not.toHaveBeenCalled()
    expect(h.sharedOf('w-owner')).toBeDefined()
    expect(h.sharedOf('w-member')).toBeUndefined()
    h.remove('owner')
    await h.pass('owner')
    expect(h.unshare).toHaveBeenCalledWith('f-project')
  })

  it('binds a member\'s arriving workspace once the owner\'s account on the same Host describes the folder', async () => {
    const h = host({ described: false, arriving: 'member' })
    await h.pass('member')
    expect(h.bound).toEqual([])
    await h.pass('owner')
    await vi.waitFor(() => { expect(h.bound).toEqual(['w-member']) })
  })

  it('closes the project\'s documents and stops sharing its folder once the last member here left, and opens them afresh on a rejoin', async () => {
    const h = host()
    await h.pass('owner')
    const opens = h.opened.mock.calls.length
    expect(opens).toBeGreaterThan(0)
    h.members.clear()
    await h.files.leftProject(SCOPE)
    expect(h.closed.mock.calls.map(([name]) => name as string).sort()).toEqual(['file-sync/folders', 'file-sync/peers', 'file-sync/turns', 'project/members'])
    expect(h.unshare).toHaveBeenCalledWith('f-project')
    expect(h.sharedOf('w-owner')).toBeUndefined()
    // Joining again opens the project's documents from the sync service, not the closed ones.
    h.members.add('owner')
    await h.pass('owner')
    expect(h.opened.mock.calls.length).toBe(opens * 2)
    expect(h.sharedOf('w-owner')).toBeDefined()
  })
})

describe('a change of a shared project', () => {
  /** A Host with open accounts, each reconciliation recorded instead of run. */
  async function accounts(linked: Record<string, string | undefined>) {
    const docs = new Map<string, Y.Doc>()
    const docOf = (owner: string, name: string): Y.Doc => {
      const key = `${owner}/${name}`
      if (!docs.has(key)) docs.set(key, new Y.Doc())
      return docs.get(key) as Y.Doc
    }
    for (const [owner, scope] of Object.entries(linked)) {
      if (scope !== undefined) docOf(owner, 'workspace/shared-projects').getMap('workspaces').set(`w-${owner}`, { projectId: PROJECT, scope })
    }
    const ctx = {
      bail: () => undefined,
      workspaceRegistry: { list: () => [], get: () => undefined, filesPaused: () => false, setFileStatus: vi.fn() },
      fileSync: { peerId: () => Promise.resolve('peer-self'), setPeers: vi.fn(), setPaused: vi.fn(), status: () => undefined },
      sync: {
        status: () => ({ state: 'online', device: 'd1' }),
        devices: () => Promise.resolve([]),
        openDocument: (owner: string, name: string) => Promise.resolve({ doc: docOf(owner, name), close: () => {} }),
      },
      logger: () => ({ warn: () => {}, info: () => {} }),
    } as unknown as Context
    const files = new WorkspaceFiles(ctx, { completeDirectory: '/tmp/shared-project-complete', minFreeDiskRatio: 0.1 } as unknown as WorkspaceFilesOptions)
    const reconciled: string[] = []
    const internals = files as unknown as { reconcileNow(owner: string): Promise<void>; accounts: Map<string, Promise<unknown>> }
    internals.reconcileNow = (owner: string) => {
      reconciled.push(owner)
      return Promise.resolve()
    }
    for (const owner of Object.keys(linked)) await files.attach(owner)
    reconciled.length = 0
    return { files, reconciled, internals, docOf }
  }

  it('reconciles only the accounts linked to the project, without waiting on an unrelated account still opening', async () => {
    const { files, reconciled, internals, docOf } = await accounts({ owner: SCOPE, member: SCOPE, other: 'project-elsewhere', idle: undefined })
    // An account whose documents never finish opening has nothing to do with the project.
    internals.accounts.set('slow', new Promise(() => {}))
    await files.projectChanged(SCOPE)
    expect(reconciled.sort()).toEqual(['member', 'owner'])

    // A link written later joins the project's accounts; a reset account leaves them.
    docOf('idle', 'workspace/shared-projects').getMap('workspaces').set('w-idle', { projectId: PROJECT, scope: SCOPE })
    await new Promise(resolve => setImmediate(resolve))
    await files.reset('member')
    reconciled.length = 0
    await files.projectChanged(SCOPE)
    expect(reconciled.sort()).toEqual(['idle', 'owner'])
  })
})
