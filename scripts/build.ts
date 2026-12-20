/** Run the complete repository build and bind its client artifacts to their public environment. */

import { spawn } from 'node:child_process'
import { rmSync } from 'node:fs'
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import {
  CLIENT_BUILD_RECORD_PATH,
  CLIENT_BUILD_PROFILE_SELECTOR,
  clientBuildProcessEnvironment,
  repositoryClientBuildEnvironment,
  resolveClientBuildEnvironment,
  writeClientBuildRecord,
} from './client-build-environment.ts'
import { pnpmInvocation } from './pnpm-invocation.ts'

/**
 * Set to `1` by a gate graph whose earlier gate already ran `build:lib:host` on
 * this tree, so the build emits only the Client face of `lib/`.
 */
export const HOST_LIB_READY_ENV = 'AVN_BUILD_HOST_LIB_READY'

/**
 * Select the library script the build runs.
 * @param environment - environment the build was started with.
 * @returns `build:lib:client` when the Host libraries are already built, otherwise `build:lib`.
 */
export function libraryBuildScript(environment: NodeJS.ProcessEnv): 'build:lib' | 'build:lib:client' {
  const raw = environment[HOST_LIB_READY_ENV]
  if (raw === undefined || raw === '') return 'build:lib'
  if (raw !== '1') throw new Error(`build: ${HOST_LIB_READY_ENV} must be '1' or unset, got ${JSON.stringify(raw)}.`)
  return 'build:lib:client'
}

/** Run one package script through the package manager that invoked this build. */
function runScript(script: string, environment: NodeJS.ProcessEnv): Promise<void> {
  const invocation = pnpmInvocation(['run', script], environment)
  return new Promise((resolvePromise, reject) => {
    const child = spawn(invocation.command, invocation.args, {
      cwd: resolve(import.meta.dirname, '..'),
      env: environment,
      stdio: 'inherit',
    })
    child.on('error', reject)
    child.on('close', (status, signal) => {
      if (status !== 0) {
        reject(new Error(`build: ${script} exited with ${String(status ?? signal)}`))
        return
      }
      resolvePromise()
    })
  })
}

/** Run the full build selected by `--profile` or `AVN_BUILD_CLIENT_PROFILE`. */
async function main(): Promise<void> {
  const { values } = parseArgs({
    options: { profile: { type: 'string' } },
    allowPositionals: false,
  })
  const root = resolve(import.meta.dirname, '..')
  const repositoryEnvironment = repositoryClientBuildEnvironment(root, process.env)
  const profile = values.profile ?? process.env[CLIENT_BUILD_PROFILE_SELECTOR]
  const clientEnvironment = resolveClientBuildEnvironment(repositoryEnvironment, profile)
  const buildEnvironment = clientBuildProcessEnvironment(process.env, clientEnvironment)

  rmSync(resolve(root, CLIENT_BUILD_RECORD_PATH), { force: true })
  await runScript(libraryBuildScript(process.env), buildEnvironment)
  // `build:web` and `build:connectors` are independent once `build:lib` completes.
  await Promise.all([
    runScript('build:web', buildEnvironment),
    // The Discord and Telegram connector servers run from their bundled `dist`, which no TypeScript project emits.
    runScript('build:connectors', buildEnvironment),
  ])
  const record = writeClientBuildRecord(root, clientEnvironment)
  console.log(
    `build: recorded ${String(record.artifacts.fileCount)} client artifact(s) with ${String(Object.keys(record.environment).length)} public value(s)`,
  )
}

if (import.meta.main) await main()
