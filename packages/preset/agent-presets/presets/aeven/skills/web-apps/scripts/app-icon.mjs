/**
 * Give a phone app its icon: a square PNG of 1024×1024 without transparency, as both stores take it, at
 * `assets/icon.png`, named in the app's `app.json` for the phone and for the browser's tab. Each build makes every
 * other size and Android's layers from it. The app's own packages draw it, so nothing is installed.
 *
 *   node app-icon.mjs <folder> <picture>
 *
 * The picture is a PNG or JPEG of at least 256×256. One that is not square loses its longer sides, and transparent
 * parts take the colour of its first opaque pixel.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'

const SIZE = 1024
const SMALLEST = 256
const ICON = './assets/icon.png'

/** Print an error and stop. */
function fail(message, code = 1) {
  console.error(`app-icon: ${message}`)
  process.exit(code)
}

if (process.argv.length !== 4) fail('usage: node app-icon.mjs <folder> <picture>', 2)
const folder = resolve(process.argv[2])
const picture = resolve(process.argv[3])
const settings = join(folder, 'app.json')
if (!existsSync(settings)) fail(`${process.argv[2]} holds no app.json; name the phone app's folder`, 2)
if (!existsSync(picture)) fail(`no picture at ${process.argv[3]}`, 2)

let Jimp
try {
  const packages = createRequire(join(folder, 'package.json'))
  // Expo's own image package, which draws the icons of its builds with it too.
  Jimp = createRequire(createRequire(packages.resolve('expo/package.json')).resolve('@expo/image-utils/package.json'))('jimp-compact')
} catch {
  fail('the app has no packages yet; run npm install in its folder')
}
const drawn = await Jimp.read(picture).catch(() => fail('the picture is no PNG or JPEG'))
const { width, height } = drawn.bitmap
if (Math.min(width, height) < SMALLEST) fail(`the picture is ${width}×${height}; an icon needs at least ${SMALLEST}×${SMALLEST}`)
drawn.cover(SIZE, SIZE)
const { data } = drawn.bitmap
let ground = 0xffffffff
for (let at = 0; at < data.length; at += 4) {
  if (data[at + 3] === 255) {
    ground = data.readUInt32BE(at)
    break
  }
}
// Colour type 2 leaves the transparency out of the file; `rgba(false)` would also read the pixels wrongly.
const icon = await new Jimp(SIZE, SIZE, ground).composite(drawn, 0, 0).colorType(2).getBufferAsync(Jimp.MIME_PNG)
mkdirSync(join(folder, 'assets'), { recursive: true })
writeFileSync(join(folder, ICON), icon)
const app = JSON.parse(readFileSync(settings, 'utf8'))
app.expo.icon = ICON
app.expo.web = { ...app.expo.web, favicon: ICON }
writeFileSync(settings, `${JSON.stringify(app, null, 2)}\n`)
console.log(`app-icon: wrote ${ICON} and named it in app.json`)
