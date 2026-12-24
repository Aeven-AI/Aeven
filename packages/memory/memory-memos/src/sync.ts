/**
 * Keeps an account's MemOS memory the same on every device of the account through synced documents.
 *
 * SQLite triggers on each replicated table record every write into `sync_changes`, whichever MemOS code path
 * made it; a periodic drain publishes the changed rows into shard documents (`memory/<table>/<id prefix>`),
 * one Yjs map entry per row. Rows another device wrote are upserted, never replaced, so a parent row's
 * `ON DELETE CASCADE` cannot remove its children; writes made while applying them set a marker row the
 * triggers skip. A deleted row becomes a tombstone that wins over any concurrent edit.
 *
 * The triggers record which columns an update changed and when, and an entry carries those times as `$at`. Devices that
 * edited one row while apart keep the later edit of each column, whichever of their entries the document kept: a device
 * whose own edit is later than the entry's keeps it and publishes the row again. A correction a person makes on one
 * device therefore survives a score MemOS writes for the same row on another.
 *
 * An entry without `$at` comes from a build that records no times. Against one, a change recorded here and not
 * published yet keeps its row when this device already had the entry, and yields to one another device wrote since.
 *
 * Rows carry their vectors with the embedding model that produced them; a device on another model keeps its
 * own vectors and leaves the received ones out.
 */
import Database from 'better-sqlite3'
import { getState, type Doc, type Map as YMap } from 'yjs'
import { Slices } from '@aeven/concurrency'
import { accountNow, laterThan, type Sync, type SyncDocument } from '@aeven/sync'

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
  /**
   * Column holding the time a row stops counting, in milliseconds. Every device drops such rows by itself, from its
   * table and from the documents, and marks none forgotten: a row written again under the same key travels again.
   */
  readonly expires?: string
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
  l2_candidate_pool: { key: ['id'], prefix: 1, vectors: [], expires: 'expires_at' },
}

/** Characters a shard prefix can take: MemOS ids are lowercase Crockford base-32 and Aeven ids are hex. */
const PREFIX_ALPHABET: readonly string[] = '0123456789abcdefghijklmnopqrstuvwxyz'.split('')

function specOf(table: string): TableSpec {
  const spec = TABLES[table]
  if (spec === undefined) throw new Error(`memory sync does not replicate ${table}`)
  return spec
}

/**
 * A row as it travels: column values, BLOBs as `{ $b: base64 }`, `$model` beside any vector, and `$at`, the times of
 * its columns' last edits.
 */
type SyncedRow = Record<string, unknown>

/** When each column of a row was last edited, in account time; a column never edited since its row was written has none. */
type EditTimes = Readonly<Record<string, number>>

/** The edit times of an entry, or undefined for one written by a build that records none. */
function editTimesOf(row: SyncedRow): EditTimes | undefined {
  return row.$at as EditTimes | undefined
}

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

/**
 * Encode a row for a document. Every BLOB the replicated tables hold is a vector, so a BLOB marks the model.
 * @param row - the local row.
 * @param times - when its columns were edited.
 * @param model - the embedding model this device runs.
 * @returns the entry, with its edit times in column order, so one state of a row always encodes alike.
 */
function encode(row: Record<string, unknown>, times: EditTimes, model: string): SyncedRow {
  const out: SyncedRow = {}
  const at: Record<string, number> = {}
  for (const [column, value] of Object.entries(row)) {
    if (Buffer.isBuffer(value)) {
      out[column] = { $b: value.toString('base64') }
      out.$model = model
    } else {
      out[column] = value
    }
    const time = times[column]
    if (time !== undefined) at[column] = time
  }
  out.$at = at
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

/** Whether a row of a table whose rows expire no longer counts. */
function hasExpired(spec: TableSpec, row: SyncedRow): boolean {
  const until = spec.expires === undefined ? undefined : row[spec.expires]
  return typeof until === 'number' && until < accountNow()
}

/** The later of two states of a document, writer by writer. */
function laterWrites(a: KnownWrites, b: KnownWrites): KnownWrites {
  const merged: Record<string, number> = { ...a }
  for (const [writer, clock] of Object.entries(b)) merged[writer] = Math.max(merged[writer] ?? 0, clock)
  return merged
}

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
      this.queueExpired()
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

  /** Queue the shard documents of the rows here that expired, so applying them drops those rows. */
  private queueExpired(): void {
    for (const [table, spec] of this.tables()) {
      if (spec.expires === undefined) continue
      const expired = this.db.prepare(`SELECT ${spec.key[0] as string} AS key FROM ${table} WHERE ${spec.expires} < ?`)
        .all(accountNow()) as Array<{ key: string }>
      for (const { key } of expired) this.queued.add(shardOf(table, key))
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
      CREATE TABLE IF NOT EXISTS sync_edits (tbl TEXT NOT NULL, pk TEXT NOT NULL, times TEXT NOT NULL, PRIMARY KEY (tbl, pk)) STRICT, WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS sync_changes_row ON sync_changes (tbl, pk);
      DELETE FROM sync_applying;
    `)
    const recorded = new Set((this.db.prepare("SELECT name FROM pragma_table_info('sync_changes')").all() as Array<{ name: string }>).map(row => row.name))
    // The columns an update changed, and this computer's clock then; both null once counted in `sync_edits`.
    if (!recorded.has('cols')) this.db.exec('ALTER TABLE sync_changes ADD COLUMN cols TEXT')
    if (!recorded.has('made')) this.db.exec('ALTER TABLE sync_changes ADD COLUMN made INTEGER')
    for (const [table, spec] of this.tables()) {
      const key = (row: 'NEW' | 'OLD'): string => `json_array(${spec.key.map(column => `${row}.${column}`).join(', ')})`
      const guard = 'WHEN NOT EXISTS (SELECT 1 FROM sync_applying)'
      this.db.exec(`
        CREATE TRIGGER IF NOT EXISTS sync_${table}_ai AFTER INSERT ON ${table} ${guard}
          BEGIN INSERT INTO sync_changes (tbl, pk, op) VALUES ('${table}', ${key('NEW')}, 'upsert'); END;
        CREATE TRIGGER IF NOT EXISTS sync_${table}_ad AFTER DELETE ON ${table} ${guard}
          BEGIN INSERT INTO sync_changes (tbl, pk, op) VALUES ('${table}', ${key('OLD')}, 'delete'); END;
      `)
      const changed = (this.columns.get(table) ?? []).filter(column => !spec.key.includes(column))
        .map(column => `CASE WHEN NEW."${column}" IS NOT OLD."${column}" THEN '${column},' ELSE '' END`)
      const name = `sync_${table}_au`
      const update = `CREATE TRIGGER ${name} AFTER UPDATE ON ${table} ${guard}
          BEGIN INSERT INTO sync_changes (tbl, pk, op, cols, made)
            VALUES ('${table}', ${key('NEW')}, 'upsert', ${changed.join(' || ')}, CAST(unixepoch('subsec') * 1000 AS INTEGER)); END`
      // It names every column, so one made for other columns is replaced; in one transaction, so no write goes unrecorded.
      const installed = this.db.prepare("SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = ?").get(name) as { sql: string } | undefined
      if (installed?.sql !== update) {
        this.db.transaction(() => { this.db.exec(`DROP TRIGGER IF EXISTS ${name}; ${update};`) }).immediate()
      }
    }
  }

  /**
   * When a row's columns were edited, counting the edits recorded since the last call. An edit of a value whose time is
   * known counts as later than it, even when this computer's clock says otherwise.
   * @param table - the row's table.
   * @param key - the row's encoded key.
   */
  private editTimes(table: string, key: string): EditTimes {
    const stored = this.stmt('SELECT times FROM sync_edits WHERE tbl = ? AND pk = ?').get(table, key) as { times: string } | undefined
    const times: Record<string, number> = stored === undefined ? {} : JSON.parse(stored.times) as Record<string, number>
    const edits = this.stmt('SELECT seq, cols, made FROM sync_changes WHERE tbl = ? AND pk = ? AND cols IS NOT NULL ORDER BY seq')
      .all(table, key) as Array<{ seq: number; cols: string; made: number }>
    const last = edits.at(-1)
    if (last === undefined) return times
    const ahead = Date.now() - accountNow()
    for (const { cols, made } of edits) {
      for (const column of cols.split(',')) if (column !== '') times[column] = laterThan(times[column], made - ahead)
    }
    this.db.transaction(() => {
      this.keepEditTimes(table, key, times)
      this.stmt('UPDATE sync_changes SET cols = NULL, made = NULL WHERE tbl = ? AND pk = ? AND seq <= ?').run(table, key, last.seq)
    })()
    return times
  }

  private keepEditTimes(table: string, key: string, times: EditTimes): void {
    this.stmt('INSERT INTO sync_edits (tbl, pk, times) VALUES (?, ?, ?) ON CONFLICT (tbl, pk) DO UPDATE SET times = excluded.times')
      .run(table, key, JSON.stringify(times))
  }

  private forgetEditTimes(table: string, key: string): void {
    this.stmt('DELETE FROM sync_edits WHERE tbl = ? AND pk = ?').run(table, key)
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
          // Times before values: an edit made between the two reads is recorded after this batch and publishes again.
          const times = this.editTimes(change.tbl, change.pk)
          const row = change.op === 'upsert' ? this.readRow(change.tbl, JSON.parse(change.pk) as unknown[]) : undefined
          const spec = specOf(change.tbl)
          // A recorded edit of a row that expired since says nothing about a deletion; a deletion is recorded as one.
          if (row === undefined ? change.op === 'upsert' && spec.expires !== undefined : hasExpired(spec, row)) {
            rows.delete(change.pk)
            continue
          }
          if (row === undefined) {
            this.forgetEditTimes(change.tbl, change.pk)
            rows.delete(change.pk)
            forgotten.set(change.pk, true)
            continue
          }
          if (forgotten.get(change.pk) === true) continue
          const encoded = this.withLaterEdits(change.tbl, encode(row, times, this.model), rows.get(change.pk))
          if (JSON.stringify(rows.get(change.pk)) !== JSON.stringify(encoded)) rows.set(change.pk, encoded)
        }
      })
      // This device's own writes only: another device's may have arrived and not be applied here yet.
      const id = this.sync.documentId(this.owner, shard)
      const written = getState(handle.doc.store, handle.doc.clientID)
      if (written > 0) this.know(id, { ...this.known(id), [String(handle.doc.clientID)]: written })
      const [, table = ''] = shard.split('/')
      await this.dropExpired(table, handle.doc)
    } finally {
      handle.close()
    }
  }

  /**
   * A row about to be published, with the columns the document's entry holds a later edit of: another device's entry can
   * have arrived and not be applied here yet, and publishing over it would drop its edits everywhere.
   */
  private withLaterEdits(table: string, encoded: SyncedRow, entry: SyncedRow | undefined): SyncedRow {
    const theirs = entry === undefined ? undefined : editTimesOf(entry)
    if (entry === undefined || theirs === undefined) return encoded
    const ours = editTimesOf(encoded) ?? {}
    const { vectors } = specOf(table)
    const later = Object.keys(encoded).filter(column => column in entry && (theirs[column] ?? 0) > (ours[column] ?? 0)
      && !(vectors.includes(column) && entry.$model !== this.model))
    if (later.length === 0) return encoded
    const merged: SyncedRow = { ...encoded }
    const times: Record<string, number> = {}
    for (const column of later) merged[column] = entry[column]
    for (const column of Object.keys(encoded)) {
      const time = later.includes(column) ? theirs[column] : ours[column]
      if (time !== undefined) times[column] = time
    }
    if (vectors.some(column => later.includes(column))) merged.$model = this.model
    merged.$at = times
    return merged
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
        // Writes that arrive while this applies are not counted as known: their rows may have been read before them.
        const held = writesOf(handle.doc)
        if (!await this.apply(table, columns, rows, forgotten, this.known(id))) return
        this.know(id, laterWrites(this.known(id), held))
        this.applied(table)
      }
      await this.dropExpired(table, handle.doc)
      if (this.isClosed()) return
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

  /** What is recorded here for a row and not published yet; a deletion counts before an edit. */
  private unpublished(table: string, key: string): Change['op'] | undefined {
    const { deleted } = this.stmt("SELECT MAX(op = 'delete') AS deleted FROM sync_changes WHERE tbl = ? AND pk = ?")
      .get(table, key) as { deleted: number | null }
    if (deleted === null) return undefined
    return deleted === 1 ? 'delete' : 'upsert'
  }

  /**
   * Run writes that are not changes to publish, in transactions of a few milliseconds with other work of the process in
   * between. A step that fails undoes its own transaction only.
   * @param steps - yields after each row.
   * @returns false when the mirror closed before the last row.
   */
  private async applyInSlices(steps: Generator<undefined, void, undefined>): Promise<boolean> {
    const slices = new Slices()
    const slice = this.db.transaction((): boolean => {
      this.stmt('INSERT INTO sync_applying (marker) VALUES (1)').run()
      let step = steps.next()
      while (step.done !== true && !slices.due) step = steps.next()
      this.stmt('DELETE FROM sync_applying').run()
      return step.done === true
    })
    while (!this.isClosed()) {
      if (slice()) return true
      await slices.pause()
    }
    return false
  }

  /**
   * Drop the expired rows of a table from one of its documents and from the local table. A row another device writes
   * again meanwhile stays: its new entry is not the one removed here.
   */
  private async dropExpired(table: string, doc: Doc): Promise<void> {
    const spec = specOf(table)
    if (spec.expires === undefined || this.isClosed()) return
    const rows = doc.getMap<SyncedRow>('rows')
    const entries = [...rows].filter(([, row]) => hasExpired(spec, row)).map(([key]) => key)
    const slices = new Slices()
    while (entries.length > 0) {
      if (this.isClosed()) return
      doc.transact(() => {
        do {
          const key = entries.pop() as string
          const row = rows.get(key)
          if (row !== undefined && hasExpired(spec, row)) rows.delete(key)
        } while (entries.length > 0 && !slices.due)
      })
      await slices.pause()
    }
    const local = this.stmt(`SELECT json_array(${spec.key.join(', ')}) AS pk FROM ${table} WHERE ${spec.expires} < ?`)
      .all(accountNow()) as Array<{ pk: string }>
    if (local.length > 0) await this.applyInSlices(this.expiredSteps(table, spec, local.map(({ pk }) => pk)))
  }

  private* expiredSteps(table: string, spec: TableSpec, keys: readonly string[]): Generator<undefined, void, undefined> {
    const where = spec.key.map(column => `${column} = ?`).join(' AND ')
    const deleteRow = this.stmt(`DELETE FROM ${table} WHERE ${where} AND ${spec.expires as string} < ?`)
    for (const key of keys) {
      if (deleteRow.run(...JSON.parse(key) as unknown[], accountNow()).changes > 0) this.forgetEditTimes(table, key)
      yield
    }
  }

  /**
   * Apply a document's rows and forget marks to the local table.
   * @returns false when the mirror closed before the last row.
   */
  private async apply(
    table: string, columns: readonly string[], rows: YMap<SyncedRow>, forgotten: YMap<boolean>, known: KnownWrites,
  ): Promise<boolean> {
    return this.applyInSlices(this.applySteps(table, columns, rows, forgotten, known))
  }

  private* applySteps(
    table: string, columns: readonly string[], rows: YMap<SyncedRow>, forgotten: YMap<boolean>, known: KnownWrites,
  ): Generator<undefined, void, undefined> {
    const spec = specOf(table)
    const where = spec.key.map(column => `${column} = ?`).join(' AND ')
    const deleteRow = this.stmt(`DELETE FROM ${table} WHERE ${where}`)
    for (const key of [...forgotten.keys()]) {
      deleteRow.run(...JSON.parse(key) as unknown[])
      this.forgetEditTimes(table, key)
      yield
    }
    // The entry is read when its turn comes: the document can change between two slices.
    for (const key of [...rows.keys()]) {
      this.applyRow(table, spec, columns, rows, forgotten, known, key)
      yield
    }
  }

  /** Apply one entry of a document to the local table. */
  private applyRow(
    table: string, spec: TableSpec, columns: readonly string[], rows: YMap<SyncedRow>, forgotten: YMap<boolean>, known: KnownWrites,
    key: string,
  ): void {
    const row = rows.get(key)
    if (row === undefined || forgotten.get(key) === true || hasExpired(spec, row)) return
    const keepLocalVectors = row.$model !== this.model
    const present = columns.filter(column => column in row && !(keepLocalVectors && spec.vectors.includes(column)))
    const local = this.readRow(table, JSON.parse(key) as unknown[])
    const theirs = editTimesOf(row)
    const differing = local === undefined ? present : present.filter(column => !sameColumnValue(local[column], row[column]))
    if (differing.length === 0) {
      this.learnEditTimes(table, key, theirs, present)
      return
    }
    const pending = this.unpublished(table, key)
    // A deletion wins everywhere once published.
    if (pending === 'delete') return
    // Without times to compare, an edit recorded here stands unless another device wrote the entry since this
    // device last applied the document, which makes the two edits concurrent.
    const stands = pending === 'upsert' && !writtenSince(rows, key, known)
    if (theirs === undefined && stands) return
    const ours = local === undefined ? {} : this.editTimes(table, key)
    const kept = theirs === undefined || local === undefined ? [] : differing.filter((column) => {
      const mine = ours[column] ?? 0
      const other = theirs[column] ?? 0
      return mine > other || (mine === other && stands)
    })
    const taken = differing.filter(column => !kept.includes(column))
    // The document lost a later edit made here to a concurrent entry: the row publishes again with both.
    if (kept.length > 0 && pending === undefined) {
      this.stmt("INSERT INTO sync_changes (tbl, pk, op) VALUES (?, ?, 'upsert')").run(table, key)
    }
    if (taken.length === 0) return
    if (this.yieldsToRival(table, spec, key, { ...row, ...Object.fromEntries(kept.map(column => [column, local?.[column]])) })) return
    const updates = taken.filter(column => !spec.key.includes(column)).map(column => `${column} = excluded.${column}`)
    this.stmt(
      `INSERT INTO ${table} (${present.join(', ')}) VALUES (${present.map(() => '?').join(', ')})
       ON CONFLICT (${spec.key.join(', ')}) DO ${updates.length === 0 ? 'NOTHING' : `UPDATE SET ${updates.join(', ')}`}`,
    ).run(...present.map(column => decode(row[column])))
    this.learnEditTimes(table, key, theirs, present.filter(column => !kept.includes(column)), taken)
  }

  /**
   * Keep the edit times of values this device now shares with an entry.
   * @param table - the row's table.
   * @param key - the row's encoded key.
   * @param theirs - the entry's edit times; an entry without any says nothing about the values taken from it.
   * @param shared - columns whose local value is the entry's.
   * @param taken - those of them whose local value the entry replaced just now.
   */
  private learnEditTimes(
    table: string, key: string, theirs: EditTimes | undefined, shared: readonly string[], taken: readonly string[] = [],
  ): void {
    const ours = this.editTimes(table, key)
    const times = new Map(Object.entries(ours))
    for (const column of shared) {
      const other = theirs?.[column]
      if (other !== undefined && (other > (ours[column] ?? 0) || taken.includes(column))) times.set(column, other)
      else if (other === undefined && taken.includes(column)) times.delete(column)
    }
    if (times.size === 0) {
      if (Object.keys(ours).length > 0) this.forgetEditTimes(table, key)
      return
    }
    const learned = Object.fromEntries(times)
    if (JSON.stringify(learned) !== JSON.stringify(ours)) this.keepEditTimes(table, key, learned)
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
