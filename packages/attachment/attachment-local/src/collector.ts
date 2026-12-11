/**
 * Removal of stored objects once nothing references them: the objects an erased session referenced, and the
 * copies of a produced file that a newer copy of the same file replaced.
 *
 * Objects are content-addressed and shared by every conversation and account of the store, so these objects are
 * only candidates. One pass at a time proves a candidate unreferenced against the live sessions, every remaining
 * stored log, and the staged uploads, and keeps any candidate that a session appends, a sync import commits, or this
 * store writes while the pass runs. A `tool/result-file` copy of a path that a later copy of the same path follows in
 * the same log is not a reference: only the newest copy of each file keeps its object.
 * @module @aeven/attachment-local/collector
 */

import { AttachmentId } from '@aeven/attachment'

/** A content address as session logs record it. */
const ADDRESS = /^sha256:[a-f0-9]{64}$/

/** The object keys of a log that name a stored object: a reference's own bytes, or a file's extracted text. */
const ADDRESS_KEYS: ReadonlySet<string> = new Set(['attachmentId', 'textId'])

/**
 * Every stored object a value names: each `attachmentId` and `textId` holding a content address, at any depth. This
 * covers image and file blocks, a file's extracted text, and the stored copies tool results name in their produced
 * files.
 * @param value - a session event, or any part of one.
 * @param ids - the set the addresses are added to.
 */
export function collectObjectIds(value: unknown, ids: Set<AttachmentId>): void {
  if (Array.isArray(value)) {
    for (const item of value) collectObjectIds(item, ids)
    return
  }
  if (value === null || typeof value !== 'object') return
  for (const [key, child] of Object.entries(value)) {
    if (ADDRESS_KEYS.has(key) && typeof child === 'string' && ADDRESS.test(child)) ids.add(AttachmentId(child))
    else collectObjectIds(child, ids)
  }
}

/** The `tool/result-file` copy a log event records: the path it copies and its object, else undefined. */
function copyOf(event: unknown): { readonly path: string } | undefined {
  if (typeof event !== 'object' || event === null || !('type' in event) || event.type !== 'tool/result-file') return undefined
  const data = 'data' in event ? event.data : undefined
  if (typeof data !== 'object' || data === null || !('path' in data) || typeof data.path !== 'string') return undefined
  return { path: data.path }
}

/**
 * Every stored object a log's events name, leaving out each `tool/result-file` copy of a path that a later copy of
 * the same path follows.
 * @param events - the log's events, oldest first.
 * @param ids - the set the addresses are added to.
 */
export function collectLogObjectIds(events: readonly unknown[], ids: Set<AttachmentId>): void {
  const later = new Set<string>()
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]
    const copy = copyOf(event)
    if (copy !== undefined) {
      if (later.has(copy.path)) continue
      later.add(copy.path)
    }
    collectObjectIds(event, ids)
  }
}

/**
 * The events of a stored log's text: one JSON record per line after the header line.
 * @param text - the log's text.
 * @returns the records, or undefined when a line is not JSON.
 */
function storedEvents(text: string): unknown[] | undefined {
  const records: unknown[] = []
  for (const line of text.split('\n').slice(1)) {
    if (line === '') continue
    try {
      records.push(JSON.parse(line))
    } catch {
      // A line this reader cannot parse: the caller counts every mention in the text as a reference.
      return undefined
    }
  }
  return records
}

/** Where a pass reads the references that keep an object. */
export interface CollectorSources {
  /** The current logs of the live sessions, which can hold events not yet written to storage. */
  readonly liveLogs: () => readonly unknown[]
  /**
   * The raw text of every stored log, one at a time. A listing or a log that cannot be read throws, which ends the
   * pass and keeps every candidate.
   */
  readonly storedLogs: (signal: AbortSignal) => AsyncIterable<string>
  /** Whether an unsent staged upload names the object. */
  readonly staged: (id: AttachmentId) => boolean
  /** Remove the object. */
  readonly remove: (id: AttachmentId) => Promise<boolean>
}

/** Serialized collection passes over the candidates of erased sessions and of replaced copies. */
export class AttachmentCollector {
  private tail: Promise<void> = Promise.resolve()
  /** The candidates of the running pass that something referenced or wrote since the pass began. */
  private kept: Set<AttachmentId> | undefined
  /** Replaced copies waiting for the next batched pass. */
  private replaced = new Set<AttachmentId>()
  private replacedTimer: ReturnType<typeof setTimeout> | undefined

  /**
   * @param sources - where passes read references and how they remove objects.
   * @param signal - the owning plugin's lifetime; aborting it stops the running pass and every queued one.
   * @param warn - reports a pass that stopped without removing its candidates.
   * @param replacedDelayMs - how long replaced copies gather before one pass checks them all.
   */
  constructor(
    private readonly sources: CollectorSources,
    private readonly signal: AbortSignal,
    private readonly warn: (message: string) => void,
    private readonly replacedDelayMs: number,
  ) {
    signal.addEventListener('abort', () => { clearTimeout(this.replacedTimer) }, { once: true })
  }

  /**
   * Queue the copy a newer copy of the same file replaced; the copies gathered over `replacedDelayMs` share one pass,
   * since a pass reads every stored log.
   * @param id - the replaced copy's object address.
   */
  collectReplaced(id: AttachmentId): void {
    if (this.signal.aborted) return
    this.replaced.add(id)
    if (this.replacedTimer !== undefined) return
    this.replacedTimer = setTimeout(() => {
      this.replacedTimer = undefined
      const candidates = this.replaced
      this.replaced = new Set()
      this.collect(candidates)
    }, this.replacedDelayMs)
    this.replacedTimer.unref()
  }

  /**
   * Queue one pass over the objects an erased session referenced.
   * @param candidates - the erased log's object addresses.
   */
  collect(candidates: ReadonlySet<AttachmentId>): void {
    if (candidates.size === 0) return
    this.tail = this.tail.then(() => this.pass(new Set(candidates))).catch((error: unknown) => {
      if (this.signal.aborted) return
      this.warn(`attachment-local: removing the objects of an erased session failed; they are kept: ${String(error)}`)
    })
  }

  /**
   * Keep every candidate of the running pass that a value names, such as a session event appended meanwhile.
   * @param value - the new value.
   */
  observe(value: unknown): void {
    const kept = this.kept
    if (kept === undefined) return
    collectObjectIds(value, kept)
  }

  /**
   * Keep one object this store wrote or re-verified while a pass runs: a reference to it can exist before any log
   * names it, such as an upload not yet staged.
   * @param id - the object's address.
   */
  written(id: AttachmentId): void {
    this.kept?.add(id)
  }

  private async pass(pending: Set<AttachmentId>): Promise<void> {
    const signal = this.signal
    signal.throwIfAborted()
    const kept = new Set<AttachmentId>()
    this.kept = kept
    try {
      const drop = (named: ReadonlySet<AttachmentId>): void => {
        for (const id of named) pending.delete(id)
      }
      // Only a log whose text mentions a candidate is parsed to tell its references from its replaced copies.
      const mentions = (text: string): boolean => [...pending].some(id => text.includes(id))
      for (const log of this.sources.liveLogs()) {
        if (pending.size === 0) return
        if (!mentions(JSON.stringify(log))) continue
        const named = new Set<AttachmentId>()
        collectLogObjectIds(Array.isArray(log) ? log as unknown[] : [log], named)
        drop(named)
      }
      for await (const text of this.sources.storedLogs(signal)) {
        if (pending.size === 0) return
        signal.throwIfAborted()
        if (!mentions(text)) continue
        const events = storedEvents(text)
        if (events === undefined) {
          drop(new Set([...pending].filter(id => text.includes(id))))
          continue
        }
        const named = new Set<AttachmentId>()
        collectLogObjectIds(events, named)
        drop(named)
      }
      for (const id of pending) {
        signal.throwIfAborted()
        if (kept.has(id) || this.sources.staged(id)) continue
        await this.sources.remove(id)
      }
    } finally {
      this.kept = undefined
    }
  }
}
