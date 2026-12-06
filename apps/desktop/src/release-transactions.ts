/**
 * The Electron main thread's handle on desktop package transactions. Each transaction runs in its own worker thread
 * ({@link ./release-worker.ts}); the main thread only answers the backend lifecycle hooks, which need the Host
 * process it owns, and reads the few small files that decide whether a launch has anything to install.
 */

import { existsSync } from 'node:fs'
import { sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Worker } from 'node:worker_threads'
import type { DesktopPaths } from './paths.ts'
import { DesktopProjectManager, type DesktopProjectHooks, type DesktopRuntimeExecutables } from './project-manager.ts'
import type {
  DesktopReleaseCall,
  DesktopReleaseHookRequest,
  DesktopReleaseHookResult,
  DesktopReleaseWorkerData,
  DesktopReleaseWorkerMessage,
} from './release-worker-protocol.ts'

/** How a transaction's worker thread starts. */
export interface DesktopReleaseWorkerLaunch {
  /** Absolute path of the worker entry module. */
  readonly entry: string
  /** Node.js options of the thread; the main thread's own when absent. */
  readonly execArgv?: readonly string[]
}

/**
 * The built worker entry beside this module. A packaged application keeps it outside the archive (`asarUnpack` in
 * the builder configuration), where a worker thread loads it as an ordinary file.
 * @returns the launch of the built worker.
 */
function builtWorker(): DesktopReleaseWorkerLaunch {
  return {
    entry: fileURLToPath(new URL('./release-worker.js', import.meta.url))
      .replace(`${sep}app.asar${sep}`, `${sep}app.asar.unpacked${sep}`),
  }
}

function runHook(hooks: DesktopProjectHooks, hook: DesktopReleaseHookRequest): Promise<void> {
  switch (hook.name) {
    case 'healthCheck': return hooks.healthCheck(hook.projectDir)
    case 'beforeActivate': return hooks.beforeActivate()
    case 'afterActivate': return hooks.afterActivate()
    default: throw new Error(`desktop release worker: unknown hook ${String((hook satisfies never as { name: unknown }).name)}`)
  }
}

/** Runs desktop package transactions off the Electron main thread. */
export class DesktopReleaseTransactions {
  /** Reads profile and seed records on the main thread; every write goes through a worker. */
  private readonly reader: DesktopProjectManager

  /**
   * @param paths - Electron-owned package state and reserved desktop profile paths.
   * @param runtime - absolute bundled Node.js and pnpm entry paths.
   * @param launch - how each worker thread starts; the built entry beside this module by default.
   */
  constructor(
    private readonly paths: DesktopPaths,
    private readonly runtime: DesktopRuntimeExecutables,
    private readonly launch: DesktopReleaseWorkerLaunch = builtWorker(),
  ) {
    this.reader = new DesktopProjectManager(paths, runtime)
  }

  /**
   * Read the release version applied to the active desktop project.
   * @returns the version.
   * @throws When no profile is installed.
   */
  releaseVersion(): string {
    return this.reader.releaseVersion()
  }

  /** Recover an interrupted directory replacement; a home without an activation journal starts no worker. */
  async recover(): Promise<void> {
    if (!existsSync(this.paths.pending)) return
    await this.run({ method: 'recover' })
  }

  /**
   * Install or reconcile the active project to the Electron package's exact release
   * ({@link DesktopProjectManager.applyRelease}). A launch whose profile already is the seed's release and has no
   * activation journal returns without starting a worker or taking the package transaction lock.
   * @param seedDir - this application's packaged seed.
   * @param electronVersion - version of the running Electron application.
   * @param hooks - backend lifecycle, health check, and step observer, all called on the main thread.
   * @returns whether the active profile changed.
   */
  async applyRelease(seedDir: string, electronVersion: string, hooks: DesktopProjectHooks): Promise<boolean> {
    if (!existsSync(this.paths.pending) && this.reader.holdsRelease(seedDir, electronVersion)) return false
    return this.run({ method: 'applyRelease', seedDir, electronVersion }, hooks)
  }

  /**
   * Install a downloaded release's profile while the running release keeps serving
   * ({@link DesktopProjectManager.prepareRelease}).
   * @param seedDir - the downloaded release's packaged seed.
   * @param version - the release version the seed must carry.
   * @param runtime - the downloaded release's own Node.js and pnpm.
   * @returns whether a profile was prepared.
   */
  async prepareRelease(seedDir: string, version: string, runtime: DesktopRuntimeExecutables): Promise<boolean> {
    return this.run({ method: 'prepareRelease', seedDir, version, runtime })
  }

  private run(call: DesktopReleaseCall, hooks?: DesktopProjectHooks): Promise<boolean> {
    const worker = new Worker(this.launch.entry, {
      workerData: { paths: this.paths, runtime: this.runtime, call } satisfies DesktopReleaseWorkerData,
      ...this.launch.execArgv === undefined ? {} : { execArgv: [...this.launch.execArgv] },
    })
    const answerHook = (id: number, hook: DesktopReleaseHookRequest): void => {
      const settle = (failure?: { readonly error: unknown }): void => {
        worker.postMessage({ type: 'hookResult', id, ...failure === undefined ? {} : { failure } } satisfies DesktopReleaseHookResult)
      }
      if (hooks === undefined) {
        settle({ error: new Error(`desktop release worker: ${call.method} takes no ${hook.name} hook`) })
        return
      }
      // A hook that throws before returning its promise rejects the same way.
      new Promise<void>((resolve) => { resolve(runHook(hooks, hook)) })
        .then(() => { settle() }, (error: unknown) => { settle({ error }) })
    }
    return new Promise<boolean>((resolve, reject) => {
      worker.on('message', (message: DesktopReleaseWorkerMessage) => {
        switch (message.type) {
          case 'hook':
            answerHook(message.id, message.hook)
            return
          case 'progress':
            hooks?.progress(message.step)
            return
          case 'done':
            resolve(message.changed)
            return
          case 'failed':
            reject(message.error instanceof Error ? message.error : new Error(String(message.error)))
            return
          default:
            reject(new Error(`desktop release worker: unknown message ${String((message satisfies never as { type: unknown }).type)}`))
        }
      })
      worker.once('error', reject)
      // The worker ends on its own after reporting; settling twice is ignored, so this rejects only one that did not report.
      worker.once('exit', (code) => { reject(new Error(`desktop release worker: exited with ${String(code)} before its transaction finished`)) })
    })
  }
}
