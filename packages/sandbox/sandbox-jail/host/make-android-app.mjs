/**
 * Make an Android app out of the phone app in the current folder, for a person to put on their own phone. It runs in
 * the account's jail, as the app's own code does: that code is bundled, and put with the app's name, icon, identifier
 * and link scheme into the Android app that stands beside this script, which `build-android-base.mjs` built from the
 * template's packages. An app in the cloud has exactly those packages, so nothing is compiled.
 *
 * The file is signed with the test key of Expo's template, as an Æven desktop signs one for trying an app, so either
 * one installs over the other. Settings of `app.json` that Expo writes into an Android project and that are not named
 * here, such as a splash screen, stay those of the template.
 *
 *   node make-android-app.mjs <file.apk>
 * @module
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { changeManifest, changeTable, linkScheme, readZip, signedPackage, unpacked, zipEntry } from './android-package.mjs'

const BASE = dirname(fileURLToPath(import.meta.url))
/** Resource ids of the manifest attributes that hold numbers. */
const VERSION_CODE = 0x0101021b
const ORIENTATION = 0x0101001e
const ORIENTATIONS = { landscape: 0, portrait: 1, default: -1 }
const PACKAGE = /^[a-z]\w*(?:\.[a-z]\w*)+$/i

const output = process.argv[2]
if (output === undefined) {
  process.stderr.write('usage: make-android-app.mjs <file.apk>\n')
  process.exit(2)
}
const root = process.cwd()
const app = createRequire(join(root, 'package.json'))
const cache = join(root, '.cache', 'expo')
mkdirSync(cache, { recursive: true })
const work = mkdtempSync(join(root, '.cache', 'android-'))

/** Run a script of the app's packages; what it printed is shown when it fails. */
function run(script, ...args) {
  try {
    execFileSync(process.execPath, [script, ...args], {
      cwd: root, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
      env: { ...process.env, CI: '1', NODE_ENV: 'production', EXPO_OFFLINE: '1', EXPO_NO_TELEMETRY: '1', TMPDIR: cache },
    })
  } catch (error) {
    throw new Error([error.stdout, error.stderr].join('\n').trim() || error.message, { cause: error })
  }
}

/** The files below a folder, by their `/`-joined places. */
const filesIn = folder => readdirSync(folder, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile())
  .map(entry => relative(folder, join(entry.parentPath, entry.name)).split(sep).join('/')).sort()

/**
 * The app's icon at each size the base app has one, by its place there; none for an app without an icon. A newer phone
 * cuts the icon to its own outline out of two layers, of which it shows the middle two thirds. An app that names no
 * layers gets them from its icon: the whole icon in that middle, on the colour of its corner, so nothing but the
 * corners is cut away and no white plate stands around it.
 */
async function iconsOf(expo, places) {
  const file = expo.android?.icon ?? expo.icon ?? expo.android?.adaptiveIcon?.foregroundImage
  if (typeof file !== 'string' || /^https?:/.test(file)) return new Map()
  const Jimp = createRequire(app.resolve('@expo/image-utils/package.json'))('jimp-compact')
  const icon = await Jimp.read(resolve(root, file))
  const { foregroundImage, backgroundImage, backgroundColor } = expo.android?.adaptiveIcon ?? {}
  const [foreground, background] = await Promise.all([foregroundImage, backgroundImage].map(async layer =>
    typeof layer === 'string' && !/^https?:/.test(layer) ? await Jimp.read(resolve(root, layer)) : undefined))
  const ground = typeof backgroundColor === 'string' ? Jimp.cssColorToHex(backgroundColor)
    : foreground === undefined ? (icon.getPixelColor(0, 0) | 0xff) >>> 0 : 0xffffffff
  const layerOf = (layer, size) => {
    if (layer === 'background') return background?.clone().cover(size, size) ?? new Jimp(size, size, ground)
    if (foreground !== undefined) return foreground.clone().contain(size, size)
    const shown = Math.round(size * 2 / 3)
    const edge = Math.round((size - shown) / 2)
    return new Jimp(size, size, 0).composite(icon.clone().cover(shown, shown), edge, edge)
  }
  return new Map(await Promise.all(places.map(async ({ place, size, round, layer }) => {
    const drawn = layer === undefined ? icon.clone().cover(size, size) : layerOf(layer, size)
    return [place, await (round ? drawn.circle() : drawn).getBufferAsync(Jimp.MIME_PNG)]
  })))
}

try {
  const code = join(work, 'code')
  mkdirSync(code)
  // What Expo's own Android build runs; the package does not export it.
  run(join(dirname(app.resolve('expo-constants/package.json')), 'scripts', 'getAppConfig.js'), root, work, 'android', 'false', 'production')
  const config = readFileSync(join(work, 'app.config'))
  const expo = JSON.parse(config.toString('utf8'))
  const { resolveEntryPoint } = createRequire(app.resolve('expo/package.json'))('@expo/config/paths')
  // Android runs the code as it is: the compiler that prepares it for a faster start is made for other processors.
  run(
    app.resolve('expo/bin/cli'), 'export:embed', '--platform', 'android', '--dev', 'false', '--minify', 'true', '--bytecode', 'false',
    '--entry-file', resolveEntryPoint(root, { platform: 'android' }), '--bundle-output', join(code, 'index.android.bundle'),
    '--assets-dest', code, '--max-workers', '2',
  )

  const base = JSON.parse(readFileSync(join(BASE, 'base.json'), 'utf8'))
  const word = String(expo.slug ?? expo.name ?? 'app').replace(/\W/g, '')
  // Expo names an app without an identifier so, also on a desktop.
  const name = expo.android?.package ?? `com.anonymous.${/^[a-z]/i.test(word) ? word : `app${word}`}`
  if (!PACKAGE.test(name)) throw new Error(`"${name}" is no identifier Android takes; change expo.android.package in app.json.`)
  const scheme = linkScheme(expo.scheme, name)
  const texts = new Map([
    [base.name, String(expo.name ?? word)], [base.scheme, scheme], [base.version, String(expo.version ?? '1.0.0')],
    [base.style, String(expo.userInterfaceStyle ?? 'automatic')],
  ])
  // Everything the base app's identifier starts is the app's own, apart from its two classes.
  const classes = new Set([`${base.package}.MainActivity`, `${base.package}.MainApplication`])
  const text = value => texts.get(value)
    ?? (value === base.package || (value.startsWith(`${base.package}.`) && !classes.has(value)) ? name + value.slice(base.package.length) : undefined)
  const number = (id, value) => id === VERSION_CODE
    ? Number(expo.android?.versionCode ?? 1)
    : id === ORIENTATION && value === base.orientation ? ORIENTATIONS[expo.orientation] ?? ORIENTATIONS.default : undefined

  const icons = await iconsOf(expo, base.icons)
  const entries = []
  for (const entry of readZip(readFileSync(join(BASE, 'base.apk')))) {
    if (entry.name === 'AndroidManifest.xml') entries.push(zipEntry(entry.name, changeManifest(unpacked(entry), text, number)))
    else if (entry.name === 'resources.arsc') entries.push(zipEntry(entry.name, changeTable(unpacked(entry), text, name), false))
    else if (icons.has(entry.name)) entries.push(zipEntry(entry.name, icons.get(entry.name), false))
    else entries.push(entry)
  }
  const files = filesIn(code)
  entries.push(zipEntry('assets/app.config', config), zipEntry('assets/aeven-app/files.txt', Buffer.from(files.join('\n'))))
  for (const file of files) entries.push(zipEntry(`assets/aeven-app/${file}`, readFileSync(join(code, file))))
  const made = signedPackage(entries, readFileSync(join(BASE, 'key.pem'), 'utf8'), readFileSync(join(BASE, 'certificate.der')))
  mkdirSync(dirname(resolve(output)), { recursive: true })
  writeFileSync(join(work, 'app.apk'), made)
  renameSync(join(work, 'app.apk'), resolve(output))
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
  process.exitCode = 1
} finally {
  rmSync(work, { recursive: true, force: true })
}
