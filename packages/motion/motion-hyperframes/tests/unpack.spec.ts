/**
 * A bundled film unpacked for the producer: each base64 `data:` URL becomes a file under `assets/` that the page names
 * by relative path, with an extension the browser and ffmpeg recognise, and the rest of the page stays as it was.
 */
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { fillAssets, unpackPage } from '../src/unpack.ts'

const AUDIO = Buffer.from('ID3 music')
const IMAGE = Buffer.from('RIFF picture')

let dir: string

beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'avn-unpack-')) })
afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

describe('unpackPage', () => {
  it('moves every base64 data URL into assets/ and names it there', async () => {
    const page = [
      '<div data-composition-id="demo">',
      `<audio src="data:audio/mpeg;base64,${AUDIO.toString('base64')}"></audio>`,
      `<div style="background:url(data:image/webp;base64,${IMAGE.toString('base64')})"></div>`,
      `<img src="data:image/webp;base64,${IMAGE.toString('base64')}">`,
      '<script>const blank = "data:image/png;base64,"</script>',
      '</div>',
    ].join('')
    await unpackPage(page, dir)
    const assets = (await readdir(join(dir, 'assets'))).sort()
    expect(assets).toHaveLength(2)
    const mp3 = assets.find(name => name.endsWith('.mp3'))
    const webp = assets.find(name => name.endsWith('.webp'))
    expect(await readFile(join(dir, 'assets', mp3!))).toEqual(AUDIO)
    expect(await readFile(join(dir, 'assets', webp!))).toEqual(IMAGE)
    expect(await readFile(join(dir, 'index.html'), 'utf8')).toBe([
      '<div data-composition-id="demo">',
      `<audio src="assets/${mp3!}"></audio>`,
      `<div style="background:url(assets/${webp!})"></div>`,
      `<img src="assets/${webp!}">`,
      '<script>const blank = "data:image/png;base64,"</script>',
      '</div>',
    ].join(''))
  })
})

describe('fillAssets', () => {
  it('copies the composition folder\'s assets the page did not carry, and keeps the ones it did', async () => {
    const folder = join(dir, 'folder')
    const unpacked = join(dir, 'unpacked')
    await mkdir(join(folder, 'assets'), { recursive: true })
    await mkdir(join(unpacked, 'assets'), { recursive: true })
    await writeFile(join(folder, 'index.html'), '<html></html>')
    await writeFile(join(folder, 'assets', 'score.mp3'), 'folder music')
    await writeFile(join(folder, 'assets', 'logo.png'), 'folder logo')
    await writeFile(join(unpacked, 'assets', 'logo.png'), 'page logo')
    await fillAssets(folder, unpacked)
    expect(await readFile(join(unpacked, 'assets', 'score.mp3'), 'utf8')).toBe('folder music')
    expect(await readFile(join(unpacked, 'assets', 'logo.png'), 'utf8')).toBe('page logo')
  })

  it('copies nothing from a folder that is not a composition', async () => {
    const folder = join(dir, 'workspace')
    const unpacked = join(dir, 'unpacked')
    await mkdir(join(folder, 'assets'), { recursive: true })
    await mkdir(join(unpacked, 'assets'), { recursive: true })
    await writeFile(join(folder, 'assets', 'other.bin'), 'unrelated')
    await fillAssets(folder, unpacked)
    expect(await readdir(join(unpacked, 'assets'))).toEqual([])
  })
})
