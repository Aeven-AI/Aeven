/**
 * A bundled film unpacked for the producer: each base64 `data:` URL becomes a file under `assets/` that the page names
 * by relative path, with an extension the browser and ffmpeg recognise, and the rest of the page stays as it was.
 */
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { unpackPage } from '../src/unpack.ts'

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
