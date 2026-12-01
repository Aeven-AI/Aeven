/**
 * A source preview page never passes `maxBytes`: a file with very long lines, such as a page with inlined images,
 * shows its start cut at the last whole character within the cap and reported not at EOF, instead of being refused.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import LocalFileSystem from '@aeven/fs-local'
import { SandboxPolicyService } from '@aeven/sandbox-policy'
import { SessionId } from '@aeven/session'
import SessionProjectionRegistry from '@aeven/session-projection'
import TypertRegistry from '@aeven/typert-registry'
import { afterEach, describe, expect, it } from 'vitest'
import { WorkspaceFiles } from '../src/index.ts'

const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

/**
 * Mount the workspace service over a temporary workspace with a small page cap.
 * @param files - workspace-relative file names and their text.
 * @param maxBytes - the page cap.
 */
async function harness(files: Record<string, string>, maxBytes: number): Promise<WorkspaceFiles> {
  const workspace = mkdtempSync(join(tmpdir(), 'avn-read-page-'))
  dirs.push(workspace)
  for (const [name, text] of Object.entries(files)) writeFileSync(join(workspace, name), text)
  const ctx = new Context()
  await ctx.plugin(LocalFileSystem, { cwd: workspace })
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SandboxPolicyService, { mode: 'workspace-write', workspaceRoot: workspace })
  await ctx.plugin(TypertRegistry)
  ctx.provide('sessionQuery')
  ctx.set('sessionQuery', {
    observeSession: async () => ({ header: { id: 's1', cwd: workspace }, projections: { values: {} }, [Symbol.dispose]() {} }),
  })
  await ctx.plugin(WorkspaceFiles, WorkspaceFiles.Config({ maxBytes } as Parameters<typeof WorkspaceFiles.Config>[0]))
  return ctx.get('workspaceFiles') as WorkspaceFiles
}

const signal = new AbortController().signal
const read = async (files: WorkspaceFiles, path: string) => {
  const page = await files.read(SessionId('s1'), path, signal)
  return { text: page.text, eof: page.eof }
}

describe('workspace file preview pages', () => {
  it('cuts a line longer than the cap at the cap instead of refusing the file', async () => {
    const files = await harness({ 'page.html': `<img src="data:${'A'.repeat(100)}">\n<p>after</p>\n` }, 16)
    expect(await read(files, 'page.html')).toEqual({ text: '<img src="data:A', eof: false })
  })

  it('ends a cut on a whole character', async () => {
    // "é" takes two bytes, so a 4-byte cap after "ab" leaves no room for half of it.
    const files = await harness({ 'accent.txt': 'abé'.repeat(4) }, 4)
    expect(await read(files, 'accent.txt')).toEqual({ text: 'abé', eof: false })
    const tight = await harness({ 'accent.txt': 'abé'.repeat(4) }, 3)
    expect(await read(tight, 'accent.txt')).toEqual({ text: 'ab', eof: false })
  })

  it('cuts after whole lines that fill the cap', async () => {
    const files = await harness({ 'lines.txt': 'abc\ndef\nghi\n' }, 7)
    expect(await read(files, 'lines.txt')).toEqual({ text: 'abc\ndef', eof: false })
  })

  it('returns a file within the cap whole', async () => {
    const files = await harness({ 'short.txt': 'abc\ndef\n' }, 64)
    expect(await read(files, 'short.txt')).toEqual({ text: 'abc\ndef', eof: true })
  })
})
