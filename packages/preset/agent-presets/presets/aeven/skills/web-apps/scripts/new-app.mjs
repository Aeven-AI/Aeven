/**
 * Start a web or phone app in a new folder from one of this skill's templates, with its packages already installed.
 *
 *   node new-app.mjs <template> <folder>
 *
 * Templates, the folders of `../templates`:
 *   vite             React + TypeScript on Vite.
 *   tanstack-start   TanStack Start, whose build writes a static `index.html`.
 *   expo             A phone app for iPhone and Android with Expo and React Native, which also runs in a browser.
 *
 * The first app from a template version runs `npm ci` once in `<Aeven home>/app-templates/<template>/<version>`, where
 * the Aeven home is `$AVN_HOME` or `~/.aeven`. Every app is then a copy of that folder, cloned file by file where the
 * file system supports it (APFS, Btrfs, XFS) and copied elsewhere, so it owns its `node_modules` and can add packages.
 * The version is a hash of the template's files: a template that changes installs anew, and older versions are removed.
 * The folder must be missing or empty; the app's package takes the folder's name, and so does a phone app's `app.json`.
 */

import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { constants, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const TEMPLATES = join(dirname(fileURLToPath(import.meta.url)), '..', 'templates')
/** Written last into an installed template version, so a version without it is an interrupted install. */
const READY = '.aeven-template-ready'

/** Print an error and stop. */
function fail(message, code = 1) {
  console.error(`new-app: ${message}`)
  process.exit(code)
}

/** Every file below `root`, as sorted paths relative to it. */
function files(root, dir = root) {
  return readdirSync(dir, { withFileTypes: true })
    .flatMap(entry => entry.isDirectory() ? files(root, join(dir, entry.name)) : [relative(root, join(dir, entry.name))])
    .sort()
}

/** A short hash of the template's file names and contents. */
function version(source) {
  const hash = createHash('sha256')
  for (const file of files(source)) hash.update(`${file.split('\\').join('/')}\0`).update(readFileSync(join(source, file))).update('\0')
  return hash.digest('hex').slice(0, 16)
}

/** Install a template version into `prepared`, through a private staging folder renamed into place when complete. */
function prepare(name, source, store, prepared) {
  mkdirSync(store, { recursive: true })
  const staging = `${prepared}.staging-${process.pid}`
  rmSync(staging, { recursive: true, force: true })
  cpSync(source, staging, { recursive: true })
  // A template keeps its top-level dotfiles with `_` for the dot, as create-vite does: a packed package loses its
  // `.gitignore`, and the repository's lint would read a template's `.oxlintrc.json` as its own.
  for (const entry of readdirSync(staging)) {
    if (entry.startsWith('_')) renameSync(join(staging, entry), join(staging, `.${entry.slice(1)}`))
  }
  console.log(`new-app: installing the ${name} template's packages once; later apps copy them`)
  const npm = spawnSync('npm', ['ci', '--no-audit', '--no-fund', '--prefer-offline', '--loglevel=error'], {
    cwd: staging,
    stdio: 'inherit',
    // npm is `npm.cmd` on Windows, which only a shell starts.
    shell: process.platform === 'win32',
  })
  if (npm.status !== 0) {
    rmSync(staging, { recursive: true, force: true })
    fail(`npm ci failed for the ${name} template${npm.error === undefined ? '' : `: ${npm.error.message}`}`)
  }
  writeFileSync(join(staging, READY), '')
  try {
    renameSync(staging, prepared)
  } catch (error) {
    // Another run installed the same version first; its folder is complete, so this copy is surplus.
    if (!existsSync(join(prepared, READY))) throw error
    rmSync(staging, { recursive: true, force: true })
  }
  for (const entry of readdirSync(store)) {
    if (entry !== basename(prepared) && !entry.includes('.staging-')) rmSync(join(store, entry), { recursive: true, force: true })
  }
}

/**
 * Name the app's package after its folder, as `npm create` does, in `package.json` and `package-lock.json`. Both are
 * written as new files: a clone keeps its source's birth time, and Æven lists an app as made by a conversation only
 * when its `package.json` was born after the conversation began.
 */
function rename(folder) {
  const name = basename(folder).toLowerCase().replace(/[^a-z0-9._~-]+/gu, '-').replace(/^[._-]+/u, '') || 'app'
  for (const file of ['package.json', 'package-lock.json']) {
    const path = join(folder, file)
    const manifest = JSON.parse(readFileSync(path, 'utf8'))
    manifest.name = name
    if (manifest.packages?.[''] !== undefined) manifest.packages[''].name = name
    rmSync(path)
    writeFileSync(path, `${JSON.stringify(manifest, null, 2)}\n`)
  }
  const settings = join(folder, 'app.json')
  if (!existsSync(settings)) return
  const app = JSON.parse(readFileSync(settings, 'utf8'))
  app.expo.name = basename(folder)
  app.expo.slug = name.replace(/[^a-z0-9-]+/gu, '-')
  // A link scheme starts with a letter.
  app.expo.scheme = name.replace(/[^a-z0-9]+/gu, '').replace(/^[0-9]+/u, '') || 'app'
  writeFileSync(settings, `${JSON.stringify(app, null, 2)}\n`)
}

const names = readdirSync(TEMPLATES).sort()
const [name, target] = process.argv.slice(2)
if (process.argv.length !== 4) fail(`usage: node new-app.mjs <${names.join('|')}> <folder>`, 2)
if (!names.includes(name)) fail(`no template ${name}; choose one of ${names.join(', ')}`, 2)
const folder = resolve(target)
if (existsSync(folder) && readdirSync(folder).length > 0) fail(`${target} is not empty`)

const source = join(TEMPLATES, name)
const store = join(process.env.AVN_HOME || join(homedir(), '.aeven'), 'app-templates', name)
const prepared = join(store, version(source))
if (!existsSync(join(prepared, READY))) prepare(name, source, store, prepared)

mkdirSync(folder, { recursive: true })
cpSync(prepared, folder, {
  recursive: true,
  mode: constants.COPYFILE_FICLONE,
  // `node_modules/.bin` holds relative links, which must keep pointing inside the new app.
  verbatimSymlinks: true,
  filter: from => from !== join(prepared, READY),
})
rename(folder)
console.log(`new-app: made ${target} from the ${name} template, with its packages installed`)
if (name === 'expo') console.log('It has no icon yet: make it in this same go, as “The icon” in the phone guide says.')
