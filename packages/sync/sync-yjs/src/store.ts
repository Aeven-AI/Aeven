/**
 * One account's local sync state in `accounts/<hash>/sync/sync.db`: this device's id, the account key and who
 * holds it, whether this device syncs, document updates keyed by opaque id, the outbox of sealed frames, and replay counters. Every
 * write that must survive a crash together runs in one transaction.
 */
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, renameSync } from 'node:fs'
import { dirname } from 'node:path'
import Database from 'better-sqlite3'
import type { SyncKeyMode } from '@aeven/sync'
import { fromBase64Url, generateDeviceId, toBase64Url, type DeviceId, type EnvelopeHeader, type OpaqueId } from '@aeven/sync-vault'
import { counterFloor, freePagesExceed, NEXT_COUNTER_SQL } from './frames.ts'

const SCHEMA_VERSION = 3

/** Longest a write waits for another connection's, in milliseconds. */
const BUSY_MS = 5_000

/**
 * The statements that bring a store from the version they are listed under to the next one in place, keeping
 * everything it holds. A store whose versions up to the current one are not all listed is upgraded as
 * `SyncStore.upgrade` describes. A format change adds its step here and keeps the columns of {@link KEPT_TABLES}.
 */
const MIGRATIONS: ReadonlyMap<number, string> = new Map([
  // Version 3 stores each update's size beside it, so measuring a document's backlog reads no update bodies.
  [2, `ALTER TABLE doc_updates ADD COLUMN size INTEGER NOT NULL DEFAULT 0;
    UPDATE doc_updates SET size = length(data);
    DROP INDEX IF EXISTS doc_updates_id;`],
])

/**
 * Tables whose rows outlive a store format this build cannot migrate: `meta` holds this device's id, the account key,
 * who holds it, the sync grant and preference, and `counters` keeps sender counters from repeating. Both kept their
 * columns in every format.
 */
const KEPT_TABLES = new Set(['meta', 'counters'])

/** The `meta` rows that describe synced data rather than this device and the account key: dropped with that data. */
const WIPED_META = "key = 'cursor' OR key LIKE 'fragment:%' OR key LIKE 'stream-complete:%' OR key LIKE 'local:%'"

/** The tables of the current format; each statement leaves an existing table as it is. */
const TABLES = `
  CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
  CREATE TABLE IF NOT EXISTS doc_updates (id TEXT NOT NULL, seq INTEGER PRIMARY KEY AUTOINCREMENT, data BLOB NOT NULL, size INTEGER NOT NULL) STRICT;
  CREATE INDEX IF NOT EXISTS doc_updates_id ON doc_updates (id, seq, size);
  CREATE TABLE IF NOT EXISTS outbox (seq INTEGER PRIMARY KEY AUTOINCREMENT, frame BLOB NOT NULL, covers INTEGER) STRICT;
  CREATE TABLE IF NOT EXISTS counters (id TEXT PRIMARY KEY, counter INTEGER NOT NULL) STRICT;
  CREATE TABLE IF NOT EXISTS seen (device TEXT NOT NULL, id TEXT NOT NULL, counter INTEGER NOT NULL, PRIMARY KEY (device, id)) STRICT;
  CREATE TABLE IF NOT EXISTS since_snapshot (id TEXT PRIMARY KEY, frames INTEGER NOT NULL) STRICT;
`

/** A sealed frame waiting for the relay's acknowledgment. */
export interface OutboxFrame {
  /** Local outbox position. */
  seq: number
  /** The frame. */
  frame: Uint8Array
  /** For a snapshot, the relay sequence number it covers. */
  covers?: number
}

/** Make a rename in a directory durable before the store logs writes that belong to the renamed file. */
function syncDirectory(path: string): void {
  // Windows cannot flush a directory handle; NTFS journals the rename itself.
  if (process.platform === 'win32') return
  const directory = openSync(path, 'r')
  try {
    fsyncSync(directory)
  } finally {
    closeSync(directory)
  }
}

/** Durable state of one account's vault on this device. */
export class SyncStore {
  private db: Database.Database
  /** Documents this device stopped storing, read from `meta` on first use. */
  private retired: Set<string> | undefined
  /**
   * The account key and the sync preference as last read, `undefined` until read and after either is written. Naming
   * a document reads both, and a Consumer names thousands of documents in one pass when an account connects. Only
   * this object writes them: the sync worker's connection writes no `meta` row.
   */
  private keyRead: { key: Uint8Array | undefined } | undefined
  private enabledRead: boolean | undefined

  /**
   * Open or create the store.
   * @param path - absolute database path.
   * @param owner - the account the store belongs to; a store holding another owner is refused.
   */
  constructor(readonly path: string, owner: string) {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    this.db = this.connect()
    const version = this.db.pragma('user_version', { simple: true }) as number
    if (version !== 0 && version !== SCHEMA_VERSION) this.upgrade(version)
    this.db.exec(TABLES)
    this.db.pragma(`user_version = ${String(SCHEMA_VERSION)}`)
    const stored = this.meta('owner')
    if (stored === undefined) this.setMeta('owner', owner)
    else if (stored !== owner) {
      this.db.close()
      throw new Error(`sync store ${path} belongs to another account`)
    }
  }

  private connect(): Database.Database {
    const db = new Database(this.path)
    db.pragma('journal_mode = WAL')
    // The sync worker writes compactions and snapshots through its own connection.
    db.pragma(`busy_timeout = ${String(BUSY_MS)}`)
    // In WAL mode NORMAL keeps every commit atomic; a crash loses at most the last commits, and the relay cursor
    // commits with the frames it covers, so catch-up resumes from there.
    db.pragma('synchronous = NORMAL')
    return db
  }

  /**
   * Bring a store of another format to the current one in one transaction, so a crash leaves it in the old format or
   * the new one. A chain of {@link MIGRATIONS} keeps everything. Any other format, earlier or later, keeps this
   * device's id, the account key, who holds it, the sync grant, the sync preference, and the sender counters, and drops
   * the synced data, as {@link dropAccountKey} does: catch-up reads the account from the relay again under the same
   * key, and no passkey has to unlock this device again. Update sequence numbers continue past the dropped ones, so a
   * document's version never repeats one this store reported before.
   * @param version - the format the store was written in.
   */
  private upgrade(version: number): void {
    this.transaction(() => {
      let at = version
      for (let step = MIGRATIONS.get(at); at < SCHEMA_VERSION && step !== undefined; step = MIGRATIONS.get(++at)) this.db.exec(step)
      if (at !== SCHEMA_VERSION) {
        const sequenced = this.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'sqlite_sequence'").get() !== undefined
        const updates = sequenced
          ? (this.db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'doc_updates'").get() as { seq: number } | undefined)?.seq
          : undefined
        const tables = this.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as Array<{ name: string }>
        for (const { name } of tables) if (!KEPT_TABLES.has(name)) this.db.exec(`DROP TABLE "${name}"`)
        this.db.exec(TABLES)
        this.db.exec(`DELETE FROM meta WHERE ${WIPED_META}`)
        if (updates !== undefined) this.db.prepare("INSERT INTO sqlite_sequence (name, seq) VALUES ('doc_updates', ?)").run(updates)
      }
      this.db.exec(TABLES)
      this.db.pragma(`user_version = ${String(SCHEMA_VERSION)}`)
    })
  }

  /**
   * Read which account a store belongs to without creating or migrating it.
   * @param path - absolute database path.
   * @returns the owner, or undefined when the store records none.
   */
  static ownerOf(path: string): string | undefined {
    const db = new Database(path, { readonly: true, fileMustExist: true })
    try {
      return (db.prepare("SELECT value FROM meta WHERE key = 'owner'").get() as { value: string } | undefined)?.value
    } finally {
      db.close()
    }
  }

  /**
   * Whether free pages exceed a share of the database file. Deleted updates leave free pages that later writes reuse
   * but that never return to the disk, so a document that once grew large keeps the file large.
   * @param freeRatio - the share.
   * @returns whether rewriting the file would free more than that share of it.
   */
  reclaimable(freeRatio: number): boolean {
    return freePagesExceed(this.db, freeRatio)
  }

  /**
   * A mark that differs once any connection wrote to the store: SQLite counts this connection's changes in
   * `total_changes()` and reports the commits of the others through `data_version`.
   * @returns the mark, comparable only with others this object returned since it last opened the file.
   */
  writeMark(): string {
    const { own } = this.db.prepare('SELECT total_changes() AS own').get() as { own: number }
    return `${String(own)}:${String(this.db.pragma('data_version', { simple: true }))}`
  }

  /**
   * Put a compact copy of the store in place of its file, unless the store was written since the copy began. No
   * connection of another thread may open the store during this call; one that is already open leaves the file as it
   * is. A process that ends half-way leaves either file, each of them complete.
   * @param copy - path of the copy, durable and in the store's directory; it is gone once it took the file's place.
   * @param mark - {@link writeMark} from before the copy began.
   * @returns whether the copy took the file's place.
   */
  replaceFile(copy: string, mark: string): boolean {
    if (this.writeMark() !== mark) return false
    this.statements.clear()
    this.db.close()
    try {
      // The last connection that closes moves the log into the file and deletes it. A log left behind means another
      // connection is open, which would go on writing to the file the copy replaces.
      if (existsSync(`${this.path}-wal`)) return false
      renameSync(copy, this.path)
      syncDirectory(dirname(this.path))
      return true
    } finally {
      this.db = this.connect()
    }
  }

  /** Close the database. */
  close(): void {
    this.db.close()
  }

  /**
   * Run writes atomically.
   * @param fn - the writes.
   * @returns what `fn` returns.
   */
  transaction<T>(fn: () => T): T {
    return this.db.transaction(fn)()
  }

  /**
   * Read a device-local value a Consumer keeps for this account; it shares the `meta` table under a `local:` prefix.
   * @param key - the Consumer's key.
   * @returns the value, or undefined when none is stored.
   */
  localValue(key: string): string | undefined {
    return this.meta(`local:${key}`)
  }

  /**
   * Whether this device stopped storing a document; see {@link retireDocument}.
   * @param id - the document.
   * @returns true once the document was retired here.
   */
  isRetired(id: OpaqueId): boolean {
    this.retired ??= new Set((this.statement("SELECT key FROM meta WHERE key >= 'retired:' AND key < 'retired;'").all() as Array<{ key: string }>)
      .map(row => row.key.slice('retired:'.length)))
    return this.retired.has(id)
  }

  /**
   * Stop storing a document on this device: delete its stored updates and remember that later frames of it are
   * dropped. Other devices keep theirs until they retire it too.
   * @param id - the document.
   */
  retireDocument(id: OpaqueId): void {
    this.transaction(() => {
      this.setMeta(`retired:${id}`, '1')
      this.statement('DELETE FROM doc_updates WHERE id = ?').run(id)
      this.statement('DELETE FROM since_snapshot WHERE id = ?').run(id)
    })
    this.retired?.add(id)
  }

  /**
   * Store a device-local value a Consumer keeps for this account.
   * @param key - the Consumer's key.
   * @param value - the value.
   */
  setLocalValue(key: string, value: string): void {
    this.setMeta(`local:${key}`, value)
  }

  /**
   * Read the token of this device's sync grant, which opens the account's relay connection without the user's
   * access token.
   * @returns the token, or undefined when this device holds none.
   */
  relayGrant(): string | undefined {
    return this.meta('relay-grant')
  }

  /**
   * Store or drop this device's sync grant.
   * @param token - the token the relay issued; undefined drops the stored one.
   */
  setRelayGrant(token: string | undefined): void {
    if (token === undefined) this.statement("DELETE FROM meta WHERE key = 'relay-grant'").run()
    else this.setMeta('relay-grant', token)
  }

  private meta(key: string): string | undefined {
    return (this.statement('SELECT value FROM meta WHERE key = ?').get(key) as { value: string } | undefined)?.value
  }

  private setMeta(key: string, value: string): void {
    this.statement('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(key, value)
  }

  /**
   * Report this device's store id.
   * @returns the id, chosen once per store.
   */
  deviceId(): DeviceId {
    const stored = this.meta('device')
    if (stored !== undefined) return stored as DeviceId
    const id = generateDeviceId()
    this.setMeta('device', id)
    return id
  }

  /**
   * Read the account key this device holds.
   * @returns the key, or undefined before the relay or a passkey handed one over.
   */
  accountKey(): Uint8Array | undefined {
    if (this.keyRead === undefined) {
      const stored = this.meta('key')
      this.keyRead = { key: stored === undefined ? undefined : fromBase64Url(stored, 32) }
    }
    // Callers own what they receive.
    return this.keyRead.key === undefined ? undefined : new Uint8Array(this.keyRead.key)
  }

  /**
   * Read who held the account key when this device last read it from the relay.
   * @returns the mode, or undefined before the first read.
   */
  keyMode(): SyncKeyMode | undefined {
    const stored = this.meta('key-mode')
    return stored === 'server' || stored === 'passkey' || stored === 'project' ? stored : undefined
  }

  /**
   * Record who holds the account key, as the relay reported it.
   * @param mode - the mode.
   */
  setKeyMode(mode: SyncKeyMode): void {
    this.setMeta('key-mode', mode)
  }

  /**
   * Hold an account key. A different key means the account started over: the documents, outbox, cursor, and
   * Consumers' local values of the earlier key are dropped, and Consumers publish their data again. Sender counters
   * stay, so a key this device dropped and takes back never repeats a counter the account's other devices accepted.
   * @param key - the account key.
   * @param mode - who holds the key besides this device.
   * @returns whether the store started over.
   */
  setAccountKey(key: Uint8Array, mode: SyncKeyMode): boolean {
    const stored = this.meta('key')
    const encoded = toBase64Url(key)
    this.keyRead = undefined
    return this.transaction(() => {
      this.setMeta('key-mode', mode)
      if (stored === encoded) return false
      if (stored !== undefined) this.wipe()
      this.setMeta('key', encoded)
      return stored !== undefined
    })
  }

  /**
   * Drop the account key this device holds, with everything kept under it except sender counters, because the account
   * moved to a key this device does not hold yet.
   * @returns whether a key was dropped.
   */
  dropAccountKey(): boolean {
    if (this.meta('key') === undefined) return false
    this.keyRead = undefined
    this.transaction(() => {
      this.wipe()
      this.statement("DELETE FROM meta WHERE key = 'key'").run()
    })
    return true
  }

  private wipe(): void {
    this.db.exec('DELETE FROM doc_updates; DELETE FROM outbox; DELETE FROM seen; DELETE FROM since_snapshot;')
    this.statement(`DELETE FROM meta WHERE ${WIPED_META}`).run()
  }

  /**
   * Report whether the user lets this device sync the account.
   * @returns the stored preference.
   */
  enabled(): boolean {
    this.enabledRead ??= this.meta('enabled') !== 'false'
    return this.enabledRead
  }

  /**
   * Store the user's sync preference.
   * @param enabled - whether this device syncs the account.
   */
  setEnabled(enabled: boolean): void {
    this.enabledRead = undefined
    this.setMeta('enabled', String(enabled))
  }

  /**
   * Read the last relay sequence number applied.
   * @returns the cursor, 0 before the first frame.
   */
  relayCursor(): number {
    return Number(this.meta('cursor') ?? '0')
  }

  /**
   * Record the last relay sequence number applied.
   * @param cursor - the relay sequence number.
   */
  setRelayCursor(cursor: number): void {
    this.setMeta('cursor', String(cursor))
  }

  /**
   * List the stored updates of a document, oldest first.
   * @param id - the document.
   * @returns every stored update.
   */
  docUpdates(id: OpaqueId): Uint8Array[] {
    return (this.statement('SELECT data FROM doc_updates WHERE id = ? ORDER BY seq').all(id) as Array<{ data: Buffer }>).map(row => new Uint8Array(row.data))
  }

  /**
   * Store one Yjs update for a document.
   * @param id - the document.
   * @param update - a Yjs update to store.
   * @returns the number of updates now stored for `id`.
   */
  appendDocUpdate(id: OpaqueId, update: Uint8Array): void {
    this.statement('INSERT INTO doc_updates (id, data, size) VALUES (?, ?, ?)').run(id, Buffer.from(update), update.byteLength)
  }

  /**
  /**
   * Count the stored updates of a document.
   * @param id - the document.
   * @returns how many updates are stored for it.
   */
  docUpdateCount(id: OpaqueId): number {
    return (this.statement('SELECT COUNT(*) AS n FROM doc_updates WHERE id = ?').get(id) as { n: number }).n
  }

  /**
   * Measure the updates a document accumulated since its stored updates were last merged into one.
   * @param id - the document.
   * @returns how many updates follow the oldest stored one, and their bytes; zero for a document with one update or none.
   */
  docUpdatesSinceMerge(id: OpaqueId): { count: number; bytes: number } {
    const row = this.statement(`SELECT COUNT(*) AS n, COALESCE(SUM(size), 0) AS bytes,
      COALESCE((SELECT size FROM doc_updates WHERE id = ? ORDER BY seq LIMIT 1), 0) AS first
      FROM doc_updates WHERE id = ?`).get(id, id) as { n: number; bytes: number; first: number }
    return row.n <= 1 ? { count: 0, bytes: 0 } : { count: row.n - 1, bytes: row.bytes - row.first }
  }

  /**
   * List every document this device stores updates for, with the version of its stored state.
   * @returns each document's version by opaque id; see {@link documentVersion}.
   */
  storedDocuments(): Map<OpaqueId, string> {
    const device = this.deviceId()
    const rows = this.statement('SELECT id, MAX(seq) AS seq FROM doc_updates GROUP BY id').all() as Array<{ id: string; seq: number }>
    return new Map(rows.map(row => [row.id as OpaqueId, `${device}:${String(row.seq)}`]))
  }

  /**
   * The version of a document's stored state: this store's id and the newest update sequence number. Every stored
   * update, including a compaction's replacement, takes a sequence number never used before in this store, so the
   * version changes whenever the stored state changes, and a recreated store yields versions of another store id.
   * @param id - the document.
   * @returns the version, or undefined when no update is stored for it.
   */
  documentVersion(id: OpaqueId): string | undefined {
    const row = this.statement('SELECT MAX(seq) AS seq FROM doc_updates WHERE id = ?').get(id) as { seq: number | null }
    return row.seq === null ? undefined : `${this.deviceId()}:${String(row.seq)}`
  }

  private readonly statements = new Map<string, Database.Statement>()

  /** A prepared statement, compiled once per store. */
  private statement(sql: string): Database.Statement {
    let prepared = this.statements.get(sql)
    if (prepared === undefined) {
      prepared = this.db.prepare(sql)
      this.statements.set(sql, prepared)
    }
    return prepared
  }

  /**
   * Take this device's next counter for an id.
   * @param id - the document or stream.
   * @returns the counter to put in the next frame.
   */
  nextCounter(id: OpaqueId): number {
    const row = this.statement(NEXT_COUNTER_SQL).get(id, counterFloor(Date.now())) as { counter: number }
    return row.counter
  }

  /**
   * List the documents this device sent frames of and still stores.
   * @returns their ids.
   */
  writtenDocuments(): OpaqueId[] {
    return (this.statement('SELECT id FROM counters WHERE id IN (SELECT DISTINCT id FROM doc_updates)').all() as Array<{ id: OpaqueId }>)
      .map(row => row.id).filter(id => !this.isRetired(id))
  }

  /**
   * Whether this device compared the documents it wrote with the relay's copies; see `SyncVault`'s reconcile pass.
   * @returns true once the comparison finished.
   */
  reconciled(): boolean {
    return this.meta('reconciled') !== undefined
  }

  /** Record that the comparison with the relay's copies finished. */
  markReconciled(): void {
    this.setMeta('reconciled', '1')
  }

  /**
   * Record a received frame's counter, refusing a replay.
   * @param device - the sender.
   * @param id - the document or stream.
   * @param counter - the frame's counter.
   * @returns whether the counter is new for this sender and id.
   */
  acceptCounter(device: DeviceId, id: OpaqueId, counter: number): boolean {
    if (!this.isNewCounter(device, id, counter)) return false
    this.statement('INSERT INTO seen (device, id, counter) VALUES (?, ?, ?) ON CONFLICT (device, id) DO UPDATE SET counter = excluded.counter')
      .run(device, id, counter)
    const prefix = `fragment:${device}:${id}:`
    for (const row of this.fragmentRows(prefix)) {
      if (Number(row.key.slice(prefix.length).split(':')[0]) <= counter) this.statement('DELETE FROM meta WHERE key = ?').run(row.key)
    }
    return true
  }

  /**
   * Check a sender counter without advancing it before a fragmented payload is complete.
   * @param device - sender.
   * @param id - document.
   * @param counter - logical payload counter.
   * @returns whether it has not been accepted.
   */
  isNewCounter(device: DeviceId, id: OpaqueId, counter: number): boolean {
    const row = this.statement('SELECT counter FROM seen WHERE device = ? AND id = ?').get(device, id) as { counter: number } | undefined
    return row === undefined || counter > row.counter
  }

  private fragmentRows(prefix: string): Array<{ key: string; value: string }> {
    return this.statement('SELECT key, value FROM meta WHERE key >= ? AND key < ?').all(prefix, `${prefix}\uffff`) as Array<{ key: string; value: string }>
  }

  /**
   * Durably collect authenticated parts; callers commit this with their relay cursor and document writes.
   * @param header - authenticated routing and part fields.
   * @param payload - decrypted part or whole payload.
   * @param sequence - relay position when reading a stream; records its first complete copy.
   * @returns the complete payload, or undefined while parts are missing.
   */
  assemble(header: EnvelopeHeader, payload: Uint8Array, sequence?: number): Uint8Array | undefined {
    const { fragment } = header
    if (fragment === undefined) return payload
    const prefix = `fragment:${header.device}:${header.id}:${String(header.counter)}:${fragment.id}:`
    this.statement('INSERT OR IGNORE INTO meta (key, value) VALUES (?, ?)').run(
      `${prefix}${String(fragment.index)}`, toBase64Url(payload),
    )
    const rows = this.fragmentRows(prefix)
    if (rows.length !== fragment.count) return undefined
    rows.sort((a, b) => Number(a.key.slice(prefix.length)) - Number(b.key.slice(prefix.length)))
    const complete = new Uint8Array(Buffer.concat(rows.map(row => Buffer.from(row.value, 'base64url'))))
    const logical = `fragment:${header.device}:${header.id}:${String(header.counter)}:`
    this.statement('DELETE FROM meta WHERE key >= ? AND key < ?').run(logical, `${logical}\uffff`)
    if (sequence !== undefined) {
      this.statement('INSERT OR IGNORE INTO meta (key, value) VALUES (?, ?)').run(
        `stream-complete:${header.device}:${header.id}:${String(header.counter)}`, String(sequence),
      )
    }
    return complete
  }

  /**
   * Recognize retransmitted stream parts while allowing a caller to replay the original stream from zero.
   * @param header - authenticated stream header.
   * @param sequence - part's relay position.
   * @returns whether the part follows that logical payload's first complete copy.
   */
  duplicateStreamPart(header: EnvelopeHeader, sequence: number): boolean {
    if (header.fragment === undefined) return false
    const completed = this.meta(`stream-complete:${header.device}:${header.id}:${String(header.counter)}`)
    return completed !== undefined && sequence > Number(completed)
  }

  /**
   * Count document frames since that document's last snapshot.
   * @param id - the document.
   * @param added - how many frames arrived or were made.
   * @returns the number of frames for `id` since its last snapshot.
   */
  countSinceSnapshot(id: OpaqueId, added = 1): number {
    return (this.statement(
      'INSERT INTO since_snapshot (id, frames) VALUES (?, ?) ON CONFLICT (id) DO UPDATE SET frames = frames + excluded.frames RETURNING frames',
    ).get(id, added) as { frames: number }).frames
  }

  /**
   * Clear a document's snapshot backlog after its snapshot was queued.
   * @param id - the document.
   */
  resetSinceSnapshot(id: OpaqueId): void {
    this.statement('DELETE FROM since_snapshot WHERE id = ?').run(id)
  }

  /**
   * Queue one sealed frame for the relay.
   * @param frame - the frame.
   * @param covers - for a snapshot, the relay sequence number it covers.
   */
  enqueue(frame: Uint8Array, covers?: number): void {
    this.statement('INSERT INTO outbox (frame, covers) VALUES (?, ?)').run(Buffer.from(frame), covers ?? null)
  }

  /**
   * List queued frames, oldest first.
   * @param limit - maximum number of frames to return; omitted means every frame.
   * @returns unacknowledged frames.
   */
  outbox(limit?: number): OutboxFrame[] {
    const rows = limit === undefined
      ? this.statement('SELECT seq, frame, covers FROM outbox ORDER BY seq').all()
      : this.statement('SELECT seq, frame, covers FROM outbox ORDER BY seq LIMIT ?').all(limit)
    return (rows as Array<{ seq: number; frame: Buffer; covers: number | null }>)
      .map(row => ({ seq: row.seq, frame: new Uint8Array(row.frame), ...row.covers === null ? {} : { covers: row.covers } }))
  }

  /**
   * Drop acknowledged frames from the outbox.
   * @param seq - the last acknowledged outbox position; it and every earlier frame leave the outbox.
   */
  acknowledge(seq: number): void {
    this.statement('DELETE FROM outbox WHERE seq <= ?').run(seq)
  }

  /**
   * Count unacknowledged frames.
   * @returns the number of frames still queued.
   */
  pending(): number {
    return (this.statement('SELECT COUNT(*) AS n FROM outbox').get() as { n: number }).n
  }
}
