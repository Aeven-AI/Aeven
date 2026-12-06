/**
 * Worker thread entry that runs one desktop package transaction, so hashing the seed, extracting its store, removing
 * a profile tree, and collecting the store never occupy the Electron main thread. The thread shares the main
 * thread's process id, which the package transaction lock records as its owner.
 */

import { parentPort, workerData } from 'node:worker_threads'
import { DesktopProjectManager, type DesktopProjectHooks } from './project-manager.ts'
import type {
  DesktopReleaseCall,
  DesktopReleaseHookRequest,
  DesktopReleaseHookResult,
  DesktopReleaseWorkerData,
  DesktopReleaseWorkerMessage,
} from './release-worker-protocol.ts'

const port = parentPort
if (port === null) throw new Error('desktop release worker: started outside a worker thread')

const post = (message: DesktopReleaseWorkerMessage): void => { port.postMessage(message) }

let nextHookId = 1
const hooksInFlight = new Map<number, { resolve: () => void; reject: (error: unknown) => void }>()

port.on('message', (message: DesktopReleaseHookResult) => {
  const hook = hooksInFlight.get(message.id)
  if (hook === undefined) return
  hooksInFlight.delete(message.id)
  if (message.failure === undefined) hook.resolve()
  else hook.reject(message.failure.error)
})

function runHook(hook: DesktopReleaseHookRequest): Promise<void> {
  const id = nextHookId++
  return new Promise<void>((resolve, reject) => {
    hooksInFlight.set(id, { resolve, reject })
    post({ type: 'hook', id, hook })
  })
}

const hooks: DesktopProjectHooks = {
  healthCheck: projectDir => runHook({ name: 'healthCheck', projectDir }),
  beforeActivate: () => runHook({ name: 'beforeActivate' }),
  afterActivate: () => runHook({ name: 'afterActivate' }),
  progress: (step) => { post({ type: 'progress', step }) },
}

async function run(manager: DesktopProjectManager, call: DesktopReleaseCall): Promise<boolean> {
  switch (call.method) {
    case 'recover':
      await manager.recover()
      return false
    case 'applyRelease':
      return manager.applyRelease(call.seedDir, call.electronVersion, hooks)
    case 'prepareRelease':
      return manager.prepareRelease(call.seedDir, call.version, call.runtime)
    default:
      throw new Error(`desktop release worker: unknown transaction ${String((call satisfies never as { method: unknown }).method)}`)
  }
}

const { paths, runtime, call } = workerData as DesktopReleaseWorkerData
// Closing the port after the last message lets the thread end on its own, with its console output delivered.
run(new DesktopProjectManager(paths, runtime), call).then(
  (changed) => { post({ type: 'done', changed }) },
  (error: unknown) => { post({ type: 'failed', error }) },
).finally(() => { port.close() })
