#!/usr/bin/env node
/**
 * Type-checks the app: `npm run typecheck`.
 *
 * The app takes the web client's packages from source, by names only Metro resolves (`metro.config.js`). This writes the
 * same names as `paths` into `.generated/tsconfig.json` and runs the compiler on it. The compiler reads the sources of
 * those packages too, under this app's options; the repository's own typecheck covers them under theirs, so an error
 * outside this directory is counted here and fails nothing.
 */

import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const app = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const repository = path.resolve(app, '..')
const packages = path.join(repository, 'packages')

const base = ts.readConfigFile(path.join(repository, 'tsconfig.base.json'), ts.sys.readFile)
if (base.error !== undefined) throw new Error(ts.flattenDiagnosticMessageText(base.error.messageText, '\n'))

/** Names of the workspace packages with the folder of each. */
const workspaces = readdirSync(packages).map(group => path.join(packages, group)).filter(group => statSync(group).isDirectory())
  .flatMap(group => readdirSync(group).map(name => path.join(group, name))).filter(folder => existsSync(path.join(folder, 'package.json')))
  .map(folder => [JSON.parse(readFileSync(path.join(folder, 'package.json'), 'utf8')).name, folder])

const client = name => path.join(packages, 'client', name, 'node_modules')
const types = path.join(app, 'node_modules/@types')
const paths = {
  // A path of the package itself, then its source, as Metro looks for it.
  ...Object.fromEntries(workspaces.map(([name, folder]) => [`${name}/*`, [`${folder}/*`, `${folder}/src/*`]])),
  ...Object.fromEntries(Object.entries(base.config.compilerOptions.paths).map(([name, targets]) => [name, targets.map(target => path.join(repository, target))])),
  '@aeven-native/dom/*': [path.join(app, 'src/dom/*')],
  // The elements `src/dom/jsx-runtime` draws are the ones React describes for the web.
  '@aeven-native/dom/jsx-runtime': [path.join(types, 'react/jsx-runtime')],
  // Installed for the web client only. Lexical names its types for old compilers in `types`, which a path reads.
  'lexical': [path.join(client('ui-conversation'), 'lexical/dist/index.d.ts')],
  '@lexical/*': [path.join(client('ui-conversation'), '@lexical/*/dist/index.d.ts')],
  'katex': [path.join(client('hypermarkdown'), 'katex')],
  '@codemirror/*': [path.join(client('ui-sidebar-files'), '@codemirror/*')],
  '@lezer/*': [path.join(client('ui-sidebar-files'), '@lezer/*')],
  // One React for every module.
  'react': [path.join(types, 'react')],
  'react/*': [path.join(types, 'react/*')],
}

const folder = path.join(app, '.generated')
const config = path.join(folder, 'tsconfig.json')
mkdirSync(folder, { recursive: true })
writeFileSync(config, `${JSON.stringify({
  extends: '../tsconfig.json',
  compilerOptions: { paths, incremental: true, tsBuildInfoFile: path.join(folder, 'typecheck.tsbuildinfo') },
  include: ['../index.ts', '../app.config.ts', '../src', '../modules/*/index.ts'],
}, undefined, 2)}\n`)

const { status, stdout, stderr, error } = spawnSync(process.execPath, [require.resolve('typescript/bin/tsc'), '-p', config, '--pretty', 'false'], { cwd: app, encoding: 'utf8', maxBuffer: 1 << 28 })
if (error !== undefined) throw error
// An error starts a line with its file; the lines indented after it explain it. One without a file is about the options.
const errors = stdout.split(/\n(?=\S)/u).filter(text => /error TS\d+/u.test(text))
const outside = errors.filter(text => text.startsWith('..') || text.startsWith('node_modules/'))
const own = errors.filter(text => !outside.includes(text))
if (own.length > 0) console.error(own.map(text => text.trimEnd()).join('\n'))
if (stderr !== '') console.error(stderr)
if (status !== 0 && errors.length === 0) { console.error(stdout); process.exit(1) }
console.log(`${String(own.length)} type errors in mobile/. ${String(outside.length)} outside it, which the repository's own typecheck decides on.`)
process.exit(own.length > 0 ? 1 : 0)
