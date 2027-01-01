/**
 * Runs account sync's CPU-heavy work on one worker thread, so a device catching up on a long history keeps the
 * Host's event loop for HTTP, the agent loop, and the UI. Requests are answered in the order they were sent. A
 * worker that exits is replaced at the next request; the requests it held fail.
 */
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Worker } from 'node:worker_threads'
import type { DeviceId, EnvelopeHeader } from '@aeven/sync-vault'

/** One frame to open, with its relay sequence number. */
export interface InboundFrame {
  readonly seq: number
  readonly frame: Uint8Array
}

/** One frame after opening: its header and payload, or why it could not be opened. */
export type OpenedFrame =
  | { readonly seq: number; readonly header: EnvelopeHeader; readonly payload: Uint8Array }
  | { readonly seq: number; readonly error: string }

/** A request to the worker. */
export type WorkerRequest =
  | {
    readonly id: number
    readonly method: 'open'
    readonly frames: readonly InboundFrame[]
    readonly accountKey: Uint8Array
  }
  | ({ readonly id: number; readonly method: 'maintain' } & MaintainRequest)
  | { readonly id: number; readonly method: 'entries'; readonly path: string; readonly doc: string; readonly maps: readonly string[] }
  | { readonly id: number; readonly method: 'prepare'; readonly frame: Uint8Array; readonly accountKey: Uint8Array; readonly maxBytes: number }
  | ({ readonly id: number; readonly method: 'reconcile' } & ReconcileRequest)
  | { readonly id: number; readonly method: 'copy'; readonly path: string; readonly into: string }
  | { readonly id: number; readonly method: 'release'; readonly path: string }

/** Queue what this device's copy of a document holds and the relay's copy lacks; the worker reads and writes the store. */
export interface ReconcileRequest {
  /** The store's database path. */
  readonly path: string
  /** The document. */
  readonly doc: string
  /** The updates and snapshots of the document the relay holds that the account's other devices received. */
  readonly held: readonly Uint8Array[]
  /** The account key the frame is sealed under; nothing is queued once the store holds another. */
  readonly accountKey: Uint8Array
  /** This device. */
  readonly device: DeviceId
}

/** Compact one document's stored updates and, when due, queue a snapshot of it; the worker writes both. */
export interface MaintainRequest {
  /** The store's database path. */
  readonly path: string
  /** The document. */
  readonly doc: string
  /** Whether to replace the stored updates with one merged update. */
  readonly compact: boolean
  /** The account key the store held when the request was made; nothing is written once it holds another. */
  readonly accountKey: Uint8Array
  /** Seal input for a snapshot frame queued with the relay sequence number it covers. */
  readonly snapshot?: {
    readonly device: DeviceId
    readonly covers: number
  }
}

/** What a worker request answers with: opened frames, prepared parts, map entries, missing clocks, or nothing. */
type WorkerValue = OpenedFrame[] | Uint8Array[] | Record<string, Record<string, unknown[]>> | Array<[number, number]> | boolean | null

/** The worker's answer to one request. */
export type WorkerReply =
  | { readonly id: number; readonly ok: true; readonly value: WorkerValue }
  | { readonly id: number; readonly ok: false; readonly message: string }

/** A request before the client numbers it. */
type Unnumbered<T> = T extends { readonly id: number } ? Omit<T, 'id'> : never

type Pending = { resolve: (value: unknown) => void; reject: (error: Error) => void; path: string | undefined }

/** Where the worker's code is: the built CommonJS bundle, or the TypeScript source loaded through tsx. */
function workerEntry(): string | URL {
  const moduleUrl = import.meta.url
  if (!moduleUrl.endsWith('.ts')) return fileURLToPath(new URL('./worker.cjs', moduleUrl))
  const require = createRequire(moduleUrl)
  const bootstrap = [
    `import { register } from ${JSON.stringify(pathToFileURL(require.resolve('tsx/esm/api')).href)}`,
    'register()',
    `await import(${JSON.stringify(new URL('./worker.ts', moduleUrl).href)})`,
  ].join('\n')
  return new URL(`data:text/javascript,${encodeURIComponent(bootstrap)}`)
}

/** The sync worker of one provider. */
export class SyncOffload {
  private worker: Worker | undefined
  private nextId = 1
  private readonly pending = new Map<number, Pending>()

  private start(): Worker {
    if (this.worker !== undefined) return this.worker
    const worker = new Worker(workerEntry(), { execArgv: [] })
    // The worker only serves requests; it never keeps the Host process alive.
    worker.unref()
    worker.on('message', (reply: WorkerReply) => {
      const pending = this.pending.get(reply.id)
      this.pending.delete(reply.id)
      if (reply.ok) pending?.resolve(reply.value)
      else pending?.reject(new Error(reply.message))
    })
    const fail = (error: Error): void => {
      if (this.worker === worker) this.worker = undefined
      for (const pending of this.pending.values()) pending.reject(error)
      this.pending.clear()
    }
    worker.on('error', fail)
    worker.on('exit', (code) => { fail(new Error(`account sync worker exited with code ${String(code)}`)) })
    this.worker = worker
    return worker
  }

  private request(message: Unnumbered<WorkerRequest>): Promise<unknown> {
    const worker = this.start()
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, path: 'path' in message ? message.path : undefined })
      worker.postMessage({ ...message, id })
    })
  }

  /**
   * Open received frames: authenticate and decrypt each under the account key.
   * @param frames - the frames, in sequence order.
   * @param accountKey - the account key.
   * @returns each frame opened or the reason it was dropped, in the same order.
   */
  async open(frames: readonly InboundFrame[], accountKey: Uint8Array): Promise<OpenedFrame[]> {
    return await this.request({ method: 'open', frames, accountKey }) as OpenedFrame[]
  }

  /**
   * Compact a document and queue its snapshot on the worker, which reads and writes the store itself. A copy that
   * waits for a missing update queues no snapshot.
   * @param request - the store, the document, and what to do.
   * @returns each writer's first missing clock once the store holds the result, empty when the copy is complete.
   */
  async maintain(request: MaintainRequest): Promise<Array<[number, number]>> {
    return await this.request({ method: 'maintain', ...request }) as Array<[number, number]>
  }

  /**
   * Read the values a document's stored updates wrote under each key of some root maps, without integrating them.
   * @param path - the store's database path.
   * @param doc - the document.
   * @param maps - names of the root maps to read.
   * @returns per map, per key, the values written under it.
   */
  async entries(path: string, doc: string, maps: readonly string[]): Promise<Record<string, Record<string, unknown[]>>> {
    return await this.request({ method: 'entries', path, doc, maps }) as Record<string, Record<string, unknown[]>>
  }

  /**
   * Reframe queued payloads on the worker so encryption and snapshot recovery do not block the Host.
   * @param frame - original durable frame.
   * @param accountKey - account's key.
   * @param maxBytes - maximum encrypted transport frame size.
   * @returns bounded transport parts.
   */
  async prepare(frame: Uint8Array, accountKey: Uint8Array, maxBytes: number): Promise<Uint8Array[]> {
    return await this.request({ method: 'prepare', frame, accountKey, maxBytes }) as Uint8Array[]
  }

  /**
   * Queue, on the worker, what this device's copy of a document holds and the relay's copy lacks.
   * @param request - the store, the document, the relay copy, and the seal input.
   * @returns whether a frame was queued.
   */
  async reconcile(request: ReconcileRequest): Promise<boolean> {
    return await this.request({ method: 'reconcile', ...request }) as boolean
  }

  /**
   * Write a store without its free pages to another file. Other connections read and write meanwhile; the copy holds
   * what was committed when it began. Nothing else the worker serves is answered until it ends, so it takes a worker
   * of its own.
   * @param path - the store's database path.
   * @param into - where the copy goes; a file already there is replaced.
   */
  async copy(path: string, into: string): Promise<void> {
    await this.request({ method: 'copy', path, into })
  }

  /**
   * Close the worker's connection to a store. A later request for the store opens another.
   * @param path - the store's database path.
   */
  async release(path: string): Promise<void> {
    if (this.worker !== undefined) await this.request({ method: 'release', path })
  }

  /**
   * Whether a request that reads or writes a store is unanswered.
   * @param path - the store's database path.
   * @returns true while one is.
   */
  serves(path: string): boolean {
    return [...this.pending.values()].some(pending => pending.path === path)
  }

  /** Stop the worker; requests it held fail. */
  async dispose(): Promise<void> {
    const worker = this.worker
    this.worker = undefined
    await worker?.terminate()
  }
}
