import { globSync, readFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { defineConfig } from 'tsdown'
import { typertPlugin } from './packages/typert/generator/lib/types/tsdown-plugin.js'

function isBuildFaceClient(value: unknown): boolean {
  if (value === undefined || value === 'host') return false
  if (value === 'client') return true
  throw new Error(`tsdown: --env.AVN_BUILD_FACE must be host or client, received ${String(value)}`)
}

/**
 * Only packages whose local `tsdown.config.ts` declares a client build face
 * should be visited by `AVN_BUILD_FACE=client`; host-only packages otherwise
 * re-bundle their host artifacts on the client pass.
 */
function clientFaceWorkspaces(): string[] {
  const configs = globSync('packages/*/*/tsdown.config.ts')
  const selected: string[] = []
  for (const configPath of configs) {
    const source = readFileSync(configPath, 'utf8')
    if (source.includes('tsdown.client') || source.includes('AVN_BUILD_FACE')) {
      // tsdown reads these as glob patterns, where a Windows backslash would escape the next character.
      selected.push(dirname(configPath).replaceAll('\\', '/'))
    }
  }
  return selected.sort()
}

/**
 * The ordinary workspace build consumes JavaScript emitted by the Host
 * TypeScript project and runs Typert. The Client pass selects packages that
 * declare a browser bundle and lets their package-local configs emit both
 * their Node loader entry and browser artifact.
 */
export default defineConfig(({ env }) => {
  const client = isBuildFaceClient(env?.AVN_BUILD_FACE)
  return {
    workspace: client
      ? clientFaceWorkspaces()
      : ['vendor/*', 'packages/*/*', 'apps/cli', 'apps/desktop', 'apps/desktop-host', 'apps/chrome-extension'],
    entry: client ? '' : ['lib/types/{index,invariant,startup,surface}.js'],
    outDir: 'lib',
    format: ['esm'],
    platform: 'node',
    target: 'es2024',
    fixedExtension: false,
    dts: false,
    clean: false,
    // Applies to every workspace package config: tsdown merges this root config into each one.
    checks: { pluginTimings: false },
    plugins: client ? [] : [typertPlugin({ mode: 'workspace', faces: ['host'] })],
  }
})
