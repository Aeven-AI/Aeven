/**
 * Account memory across two devices on MemOS's real schema: every write path is published through the
 * triggers, rows land on the other device without echoing back, a delete wins over a concurrent edit,
 * vectors cross only between devices on the same embedding model, and full-text search sees synced rows.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { openDb, runMigrations } from '@deepseek-ai/memos-local-plugin/core/storage/index.js'
import { stateServerTime } from '@aeven/sync'
import { MemorySyncNetwork, type MemorySyncDevice } from '../../../sync/sync/tests/memory.ts'
import { MemorySyncMirror } from '../src/sync.ts'

const OWNER = 'owner-1'
const TUNING = {
  drainMs: 20, drainBatch: 100, applyPauseMs: 0, outboxLimit: 1000, maintenanceTtlMs: 1_000, maintenanceRenewMs: 100,
  withdrawForgotten: [] as string[],
}
type Warn = ReturnType<typeof vi.fn<(message: string) => void>>
const MODEL = 'model-a'
const cleanups: Array<() => void> = []
afterEach(() => { for (const cleanup of cleanups.splice(0).reverse()) cleanup() })

/** A MemOS database with the current schema, and a MemOS-like connection to write it. */
function memos(): { file: string; db: Database.Database } {
  const dir = mkdtempSync(join(tmpdir(), 'memory-sync-'))
  const file = join(dir, 'memos.db')
  const created = openDb({ filepath: file, agent: 'memory-sync-test' })
  runMigrations(created)
  created.close()
  const db = new Database(file)
  db.pragma('foreign_keys = ON')
  cleanups.push(() => {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  return { file, db }
}

function mirror(device: MemorySyncDevice, file: string, model = MODEL, tuning = TUNING): { mirror: MemorySyncMirror; warn: Warn } {
  const warn = vi.fn<(message: string) => void>()
  const created = new MemorySyncMirror(OWNER, file, device.asSync(), model, tuning, warn)
  device.documentChanged = (id) => { created.documentChanged(id) }
  cleanups.push(() => { void created.dispose() })
  return { mirror: created, warn }
}

function insertTrace(db: Database.Database, id: string, summary: string, vector?: Buffer): void {
  db.prepare("INSERT OR IGNORE INTO sessions (id, agent, started_at, last_seen_at) VALUES ('11111111-aaaa', 'test', 0, 0)").run()
  db.prepare("INSERT OR IGNORE INTO episodes (id, session_id, started_at) VALUES ('ep_episode0001', '11111111-aaaa', 0)").run()
  db.prepare(`INSERT INTO traces (id, episode_id, session_id, ts, user_text, agent_text, summary, turn_id, vec_summary)
    VALUES (?, 'ep_episode0001', '11111111-aaaa', 1, ?, 'answer', ?, 1, ?)`).run(id, `question about ${summary}`, summary, vector ?? null)
}

const DAY = 86_400_000

function insertCandidate(db: Database.Database, id: string, expiresAt: number): void {
  db.prepare(`INSERT INTO l2_candidate_pool (id, policy_id, evidence_trace_ids_json, signature, similarity, expires_at)
    VALUES (?, NULL, '["tr_1"]', 'signature', 0.5, ?)`).run(id, expiresAt)
}

const candidates = (db: Database.Database): string[] =>
  (db.prepare('SELECT id FROM l2_candidate_pool ORDER BY id').all() as Array<{ id: string }>).map(row => row.id)

const summaryOf = (db: Database.Database, id: string): unknown => (db.prepare('SELECT summary FROM traces WHERE id = ?').get(id) as { summary?: unknown } | undefined)?.summary

describe('memory sync', () => {
  it('publishes existing memory, applies it on the other device, and carries edits, inserts, and deletes both ways', async () => {
    const network = new MemorySyncNetwork()
    const a = network.device()
    const b = network.device()
    const homeA = memos()
    const homeB = memos()
    const vector = Buffer.from(new Float32Array([0.25, 0.5, 0.75]).buffer)
    insertTrace(homeA.db, 'tr_aa11111111', 'the user lives in Amsterdam', vector)
    const mirrorB = mirror(b, homeB.file)
    mirrorB.mirror.start()
    const mirrorA = mirror(a, homeA.file)
    mirrorA.mirror.start()

    await vi.waitFor(() => { expect(summaryOf(homeB.db, 'tr_aa11111111')).toBe('the user lives in Amsterdam') })
    const copied = homeB.db.prepare('SELECT vec_summary, episode_id FROM traces WHERE id = ?').get('tr_aa11111111') as { vec_summary: Buffer; episode_id: string }
    expect(Buffer.compare(copied.vec_summary, vector)).toBe(0)
    expect(homeB.db.prepare('SELECT id FROM episodes').all()).toEqual([{ id: 'ep_episode0001' }])
    expect(homeB.db.prepare("SELECT COUNT(*) AS n FROM traces_fts WHERE traces_fts MATCH 'Amsterdam'").get()).toEqual({ n: 1 })
    expect(homeB.db.prepare('SELECT COUNT(*) AS n FROM sync_changes').get()).toEqual({ n: 0 })

    homeA.db.prepare('UPDATE traces SET summary = ? WHERE id = ?').run('the user moved to Utrecht', 'tr_aa11111111')
    await vi.waitFor(() => { expect(summaryOf(homeB.db, 'tr_aa11111111')).toBe('the user moved to Utrecht') })

    insertTrace(homeB.db, 'tr_bb22222222', 'the user has a daughter')
    await vi.waitFor(() => { expect(summaryOf(homeA.db, 'tr_bb22222222')).toBe('the user has a daughter') })

    homeA.db.prepare('DELETE FROM traces WHERE id = ?').run('tr_aa11111111')
    await vi.waitFor(() => { expect(summaryOf(homeB.db, 'tr_aa11111111')).toBeUndefined() })
    expect(mirrorA.warn).not.toHaveBeenCalled()
    expect(mirrorB.warn).not.toHaveBeenCalled()
  })

  it('lets other work run while it applies a large document', async () => {
    const network = new MemorySyncNetwork()
    const homeA = memos()
    const homeB = memos()
    homeA.db.transaction(() => { for (let index = 0; index < 60; index++) insertCandidate(homeA.db, `cand_${String(index)}`, Date.now() + DAY) })()
    // Every look at the clock finds the slice used up, however fast this computer is.
    let clock = 0
    const now = vi.spyOn(performance, 'now').mockImplementation(() => clock += 1_000)
    const seen = new Set<number>()
    let watching = true
    const watch = (): void => {
      if (!watching) return
      seen.add(candidates(homeB.db).length)
      setImmediate(watch)
    }
    setImmediate(watch)
    try {
      mirror(network.device(), homeB.file).mirror.start()
      mirror(network.device(), homeA.file).mirror.start()
      await vi.waitFor(() => { expect(candidates(homeB.db)).toHaveLength(60) })
    } finally {
      watching = false
      now.mockRestore()
    }
    expect(seen.size).toBeGreaterThan(20)
    expect(homeB.db.prepare('SELECT COUNT(*) AS n FROM sync_changes').get()).toEqual({ n: 0 })
  })

  it('drops expired candidates from every device and the shared document, and takes one written again', async () => {
    const network = new MemorySyncNetwork()
    const homeA = memos()
    const homeB = memos()
    const deviceB = network.device()
    insertCandidate(homeA.db, 'cand_old', Date.now() + DAY)
    insertCandidate(homeA.db, 'cand_new', Date.now() + 90 * DAY)
    const mirrorB = mirror(deviceB, homeB.file)
    mirrorB.mirror.start()
    const mirrorA = mirror(network.device(), homeA.file)
    mirrorA.mirror.start()
    await vi.waitFor(() => { expect(candidates(homeB.db)).toEqual(['cand_new', 'cand_old']) })

    // Thirty days pass; the next change of the document drops the expired row everywhere.
    const later = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 30 * DAY)
    try {
      insertCandidate(homeA.db, 'cand_next', Date.now() + 90 * DAY)
      const document = await deviceB.asSync().openDocument(OWNER, 'memory/l2_candidate_pool/c')
      const rows = document.doc.getMap('rows')
      await vi.waitFor(() => {
        expect([...rows.keys()].sort()).toEqual(['["cand_new"]', '["cand_next"]'])
        expect(candidates(homeA.db)).toEqual(['cand_new', 'cand_next'])
        expect(candidates(homeB.db)).toEqual(['cand_new', 'cand_next'])
      })
      expect(document.doc.getMap('forgotten').size).toBe(0)

      insertCandidate(homeB.db, 'cand_old', Date.now() + 90 * DAY)
      await vi.waitFor(() => { expect(candidates(homeA.db)).toEqual(['cand_new', 'cand_next', 'cand_old']) })
      document.close()
    } finally {
      later.mockRestore()
    }
    expect(mirrorA.warn).not.toHaveBeenCalled()
    expect(mirrorB.warn).not.toHaveBeenCalled()
  })

  it('drops the candidates that expired while the device was off when it starts', async () => {
    const network = new MemorySyncNetwork()
    const home = memos()
    insertCandidate(home.db, 'cand_old', Date.now() - DAY)
    insertCandidate(home.db, 'cand_new', Date.now() + DAY)
    mirror(network.device(), home.file).mirror.start()
    await vi.waitFor(() => { expect(candidates(home.db)).toEqual(['cand_new']) })
    const document = await network.device().asSync().openDocument(OWNER, 'memory/l2_candidate_pool/c')
    await vi.waitFor(() => { expect([...document.doc.getMap('rows').keys()]).toEqual(['["cand_new"]']) })
    expect(document.doc.getMap('forgotten').size).toBe(0)
    document.close()
  })

  it('lets a delete win over an edit made while one device was offline', async () => {
    const network = new MemorySyncNetwork()
    const a = network.device()
    const b = network.device()
    const homeA = memos()
    const homeB = memos()
    insertTrace(homeA.db, 'tr_cc33333333', 'original')
    mirror(b, homeB.file).mirror.start()
    mirror(a, homeA.file).mirror.start()
    await vi.waitFor(() => { expect(summaryOf(homeB.db, 'tr_cc33333333')).toBe('original') })
    b.setState('offline')
    homeB.db.prepare('UPDATE traces SET summary = ? WHERE id = ?').run('edited offline', 'tr_cc33333333')
    homeA.db.prepare('DELETE FROM traces WHERE id = ?').run('tr_cc33333333')
    await new Promise(resolve => setTimeout(resolve, 60))
    b.setState('online')
    await vi.waitFor(() => {
      expect(summaryOf(homeA.db, 'tr_cc33333333')).toBeUndefined()
      expect(summaryOf(homeB.db, 'tr_cc33333333')).toBeUndefined()
    })
  })

  /**
   * Two devices that hold one memory, `tr_ab11111111`, whose device B drains only when asked and, with one frame of its
   * outbox unsent, not at all.
   */
  async function waitingDevice(): Promise<{
    a: Database.Database
    b: Database.Database
    drainB: () => Promise<void>
    deviceB: MemorySyncDevice
  }> {
    const network = new MemorySyncNetwork()
    const deviceA = network.device()
    const deviceB = network.device()
    const homeA = memos()
    const homeB = memos()
    insertTrace(homeA.db, 'tr_ab11111111', 'original')
    const mirrorB = mirror(deviceB, homeB.file, MODEL, { ...TUNING, drainMs: 3_600_000, outboxLimit: 0 })
    mirrorB.mirror.start()
    mirror(deviceA, homeA.file).mirror.start()
    await vi.waitFor(() => { expect(summaryOf(homeB.db, 'tr_ab11111111')).toBe('original') })
    return { a: homeA.db, b: homeB.db, drainB: () => mirrorB.mirror.drain(), deviceB }
  }

  /** Leave one change unsent, so recorded memory changes wait behind it. */
  async function goOffline(device: MemorySyncDevice): Promise<void> {
    device.setState('offline')
    const handle = await device.asSync().openDocument(OWNER, 'memory/other')
    handle.doc.getMap('rows').set('key', 'value')
  }

  it('keeps a correction that waited offline when another memory of the same document arrives first', async () => {
    const { a, b, drainB, deviceB } = await waitingDevice()
    await goOffline(deviceB)
    b.prepare('UPDATE traces SET summary = ? WHERE id = ?').run('corrected', 'tr_ab11111111')
    await drainB()
    insertTrace(a, 'tr_ab22222222', 'another memory')
    await vi.waitFor(() => { expect(a.prepare('SELECT COUNT(*) AS n FROM sync_changes').get()).toEqual({ n: 0 }) })
    deviceB.setState('online')
    await vi.waitFor(() => { expect(summaryOf(b, 'tr_ab22222222')).toBe('another memory') })
    expect(summaryOf(b, 'tr_ab11111111')).toBe('corrected')
    await drainB()
    await vi.waitFor(() => { expect(summaryOf(a, 'tr_ab11111111')).toBe('corrected') })
  })

  it('keeps a second correction that waited behind a first one this device already sent', async () => {
    const { a, b, drainB, deviceB } = await waitingDevice()
    b.prepare('UPDATE traces SET summary = ? WHERE id = ?').run('corrected once', 'tr_ab11111111')
    await drainB()
    await vi.waitFor(() => { expect(summaryOf(a, 'tr_ab11111111')).toBe('corrected once') })
    await goOffline(deviceB)
    b.prepare('UPDATE traces SET summary = ? WHERE id = ?').run('corrected twice', 'tr_ab11111111')
    insertTrace(a, 'tr_ab22222222', 'another memory')
    await vi.waitFor(() => { expect(a.prepare('SELECT COUNT(*) AS n FROM sync_changes').get()).toEqual({ n: 0 }) })
    deviceB.setState('online')
    await vi.waitFor(() => { expect(summaryOf(b, 'tr_ab22222222')).toBe('another memory') })
    expect(summaryOf(b, 'tr_ab11111111')).toBe('corrected twice')
  })

  it('does not put a waiting edit over an edit of the same memory another device made meanwhile', async () => {
    const { a, b, drainB, deviceB } = await waitingDevice()
    await goOffline(deviceB)
    b.prepare('UPDATE traces SET summary = ? WHERE id = ?').run('edited first, on B', 'tr_ab11111111')
    a.prepare('UPDATE traces SET summary = ? WHERE id = ?').run('edited later, on A', 'tr_ab11111111')
    await vi.waitFor(() => { expect(a.prepare('SELECT COUNT(*) AS n FROM sync_changes').get()).toEqual({ n: 0 }) })
    deviceB.setState('online')
    await vi.waitFor(() => { expect(summaryOf(b, 'tr_ab11111111')).toBe('edited later, on A') })
    await drainB()
    expect(summaryOf(a, 'tr_ab11111111')).toBe('edited later, on A')
  })

  describe('edited on two devices while both were apart', () => {
    const ID = 'tr_ab11111111'
    const tick = (): Promise<void> => new Promise((resolve) => { setTimeout(resolve, 5) })

    /** Two devices that hold one memory and publish into their own copies of its document, with the given Yjs writer ids. */
    async function apart(writerA: number, writerB: number) {
      const network = new MemorySyncNetwork()
      const [deviceA, deviceB] = [network.device(), network.device()]
      const [homeA, homeB] = [memos(), memos()]
      insertTrace(homeA.db, ID, 'original')
      const mirrors = [mirror(deviceB, homeB.file), mirror(deviceA, homeA.file)]
      for (const { mirror: started } of mirrors) started.start()
      await vi.waitFor(() => { expect(summaryOf(homeB.db, ID)).toBe('original') })
      for (const [device, writer] of [[deviceA, writerA], [deviceB, writerB]] as const) {
        (await device.asSync().openDocument(OWNER, 'memory/traces/ab')).doc.clientID = writer
        device.setState('offline')
      }
      const published = async (): Promise<void> => {
        await vi.waitFor(() => {
          for (const { db } of [homeA, homeB]) expect(db.prepare('SELECT COUNT(*) AS n FROM sync_changes').get()).toEqual({ n: 0 })
        })
      }
      const meet = (): void => { for (const device of [deviceA, deviceB]) device.setState('online') }
      return { a: homeA.db, b: homeB.db, published, meet, mirrors }
    }

    it.each([[11, 22], [22, 11]])('keeps the later edit on both, whichever one the document kept (%i, %i)', async (writerA, writerB) => {
      const { a, b, published, meet, mirrors } = await apart(writerA, writerB)
      a.prepare('UPDATE traces SET summary = ? WHERE id = ?').run('edited first', ID)
      await tick()
      b.prepare('UPDATE traces SET summary = ? WHERE id = ?').run('edited later', ID)
      await published()
      meet()
      await vi.waitFor(() => { expect([summaryOf(a, ID), summaryOf(b, ID)]).toEqual(['edited later', 'edited later']) })
      await published()
      expect([summaryOf(a, ID), summaryOf(b, ID)]).toEqual(['edited later', 'edited later'])
      for (const { warn } of mirrors) expect(warn).not.toHaveBeenCalled()
      // An edit made after both met replaces the kept one everywhere.
      a.prepare('UPDATE traces SET summary = ? WHERE id = ?').run('edited together', ID)
      await vi.waitFor(() => { expect(summaryOf(b, ID)).toBe('edited together') })
    })

    it.each([[11, 22], [22, 11]])('keeps a correction next to a later score of the same memory (%i, %i)', async (writerA, writerB) => {
      const { a, b, published, meet } = await apart(writerA, writerB)
      a.prepare('UPDATE traces SET summary = ? WHERE id = ?').run('corrected', ID)
      await tick()
      b.prepare('UPDATE traces SET value = 0.75 WHERE id = ?').run(ID)
      await published()
      meet()
      const held = (db: Database.Database): unknown => db.prepare('SELECT summary, value FROM traces WHERE id = ?').get(ID)
      const both = { summary: 'corrected', value: 0.75 }
      await vi.waitFor(() => { expect([held(a), held(b)]).toEqual([both, both]) })
    })

    it('counts the edit of a device whose clock runs ahead at the account\'s time', async () => {
      const { a, b, published, meet } = await apart(22, 11)
      // The server says this computer is a day ahead while B records its edit and publishes it.
      stateServerTime(Date.now() - 86_400_000, 1_000)
      try {
        b.prepare('UPDATE traces SET summary = ? WHERE id = ?').run('by the corrected clock', ID)
        await published()
      } finally {
        stateServerTime(Date.now(), 1_000)
      }
      await tick()
      a.prepare('UPDATE traces SET summary = ? WHERE id = ?').run('really later', ID)
      await published()
      meet()
      await vi.waitFor(() => { expect([summaryOf(a, ID), summaryOf(b, ID)]).toEqual(['really later', 'really later']) })
    })

    it('takes an entry of a build that records no times as before', async () => {
      const { a, b, meet, published } = await apart(22, 11)
      a.prepare('UPDATE traces SET summary = ? WHERE id = ?').run('edited here', ID)
      await published()
      meet()
      await vi.waitFor(() => { expect(summaryOf(b, ID)).toBe('edited here') })
      const network = new MemorySyncNetwork()
      const older = network.device()
      const { doc } = await older.asSync().openDocument(OWNER, 'memory/traces/ab')
      const row = b.prepare('SELECT * FROM traces WHERE id = ?').get(ID) as Record<string, unknown>
      doc.getMap('rows').set(JSON.stringify([ID]), { ...row, summary: 'edited by an older build' })
      const file = b.name
      const reader = network.device()
      const { mirror: reading } = mirror(reader, file)
      reading.start()
      reading.documentChanged('id:memory/traces/ab')
      await vi.waitFor(() => { expect(summaryOf(b, ID)).toBe('edited by an older build') })
    })
  })

  it('records the columns a database of an earlier build did not, and keeps what that build recorded', async () => {
    const home = memos()
    home.db.exec(`
      CREATE TABLE sync_changes (seq INTEGER PRIMARY KEY AUTOINCREMENT, tbl TEXT NOT NULL, pk TEXT NOT NULL, op TEXT NOT NULL) STRICT;
      CREATE TABLE sync_applying (marker INTEGER) STRICT;
      CREATE TABLE sync_state (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
      INSERT INTO sync_state VALUES ('seeded', '1');
      CREATE TRIGGER sync_traces_au AFTER UPDATE ON traces WHEN NOT EXISTS (SELECT 1 FROM sync_applying)
        BEGIN INSERT INTO sync_changes (tbl, pk, op) VALUES ('traces', json_array(NEW.id), 'upsert'); END;
    `)
    insertTrace(home.db, 'tr_ac11111111', 'recorded')
    home.db.prepare("UPDATE traces SET summary = 'corrected' WHERE id = 'tr_ac11111111'").run()
    const network = new MemorySyncNetwork()
    const device = network.device()
    const other = memos()
    mirror(network.device(), other.file).mirror.start()
    const { mirror: started, warn } = mirror(device, home.file)
    started.start()
    await vi.waitFor(() => { expect(summaryOf(other.db, 'tr_ac11111111')).toBe('corrected') })
    home.db.prepare("UPDATE traces SET summary = 'corrected again' WHERE id = 'tr_ac11111111'").run()
    await vi.waitFor(() => { expect(summaryOf(other.db, 'tr_ac11111111')).toBe('corrected again') })
    const entry = (await device.asSync().openDocument(OWNER, 'memory/traces/ac')).doc.getMap<{ $at: Record<string, number> }>('rows').get('["tr_ac11111111"]')
    expect(Object.keys(entry?.$at ?? {})).toEqual(['summary'])
    expect(warn).not.toHaveBeenCalled()
  })

  it('does not bring a memory back that was deleted here while its deletion waited', async () => {
    const { a, b, drainB, deviceB } = await waitingDevice()
    await goOffline(deviceB)
    b.prepare('DELETE FROM traces WHERE id = ?').run('tr_ab11111111')
    insertTrace(a, 'tr_ab22222222', 'another memory')
    await vi.waitFor(() => { expect(a.prepare('SELECT COUNT(*) AS n FROM sync_changes').get()).toEqual({ n: 0 }) })
    deviceB.setState('online')
    await vi.waitFor(() => { expect(summaryOf(b, 'tr_ab22222222')).toBe('another memory') })
    expect(summaryOf(b, 'tr_ab11111111')).toBeUndefined()
    await drainB()
    await vi.waitFor(() => { expect(summaryOf(a, 'tr_ab11111111')).toBeUndefined() })
  })

  it('keeps its own vectors when the other device runs another embedding model', async () => {
    const network = new MemorySyncNetwork()
    const a = network.device()
    const b = network.device()
    const homeA = memos()
    const homeB = memos()
    insertTrace(homeA.db, 'tr_dd44444444', 'vectors', Buffer.from([1, 2, 3, 4]))
    mirror(b, homeB.file, 'model-b').mirror.start()
    mirror(a, homeA.file).mirror.start()
    await vi.waitFor(() => { expect(summaryOf(homeB.db, 'tr_dd44444444')).toBe('vectors') })
    expect(homeB.db.prepare('SELECT vec_summary FROM traces WHERE id = ?').get('tr_dd44444444')).toEqual({ vec_summary: null })
  })

  it('writes nothing when a shard it already applied arrives again', async () => {
    const network = new MemorySyncNetwork()
    const a = network.device()
    const b = network.device()
    const homeA = memos()
    const homeB = memos()
    insertTrace(homeA.db, 'tr_ff66666666', 'stable')
    const mirrorB = mirror(b, homeB.file)
    mirrorB.mirror.start()
    mirror(a, homeA.file).mirror.start()
    await vi.waitFor(() => { expect(summaryOf(homeB.db, 'tr_ff66666666')).toBe('stable') })
    homeB.db.exec('CREATE TABLE writes (n INTEGER); CREATE TRIGGER count_writes AFTER UPDATE ON traces BEGIN INSERT INTO writes VALUES (1); END;')
    mirrorB.mirror.documentChanged('id:memory/traces/ff')
    await new Promise(resolve => setTimeout(resolve, 30))
    expect(homeB.db.prepare('SELECT COUNT(*) AS n FROM writes').get()).toEqual({ n: 0 })
  })

  it('skips rewriting rows whose scalar and Buffer BLOB columns match, and updates when a Buffer BLOB changes', async () => {
    const network = new MemorySyncNetwork()
    const a = network.device()
    const b = network.device()
    const homeA = memos()
    const homeB = memos()
    const initialVector = Buffer.from(new Float32Array([0.25, 0.5, 0.75]).buffer)
    const updatedVector = Buffer.from(new Float32Array([0.5, 0.75, 1.0]).buffer)
    insertTrace(homeA.db, 'tr_fe77777777', 'vector-row', initialVector)
    const appliedTables: string[] = []
    const warn = vi.fn<(message: string) => void>()
    const mirrorB = new MemorySyncMirror(OWNER, homeB.file, b.asSync(), MODEL, TUNING, warn, (table) => { appliedTables.push(table) })
    b.documentChanged = (id) => { mirrorB.documentChanged(id) }
    cleanups.push(() => { void mirrorB.dispose() })
    mirrorB.start()
    mirror(a, homeA.file).mirror.start()

    await vi.waitFor(() => {
      const row = homeB.db.prepare('SELECT vec_summary FROM traces WHERE id = ?').get('tr_fe77777777') as { vec_summary: Buffer | null } | undefined
      expect(row?.vec_summary).toBeInstanceOf(Buffer)
      expect(Buffer.compare(row!.vec_summary!, initialVector)).toBe(0)
    })
    homeB.db.exec('CREATE TABLE writes (n INTEGER); CREATE TRIGGER count_writes AFTER UPDATE ON traces BEGIN INSERT INTO writes VALUES (1); END;')

    const appliedBefore = appliedTables.length
    mirrorB.documentChanged('id:memory/traces/fe')
    await vi.waitFor(() => { expect(appliedTables.length).toBeGreaterThan(appliedBefore) })
    expect(homeB.db.prepare('SELECT COUNT(*) AS n FROM writes').get()).toEqual({ n: 0 })

    homeA.db.prepare('UPDATE traces SET vec_summary = ? WHERE id = ?').run(updatedVector, 'tr_fe77777777')
    await vi.waitFor(() => {
      const row = homeB.db.prepare('SELECT vec_summary FROM traces WHERE id = ?').get('tr_fe77777777') as { vec_summary: Buffer }
      expect(Buffer.compare(row.vec_summary, updatedVector)).toBe(0)
    })
    expect(homeB.db.prepare('SELECT COUNT(*) AS n FROM writes').get()).toEqual({ n: 1 })
    expect(warn).not.toHaveBeenCalled()
  })

  it('seeds existing rows only once per device', async () => {
    const network = new MemorySyncNetwork()
    const home = memos()
    insertTrace(home.db, 'tr_ee55555555', 'seeded')
    const first = mirror(network.device(), home.file)
    first.mirror.start()
    await vi.waitFor(() => { expect(home.db.prepare('SELECT COUNT(*) AS n FROM sync_changes').get()).toEqual({ n: 0 }) })
    void first.mirror.dispose()
    const second = mirror(network.device(), home.file)
    second.mirror.start()
    expect(home.db.prepare("SELECT value FROM sync_state WHERE key = 'seeded'").get()).toEqual({ value: '1' })
    expect(home.db.prepare('SELECT COUNT(*) AS n FROM sync_changes').get()).toEqual({ n: 0 })
  })

  it('reports documents it cannot open or rows it cannot apply, and ignores documents it does not own', async () => {
    const network = new MemorySyncNetwork()
    const home = memos()
    const device = network.device()
    const sync = device.asSync()
    const { warn } = mirror(device, home.file)
    const failing = new MemorySyncMirror(OWNER, home.file, { status: () => sync.status(OWNER), documentId: (owner: string, name: string) => sync.documentId(owner, name), documentVersion: () => undefined, openDocument: () => Promise.reject(new Error('locked')) } as never, MODEL, TUNING, warn)
    cleanups.push(() => { void failing.dispose() })
    failing.documentChanged('id:memory/traces/aa')
    await vi.waitFor(() => { expect(warn).toHaveBeenCalledWith('memory sync: opening memory/traces/aa failed: Error: locked') })
    failing.documentChanged('id:settings/account')

    const handle = await sync.openDocument(OWNER, 'memory/traces/zz')
    handle.doc.getMap('rows').set('["tr_zz99999999"]', { id: 'tr_zz99999999', episode_id: 'e', session_id: 's', ts: 'not a number', user_text: '', agent_text: '', turn_id: 1 })
    const own = new MemorySyncMirror(OWNER, home.file, sync, MODEL, TUNING, warn)
    cleanups.push(() => { void own.dispose() })
    own.documentChanged('id:memory/traces/zz')
    own.documentChanged('id:memory/traces/zz')
    await vi.waitFor(() => { expect(warn).toHaveBeenCalledWith(expect.stringMatching(/^memory sync: applying memory\/traces\/zz failed/)) })
    await failing.drain()
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/^memory sync: publishing changes failed/))
  })

  it('withdraws the forget marks of a session it holds again, once per device', async () => {
    const network = new MemorySyncNetwork()
    const a = network.device()
    const b = network.device()
    const homeA = memos()
    const homeB = memos()
    insertTrace(homeA.db, 'tr_dd44444444', 'the user plays the cello')
    const first = mirror(b, homeB.file)
    first.mirror.start()
    mirror(a, homeA.file).mirror.start()
    await vi.waitFor(() => { expect(summaryOf(homeB.db, 'tr_dd44444444')).toBe('the user plays the cello') })
    await first.mirror.dispose()

    // Device A forgets the session while device B is away; device B holds its rows again from a backup.
    const forget = (): void => {
      homeA.db.prepare("DELETE FROM traces WHERE session_id = '11111111-aaaa'").run()
      homeA.db.prepare("DELETE FROM episodes WHERE session_id = '11111111-aaaa'").run()
      homeA.db.prepare("DELETE FROM sessions WHERE id = '11111111-aaaa'").run()
    }
    forget()
    await new Promise(resolve => setTimeout(resolve, 60))

    const restored = mirror(b, homeB.file, MODEL, { ...TUNING, withdrawForgotten: ['11111111-aaaa'] })
    restored.mirror.start()
    // The trace and its session row arrive in separate pulls, so both are awaited.
    await vi.waitFor(() => {
      expect(summaryOf(homeA.db, 'tr_dd44444444')).toBe('the user plays the cello')
      expect(homeA.db.prepare("SELECT id FROM sessions WHERE id = '11111111-aaaa'").all()).toHaveLength(1)
    }, { timeout: 10_000 })
    expect(summaryOf(homeB.db, 'tr_dd44444444')).toBe('the user plays the cello')
    expect(restored.warn).toHaveBeenCalledWith(expect.stringContaining('withdrew the forget marks of 3 rows of 1 sessions'))
    await restored.mirror.dispose()

    // Forgetting it again stands: device B already withdrew this session.
    forget()
    await new Promise(resolve => setTimeout(resolve, 60))
    mirror(b, homeB.file, MODEL, { ...TUNING, withdrawForgotten: ['11111111-aaaa'] }).mirror.start()
    await vi.waitFor(() => { expect(summaryOf(homeB.db, 'tr_dd44444444')).toBeUndefined() })
    expect(summaryOf(homeA.db, 'tr_dd44444444')).toBeUndefined()
  })
})
