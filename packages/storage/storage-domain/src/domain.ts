/**
 * Runtime of one open domain: authoritative in-memory state, the single
 * per-domain write chain, and change-event emission. Reads are synchronous
 * from memory; every write queues on the chain, awaits backend durability
 * FIRST, then mutates memory, then emits `domain/changed` — a rejected
 * backend write leaves memory untouched (no divergence between reads and the
 * medium), and events carry values that equal the in-memory state at
 * emission, in write order.
 * @module @aeven/storage-domain/src/domain
 */

import type { Context } from '@deepseek-ai/cordis'
import type { ExternalChange, KvUnit } from '@aeven/storage'
import { deepEqualJson } from '@aeven/util-values'
import { DomainError } from './error.ts'
import type { DomainSpec, DomainGlobalSpec, TableKeyOf, TableValueOf } from './spec.ts'
import type { DomainChanged } from './events.ts'

/** Handle on a domain's global singleton. */
export interface DomainGlobal<G> {
  /**
   * Current value, synchronously from the authoritative in-memory state.
   * Before the first `set` this is the spec's `initial`.
   * @returns the current global value.
   */
  get(): G

  /**
   * Replace the value durably. Queued on the domain's write chain; the first
   * `set` is what materializes the global on the medium.
   * @param value - New value; must satisfy the spec's schema (not re-checked
   * here — validation happens at the durable read boundary).
   * @returns resolution after durability and event emission.
   */
  set(value: G): Promise<void>
}

/**
 * Handle on one declared table. Records are plain immutable data: returned
 * values are the stored objects themselves (no defensive copies) and must not
 * be mutated in place — replace via `put`/`update`.
 */
export interface KvTable<K extends string, V> {
  /**
   * Read one record, synchronously from memory.
   * @param key - Record key.
   * @returns the record, or `undefined` when absent.
   */
  get(key: K): V | undefined

  /**
   * Snapshot iterator over `[key, record]` pairs. A snapshot, not a live
   * view: iteration stays stable while queued writes land.
   * @returns the pair iterator.
   */
  entries(): IterableIterator<[K, V]>

  /**
   * Snapshot iterator over keys.
   * @returns the key iterator.
   */
  keys(): IterableIterator<K>

  /** Current record count. */
  readonly size: number

  /**
   * Insert or overwrite one record durably.
   * @param key - Record key.
   * @param value - The full new record (no partial merge).
   * @returns resolution after durability and event emission.
   */
  put(key: K, value: V): Promise<void>

  /**
   * Delete one record durably.
   * @param key - Record key.
   * @returns `true` when the record existed, `false` when it was already
   * absent (no write and no event in that case).
   */
  delete(key: K): Promise<boolean>

  /**
   * Atomic read-modify-write on the domain's write chain: `fn` sees the
   * value current at its queue slot, so concurrent updates never interleave.
   * @param key - Record key; a missing key rejects with `missing-key`.
   * @param fn - Synchronous pure transform from current to next record.
   * @returns the stored next record.
   */
  update(key: K, fn: (current: V) => V): Promise<V>
}

/** Global handle of a spec: typed when declared, `never` (inaccessible) when not. */
export type DomainGlobalHandleOf<S extends DomainSpec> =
  S extends { readonly global: DomainGlobalSpec<infer G> } ? DomainGlobal<G> : never

/** One open domain, typed by its spec. */
export interface Domain<S extends DomainSpec> {
  /** Domain name from the spec. */
  readonly name: string
  /** Global singleton handle; a spec without `global` has no usable handle (`never`). */
  readonly global: DomainGlobalHandleOf<S>
  /**
   * Resolve one declared table handle. Handles are stable — repeated calls
   * return the same instance.
   * @param name - Declared table name.
   * @returns the typed table handle.
   */
  table<N extends keyof S['tables'] & string>(name: N): KvTable<TableKeyOf<S, N>, TableValueOf<S, N>>

  /**
   * Close this domain: reject new writes immediately, drain already-queued
   * writes (their events still emit), release the backend unit, then free
   * the domain name for a later open. Idempotent — repeated calls share one
   * teardown. The consumer owns this call (typically as its own `ctx.effect`
   * disposer); the facility closes any domain left open when it unmounts.
   * @returns resolution after the unit is released.
   */
  close(): Promise<void>
}

/** Internal boundary handing table handles their domain-owned write machinery. */
interface TableHost {
  readonly domainName: string
  readonly unit: KvUnit
  /** Queue one job on the domain's single write chain. */
  enqueue<T>(job: () => Promise<T>): Promise<T>
  /** Throw `closed` once the domain has fully closed (reads stay valid while draining). */
  assertReadable(): void
  /** Emit `domain/changed` for one durably landed write. */
  emitChanged(change: DomainChanged): void
  /** Throw `invalid-record` for a value the next open of this domain would refuse; see {@link DomainImpl.refuseUnreadable}. */
  refuseUnreadable(table: string, key: string, value: unknown): void
}

const noop = () => {}

/**
 * The single domain implementation behind the {@link Domain} interface. The
 * facility constructs it from a validated `loadAll` snapshot and erases it to
 * `Domain<S>`; nothing outside this package constructs one.
 */
export class DomainImpl {
  /** Domain name from the spec. */
  readonly name: string

  private readonly tables = new Map<string, KvTableImpl<string, unknown>>()
  private globalValue: unknown
  private readonly globalHandle?: DomainGlobal<unknown>

  /** Tail of the write chain; every link settles (rejections are observed by the caller's slice). */
  private chain: Promise<void> = Promise.resolve()
  /** Set when close begins: new writes reject while already-queued writes drain. */
  private disposing = false
  /** Set when close finishes (chain drained, unit closed): reads reject from here on. */
  private closed = false
  private disposal?: Promise<void>
  /** Stops foreign-write observation; `undefined` when the backend cannot report it. */
  private unwatchExternal: (() => void) | undefined

  /**
   * @param ctx - Context that carries `domain/changed` emissions.
   * @param spec - The domain declaration.
   * @param unit - The opened backend unit; this instance owns its lifecycle.
   * @param records - Validated records from the unit's `loadAll`, one entry
   * per declared table (empty maps included) — the facility builds it from
   * the spec, so the entry set IS the table set.
   * @param globalValue - Validated stored global, or the spec's `initial`
   * when the medium held none; `undefined` when the spec declares no global.
   * @param onClosed - Facility hook run once after teardown completes; frees
   * the domain name for a later open.
   */
  constructor(
    private readonly ctx: Context,
    private readonly spec: DomainSpec,
    private readonly unit: KvUnit,
    records: Map<string, Map<string, unknown>>,
    globalValue: unknown,
    private readonly onClosed: () => void,
  ) {
    this.name = spec.name
    const host: TableHost = {
      domainName: spec.name,
      unit,
      enqueue: job => this.enqueue(job),
      assertReadable: () => { this.assertReadable() },
      emitChanged: (change) => { this.emitChanged(change) },
      refuseUnreadable: (table, key, value) => { this.refuseUnreadable(table, key, value) },
    }
    for (const [table, tableRecords] of records) {
      this.tables.set(table, new KvTableImpl(host, table, tableRecords))
    }
    if (spec.global !== undefined) {
      this.globalValue = globalValue
      this.globalHandle = {
        get: () => {
          this.assertReadable()
          return this.globalValue
        },
        set: value => this.enqueue(async () => {
          this.refuseUnreadable('', '', value)
          await this.unit.setGlobal(value)
          this.globalValue = value
          this.emitChanged({ domain: this.name, table: '', key: '', operation: 'put', value })
        }),
      }
    }
  }

  /**
   * Refuse a write the next open of this domain would refuse. The open validates every stored record with its
   * table's schema and, without an `invalidRecords` policy, refuses the whole domain over one record that fails; the
   * global slot always refuses. A writer that stores such a value would therefore stop the domain's owner from
   * starting at the next open, on a Host serving several accounts for all of them, so the write fails instead and its
   * writer sees the cause. Tables with an `invalidRecords` policy are not checked: their open skips a bad record.
   * @param table - the table; `''` for the global slot.
   * @param key - the record key; `''` for the global slot.
   * @param value - the value about to be written.
   * @throws {DomainError} `invalid-record` when the value does not match its schema.
   */
  private refuseUnreadable(table: string, key: string, value: unknown): void {
    const schema = table === '' ? this.spec.global?.schema : this.spec.invalidRecords === undefined ? this.spec.tables[table]?.valueSchema : undefined
    if (schema === undefined) return
    const result = schema.safeParse(value)
    if (result.success) return
    const slot = table === '' ? 'the global' : `record '${key}' in table '${table}'`
    throw new DomainError(
      'invalid-record',
      `domain '${this.name}': writing ${slot} was refused because it does not match its schema, which the next open would refuse`,
      { detail: { table, key }, cause: result.error },
    )
  }

  /**
   * Begin converging on foreign writes, when the backend can report them.
   * Called once by the facility after construction; a backend without
   * {@link KvUnit.watchExternal} leaves this domain on its open-time snapshot.
   */
  observeExternal(): void {
    this.unwatchExternal = this.unit.watchExternal?.((changed) => {
      void this.applyExternal(changed).catch((error: unknown) => {
        // Convergence is best-effort: a failed pass leaves memory on the last
        // good value and the next report (or the backend's sweep) retries.
        this.ctx.logger.warn(
          `domain '${this.name}': applying an external change failed; memory stays as it was: ${String(error)}`,
        )
      })
    })
  }

  /**
   * Converge this domain's memory on writes another process made to the
   * medium, and announce each one as an ordinary `domain/changed`.
   *
   * Consumers must not distinguish a foreign write from a local one: a
   * listener that treated them differently would be reasoning about which
   * process wrote a value, which is exactly the split-brain this convergence
   * removes. The events therefore carry no origin marker.
   *
   * The work runs as one job on the write chain, so it cannot interleave with
   * a local `put` on the same domain; between processes the medium still
   * resolves last-write-wins, unchanged. Each location is re-read from the
   * medium and validated with the table's own schema before it reaches
   * memory, so a foreign write this build cannot read leaves the current
   * value in place — the same judgment the open-time load applies.
   * @param changed - Locations whose stored bytes changed; `table: ''` and
   * `key: ''` name the global singleton.
   * @returns resolution after memory converged and every event was emitted.
   */
  applyExternal(changed: readonly ExternalChange[]): Promise<void> {
    if (this.disposing || this.closed) return Promise.resolve()
    return this.enqueue(async () => {
      const snapshot = await (this.unit.readRecords?.(changed) ?? this.unit.loadAll())
      for (const { table, key } of changed) {
        if (table === '') this.applyExternalGlobal(snapshot.global)
        else this.applyExternalRecord(table, key, snapshot.tables[table]?.[key])
      }
    })
  }

  /**
   * Converge one record on the medium. Emission follows the mutation because
   * the package invariant asserts an emitted value is the one memory already
   * holds.
   */
  private applyExternalRecord(table: string, key: string, raw: unknown): void {
    const tableSpec = this.spec.tables[table]
    const handle = this.tables.get(table)
    /* v8 ignore next -- a watcher only reports the declared tables it scans. */
    if (tableSpec === undefined || handle === undefined) return
    if (raw === undefined) {
      if (!handle.deleteExternal(key)) return
      this.emitChanged({ domain: this.name, table, key, operation: 'deleted' })
      return
    }
    let parsed: unknown
    try {
      parsed = tableSpec.valueSchema.parse(raw)
    } catch (error) {
      this.ctx.logger.warn(
        `domain '${this.name}': external write to record '${key}' in table '${table}' `
        + `does not match its schema; keeping the current value: ${String(error)}`,
      )
      return
    }
    if (!handle.putExternal(key, parsed)) return
    this.emitChanged({ domain: this.name, table, key, operation: 'put', value: parsed })
  }

  /** Converge the global singleton on the medium. A null stored global means "never written". */
  private applyExternalGlobal(raw: unknown): void {
    const globalSpec = this.spec.global
    if (globalSpec === undefined || raw === null) return
    let parsed: unknown
    try {
      parsed = globalSpec.schema.parse(raw)
    } catch (error) {
      this.ctx.logger.warn(
        `domain '${this.name}': external write to the global does not match its schema; `
        + `keeping the current value: ${String(error)}`,
      )
      return
    }
    if (deepEqualJson(parsed, this.globalValue)) return
    this.globalValue = parsed
    this.emitChanged({ domain: this.name, table: '', key: '', operation: 'put', value: parsed })
  }

  /** Global singleton handle; accessing it on a spec that declares no global is a caller bug and throws. */
  get global(): DomainGlobal<unknown> {
    if (this.globalHandle === undefined) {
      throw new Error(`domain '${this.name}' declares no global`)
    }
    return this.globalHandle
  }

  /**
   * Resolve one declared table handle; an undeclared name is a caller bug
   * and throws.
   * @param name - Declared table name.
   * @returns the stable table handle.
   */
  table(name: string): KvTable<string, unknown> {
    const table = this.tables.get(name)
    if (table === undefined) {
      throw new Error(`domain '${this.name}' declares no table '${name}'`)
    }
    return table
  }

  /**
   * Close this domain: reject new writes immediately, drain already-queued
   * writes (their events still emit), close the unit, then free the name via
   * the facility hook. Idempotent — repeated calls share one teardown.
   * @returns resolution after the unit is released.
   */
  close(): Promise<void> {
    this.disposal ??= this.runClose()
    return this.disposal
  }

  private async runClose(): Promise<void> {
    this.disposing = true
    // Stop observing before the drain: an external apply queued after this
    // point would race the unit's own close.
    this.unwatchExternal?.()
    this.unwatchExternal = undefined
    // Chain links never reject (each is settled via then(noop, noop)), so
    // this await is a pure drain barrier.
    await this.chain
    await this.unit.close()
    this.closed = true
    this.onClosed()
  }

  /**
   * Dispatch one post-durability change notification, containing observer
   * failures: the write is already committed (medium and memory both hold
   * the new state), so a throwing listener must not retroactively reject it.
   */
  private emitChanged(change: DomainChanged): void {
    try {
      this.ctx.emit('domain/changed', change)
    } catch (error) {
      // Swallows synchronous observer exceptions only: emit dispatches
      // listeners inline and nothing else runs in the try. The event is a
      // notification, not a transaction participant — the commit point has
      // passed, so containment (with a log) is the only correct outcome.
      this.ctx.logger.warn(`domain '${this.name}': domain/changed listener failed: ${String(error)}`)
    }
  }

  private enqueue<T>(job: () => Promise<T>): Promise<T> {
    if (this.disposing) {
      return Promise.reject(new DomainError('closed', `domain '${this.name}' is closed`))
    }
    const result = this.chain.then(job)
    this.chain = result.then(noop, noop)
    return result
  }

  private assertReadable(): void {
    if (this.closed) {
      throw new DomainError('closed', `domain '${this.name}' is closed`)
    }
  }
}

/** Table handle bound to one in-memory record map and its domain's write chain. */
class KvTableImpl<K extends string, V> implements KvTable<K, V> {
  constructor(
    private readonly host: TableHost,
    private readonly tableName: string,
    private readonly records: Map<string, unknown>,
  ) {}

  get(key: K): V | undefined {
    this.host.assertReadable()
    return this.records.get(key) as V | undefined
  }

  entries(): IterableIterator<[K, V]> {
    this.host.assertReadable()
    return ([...this.records.entries()] as [K, V][])[Symbol.iterator]()
  }

  keys(): IterableIterator<K> {
    this.host.assertReadable()
    return ([...this.records.keys()] as K[])[Symbol.iterator]()
  }

  get size(): number {
    this.host.assertReadable()
    return this.records.size
  }

  put(key: K, value: V): Promise<void> {
    return this.host.enqueue(async () => {
      this.host.refuseUnreadable(this.tableName, key, value)
      await this.host.unit.putRecord(this.tableName, key, value)
      this.records.set(key, value)
      this.emitPut(key, value)
    })
  }

  delete(key: K): Promise<boolean> {
    return this.host.enqueue(async () => {
      // Existence is decided at this job's chain slot, not at call time: an
      // earlier queued put of the same key makes this delete observe it.
      if (!this.records.has(key)) return false
      await this.host.unit.deleteRecord(this.tableName, key)
      this.records.delete(key)
      this.host.emitChanged({
        domain: this.host.domainName,
        table: this.tableName,
        key,
        operation: 'deleted',
      })
      return true
    })
  }

  update(key: K, fn: (current: V) => V): Promise<V> {
    return this.host.enqueue(async () => {
      if (!this.records.has(key)) {
        throw new DomainError(
          'missing-key',
          `domain '${this.host.domainName}' table '${this.tableName}' has no record '${key}' to update`,
        )
      }
      const next = fn(this.records.get(key) as V)
      this.host.refuseUnreadable(this.tableName, key, next)
      await this.host.unit.putRecord(this.tableName, key, next)
      this.records.set(key, next)
      this.emitPut(key, next)
      return next
    })
  }

  /**
   * Adopt a value the medium already holds, written by another process. No
   * medium write: this converges memory on bytes that are already durable.
   * @param key - Record key.
   * @param value - Validated value read back from the medium.
   * @returns whether memory changed, so the caller emits only a real change.
   */
  putExternal(key: K, value: V): boolean {
    if (this.records.has(key) && deepEqualJson(this.records.get(key), value)) return false
    this.records.set(key, value)
    return true
  }

  /**
   * Drop a record another process deleted from the medium.
   * @param key - Record key.
   * @returns whether memory changed.
   */
  deleteExternal(key: K): boolean {
    return this.records.delete(key)
  }

  private emitPut(key: K, value: V): void {
    this.host.emitChanged({
      domain: this.host.domainName,
      table: this.tableName,
      key,
      operation: 'put',
      value,
    })
  }
}
