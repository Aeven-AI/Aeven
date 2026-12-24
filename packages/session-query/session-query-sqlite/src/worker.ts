/** Worker thread that owns the index connection, so its synchronous statements never run on the Host's event loop. */

import { parentPort } from 'node:worker_threads'
import type { SessionEventSearchDocument } from '@aeven/session-query'
import {
  type DocumentSearch,
  type IndexChanges,
  type IndexedSession,
  type IndexOptions,
  type LiveChange,
  IndexDatabase,
} from './index-database.ts'

/** A session's index body without its documents, which arrive before it as `stage` messages. */
export type Staged<T extends IndexedSession> = Omit<T, 'documents'>

/** Work answered with one reply. */
export type IndexCall =
  | { readonly method: 'open'; readonly options: IndexOptions }
  | { readonly method: 'rows' }
  | { readonly method: 'generation' }
  | { readonly method: 'commit'; readonly entry: Staged<IndexedSession>; readonly revision: string }
  | { readonly method: 'apply'; readonly changes: Omit<IndexChanges, 'live'> & { readonly live: readonly Staged<LiveChange>[] } }
  | { readonly method: 'target'; readonly sessionId: string; readonly persistenceVisible: boolean }
  | { readonly method: 'search'; readonly request: DocumentSearch }
  | { readonly method: 'mergeStep' }
  | { readonly method: 'close' }

/** A message to the worker: a numbered call, or documents held for the next `commit` or `apply`. */
export type ToIndexWorker =
  | { readonly id: number; readonly call: IndexCall }
  | { readonly stage: string; readonly documents: readonly SessionEventSearchDocument[] }

/** The worker's answer to one call. */
export type FromIndexWorker =
  | { readonly id: number; readonly ok: true; readonly value: unknown }
  | { readonly id: number; readonly ok: false; readonly message: string; readonly code?: string }

let index: IndexDatabase | undefined
/** Documents received for the next write, by session. */
const staged = new Map<string, SessionEventSearchDocument[]>()

function opened(): IndexDatabase {
  if (index === undefined) throw new Error('session-search index worker has no open index')
  return index
}

function withDocuments<T extends IndexedSession>(entry: Staged<T>): T {
  return { ...entry, documents: staged.get((entry as T).header.id) ?? [] } as unknown as T
}

async function run(call: IndexCall): Promise<unknown> {
  switch (call.method) {
    case 'open':
      index = await IndexDatabase.open(call.options)
      return index.generation()
    case 'rows':
      return opened().rows()
    case 'generation':
      return opened().generation()
    case 'commit':
      try {
        return opened().commit(withDocuments<IndexedSession>(call.entry), call.revision)
      } finally {
        staged.clear()
      }
    case 'apply':
      try {
        return opened().apply({ ...call.changes, live: call.changes.live.map(entry => withDocuments<LiveChange>(entry)) })
      } finally {
        staged.clear()
      }
    case 'target':
      return opened().target(call.sessionId, call.persistenceVisible)
    case 'search':
      return opened().search(call.request)
    case 'mergeStep':
      return opened().mergeStep()
    case 'close':
      index?.close()
      index = undefined
      return undefined
    default:
      return assertNever(call)
  }
}

function assertNever(call: never): never {
  throw new Error(`unknown session-search index call ${JSON.stringify(call)}`)
}

parentPort?.on('message', (message: ToIndexWorker) => {
  if ('stage' in message) {
    const held = staged.get(message.stage)
    if (held === undefined) staged.set(message.stage, [...message.documents])
    else for (const document of message.documents) held.push(document)
    return
  }
  const { id, call } = message
  const reply = (answer: FromIndexWorker): void => { parentPort?.postMessage(answer) }
  void run(call).then(
    (value) => { reply({ id, ok: true, value }) },
    (error: unknown) => {
      const { message = 'unknown error', code } = error as { message?: string; code?: string }
      reply({ id, ok: false, message, ...code === undefined ? {} : { code } })
    },
  )
})
