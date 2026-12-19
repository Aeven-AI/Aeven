/**
 * The Host keeps a file's content from just before each change: one version per burst of changes by the same
 * author, the newest versions only, and nothing past the byte cap. An editor save and an agent tool's write intent
 * each leave a version the editor can read back.
 */
import { mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import LocalFileSystem from '@aeven/fs-local'
import { SandboxPolicyService } from '@aeven/sandbox-policy'
import { SessionId } from '@aeven/session'
import SessionProjectionRegistry from '@aeven/session-projection'
import TypertRegistry from '@aeven/typert-registry'
import { afterEach, describe, expect, it } from 'vitest'
import { FileHistory } from '../src/history.ts'
import { WorkspaceFiles } from '../src/index.ts'

const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

function folder(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

const bytes = (text: string) => Buffer.from(text, 'utf8')
const limits = { maxVersions: 3, maxBytes: 100, coalesceMs: 1000 }

describe('FileHistory', () => {
  it('keeps the content before a change and reads it back, newest first', async () => {
    const history = new FileHistory(folder('avn-history-'), limits)
    await history.record('/w/a.txt', bytes('one'), 'agent', 1_000)
    await history.record('/w/a.txt', bytes('two'), 'editor', 5_000)
    const entries = await history.list('/w/a.txt')
    expect(entries.map(entry => [entry.by, entry.at])).toEqual([['editor', 5_000], ['agent', 1_000]])
    expect(Buffer.from((await history.read('/w/a.txt', entries[1]!.version))!).toString()).toBe('one')
  })

  it('keeps one version for a burst of changes by the same author', async () => {
    const history = new FileHistory(folder('avn-history-'), limits)
    await history.record('/w/a.txt', bytes('before the turn'), 'agent', 1_000)
    await history.record('/w/a.txt', bytes('after the first edit'), 'agent', 1_500)
    await history.record('/w/a.txt', bytes('after a pause'), 'agent', 9_000)
    const entries = await history.list('/w/a.txt')
    expect(entries).toHaveLength(2)
    expect(Buffer.from((await history.read('/w/a.txt', entries[1]!.version))!).toString()).toBe('before the turn')
  })

  it('keeps nothing for a new file, an unchanged version, or a file past the byte cap', async () => {
    const history = new FileHistory(folder('avn-history-'), limits)
    await history.record('/w/a.txt', undefined, 'agent', 1_000)
    await history.record('/w/a.txt', bytes('x'.repeat(101)), 'agent', 2_000)
    expect(await history.list('/w/a.txt')).toEqual([])
    await history.record('/w/a.txt', bytes('same'), 'agent', 3_000)
    await history.record('/w/a.txt', bytes('same'), 'editor', 9_000)
    expect(await history.list('/w/a.txt')).toHaveLength(1)
  })

  it('keeps a turn\'s content apart from the previous turn\'s burst, and nothing equal to the newest version', async () => {
    const history = new FileHistory(folder('avn-history-'), limits)
    await history.keep('/w/a.txt', bytes('as turn one found it'), 'agent', 1_000)
    await history.keep('/w/a.txt', bytes('as turn two found it'), 'agent', 1_200)
    await history.keep('/w/a.txt', bytes('as turn two found it'), 'agent', 1_400)
    expect((await history.list('/w/a.txt')).map(entry => entry.at)).toEqual([1_200, 1_000])
  })

  it('keeps the newest versions and removes the content of the ones it drops', async () => {
    const root = folder('avn-history-')
    const history = new FileHistory(root, limits)
    for (const [index, text] of ['v1', 'v2', 'v3', 'v4', 'v5'].entries()) {
      await history.record('/w/a.txt', bytes(text), index % 2 === 0 ? 'agent' : 'editor', index * 10_000)
    }
    const entries = await history.list('/w/a.txt')
    expect(entries).toHaveLength(3)
    const [store] = readdirSync(root)
    expect(readdirSync(join(root, store!)).filter(name => name !== 'index.json')).toHaveLength(3)
    expect(await history.read('/w/a.txt', 'f'.repeat(64) as never)).toBeUndefined()
  })
})

describe('kept versions through the workspace service', () => {
  async function harness(beforeService: (ctx: Context) => void = () => {}) {
    const workspace = folder('avn-history-ws-')
    writeFileSync(join(workspace, 'app.js'), 'original\n')
    const ctx = new Context()
    await ctx.plugin(LocalFileSystem, { cwd: workspace })
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SandboxPolicyService, { mode: 'workspace-write', workspaceRoot: workspace })
    await ctx.plugin(TypertRegistry)
    ctx.provide('sessionQuery')
    ctx.set('sessionQuery', {
      observeSession: async () => ({ header: { id: 's1', cwd: workspace }, projections: { values: {} }, [Symbol.dispose]() {} }),
    })
    beforeService(ctx)
    await ctx.plugin(WorkspaceFiles, WorkspaceFiles.Config({ historyDir: folder('avn-history-store-') } as Parameters<typeof WorkspaceFiles.Config>[0]))
    return { ctx, files: ctx.get('workspaceFiles') as WorkspaceFiles, workspace }
  }

  const signal = new AbortController().signal
  const session = SessionId('s1')

  it('keeps the content an editor save replaces', async () => {
    const { files } = await harness()
    const doc = await files.open(session, 'app.js', signal)
    await files.write(session, 'app.js', 'edited\n', doc.version, signal)
    const history = await files.fileHistory(session, 'app.js', signal)
    expect(history).toMatchObject({ available: true, entries: [{ by: 'editor', version: doc.version }] })
    expect(await files.historyVersion(session, 'app.js', doc.version, signal)).toEqual({ text: 'original\n' })
  })

  it('keeps the content before an agent tool writes the file, and lets the write go ahead', async () => {
    const { ctx, files, workspace } = await harness()
    const target = await ctx.fs.resolve(join(workspace, 'app.js'), { signal })
    const decision = await ctx.waterfall('fs/write-intent', target, undefined, () => undefined)
    expect(decision).toBeUndefined()
    writeFileSync(join(workspace, 'app.js'), 'written\n')
    expect((await files.fileHistory(session, 'app.js', signal)).entries).toMatchObject([{ by: 'agent' }])
  })

  it('keeps the content before an agent edit even when a policy decides the edit without delegating', async () => {
    // Registered before the service, as the observation policy loads first; it answers without calling next().
    const policyVersion = { version: 'policy' }
    const { ctx, files, workspace } = await harness((early) => {
      early.on('fs/edit-intent', () => Promise.resolve(policyVersion as never))
    })
    const target = await ctx.fs.resolve(join(workspace, 'app.js'), { signal })
    expect(await ctx.waterfall('fs/edit-intent', target, undefined, () => undefined)).toBe(policyVersion)
    writeFileSync(join(workspace, 'app.js'), 'edited\n')
    expect((await files.fileHistory(session, 'app.js', signal)).entries).toMatchObject([{ by: 'agent' }])
  })

  it('reports no versions where the deployment keeps none', async () => {
    const workspace = folder('avn-history-off-')
    writeFileSync(join(workspace, 'a.txt'), 'x')
    const ctx = new Context()
    await ctx.plugin(LocalFileSystem, { cwd: workspace })
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SandboxPolicyService, { mode: 'workspace-write', workspaceRoot: workspace })
    await ctx.plugin(TypertRegistry)
    ctx.provide('sessionQuery')
    ctx.set('sessionQuery', {
      observeSession: async () => ({ header: { id: 's1', cwd: workspace }, projections: { values: {} }, [Symbol.dispose]() {} }),
    })
    await ctx.plugin(WorkspaceFiles, WorkspaceFiles.Config({} as Parameters<typeof WorkspaceFiles.Config>[0]))
    const files = ctx.get('workspaceFiles') as WorkspaceFiles
    expect(await files.fileHistory(session, 'a.txt', signal)).toEqual({ available: false, entries: [] })
  })

  it('keeps a produced file as each turn finds it before its first tool runs, and lists no version equal to the file now', async () => {
    const { ctx, files, workspace } = await harness()
    const agent = { session: { id: 's1', header: { id: 's1', cwd: workspace } } }
    const produced = { calls: {}, turns: [{ turn: 1, produced: [{ seq: 1, path: 'app.js', created: true, declared: true }] }] }
    const projections = ctx.get('sessionProjections') as { stateOf: (...args: unknown[]) => unknown }
    projections.stateOf = (_session, key) => key === 'turnDeliverables' ? produced : undefined
    // A later step than the first, whose Files status would wait for a window.
    const beginTurn = async (turn: number, tool: () => void) => {
      await ctx.waterfall('agent/pre-step', { agent, messages: [], turn, step: 2, signal } as never, () => Promise.resolve({ kind: 'continue' } as never))
      await ctx.waterfall('tools/pre-execute', { agent, signal } as never, () => {
        tool()
        return Promise.resolve({ kind: 'allow' } as never)
      })
    }

    await beginTurn(1, () => { writeFileSync(join(workspace, 'app.js'), 'changed by a command\n') })
    const listed = await files.fileHistory(session, 'app.js', signal)
    expect(listed.entries).toMatchObject([{ by: 'agent' }])
    expect(await files.historyVersion(session, 'app.js', listed.entries[0]!.version, signal)).toEqual({ text: 'original\n' })

    await beginTurn(2, () => {})
    expect((await files.fileHistory(session, 'app.js', signal)).entries).toHaveLength(1)
  })

  it('restores files into missing folders, removes the others, and keeps what it replaced', async () => {
    const { files, workspace } = await harness()
    writeFileSync(join(workspace, 'extra.js'), 'extra\n')

    await files.restoreFiles(session, '', [
      { place: 'app.js', bytes: bytes('restored\n'), reported: true },
      { place: 'src/deep/new.js', bytes: bytes('new\n'), reported: false },
    ], [{ place: 'extra.js', reported: true }, { place: 'gone.js', reported: true }], signal)

    expect(readFileSync(join(workspace, 'app.js'), 'utf8')).toBe('restored\n')
    expect(readFileSync(join(workspace, 'src/deep/new.js'), 'utf8')).toBe('new\n')
    expect(readdirSync(workspace).sort()).toEqual(['app.js', 'src'])
    expect((await files.fileHistory(session, 'app.js', signal)).entries).toMatchObject([{ by: 'editor' }])
    await expect(files.restoreFiles(session, '', [{ place: '../outside.js', bytes: bytes('x'), reported: true }], [], signal)).rejects.toThrow()
  })

  it('writes and removes nothing through a link that leads out of the workspace', async () => {
    const { files, workspace } = await harness()
    const other = folder('avn-history-other-')
    writeFileSync(join(other, 'theirs.png'), 'theirs')
    symlinkSync(other, join(workspace, 'store'))
    symlinkSync(join(other, 'theirs.png'), join(workspace, 'icon.png'))

    await expect(files.restoreFiles(session, '', [{ place: 'store/mine.png', bytes: bytes('x'), reported: true }], [], signal)).rejects.toThrow()
    await expect(files.restoreFiles(session, '', [], [{ place: 'store/theirs.png', reported: true }], signal)).rejects.toThrow()
    // The link itself is replaced, never the file it names.
    await files.restoreFiles(session, '', [{ place: 'icon.png', bytes: bytes('mine'), reported: true }], [], signal)
    expect(readFileSync(join(workspace, 'icon.png'), 'utf8')).toBe('mine')
    expect(readdirSync(other)).toEqual(['theirs.png'])
    expect(readFileSync(join(other, 'theirs.png'), 'utf8')).toBe('theirs')
  })
})
