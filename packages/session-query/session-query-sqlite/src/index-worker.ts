/** Host side of the index worker: sends the service's index work to the thread that owns the database. */

import { Worker } from 'node:worker_threads'
import { Slices } from '@aeven/concurrency'
import { SessionQueryError } from '@aeven/session-query'
import type { SessionEventSearchDocument } from '@aeven/session-query'
import type {
  DocumentSearch,
  IndexChanges,
  IndexedLiveRow,
  IndexedPersistedRow,
  IndexedSession,
  IndexOptions,
  SearchRow,
  TargetRow,
  WriteResult,
} from './index-database.ts'
import type { FromIndexWorker, IndexCall, ToIndexWorker } from './worker.ts'

/** Text length and document count of one `stage` message; copying more at once would hold the event loop. */
const STAGE_CHARACTERS = 1_000_000
const STAGE_DOCUMENTS = 500

interface Pending {
  readonly resolve: (value: unknown) => void
  readonly reject: (error: Error) => void
}

/**
 * One open index on its own thread. Calls are answered in the order they were made. When the thread ends on its own,
 * the calls it held fail, `lost` runs, and the owner opens a new index; live rows are indexed again there.
 */
export class IndexWorker {
  private readonly worker: Worker
  private readonly pending = new Map<number, Pending>()
  private nextId = 1
  /** Why no further call is accepted. */
  private ended: Error | undefined

  private constructor(lost: () => void) {
    const source = new URL(import.meta.url).pathname.endsWith('.ts')
    this.worker = new Worker(new URL(source ? './worker.ts' : './worker.js', import.meta.url), {
      // `node:sqlite` announces itself as experimental on every thread that loads it.
      execArgv: ['--disable-warning=ExperimentalWarning'],
    })
    // Only a call in progress keeps the process alive.
    this.worker.unref()
    this.worker.on('message', (reply: FromIndexWorker) => {
      const pending = this.pending.get(reply.id)
      this.settle(reply.id)
      if (reply.ok) pending?.resolve(reply.value)
      else pending?.reject(Object.assign(new Error(reply.message), reply.code === undefined ? {} : { code: reply.code }))
    })
    const end = (detail: string, cause?: unknown): void => {
      if (this.ended !== undefined) return
      this.ended = new SessionQueryError(`session-search index worker stopped: ${detail}`, 'SESSION_QUERY_INDEX_FAILED', { cause })
      for (const [id, pending] of [...this.pending]) {
        this.settle(id)
        pending.reject(this.ended)
      }
      lost()
    }
    this.worker.on('error', (error) => { end(error instanceof Error ? error.message : String(error), error) })
    this.worker.on('exit', (code) => { end(`exit code ${String(code)}`) })
  }

  /**
   * Start a worker and open the index on it.
   * @param options - the index path and result limits.
   * @param lost - called once if the thread ends before {@link close}.
   * @returns the open index and its stored generation.
   */
  static async open(options: IndexOptions, lost: () => void): Promise<{ index: IndexWorker; generation: number }> {
    const index = new IndexWorker(lost)
    try {
      return { index, generation: await index.call({ method: 'open', options }) as number }
    } catch (error: unknown) {
      await index.stop()
      throw error
    }
  }

  /** Close the database and end the thread. */
  async close(): Promise<void> {
    try {
      if (this.ended === undefined) await this.call({ method: 'close' })
    } finally {
      await this.stop()
    }
  }

  /**
   * Read which sessions are indexed.
   * @returns the identity of every indexed session.
   */
  async rows(): Promise<{ persisted: IndexedPersistedRow[]; live: IndexedLiveRow[] }> {
    return await this.call({ method: 'rows' }) as { persisted: IndexedPersistedRow[]; live: IndexedLiveRow[] }
  }

  /**
   * Read the stored corpus generation.
   * @returns the generation, which every process sharing the file advances.
   */
  async generation(): Promise<number> {
    return await this.call({ method: 'generation' }) as number
  }

  /**
   * Index one stored revision in its own transaction.
   * @param session - the session's header and documents.
   * @param revision - the stored revision they were read from.
   * @returns the generation the session was indexed under.
   */
  async commit(session: IndexedSession, revision: string): Promise<WriteResult> {
    const { documents, ...entry } = session
    await this.stage(entry.header.id, documents, new Slices())
    return await this.call({ method: 'commit', entry, revision }) as WriteResult
  }

  /**
   * Apply deletions and live changes in one transaction.
   * @param changes - the sessions to remove and the live sessions to bring up to date.
   * @returns the newest generation given to a live row.
   */
  async apply(changes: IndexChanges): Promise<WriteResult> {
    const slices = new Slices()
    const live = []
    for (const { documents, ...entry } of changes.live) {
      await this.stage(entry.header.id, documents, slices)
      live.push(entry)
    }
    return await this.call({ method: 'apply', changes: { ...changes, live } }) as WriteResult
  }

  /**
   * Find the indexed session a within-session search reads; a live row shadows the stored one.
   * @param sessionId - the session.
   * @param persistenceVisible - whether stored sessions count.
   * @returns its header columns and generation, or `undefined` when it is not indexed.
   */
  async target(sessionId: string, persistenceVisible: boolean): Promise<TargetRow | undefined> {
    return await this.call({ method: 'target', sessionId, persistenceVisible }) as TargetRow | undefined
  }

  /**
   * Rank indexed documents and build the page's snippets.
   * @param request - the normalized query and its compiled filters.
   * @returns up to `limit + 1` ranked rows; the extra one tells the caller a further page exists.
   */
  async search(request: DocumentSearch): Promise<SearchRow[]> {
    return await this.call({ method: 'search', request }) as SearchRow[]
  }

  /**
   * Run one bounded FTS5 merge of the persisted documents.
   * @returns true when nothing was left to merge and the deletion count was reset.
   */
  async mergeStep(): Promise<boolean> {
    return await this.call({ method: 'mergeStep' }) as boolean
  }

  /** Copy a session's documents to the thread in batches, with other work of the process in between. */
  private async stage(session: string, documents: readonly SessionEventSearchDocument[], slices: Slices): Promise<void> {
    let batch: SessionEventSearchDocument[] = []
    let characters = 0
    const send = (): void => {
      this.post({ stage: session, documents: batch })
      batch = []
      characters = 0
    }
    for (const document of documents) {
      batch.push(document)
      characters += document.text.length
      if (batch.length < STAGE_DOCUMENTS && characters < STAGE_CHARACTERS) continue
      send()
      if (slices.due) await slices.pause()
    }
    if (batch.length > 0) send()
  }

  private call(call: IndexCall): Promise<unknown> {
    if (this.ended !== undefined) return Promise.reject(this.ended)
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      this.worker.ref()
      this.post({ id, call })
    })
  }

  private post(message: ToIndexWorker): void {
    this.worker.postMessage(message)
  }

  private settle(id: number): void {
    this.pending.delete(id)
    if (this.pending.size === 0) this.worker.unref()
  }

  private async stop(): Promise<void> {
    this.ended ??= new SessionQueryError('session-search SQLite index is closed', 'SESSION_QUERY_INDEX_FAILED')
    await this.worker.terminate()
  }
}
