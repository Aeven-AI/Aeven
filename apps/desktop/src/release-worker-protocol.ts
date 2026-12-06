/** Messages between the Electron main thread and the worker thread that runs one desktop package transaction. */

import type { DesktopPaths } from './paths.ts'
import type { DesktopReleaseStep, DesktopRuntimeExecutables } from './project-manager.ts'

/** The transaction one worker runs. */
export type DesktopReleaseCall =
  | { readonly method: 'recover' }
  | { readonly method: 'applyRelease'; readonly seedDir: string; readonly electronVersion: string }
  | {
    readonly method: 'prepareRelease'
    readonly seedDir: string
    readonly version: string
    readonly runtime: DesktopRuntimeExecutables
  }

/** What a worker starts with. */
export interface DesktopReleaseWorkerData {
  readonly paths: DesktopPaths
  readonly runtime: DesktopRuntimeExecutables
  readonly call: DesktopReleaseCall
}

/** A backend lifecycle hook the worker asks the main thread to run, which owns the Host process. */
export type DesktopReleaseHookRequest =
  | { readonly name: 'healthCheck'; readonly projectDir: string }
  | { readonly name: 'beforeActivate' }
  | { readonly name: 'afterActivate' }

/** Worker to main thread. `failed` and `hook` errors cross as structured clones, which keep message and stack. */
export type DesktopReleaseWorkerMessage =
  | { readonly type: 'hook'; readonly id: number; readonly hook: DesktopReleaseHookRequest }
  | { readonly type: 'progress'; readonly step: DesktopReleaseStep }
  | { readonly type: 'done'; readonly changed: boolean }
  | { readonly type: 'failed'; readonly error: unknown }

/** Main thread to worker: how the hook with this id settled. */
export interface DesktopReleaseHookResult {
  readonly type: 'hookResult'
  readonly id: number
  /** Present when the hook rejected. */
  readonly failure?: { readonly error: unknown }
}
