/**
 * Keeps an account's MemOS memory the same on every device of the account through synced documents.
 *
 * SQLite triggers on each replicated table record every write into `sync_changes`, whichever MemOS code path
 * made it; a periodic drain publishes the changed rows into shard documents (`memory/<table>/<id prefix>`),
 * one Yjs map entry per row. Rows another device wrote are upserted, never replaced, so a parent row's
 * `ON DELETE CASCADE` cannot remove its children; writes made while applying them set a marker row the
 * triggers skip. A deleted row becomes a tombstone that wins over any concurrent edit.
 *
 * A change recorded here can wait to be published while another device's changes of the same document arrive. A
 * waiting change keeps its row against an entry this device already had, and yields to one another device wrote since.
 * Rows carry no time of their last edit to compare: MemOS stamps `updated_at` for a new vector and not for an edit a
 * person makes.
 *
 * Rows carry their vectors with the embedding model that produced them; a device on another model keeps its
 * own vectors and leaves the received ones out.
 */
import Database from 'better-sqlite3'
import { getState, type Doc, type Map as YMap } from 'yjs'
import type { Sync, SyncDocument } from '@aeven/sync'

/** A replicated table: its key columns, the shard prefix length, its vector columns, and a unique index besides the key. */
interface TableSpec {
  readonly key: readonly string[]
  readonly prefix: number
  readonly vectors: readonly string[]
  /**
   * Columns of a unique index other than the key. Two devices can write rows with different keys that collide
   * on it; every device keeps the row whose encoded key sorts first and drops the other, so they converge.
   */
  readonly unique?: readonly string[]
}

/** Tables whose rows are the account's memory; every other MemOS table is local bookkeeping or derived. */
const TABLES: Readonly<Record<string, TableSpec>> = {
  traces: { key: ['id'], prefix: 2, vectors: ['vec_summary', 'vec_action'] },
  episodes: { key: ['id'], prefix: 2, vectors: [] },
  sessions: { key: ['id'], prefix: 1, vectors: [] },
  policies: { key: ['id'], prefix: 1, vectors: ['vec'] },
  trace_policy_links: { key: ['trace_id', 'policy_id'], prefix: 2, vectors: [] },
  world_model: { key: ['id'], prefix: 1, vectors: ['vec'] },
  skills: { key: ['id'], prefix: 1, vectors: ['vec'], unique: ['owner_agent_kind', 'owner_profile_id', 'name'] },
  skill_trials: { key: ['id'], prefix: 1, vectors: [] },
  feedback: { key: ['id'], prefix: 1, vectors: [] },
  decision_repairs: { key: ['id'], prefix: 1, vectors: [] },
  l2_candidate_pool: { key: ['id'], prefix: 1, vectors: [] },
}

/** Characters a shard prefix can take: MemOS ids are lowercase Crockford base-32 and Aeven ids are hex. */
const PREFIX_ALPHABET: readonly string[] = '0123456789abcdefghijklmnopqrstuvwxyz'.split('')

function specOf(table: string): TableSpec {
  const spec = TABLES[table]
  if (spec === undefined) throw new Error(`memory sync does not replicate ${table}`)
  return spec
}

/** A row as it travels: column values, BLOBs as `{ $b: base64 }`, and `$model` beside any vector. */
type SyncedRow = Record<string, unknown>

interface Change {
  seq: number
  tbl: string
  pk: string
  op: 'upsert' | 'delete'
}

/** Tuning the provider configures. */
export interface MemorySyncTuning {
  /** Interval between drains of recorded changes, in milliseconds. */
  drainMs: number
  /** Changes published per drain. */
  drainBatch: number
  /** Pause between two shard documents applied from other devices, in milliseconds. */
  applyPauseMs: number
  /** Queued sync frames above which a drain waits for the next interval. */
  outboxLimit: number
  /** Lifetime of this device's claim on the account's memory maintenance, in milliseconds. */
  maintenanceTtlMs: number
  /** Interval between renewals of that claim, in milliseconds. */
  maintenanceRenewMs: number
  /**
   * Memory sessions whose forgotten rows this device withdraws when its mirror starts, before it applies other
   * devices' changes, to restore the memories of a conversation erased by mistake: the forget marks of the rows this
   * device holds for the session (its session row, episodes, traces, and the policy links, skill trials, and feedback
   * that name them) are removed and those rows publish again. Each session is withdrawn once per device, so forgetting
   * it again later stands.
   */
  withdrawForgotten: string[]
}

/**
 * Rows a memory session owns in each replicated table, as one SQL query per table returning `pk`, the row's key in
 * the form the triggers record it; every query takes the session id as `@sid`.
 */
const SESSION_ROWS: Readonly<Record<string, string>> = {
  sessions: 'SELECT json_array(id) AS pk FROM sessions WHERE id = @sid',
  episodes: 'SELECT json_array(id) AS pk FROM episodes WHERE session_id = @sid',
  traces: 'SELECT json_array(id) AS pk FROM traces WHERE session_id = @sid',
  trace_policy_links: `SELECT json_array(trace_id, policy_id) AS pk FROM trace_policy_links
    WHERE trace_id IN (SELECT id FROM traces WHERE session_id = @sid) OR episode_id IN (SELECT id FROM episodes WHERE session_id = @sid)`,
  skill_trials: `SELECT json_array(id) AS pk FROM skill_trials WHERE session_id = @sid
    OR episode_id IN (SELECT id FROM episodes WHERE session_id = @sid) OR trace_id IN (SELECT id FROM traces WHERE session_id = @sid)`,
  feedback: `SELECT json_array(id) AS pk FROM feedback
    WHERE trace_id IN (SELECT id FROM traces WHERE session_id = @sid) OR episode_id IN (SELECT id FROM episodes WHERE session_id = @sid)`,
}

function shardOf(table: string, keyValue: string): string {
  const spec = specOf(table)
  const random = keyValue.replace(/^[a-z]{2}_/, '').toLowerCase()
  const prefix = random.split('').filter(char => PREFIX_ALPHABET.includes(char)).slice(0, spec.prefix).join('')
  return `memory/${table}/${prefix.padEnd(spec.prefix, '0')}`
}

function* allShards(): Generator<string> {
  for (const [table, spec] of Object.entries(TABLES)) {
    const prefixes = spec.prefix === 1
      ? PREFIX_ALPHABET
      : PREFIX_ALPHABET.flatMap(a => PREFIX_ALPHABET.map(b => a + b))
    for (const prefix of prefixes) yield `memory/${table}/${prefix}`
  }
}

/** Encode a row for a document. Every BLOB the replicated tables hold is a vector, so a BLOB marks the model. */
function encode(row: Record<string, unknown>, model: string): SyncedRow {
  const out: SyncedRow = {}
  for (const [column, value] of Object.entries(row)) {
    if (Buffer.isBuffer(value)) {
      out[column] = { $b: value.toString('base64') }
      out.$model = model
    } else {
      out[column] = value
    }
  }
  return out
}

/** Decode one encoded column value; the only object values a row holds are encoded BLOBs. */
function decode(value: unknown): unknown {
  return typeof value === 'object' && value !== null ? Buffer.from((value as { $b: string }).$b, 'base64') : value
}

/** Compare one local SQLite column value against its encoded synced counterpart without double-stringifying. */
function sameColumnValue(localValue: unknown, remoteValue: unknown): boolean {
  if (localValue === remoteValue) return true
  if (Buffer.isBuffer(localValue)) {
    if (typeof remoteValue !== 'object' || remoteValue === null) return false
    const encoded = (remoteValue as { $b?: unknown }).$b
    return typeof encoded === 'string' && localValue.equals(Buffer.from(encoded, 'base64'))
  }
  if (typeof localValue === 'object' && localValue !== null && typeof remoteValue === 'object' && remoteValue !== null) {
    return JSON.stringify(localValue) === JSON.stringify(remoteValue)
  }
  return false
}

/** How far each writer's changes of a document are known here: the clock after its last one, by Yjs writer id. */
type KnownWrites = Readonly<Record<string, number>>

/** Every write a document holds now. */
function writesOf(doc: Doc): KnownWrites {
  return Object.fromEntries([...doc.store.clients.keys()].map(client => [client, getState(doc.store, client)]))
}

/** Whether the entry under a key was written after the known writes; without any, it counts as written since. */
function writtenSince(rows: YMap<SyncedRow>, key: string, known: KnownWrites): boolean {
  const written = rows._map.get(key)?.id
  return written !== undefined && written.clock >= (known[String(written.client)] ?? 0)
}

/** One account's memory mirror. */
export class MemorySyncMirror {
  private readonly db: Database.Database
  private readonly statements = new Map<string, Database.Statement>()
  private readonly columns = new Map<string, readonly string[]>()
  private readonly names = new Map<string, string>()
  /** Shard documents other devices changed, applied one at a time in the background. */
  private readonly queued = new Set<string>()
  private applying: Promise<void> | undefined
  private timer: ReturnType<typeof setInterval> | undefined
  /** Set while forgotten memory is withdrawn; queued documents wait for it, so none applies a mark it removes. */
  private withdrawing = false
  private draining = false
  private closed = false

  /** Opaque read of {@link closed}: control flow cannot narrow it across awaits. */
  private isClosed(): boolean {
    return this.closed
  }

  /** Return a cached prepared statement for `sql`, preparing it once per mirror. */
  private stmt(sql: string): Database.Statement {
    let statement = this.statements.get(sql)
    if (statement === undefined) {
      statement = this.db.prepare(sql)
      this.statements.set(sql, statement)
    }
    return statement
  }

  /**
   * @param owner - the account.
   * @param dbFile - the account's MemOS database.
   * @param sync - the account sync service.
   * @param model - the embedding model this device runs.
   * @param tuning - drain interval and batch.
   * @param warn - receives failures to publish or apply.
   * @param applied - told the table after another device's rows of it were applied here.
   */
  constructor(
    private readonly owner: string,
    dbFile: string,
    private readonly sync: Sync,
    private readonly model: string,
    private readonly tuning: MemorySyncTuning,
    private readonly warn: (message: string) => void,
    private readonly applied: (table: string) => void = () => {},
  ) {
    this.db = new Database(dbFile, { fileMustExist: true })
    this.db.pragma('busy_timeout = 5000')
    // Rows arrive shard by shard, so a child may land before its parent; MemOS's own connection keeps the
    // cascades when it deletes a parent.
    this.db.pragma('foreign_keys = OFF')
    for (const table of Object.keys(TABLES)) {
      const columns = (this.db.prepare(`SELECT name FROM pragma_table_info('${table}')`).all() as Array<{ name: string }>).map(row => row.name)
      if (columns.length > 0) this.columns.set(table, columns)
    }
    for (const name of allShards()) this.names.set(this.sync.documentId(owner, name), name)
  }

  /**
   * Install the triggers, record existing rows once, queue the shard documents this device holds whose state changed
   * since this mirror last applied them, and start draining. Applying and publishing run in the background, one
   * bounded step at a time.
   * @param republish - record every existing row again, because the account's documents started over.
   */
  start(republish = false): void {
    this.installTriggers()
    if (republish) this.db.prepare("DELETE FROM sync_state WHERE key = 'seeded' OR key LIKE 'applied:%' OR key LIKE 'known:%'").run()
    const seeded = this.db.prepare("SELECT value FROM sync_state WHERE key = 'seeded'").get() as { value: string } | undefined
    if (seeded === undefined) {
      this.db.transaction(() => {
        // The most recently written rows publish first.
        for (const [table, spec] of this.tables()) {
          this.db.prepare(`INSERT INTO sync_changes (tbl, pk, op) SELECT ?, json_array(${spec.key.join(', ')}), 'upsert' FROM ${table} ORDER BY rowid DESC`).run(table)
        }
        this.db.prepare("INSERT INTO sync_state (key, value) VALUES ('seeded', '1')").run()
      })()
    }
    const resume = (): void => {
      if (this.isClosed()) return
      this.withdrawing = false
      this.queueStored()
      this.applyLater()
      this.timer = setInterval(() => { void this.drain() }, this.tuning.drainMs)
      void this.drain()
    }
    const withdrawal = this.withdrawForgotten()
    if (withdrawal === undefined) {
      resume()
      return
    }
    this.withdrawing = true
    // Neither applying nor publishing starts before the withdrawal: applying would delete the rows it restores, and
    // a publication would skip them while their forget marks stand.
    withdrawal.then(resume, (error: unknown) => {
      this.warn(`memory sync: withdrawing forgotten memory failed; this account's memory sync waits for a restart: ${String(error)}`)
    })
  }

  /**
   * Withdraw the forget marks of the rows {@link MemorySyncTuning.withdrawForgotten} names that this device has not
   * handled yet, and record those rows for publication.
   * @returns the withdrawal, or undefined when no session is due.
   */
  private withdrawForgotten(): Promise<void> | undefined {
    const handled = this.db.prepare('SELECT 1 FROM sync_state WHERE key = ?')
    const due = this.tuning.withdrawForgotten.filter(sid => handled.get(`withdrawn:${sid}`) === undefined)
    if (due.length === 0) return undefined
    const byShard = new Map<string, Array<{ tbl: string; pk: string }>>()
    for (const sid of due) {
      for (const [table, sql] of Object.entries(SESSION_ROWS)) {
        if (!this.columns.has(table)) continue
        for (const { pk } of this.db.prepare(sql).all({ sid }) as Array<{ pk: string }>) {
          const shard = shardOf(table, String((JSON.parse(pk) as unknown[])[0]))
          let bucket = byShard.get(shard)
          if (bucket === undefined) {
            bucket = []
            byShard.set(shard, bucket)
          }
          bucket.push({ tbl: table, pk })
        }
      }
    }
    return (async () => {
      for (const [shard, rows] of byShard) {
        const handle = await this.sync.openDocument(this.owner, shard)
        try {
          const forgotten = handle.doc.getMap<boolean>('forgotten')
          handle.doc.transact(() => { for (const { pk } of rows) forgotten.delete(pk) })
        } finally {
          handle.close()
        }
      }
      if (this.isClosed()) return
      const rows = [...byShard.values()].flat()
      this.db.transaction(() => {
        const record = this.db.prepare("INSERT INTO sync_changes (tbl, pk, op) VALUES (?, ?, 'upsert')")
        for (const { tbl, pk } of rows) record.run(tbl, pk)
        const mark = this.db.prepare("INSERT INTO sync_state (key, value) VALUES (?, '1') ON CONFLICT (key) DO NOTHING")
        for (const sid of due) mark.run(`withdrawn:${sid}`)
      })()
      this.warn(`memory sync: withdrew the forget marks of ${String(rows.length)} rows of ${String(due.length)} sessions`)
    })()
  }

  /** Queue the shard documents this device holds whose state changed since this mirror last applied them. */
  private queueStored(): void {
    const applied = new Map((this.db.prepare("SELECT key, value FROM sync_state WHERE key LIKE 'applied:%'").all() as Array<{ key: string; value: string }>)
      .map(row => [row.key.slice('applied:'.length), row.value]))
    for (const [id, version] of this.sync.storedDocuments(this.owner)) {
      const name = this.names.get(id)
      if (name !== undefined && applied.get(id) !== this.appliedStamp(name, version)) this.documentChanged(id)
    }
  }

  /**
   * What applying a shard document depended on: its version, this device's embedding model, which decides whether
   * received vectors are kept, and the local table's columns, which decide which received fields land. A start
   * applies the document again when any of them differs from the stamp recorded when it was last applied.
   * @param name - the shard document's logical name.
   * @param version - the document's version, as the sync service reports it.
   * @returns the stamp.
   */
  private appliedStamp(name: string, version: string): string {
    const [, table = ''] = name.split('/')
    return JSON.stringify([version, this.model, this.columns.get(table) ?? []])
  }

  private *tables(): Generator<[string, TableSpec]> {
    for (const [table, spec] of Object.entries(TABLES)) if (this.columns.has(table)) yield [table, spec]
  }

  private installTriggers(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS sync_changes (seq INTEGER PRIMARY KEY AUTOINCREMENT, tbl TEXT NOT NULL, pk TEXT NOT NULL, op TEXT NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS sync_applying (marker INTEGER) STRICT;
      CREATE TABLE IF NOT EXISTS sync_state (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
      CREATE INDEX IF NOT EXISTS sync_changes_row ON sync_changes (tbl, pk);
      DELETE FROM sync_applying;
    `)
    for (const [table, spec] of this.tables()) {
      const key = (row: 'NEW' | 'OLD'): string => `json_array(${spec.key.map(column => `${row}.${column}`).join(', ')})`
      const guard = 'WHEN NOT EXISTS (SELECT 1 FROM sync_applying)'
      this.db.exec(`
        CREATE TRIGGER IF NOT EXISTS sync_${table}_ai AFTER INSERT ON ${table} ${guard}
          BEGIN INSERT INTO sync_changes (tbl, pk, op) VALUES ('${table}', ${key('NEW')}, 'upsert'); END;
        CREATE TRIGGER IF NOT EXISTS sync_${table}_au AFTER UPDATE ON ${table} ${guard}
          BEGIN INSERT INTO sync_changes (tbl, pk, op) VALUES ('${table}', ${key('NEW')}, 'upsert'); END;
        CREATE TRIGGER IF NOT EXISTS sync_${table}_ad AFTER DELETE ON ${table} ${guard}
          BEGIN INSERT INTO sync_changes (tbl, pk, op) VALUES ('${table}', ${key('OLD')}, 'delete'); END;
      `)
    }
  }

  private readRow(table: string, keyValues: readonly unknown[]): Record<string, unknown> | undefined {
    const spec = specOf(table)
    const where = spec.key.map(column => `${column} = ?`).join(' AND ')
    return this.stmt(`SELECT * FROM ${table} WHERE ${where}`).get(...keyValues) as Record<string, unknown> | undefined
  }

  /**
   * Publish one batch of recorded changes in recording order, one shard document at a time; a backlog takes one
   * batch per drain interval.
   * @returns when this drain pass ends.
   */
  async drain(): Promise<void> {
    if (this.draining || this.isClosed()) return
    // Recorded changes wait while earlier ones are still on their way to the relay.
    if (this.sync.status(this.owner).pending > this.tuning.outboxLimit) return
    this.draining = true
    try {
      const changes = this.stmt('SELECT seq, tbl, pk, op FROM sync_changes ORDER BY seq LIMIT ?').all(this.tuning.drainBatch) as Change[]
      if (changes.length === 0) return
      const byShard = new Map<string, Change[]>()
      for (const change of changes) {
        if (!this.columns.has(change.tbl)) continue
        const keyValues = JSON.parse(change.pk) as unknown[]
        const shard = shardOf(change.tbl, String(keyValues[0]))
        let bucket = byShard.get(shard)
        if (bucket === undefined) {
          bucket = []
          byShard.set(shard, bucket)
        }
        bucket.push(change)
      }
      for (const [shard, shardChanges] of byShard) await this.publish(shard, shardChanges)
      if (this.isClosed()) return
      this.stmt('DELETE FROM sync_changes WHERE seq <= ?').run(changes.at(-1)?.seq ?? 0)
    } catch (error) {
      this.warn(`memory sync: publishing changes failed: ${String(error)}`)
    } finally {
      this.draining = false
    }
  }

  private async publish(shard: string, changes: readonly Change[]): Promise<void> {
    const handle = await this.sync.openDocument(this.owner, shard)
    try {
      const rows = handle.doc.getMap<SyncedRow>('rows')
      const forgotten = handle.doc.getMap<boolean>('forgotten')
      handle.doc.transact(() => {
        for (const change of changes) {
          const row = change.op === 'upsert' ? this.readRow(change.tbl, JSON.parse(change.pk) as unknown[]) : undefined
          if (row === undefined) {
            rows.delete(change.pk)
            forgotten.set(change.pk, true)
            continue
          }
          if (forgotten.get(change.pk) === true) continue
          const encoded = encode(row, this.model)
          if (JSON.stringify(rows.get(change.pk)) !== JSON.stringify(encoded)) rows.set(change.pk, encoded)
        }
      })
      // This device's own writes only: another device's may have arrived and not be applied here yet.
      const id = this.sync.documentId(this.owner, shard)
      const written = getState(handle.doc.store, handle.doc.clientID)
      if (written > 0) this.know(id, { ...this.known(id), [String(handle.doc.clientID)]: written })
    } finally {
      handle.close()
    }
  }

  /** The writes of a document whose rows this device applied or published itself. */
  private known(id: string): KnownWrites {
    const stored = this.stmt('SELECT value FROM sync_state WHERE key = ?').get(`known:${id}`) as { value: string } | undefined
    return stored === undefined ? {} : JSON.parse(stored.value) as KnownWrites
  }

  private know(id: string, writes: KnownWrites): void {
    this.stmt('INSERT INTO sync_state (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value')
      .run(`known:${id}`, JSON.stringify(writes))
  }

  /**
   * Queue another device's change to one document; queued documents apply one at a time with a pause between them.
   * @param id - the document's opaque id.
   */
  documentChanged(id: string): void {
    const name = this.names.get(id)
    if (name === undefined || this.isClosed()) return
    this.queued.add(name)
    this.applyLater()
  }

  /** Apply the queued documents in the background, unless a withdrawal of forgotten memory still runs. */
  private applyLater(): void {
    if (this.withdrawing || this.queued.size === 0) return
    this.applying ??= this.applyQueued().finally(() => { this.applying = undefined })
  }

  private async applyQueued(): Promise<void> {
    for (let name = this.next(); name !== undefined && !this.isClosed(); name = this.next()) {
      await new Promise((resolve) => { setTimeout(resolve, this.tuning.applyPauseMs) })
      await this.materialize(name)
    }
  }

  private next(): string | undefined {
    const [name] = this.queued
    if (name !== undefined) this.queued.delete(name)
    return name
  }

  private async materialize(name: string): Promise<void> {
    const [, table = ''] = name.split('/')
    const columns = this.columns.get(table)
    if (columns === undefined) return
    let handle: SyncDocument
    if (this.isClosed()) return
    // Read before opening: a change stored after this read gives the document another version, so the next start
    // applies it again instead of taking it as applied.
    const id = this.sync.documentId(this.owner, name)
    const version = this.sync.documentVersion(this.owner, id)
    try {
      handle = await this.sync.openDocument(this.owner, name)
    } catch (error) {
      this.warn(`memory sync: opening ${name} failed: ${String(error)}`)
      return
    }
    try {
      const rows = handle.doc.getMap<SyncedRow>('rows')
      const forgotten = handle.doc.getMap<boolean>('forgotten')
      if (this.isClosed()) return
      if (rows.size > 0 || forgotten.size > 0) {
        this.apply(table, columns, rows, forgotten, this.known(id))
        this.know(id, writesOf(handle.doc))
        this.applied(table)
      }
      if (version !== undefined) {
        this.stmt('INSERT INTO sync_state (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value')
          .run(`applied:${id}`, this.appliedStamp(name, version))
      }
    } catch (error) {
      this.warn(`memory sync: applying ${name} failed: ${String(error)}`)
    } finally {
      handle.close()
    }
  }

  /**
   * Whether a change of a row recorded here and not published yet keeps the row from the document's entry. A deletion
   * always does, since it wins everywhere once published. An edit does unless another device wrote the entry since this
   * device last applied the document, which makes the two edits concurrent.
   */
  private waits(table: string, rows: YMap<SyncedRow>, key: string, known: KnownWrites): boolean {
    const { deleted } = this.stmt("SELECT MAX(op = 'delete') AS deleted FROM sync_changes WHERE tbl = ? AND pk = ?")
      .get(table, key) as { deleted: number | null }
    return deleted === 1 || (deleted === 0 && !writtenSince(rows, key, known))
  }

  private apply(
    table: string, columns: readonly string[], rows: YMap<SyncedRow>, forgotten: YMap<boolean>, known: KnownWrites,
  ): void {
    const spec = specOf(table)
    const where = spec.key.map(column => `${column} = ?`).join(' AND ')
    const deleteRow = this.stmt(`DELETE FROM ${table} WHERE ${where}`)
    this.db.transaction(() => {
      this.stmt('INSERT INTO sync_applying (marker) VALUES (1)').run()
      for (const key of forgotten.keys()) {
        deleteRow.run(...JSON.parse(key) as unknown[])
      }
      for (const [key, row] of rows) {
        if (forgotten.get(key) === true) continue
        const keepLocalVectors = row.$model !== this.model
        const present = columns.filter(column => column in row && !(keepLocalVectors && spec.vectors.includes(column)))
        const local = this.readRow(table, JSON.parse(key) as unknown[])
        if (local !== undefined && present.every(column => sameColumnValue(local[column], row[column]))) continue
        if (this.waits(table, rows, key, known)) continue
        if (this.yieldsToRival(table, spec, key, row)) continue
        const updates = present.filter(column => !spec.key.includes(column)).map(column => `${column} = excluded.${column}`)
        this.stmt(
          `INSERT INTO ${table} (${present.join(', ')}) VALUES (${present.map(() => '?').join(', ')})
           ON CONFLICT (${spec.key.join(', ')}) DO ${updates.length === 0 ? 'NOTHING' : `UPDATE SET ${updates.join(', ')}`}`,
        ).run(...present.map(column => decode(row[column])))
      }
      this.stmt('DELETE FROM sync_applying').run()
    })()
  }

  /**
   * Resolve a collision on the table's unique index: when a local row with another key holds the same unique
   * values, the row whose encoded key sorts first stays. A losing local row is deleted under the applying
   * marker, so the deletion is not published; other devices drop it by the same rule.
   *
   * @returns `true` when the incoming row loses and must not be written.
   */
  private yieldsToRival(table: string, spec: TableSpec, key: string, row: SyncedRow): boolean {
    if (spec.unique === undefined || !spec.unique.every(column => column in row)) return false
    const keyValues = JSON.parse(key) as unknown[]
    const rival = this.stmt(
      `SELECT ${spec.key.join(', ')} FROM ${table} WHERE ${spec.unique.map(column => `${column} = ?`).join(' AND ')}
       AND NOT (${spec.key.map(column => `${column} = ?`).join(' AND ')})`,
    ).get(...spec.unique.map(column => decode(row[column])), ...keyValues) as Record<string, unknown> | undefined
    if (rival === undefined) return false
    const rivalValues = spec.key.map(column => rival[column])
    if (JSON.stringify(rivalValues) < key) return true
    this.stmt(`DELETE FROM ${table} WHERE ${spec.key.map(column => `${column} = ?`).join(' AND ')}`).run(...rivalValues)
    return false
  }

  /** Stop draining and applying, then close the connection. */
  async dispose(): Promise<void> {
    this.closed = true
    if (this.timer !== undefined) clearInterval(this.timer)
    this.queued.clear()
    await this.applying
    this.statements.clear()
    this.db.close()
  }
}
