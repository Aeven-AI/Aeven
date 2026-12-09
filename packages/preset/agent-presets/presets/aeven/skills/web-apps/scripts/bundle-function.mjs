/**
 * Bundle one of an app's server functions into a single ES module for `app_database` action `deploy_function`.
 *
 *   node bundle-function.mjs <app folder> <function name>
 *
 * Reads `<app folder>/functions/<name>.ts` (or `.js`, `.mjs`), bundles it with every package it imports from the app's
 * own `node_modules`, and writes `<app folder>/.aeven/functions/<name>.mjs`. It uses the Rolldown bundler that the
 * app's Vite installs, so nothing new is installed. Node's built-in modules stay imports, since a function runs on
 * Node; imports written for Supabase Edge Functions as `npm:<package>@<version>` resolve to the app's `<package>`.
 */

import { existsSync, mkdirSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

/** The size the API accepts for one function's bundle. */
const MAX_BYTES = 1.5 * 1024 * 1024

/** Print an error and stop. */
function fail(message) {
  console.error(`bundle-function: ${message}`)
  process.exit(1)
}

const [folderArgument, name] = process.argv.slice(2)
if (folderArgument === undefined || name === undefined) fail('usage: node bundle-function.mjs <app folder> <function name>')
if (!/^[a-z][a-z0-9-]{0,62}$/.test(name)) fail(`"${name}" is no function name: use lowercase letters, digits and -, starting with a letter`)

const folder = resolve(folderArgument)
const input = ['ts', 'js', 'mjs'].map(extension => join(folder, 'functions', `${name}.${extension}`)).find(file => existsSync(file))
if (input === undefined) fail(`write the function first, at ${join(folder, 'functions', `${name}.ts`)}`)

let rolldownPath
try {
  rolldownPath = createRequire(join(folder, 'package.json')).resolve('rolldown')
} catch {
  // The app's packages are not installed, or its Vite predates Rolldown.
  fail(`no Rolldown in ${join(folder, 'node_modules')}; install the app's packages first`)
}
const { rolldown } = await import(pathToFileURL(rolldownPath).href)

/** Resolves `npm:<package>@<version>/<path>` to the app's own `<package>/<path>`. */
const npmSpecifiers = {
  name: 'npm-specifiers',
  resolveId(source, importer) {
    if (!source.startsWith('npm:')) return null
    const match = /^npm:(@[^/@]+\/[^/@]+|[^/@]+)(?:@[^/]*)?(\/.*)?$/.exec(source)
    if (match === null) return null
    return this.resolve(`${match[1]}${match[2] ?? ''}`, importer, { skipSelf: true })
  },
}

const output = join(folder, '.aeven', 'functions', `${name}.mjs`)
mkdirSync(join(folder, '.aeven', 'functions'), { recursive: true })
try {
  const bundle = await rolldown({ input, platform: 'node', cwd: folder, plugins: [npmSpecifiers], logLevel: 'warn' })
  await bundle.write({ file: output, format: 'esm', codeSplitting: false, minify: true })
  await bundle.close()
} catch (error) {
  fail(error instanceof Error ? error.message : String(error))
}

const size = statSync(output).size
if (size > MAX_BYTES) fail(`the bundle is ${String(size)} bytes, over the ${String(MAX_BYTES)} a function may hold; import less`)
console.log(`bundle-function: wrote .aeven/functions/${name}.mjs (${String(size)} bytes); deploy it with app_database action deploy_function`)
