// Prebuild the app template's shared packages once, so a jailed app build leaves them out of its bundle.
//
//   node build-vendor.mjs <template> <base-url>
//
// <template> holds the installed template (package.json and node_modules). Writes one minified production ESM file
// per specifier below, with shared chunks, into <template>/vendor, and the import map that names them at <base-url>
// into <template>/node_modules/.aeven/importmap.json, which an app's vite.config.ts reads. date-fns and lucide-react
// stay in each app's bundle: they are barrels of small modules, so an app's build compiles only what it imports.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'

const [template, base] = process.argv.slice(2)
if (template === undefined || base === undefined || !base.endsWith('/')) {
  console.error('usage: node build-vendor.mjs <template> <base-url ending in />')
  process.exit(2)
}
const { build } = await import(join(template, 'node_modules', 'rolldown', 'dist', 'index.mjs'))
const require = createRequire(join(template, 'package.json'))

/** The import specifiers an app's build leaves out, each served as one file. */
const SPECIFIERS = [
  'react', 'react/jsx-runtime', 'react-dom', 'react-dom/client', '@tanstack/react-router', '@tanstack/react-query',
  'radix-ui', 'motion/react', 'zod', 'react-hook-form', '@hookform/resolvers/zod', 'recharts', 'sonner',
  'class-variance-authority', 'clsx', 'tailwind-merge', '@supabase/supabase-js',
]
/** Packages published as CommonJS only, whose export names an ESM re-export cannot see. */
const COMMONJS = /^react(-dom)?(\/|$)/

const fileOf = specifier => specifier.replace(/^@/, '').replaceAll('/', '__')
const sources = join(template, 'vendor-src')
const output = join(template, 'vendor')
rmSync(sources, { recursive: true, force: true })
rmSync(output, { recursive: true, force: true })
mkdirSync(sources)
const input = {}
for (const specifier of SPECIFIERS) {
  let body = `export * from '${specifier}'\n`
  if (COMMONJS.test(specifier)) {
    const names = Object.keys(require(specifier)).filter(name => /^[A-Za-z_$][\w$]*$/.test(name) && name !== 'default')
    body = `import * as module from '${specifier}'\nconst value = module.default ?? module\nexport default value\n`
      + names.map(name => `export const ${name} = value.${name}\n`).join('')
  }
  writeFileSync(join(sources, `${fileOf(specifier)}.js`), body)
  input[fileOf(specifier)] = join(sources, `${fileOf(specifier)}.js`)
}
await build({
  input,
  cwd: template,
  platform: 'browser',
  transform: { define: { 'process.env.NODE_ENV': '"production"' } },
  output: { dir: output, format: 'esm', minify: true, entryFileNames: '[name].js', chunkFileNames: 'chunk-[hash].js' },
  logLevel: 'warn',
  // A browser bundle has no server components, so the packages' "use client" directives mean nothing here.
  onLog: (level, log, handler) => { if (log.code !== 'MODULE_LEVEL_DIRECTIVE') handler(level, log) },
})
rmSync(sources, { recursive: true, force: true })
mkdirSync(join(template, 'node_modules', '.aeven'), { recursive: true })
const imports = Object.fromEntries(SPECIFIERS.map(specifier => [specifier, `${base}${fileOf(specifier)}.js`]))
writeFileSync(join(template, 'node_modules', '.aeven', 'importmap.json'), `${JSON.stringify({ imports }, null, 2)}\n`)
console.log(`build-vendor: ${String(SPECIFIERS.length)} packages into ${output}`)
