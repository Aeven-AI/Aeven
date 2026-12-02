/**
 * The CV and slides exporters' preview folders: under a configured preview root, which the hosted Host shares with
 * the sandbox user through ACLs, a new folder gives its group access so the Host can show the pictures to the model in
 * the same turn; in the system temp folder it stays private.
 */
import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

const SKILLS = ['cv', 'slides'] as const

/** Load one skill's preview-folder module from its source. */
async function previewFolderOf(skill: (typeof SKILLS)[number]): Promise<(prefix: string) => string> {
  const module = await import(`../../../../skills-src/${skill}/scripts/preview-folder.mjs`) as { previewFolder: (prefix: string) => string }
  return module.previewFolder
}

const made: string[] = []

afterEach(() => {
  vi.unstubAllEnvs()
  for (const path of made.splice(0)) rmSync(path, { recursive: true, force: true })
})

describe.skipIf(process.platform === 'win32')('export preview folders', () => {
  it.each(SKILLS)('%s: a folder under the configured preview root is open to its group', async (skill) => {
    const root = mkdtempSync(join(tmpdir(), 'avn-preview-root-'))
    made.push(root)
    vi.stubEnv('AVN_EXPORT_PREVIEW_DIR', join(root, '.aeven-previews'))
    const folder = (await previewFolderOf(skill))(`aeven-${skill}-test-`)
    expect(dirname(folder)).toBe(join(root, '.aeven-previews'))
    expect(statSync(folder).mode & 0o777).toBe(0o770)
  })

  it.each(SKILLS)('%s: a folder in the system temp folder stays private', async (skill) => {
    vi.stubEnv('AVN_EXPORT_PREVIEW_DIR', '')
    const folder = (await previewFolderOf(skill))(`aeven-${skill}-test-`)
    made.push(folder)
    expect(dirname(folder)).toBe(tmpdir())
    expect(statSync(folder).mode & 0o777).toBe(0o700)
  })
})
