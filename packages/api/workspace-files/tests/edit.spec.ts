/**
 * The editor opens a whole text file with its version and saves it only over that version: a file that changed or
 * went away since is reported as a conflict, never overwritten, and a save keeps the file's permissions and any
 * byte-order mark. Writing needs a policy wider than read-only and a file inside the workspace; a symbolic link saves
 * its target, which must itself be inside the workspace.
 */
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import LocalFileSystem from '@aeven/fs-local'
import { SandboxPolicyService } from '@aeven/sandbox-policy'
import { SessionId } from '@aeven/session'
import SessionProjectionRegistry from '@aeven/session-projection'
import TypertRegistry from '@aeven/typert-registry'
import { afterEach, describe, expect, it } from 'vitest'
import { clipLines, WorkspaceFiles } from '../src/index.ts'
import type { WorkspaceFileVersion } from '../src/types.ts'

const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

/**
 * Mount the workspace service over a temporary workspace.
 * @param files - workspace-relative file names and their content.
 * @param options - the file policy and the editor's byte cap.
 */
async function harness(
  files: Record<string, string | Buffer>,
  options: { mode?: 'read-only' | 'workspace-write'; maxEditBytes?: number; maxLineChars?: number } = {},
) {
  const workspace = mkdtempSync(join(tmpdir(), 'avn-edit-'))
  dirs.push(workspace)
  for (const [name, content] of Object.entries(files)) writeFileSync(join(workspace, name), content)
  const ctx = new Context()
  await ctx.plugin(LocalFileSystem, { cwd: workspace })
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SandboxPolicyService, { mode: options.mode ?? 'workspace-write', workspaceRoot: workspace })
  await ctx.plugin(TypertRegistry)
  ctx.provide('sessionQuery')
  ctx.set('sessionQuery', {
    observeSession: async () => ({ header: { id: 's1', cwd: workspace }, projections: { values: {} }, [Symbol.dispose]() {} }),
  })
  const config = {
    ...options.maxEditBytes === undefined ? {} : { maxEditBytes: options.maxEditBytes },
    ...options.maxLineChars === undefined ? {} : { maxLineChars: options.maxLineChars },
  }
  await ctx.plugin(WorkspaceFiles, WorkspaceFiles.Config(config as Parameters<typeof WorkspaceFiles.Config>[0]))
  return { files: ctx.get('workspaceFiles') as WorkspaceFiles, workspace, ctx }
}

const signal = new AbortController().signal
const session = SessionId('s1')

describe('opening a file to edit', () => {
  it('returns the whole text, its version, and that it can be saved', async () => {
    const { files } = await harness({ 'app.js': 'const a = 1\n'.repeat(3) })
    const doc = await files.open(session, 'app.js', signal)
    expect(doc).toMatchObject({ text: 'const a = 1\n'.repeat(3), writable: true })
    expect(doc.version).toMatch(/^[0-9a-f]{64}$/)
  })

  it('opens read-only under a read-only policy', async () => {
    const { files } = await harness({ 'app.js': 'x' }, { mode: 'read-only' })
    expect((await files.open(session, 'app.js', signal)).writable).toBe(false)
  })

  it('opens a file outside the workspace read-only', async () => {
    const outside = mkdtempSync(join(tmpdir(), 'avn-edit-outside-'))
    dirs.push(outside)
    writeFileSync(join(outside, 'notes.txt'), 'x')
    const { files } = await harness({})
    expect((await files.open(session, join(outside, 'notes.txt'), signal)).writable).toBe(false)
  })

  it('refuses a file that is not text', async () => {
    const { files } = await harness({ 'blob.bin': Buffer.from([0x61, 0x00, 0x62]) })
    await expect(files.open(session, 'blob.bin', signal)).rejects.toMatchObject({ code: 'workspace-file/not-text' })
  })
})

describe('saving an edited file', () => {
  it('writes over the version it started from and returns the new version', async () => {
    const { files, workspace } = await harness({ 'app.js': 'old\n' })
    const doc = await files.open(session, 'app.js', signal)
    const saved = await files.write(session, 'app.js', 'new\n', doc.version, signal)
    expect(readFileSync(join(workspace, 'app.js'), 'utf8')).toBe('new\n')
    expect(saved.version).toBe((await files.open(session, 'app.js', signal)).version)
    // The next save starts from the version the last one returned.
    await files.write(session, 'app.js', 'newer\n', saved.version, signal)
    expect(readFileSync(join(workspace, 'app.js'), 'utf8')).toBe('newer\n')
  })

  it('refuses a stale version with the version now on disk, and leaves the file alone', async () => {
    const { files, workspace } = await harness({ 'app.js': 'old\n' })
    const doc = await files.open(session, 'app.js', signal)
    writeFileSync(join(workspace, 'app.js'), 'the agent wrote this\n')
    const now = (await files.open(session, 'app.js', signal)).version
    await expect(files.write(session, 'app.js', 'mine\n', doc.version, signal))
      .rejects.toMatchObject({ code: 'workspace-file/conflict', details: { version: now } })
    expect(readFileSync(join(workspace, 'app.js'), 'utf8')).toBe('the agent wrote this\n')
  })

  it('reports a file removed since it was opened as a conflict without a version', async () => {
    const { files, workspace } = await harness({ 'app.js': 'old\n' })
    const doc = await files.open(session, 'app.js', signal)
    unlinkSync(join(workspace, 'app.js'))
    await expect(files.write(session, 'app.js', 'mine\n', doc.version, signal))
      .rejects.toMatchObject({ code: 'workspace-file/conflict', details: { version: null } })
  })

  it('keeps the file\'s permissions and its byte-order mark', async () => {
    const { files, workspace } = await harness({ 'run.sh': '﻿echo old\n' })
    chmodSync(join(workspace, 'run.sh'), 0o755)
    const doc = await files.open(session, 'run.sh', signal)
    expect(doc.text.startsWith('﻿')).toBe(true)
    await files.write(session, 'run.sh', doc.text.replace('old', 'new'), doc.version, signal)
    expect(statSync(join(workspace, 'run.sh')).mode & 0o777).toBe(0o755)
    expect(readFileSync(join(workspace, 'run.sh'))[0]).toBe(0xEF)
  })

  it('refuses content above the cap and any save under a read-only policy', async () => {
    const big = await harness({ 'a.txt': 'x' }, { maxEditBytes: 4 })
    const version = (await big.files.open(session, 'a.txt', signal)).version
    await expect(big.files.write(session, 'a.txt', 'xxxxx', version, signal)).rejects.toMatchObject({ code: 'workspace-file/too-large' })
    const locked = await harness({ 'a.txt': 'x' }, { mode: 'read-only' })
    const base = (await locked.files.open(session, 'a.txt', signal)).version
    await expect(locked.files.write(session, 'a.txt', 'y', base, signal)).rejects.toMatchObject({ code: 'workspace-file/read-only' })
  })

  it('saves a symbolic link\'s target inside the workspace', async () => {
    const { files, workspace } = await harness({ 'real.js': 'x' })
    symlinkSync(join(workspace, 'real.js'), join(workspace, 'link.js'))
    const doc = await files.open(session, 'link.js', signal)
    await files.write(session, 'link.js', 'y', doc.version, signal)
    expect(readFileSync(join(workspace, 'real.js'), 'utf8')).toBe('y')
  })

  it('refuses a version the file never had', async () => {
    const { files } = await harness({ 'a.js': 'x' })
    await expect(files.write(session, 'a.js', 'y', 'f'.repeat(64) as WorkspaceFileVersion, signal))
      .rejects.toMatchObject({ code: 'workspace-file/conflict' })
  })
})

describe('announcing what the Files pane changed', () => {
  it('announces each change it makes, with the path that now names the entry, and none it refuses', async () => {
    const { files, ctx } = await harness({ 'app.js': 'old\n' })
    const changed: Array<[string, string]> = []
    ctx.on('workspace-files/changed', (sessionId, path) => { changed.push([sessionId, path]) })
    const doc = await files.open(session, 'app.js', signal)
    await files.write(session, 'app.js', 'new\n', doc.version, signal)
    await expect(files.write(session, 'app.js', 'stale\n', doc.version, signal)).rejects.toThrow()
    await files.createFile(session, '', 'notes.md', signal)
    await files.rename(session, 'notes.md', 'readme.md', signal)
    // Deleting is left out: on a Host with a trash it moves the file to the trash of whoever runs the tests.
    const copy = await files.duplicate(session, 'app.js', signal)
    expect(changed).toEqual([['s1', 'app.js'], ['s1', 'notes.md'], ['s1', 'readme.md'], ['s1', copy.path]])
  })
})

describe('what hears of a change before its caller does', () => {
  it('lets every listener finish stating the change before the save, the copy or the new file answers', async () => {
    const { files, ctx } = await harness({ 'app.js': 'old\n' })
    const stated: string[] = []
    ctx.on('workspace-files/changed', async (_sessionId, path) => {
      await new Promise((resolve) => { setTimeout(resolve, 5) })
      stated.push(path)
    })
    const doc = await files.open(session, 'app.js', signal)
    await files.write(session, 'app.js', 'new\n', doc.version, signal)
    expect(stated).toEqual(['app.js'])
    const copy = await files.duplicate(session, 'app.js', signal)
    expect(stated).toEqual(['app.js', copy.path])
    await files.createFile(session, '', 'notes.md', signal)
    expect(stated).toEqual(['app.js', copy.path, 'notes.md'])
  })
})

describe('opening a file with very long lines or too large to edit', () => {
  /** Stream text in the given pieces, as the filesystem's decoder hands it over. */
  async function* pieces(...texts: string[]): AsyncIterable<string> {
    for (const text of texts) yield text
  }

  it('shortens each line past the cap and counts what it leaves out', async () => {
    const view = await clipLines(pieces('short\n', 'x'.repeat(10), 'y'.repeat(5), '\nend'), 8, 1000)
    expect(view).toMatchObject({ text: 'short\nxxxxxxxx\nend', clipped: [{ line: 2, omitted: 7 }], complete: true })
  })

  it('never splits a character made of two halves', async () => {
    const view = await clipLines(pieces('ab😀cd'), 3, 1000)
    expect(view.text).toBe('ab')
    expect(view.clipped).toEqual([{ line: 1, omitted: 4 }])
  })

  it('stops at the byte cap and reports the view incomplete', async () => {
    const view = await clipLines(pieces('one\ntwo\nthree\n'), 100, 8)
    expect(view).toMatchObject({ text: 'one\ntwo\n', complete: false })
  })

  it('opens a file with a line past the cap read-only, every line shown', async () => {
    const { files } = await harness({ 'page.html': `<head>\n<img src="data:${'A'.repeat(50)}">\n</html>\n` })
    const small = await harness({ 'page.html': `<head>\n<img src="data:${'A'.repeat(50)}">\n</html>\n` }, { maxLineChars: 20 })
    const doc = await small.files.open(session, 'page.html', signal)
    expect(doc).toMatchObject({ writable: false, complete: true, clipped: [{ line: 2, omitted: 47 }] })
    expect(doc.text).toBe('<head>\n<img src="data:AAAAA\n</html>\n')
    expect((await files.open(session, 'page.html', signal)).writable).toBe(true)
  })

  it('opens a file larger than the edit cap read-only instead of refusing it', async () => {
    const { files } = await harness({ 'big.txt': 'line\n'.repeat(10) }, { maxEditBytes: 10 })
    expect(await files.open(session, 'big.txt', signal)).toMatchObject({ writable: false, complete: true, clipped: [], text: 'line\n'.repeat(10) })
  })
})

describe('saving a stored copy into the folder', () => {
  it('saves for a member who joined later only a copy the chat cited after they joined, while it hides earlier history', async () => {
    const { files, workspace, ctx } = await harness({})
    const store = mkdtempSync(join(tmpdir(), 'avn-copies-'))
    dirs.push(store)
    writeFileSync(join(store, 'early'), 'early bytes')
    writeFileSync(join(store, 'later'), 'later bytes')
    const cites = (attachmentId: string, time: number) => ({
      type: 'user/message', seq: time, time,
      data: { content: [{ type: 'image', attachment: { attachmentId } }] },
    })
    const events: unknown[] = [cites('sha256:early', 1_000), cites('sha256:later', 3_000)]
    ctx.provide('sessionPersistence', { inspect: async () => ({ meta: { owner: 'owner', project: 'p-1' }, events }), snapshot: async () => undefined } as never)
    ctx.provide('attachments', {
      fileHostPath: (ref: { attachmentId: string }) => join(store, ref.attachmentId.replace('sha256:', '')),
      imageHostPath: () => undefined,
    } as never)
    ctx.provide('identityUsers', { actingUser: () => ({ id: 'late' }), mayAccess: () => true, mayReach: () => true, historyStart: () => 2_000 } as never)

    expect(await files.saveCopy(session, 'sha256:early', 'early.png', signal)).toEqual({ path: 'early.png' })
    events.splice(1, 0, { type: 'group/history', seq: 1_500, time: 1_500, data: { shared: false, changedBy: { account: 'owner' } } })
    await expect(files.saveCopy(session, 'sha256:early', 'early-again.png', signal)).rejects.toMatchObject({ code: 'workspace-file/not-found' })
    expect(await files.saveCopy(session, 'sha256:later', 'later.png', signal)).toEqual({ path: 'later.png' })
    expect(readFileSync(join(workspace, 'later.png'), 'utf8')).toBe('later bytes')
  })
})
