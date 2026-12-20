/** The web-apps skill's `app-icon.mjs`, run on a phone app's folder with the drawing package its Expo packages bring. */
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const SCRIPT = fileURLToPath(new URL('../presets/aeven/skills/web-apps/scripts/app-icon.mjs', import.meta.url))
const packages = createRequire(import.meta.url)
const ORANGE = 0xff8800ff
const BLUE = 0x0044ccff

/** What of the drawing package these tests use. */
interface Picture {
  readonly bitmap: { readonly width: number; readonly height: number }
  composite(other: Picture, x: number, y: number): Picture
  getPixelColor(x: number, y: number): number
  writeAsync(path: string): Promise<unknown>
}
const Jimp = packages('jimp-compact') as {
  new(width: number, height: number, colour: number): Picture
  read(path: string): Promise<Picture>
}

let app: string
beforeEach(() => {
  app = mkdtempSync(join(tmpdir(), 'aeven-app-icon-'))
  for (const name of ['expo', '@expo/image-utils']) {
    mkdirSync(join(app, 'node_modules', name), { recursive: true })
    writeFileSync(join(app, 'node_modules', name, 'package.json'), JSON.stringify({ name, version: '1.0.0' }))
  }
  symlinkSync(dirname(packages.resolve('jimp-compact/package.json')), join(app, 'node_modules', 'jimp-compact'), 'junction')
  writeFileSync(join(app, 'package.json'), '{}')
  writeFileSync(join(app, 'app.json'), JSON.stringify({ expo: { name: 'Bites', web: { bundler: 'metro' } } }))
})
afterEach(() => { rmSync(app, { recursive: true, force: true }) })

/** Run the script on a picture that is `ground` with a blue square of 200 in its middle. */
async function iconOf(width: number, height: number, ground: number): Promise<{ icon: Picture; file: Buffer }> {
  const picture = join(app, 'picture.png')
  await new Jimp(width, height, ground).composite(new Jimp(200, 200, BLUE), (width - 200) / 2, (height - 200) / 2).writeAsync(picture)
  execFileSync(process.execPath, [SCRIPT, app, picture], { stdio: 'pipe' })
  const path = join(app, 'assets', 'icon.png')
  return { icon: await Jimp.read(path), file: readFileSync(path) }
}

describe('the icon of a phone app', () => {
  it('is the picture itself, square and without transparency, and is named for phone and browser', async () => {
    const { icon, file } = await iconOf(600, 400, ORANGE)
    expect(icon.bitmap).toMatchObject({ width: 1024, height: 1024 })
    // A PNG states its colour type in the 26th byte; 2 is colour without transparency, which App Store Connect requires.
    expect(file[25]).toBe(2)
    const colours = [[1, 0], [10, 500], [512, 512], [1000, 1000]].map(([x = 0, y = 0]) => icon.getPixelColor(x, y))
    expect(colours).toEqual([ORANGE, ORANGE, BLUE, ORANGE])
    const settings = JSON.parse(readFileSync(join(app, 'app.json'), 'utf8')) as unknown
    expect(settings).toEqual({ expo: { name: 'Bites', icon: './assets/icon.png', web: { bundler: 'metro', favicon: './assets/icon.png' } } })
  })

  it('fills transparent parts with the picture\'s own colour', async () => {
    const { icon } = await iconOf(400, 400, 0)
    expect([icon.getPixelColor(0, 0), icon.getPixelColor(512, 512)]).toEqual([BLUE, BLUE])
  })

  it('refuses a picture too small to be one', async () => {
    await expect(iconOf(200, 200, ORANGE)).rejects.toThrow(/at least 256×256/)
  })
})
