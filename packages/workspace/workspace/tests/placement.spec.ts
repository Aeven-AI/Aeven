/** Directory names a workspace lands in, which another device or the workspace's title chose. */
import { mkdtempSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { hintedDirectory, placeWorkspace } from '../src/placement.ts'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

it('names no directory Windows cannot make for a hint another platform wrote', () => {
  for (const hint of ['Projects/what?', 'Projects/con', 'aux.notes/site', 'Projects/ends. ', 'a|b']) {
    expect(hintedDirectory(hint, 'win32')).toBeUndefined()
    expect(hintedDirectory(hint, 'darwin')).toBe(join(homedir(), ...hint.split('/')))
  }
  expect(hintedDirectory('Projects/console', 'win32')).toBe(join(homedir(), 'Projects', 'console'))
})

it('marks a title that is the name of a Windows device', async () => {
  const root = mkdtempSync(join(tmpdir(), 'avn-placement-'))
  roots.push(root)
  expect(basename(await placeWorkspace('aux', undefined, root))).toBe('_aux')
  expect(basename(await placeWorkspace('Auxiliary', undefined, root))).toBe('Auxiliary')
})
