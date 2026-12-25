/** The build a card draws for an app's source page lies inside that page's folder. */
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { builtPage } from '../src/built-page.ts'

const folders: string[] = []
afterEach(async () => {
  for (const folder of folders.splice(0)) await rm(folder, { recursive: true, force: true })
})

/** A fresh folder, removed after the case. */
async function folder(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), 'avn-built-page-'))
  folders.push(path)
  return path
}

describe('builtPage', () => {
  it('names the first build that exists, and none where there is none', async () => {
    const app = await folder()
    expect(await builtPage(app, ['dist/index.html', 'build/index.html'])).toBeUndefined()
    await mkdir(join(app, 'build'))
    await writeFile(join(app, 'build', 'index.html'), '<p>built</p>')
    expect(await builtPage(app, ['dist/index.html', 'build/index.html'])).toBe(join(app, 'build', 'index.html'))
  })

  it('skips a build reached through a link that leaves the folder', async () => {
    const [app, other] = [await folder(), await folder()]
    await writeFile(join(other, 'index.html'), '<p>another account</p>')
    await symlink(other, join(app, 'dist'))
    expect(await builtPage(app, ['dist/index.html'])).toBeUndefined()
  })
})
