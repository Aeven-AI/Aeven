/** Session persistence with JSONL's contiguity rule, held in memory, for session sync specs. */
import type { SessionEvent, SessionHeader } from '@aeven/session'

const OWNER = 'owner-1'

/** A stored-log suffix as `readFrom` returns it. */
interface Suffix {
  meta: SessionHeader
  inheritedEventCount: number
  fromSeq: number
  events: SessionEvent[]
}

/** Session persistence with JSONL's contiguity rule, held in memory. */
export class MemoryPersistence {
  /** How many logs were created; a log created again under an id never reuses a revision, as a rewritten file does not. */
  private created = 0
  readonly logs = new Map<string, { header: SessionHeader; inherited: number; events: SessionEvent[]; revision: number }>()
  failSnapshots = false

  list(): Promise<SessionHeader[]> {
    return Promise.resolve([...this.logs.values()].filter(log => log.events.length > 0).map(log => log.header))
  }

  listSnapshots(): Promise<Array<{ header: SessionHeader; revision: string }>> {
    if (this.failSnapshots) return Promise.reject(new Error('disk unavailable'))
    return Promise.resolve([...this.logs.values()].filter(log => log.events.length > 0).map(log => ({ header: log.header, revision: `r${String(log.revision)}` })))
  }

  snapshot(id: string): Promise<{ header: SessionHeader; revision: string } | undefined> {
    const log = this.logs.get(id)
    return Promise.resolve(log === undefined || log.events.length === 0 ? undefined : { header: log.header, revision: `r${String(log.revision)}` })
  }

  create(header: SessionHeader, inherited?: number): Promise<void> {
    if (!this.logs.has(header.id)) {
      this.logs.set(header.id, { header, inherited: inherited ?? 0, events: [], revision: ++this.created * 1_000 })
    }
    return Promise.resolve()
  }

  delete(id: string): Promise<void> {
    this.logs.delete(id)
    return Promise.resolve()
  }

  erase(id: string): Promise<boolean> {
    return Promise.resolve(this.logs.delete(id))
  }

  setReplica(id: string, replica: boolean): Promise<void> {
    const log = this.logs.get(id)!
    const { replica: _replica, ...header } = log.header
    log.header = replica ? { ...header, replica: true } : header
    log.revision++
    return Promise.resolve()
  }

  append(id: string, events: readonly SessionEvent[]): Promise<void> {
    const log = this.logs.get(id)
    if (log === undefined) return Promise.reject(new Error(`no session ${id}`))
    if (log.events.length + events.length < log.inherited) return Promise.reject(new Error('incomplete inherited prefix'))
    if (events[0]?.seq !== log.events.length) return Promise.reject(new Error(`non-contiguous append to ${id}`))
    log.events.push(...events)
    log.revision++
    return Promise.resolve()
  }

  readFrom(id: string, from: number): Promise<Suffix> {
    const log = this.logs.get(id)
    if (log === undefined) return Promise.reject(new Error(`no session ${id}`))
    return Promise.resolve({ meta: log.header, inheritedEventCount: log.inherited, fromSeq: from, events: log.events.slice(from) })
  }

  start(id: string, createdAt: number, count: number, extra: Partial<SessionHeader> = {}): void {
    const header = { id, version: 0, createdAt, isSeeded: false, owner: OWNER, ...extra } as unknown as SessionHeader
    this.logs.set(id, { header, inherited: 0, events: [], revision: 0 })
    this.add(id, count)
  }

  add(id: string, count: number, size = 50): void {
    const log = this.logs.get(id)!
    for (let i = 0; i < count; i++) {
      log.events.push({ type: 'user/message', seq: log.events.length, time: 0, data: { text: 'x'.repeat(size) } } as unknown as SessionEvent)
    }
    log.revision++
  }
}
