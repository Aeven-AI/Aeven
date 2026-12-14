/**
 * Opening a store written in another format never costs the device its account key: a passkey account whose store
 * lost the key stays locked until the user unlocks it again, and every conversation it holds refuses to continue.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, describe, expect, it } from 'vitest'
import { toBase64Url, type OpaqueId } from '@aeven/sync-vault'
import { SyncStore } from '../src/store.ts'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const OWNER = 'a'.repeat(32)
const KEY = new Uint8Array(32).fill(7)
const DOC = 'doc-1' as OpaqueId
/** A sender counter above the clock floor new counters start from, so only a kept counter yields the next one. */
const COUNTER = 9_000_000_000_000_000

/** The tables of format version 2, the last one before update sizes were stored. */
const V2 = `
  CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
  CREATE TABLE doc_updates (id TEXT NOT NULL, seq INTEGER PRIMARY KEY AUTOINCREMENT, data BLOB NOT NULL) STRICT;
  CREATE INDEX doc_updates_id ON doc_updates (id, seq);
  CREATE TABLE outbox (seq INTEGER PRIMARY KEY AUTOINCREMENT, frame BLOB NOT NULL, covers INTEGER) STRICT;
  CREATE TABLE counters (id TEXT PRIMARY KEY, counter INTEGER NOT NULL) STRICT;
  CREATE TABLE seen (device TEXT NOT NULL, id TEXT NOT NULL, counter INTEGER NOT NULL, PRIMARY KEY (device, id)) STRICT;
  CREATE TABLE since_snapshot (id TEXT PRIMARY KEY, frames INTEGER NOT NULL) STRICT;
`

/** The tables of format version 1, which kept per-epoch keys in a keyring. */
const V1 = `
  CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
  CREATE TABLE keyring (epoch INTEGER PRIMARY KEY, key BLOB NOT NULL) STRICT;
  CREATE TABLE chain (idx INTEGER PRIMARY KEY, entry TEXT NOT NULL) STRICT;
  CREATE TABLE doc_updates (id TEXT NOT NULL, seq INTEGER PRIMARY KEY AUTOINCREMENT, data BLOB NOT NULL) STRICT;
  CREATE TABLE outbox (seq INTEGER PRIMARY KEY AUTOINCREMENT, frame BLOB NOT NULL, covers INTEGER) STRICT;
  CREATE TABLE counters (id TEXT PRIMARY KEY, counter INTEGER NOT NULL) STRICT;
  CREATE TABLE seen (device TEXT NOT NULL, id TEXT NOT NULL, counter INTEGER NOT NULL, PRIMARY KEY (device, id)) STRICT;
  CREATE TABLE since_snapshot (id TEXT PRIMARY KEY, frames INTEGER NOT NULL) STRICT;
`

/**
 * Write a store in an older or newer format, holding a passkey account's key, this device's grant and id, three
 * updates of one document of which the first was compacted away, a queued frame, a sender counter, a relay cursor and
 * a Consumer's local value.
 * @param tables - the format's tables.
 * @param version - the format's `user_version`.
 * @returns the store's path.
 */
function written(tables: string, version: number): string {
  const dir = mkdtempSync(join(tmpdir(), 'sync-store-format-'))
  dirs.push(dir)
  const path = join(dir, 'sync.db')
  const db = new Database(path)
  db.exec(tables)
  const meta = db.prepare('INSERT INTO meta (key, value) VALUES (?, ?)')
  for (const [key, value] of [
    ['owner', OWNER], ['device', 'device-1'], ['key', toBase64Url(KEY)], ['key-mode', 'passkey'],
    ['relay-grant', 'grant-1'], ['enabled', 'true'], ['cursor', '42'], ['local:session-sync/s1', '{}'],
  ]) meta.run(key, value)
  const update = db.prepare('INSERT INTO doc_updates (id, data) VALUES (?, ?)')
  for (const data of [[1], [2, 2], [3, 3, 3]]) update.run(DOC, Buffer.from(data))
  db.prepare('DELETE FROM doc_updates WHERE seq = 1').run()
  db.prepare('INSERT INTO outbox (frame) VALUES (?)').run(Buffer.from([9]))
  db.prepare('INSERT INTO counters (id, counter) VALUES (?, ?)').run(DOC, COUNTER)
  db.pragma(`user_version = ${String(version)}`)
  db.close()
  return path
}

describe('sync store format', () => {
  it('migrates a version 2 store in place, keeping its key, documents, and queue', () => {
    const path = written(V2, 2)
    const store = new SyncStore(path, OWNER)
    expect(store.accountKey()).toEqual(KEY)
    expect(store.keyMode()).toBe('passkey')
    expect(store.deviceId()).toBe('device-1')
    expect(store.relayGrant()).toBe('grant-1')
    expect(store.relayCursor()).toBe(42)
    expect(store.localValue('session-sync/s1')).toBe('{}')
    expect(store.docUpdates(DOC)).toEqual([new Uint8Array([2, 2]), new Uint8Array([3, 3, 3])])
    expect(store.docUpdatesSinceMerge(DOC)).toEqual({ count: 1, bytes: 3 })
    expect(store.pending()).toBe(1)
    expect(store.documentVersion(DOC)).toBe('device-1:3')
    store.appendDocUpdate(DOC, new Uint8Array([4]))
    expect(store.docUpdatesSinceMerge(DOC)).toEqual({ count: 2, bytes: 4 })
    store.close()
    const reopened = new SyncStore(path, OWNER)
    expect(reopened.docUpdates(DOC)).toHaveLength(3)
    reopened.close()
  })

  it.each([
    ['an earlier', V1, 1],
    ['a later', V2, 99],
  ])('keeps the key, device, and counters of %s format it cannot migrate, and drops its synced data', (_label, tables, version) => {
    const path = written(tables, version)
    const store = new SyncStore(path, OWNER)
    expect(store.accountKey()).toEqual(KEY)
    expect(store.keyMode()).toBe('passkey')
    expect(store.deviceId()).toBe('device-1')
    expect(store.relayGrant()).toBe('grant-1')
    expect(store.enabled()).toBe(true)
    expect(store.docUpdates(DOC)).toEqual([])
    expect(store.pending()).toBe(0)
    expect(store.relayCursor()).toBe(0)
    expect(store.localValue('session-sync/s1')).toBeUndefined()
    expect(store.nextCounter(DOC)).toBe(COUNTER + 1)
    // A version the store reported before the format change never names other content after it.
    store.appendDocUpdate(DOC, new Uint8Array([5]))
    expect(store.documentVersion(DOC)).toBe('device-1:4')
    store.close()
    const db = new Database(path, { readonly: true })
    expect(db.pragma('user_version', { simple: true })).toBe(3)
    expect((db.prepare("SELECT name FROM sqlite_master WHERE name IN ('keyring', 'chain')").all())).toEqual([])
    db.close()
  })
})
