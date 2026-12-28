/**
 * The full-text index behind the Created page's quick search: one SQLite FTS5 document per artifact, holding what it
 * is called, where it came from in its conversation, and its own text. The index is derived from the Session logs and
 * the files, kept in its own database file, and rebuilt when its schema changes; a Session is indexed again whenever
 * its stored revision moves.
 * @module @aeven/host-artifacts/search
 */

import { mkdir } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'

/** Format of the index; a database of another version is emptied and rebuilt from the logs. */
const SCHEMA_VERSION = 5

/** The format without `doc_meta`; its documents stay, and `doc_meta` is filled from them. */
const VERSION_WITHOUT_META = 4

/** Maximum SQLite bind parameters per batched `IN (...)` query. */
const SESSION_BATCH = 500

/** Relative weight of each column in ranking: the name and title count most, the file's own text least. */
const RANK_WEIGHTS = { name: 10, title: 8, context: 2, content: 1 } as const

/** One artifact as the index holds it. */
export interface SearchDocument {
  /** The artifact's id. */
  readonly artifact: string
  /** The Session that made it. */
  readonly session: string
  /** The Session's account. */
  readonly owner: string | undefined
  /** The Session's shared project, when shared. */
  readonly project?: string | undefined
  /** File name and the names of its nearest folders. */
  readonly name: string
  /** The title its card shows. */
  readonly title: string
  /** The conversation's title and the messages of the turn that made it. */
  readonly context: string
  /** The file's own text, when it has any. */
  readonly content: string
}

/** One search hit, best first. */
export interface SearchHit {
  readonly artifact: string
  readonly owner: string | undefined
  readonly project: string | undefined
}

/**
 * The FTS5 query for what a reader typed: every word must appear, and the last one may be the start of a word, since
 * the reader may still be typing it.
 * @param query - the typed text.
 * @returns the MATCH expression, or undefined when the text holds no word.
 */
export function matchExpression(query: string): string | undefined {
  const words = query.normalize('NFKC').split(/[\s"]+/u).filter(word => /[\p{L}\p{N}]/u.test(word))
  if (words.length === 0) return undefined
  return words.map((word, index) => `"${word}"${index === words.length - 1 ? '*' : ''}`).join(' ')
}

/** A block an app adds to a message for the model, such as remembered facts or runtime context, which the reader never wrote. */
const INJECTED_BLOCK = /<([a-z][\w-]*)\b[^>]*>[\s\S]*?<\/\1\s*>/giu

/**
 * A message's text as the reader and the model exchanged it, without the blocks added for the model.
 * @param text - a message's text.
 * @returns the text with injected blocks, trace markers and runs of whitespace removed.
 */
export function readableText(text: string): string {
  return text.replace(INJECTED_BLOCK, ' ').replace(/\[trace:[^\]]*\]/gu, ' ').replace(/\s+/gu, ' ').trim()
}

/**
 * Run writes in one transaction.
 * @param db - the index database.
 * @param write - synchronous writes; a throw undoes every one.
 */
function transact(db: DatabaseSync, write: () => void): void {
  db.exec('BEGIN')
  try {
    write()
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

/**
 * Delete one Session's documents.
 * @param db - the index database, inside a transaction.
 * @param session - the Session.
 */
function deleteDocuments(db: DatabaseSync, session: string): void {
  db.prepare('DELETE FROM docs WHERE rowid IN (SELECT doc_rowid FROM doc_meta WHERE session = ?)').run(session)
  db.prepare('DELETE FROM doc_meta WHERE session = ?').run(session)
}

/** The FTS5 index in its own SQLite database. */
export class SearchIndex {
  private opened: Promise<DatabaseSync> | undefined

  /** @param file - the database file, created with its folder on first use, or `:memory:`. */
  constructor(private readonly file: string) {}

  /** Open the database once, emptying it when it holds another schema version. */
  private open(): Promise<DatabaseSync> {
    this.opened ??= (async () => {
      if (this.file !== ':memory:') await mkdir(dirname(this.file), { recursive: true, mode: 0o700 })
      const { DatabaseSync } = await import('node:sqlite')
      const db = new DatabaseSync(this.file)
      db.exec('PRAGMA journal_mode = WAL')
      // The index rebuilds from the logs, so a commit need not wait for the disk.
      db.exec('PRAGMA synchronous = NORMAL')
      const { user_version: version } = db.prepare('PRAGMA user_version').get() as { user_version: number }
      if (version !== SCHEMA_VERSION) {
        db.exec('DROP TABLE IF EXISTS doc_meta')
        if (version !== VERSION_WITHOUT_META) {
          db.exec('DROP TABLE IF EXISTS docs; DROP TABLE IF EXISTS sessions; DROP TABLE IF EXISTS texts')
        }
      }
      // FTS5 finds a document by its words or its rowid only. `doc_meta` finds a Session's rowids by index and says whose
      // a hit is without reading the document's text.
      db.exec(`
        CREATE VIRTUAL TABLE IF NOT EXISTS docs USING fts5(
          name, title, context, content, artifact UNINDEXED, session UNINDEXED, owner UNINDEXED, project UNINDEXED,
          tokenize = "unicode61 remove_diacritics 2"
        );
        CREATE TABLE IF NOT EXISTS sessions (session TEXT PRIMARY KEY, revision TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS texts (key TEXT PRIMARY KEY, text TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS doc_meta (
          doc_rowid INTEGER PRIMARY KEY, session TEXT NOT NULL, artifact TEXT NOT NULL, owner TEXT, project TEXT
        );
        CREATE INDEX IF NOT EXISTS doc_meta_session ON doc_meta (session);
      `)
      if (version !== SCHEMA_VERSION) {
        transact(db, () => {
          db.exec('INSERT INTO doc_meta (doc_rowid, session, artifact, owner, project) SELECT rowid, session, artifact, owner, project FROM docs')
          db.exec(`PRAGMA user_version = ${String(SCHEMA_VERSION)}`)
        })
      }
      return db
    })()
    // A failed open is tried again on the next call.
    this.opened.catch(() => { this.opened = undefined })
    return this.opened
  }

  /**
   * The stored revision each indexed Session was indexed at.
   * @returns revisions by Session id.
   */
  async revisions(): Promise<Map<string, string>> {
    const db = await this.open()
    const rows = db.prepare('SELECT session, revision FROM sessions').all() as Array<{ session: string; revision: string }>
    return new Map(rows.map(row => [row.session, row.revision]))
  }

  /**
   * Read one Session's indexed revision, without reading the other Sessions' rows.
   * @param session - a Session.
   * @returns the revision its documents were built from, or undefined when it is not indexed.
   */
  async revision(session: string): Promise<string | undefined> {
    const db = await this.open()
    const row = db.prepare('SELECT revision FROM sessions WHERE session = ?').get(session) as { revision: string } | undefined
    return row?.revision
  }

  /**
   * Replace one Session's documents, in one transaction.
   * @param session - the Session.
   * @param revision - the stored revision the documents were built from.
   * @param documents - the Session's artifacts.
   */
  async replace(session: string, revision: string, documents: readonly SearchDocument[]): Promise<void> {
    const db = await this.open()
    const insert = db.prepare('INSERT INTO docs (name, title, context, content, artifact, session, owner, project) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    const meta = db.prepare('INSERT INTO doc_meta (doc_rowid, session, artifact, owner, project) VALUES (?, ?, ?, ?, ?)')
    transact(db, () => {
      deleteDocuments(db, session)
      for (const doc of documents) {
        const { lastInsertRowid } = insert.run(
          doc.name, doc.title, doc.context, doc.content, doc.artifact, doc.session, doc.owner ?? null, doc.project ?? null,
        )
        meta.run(lastInsertRowid, doc.session, doc.artifact, doc.owner ?? null, doc.project ?? null)
      }
      db.prepare('INSERT INTO sessions (session, revision) VALUES (?, ?) ON CONFLICT (session) DO UPDATE SET revision = excluded.revision')
        .run(session, revision)
    })
  }

  /**
   * Forget a Session gone from storage, in one transaction.
   * @param session - the Session.
   */
  async remove(session: string): Promise<void> {
    const db = await this.open()
    transact(db, () => {
      deleteDocuments(db, session)
      db.prepare('DELETE FROM sessions WHERE session = ?').run(session)
    })
  }

  /**
   * A file's text read earlier, so a Session indexed again does not read or extract an unchanged file twice.
   * @param key - the file version's key.
   * @returns the text, or undefined when none is kept.
   */
  async text(key: string): Promise<string | undefined> {
    const db = await this.open()
    const row = db.prepare('SELECT text FROM texts WHERE key = ?').get(key) as { text: string } | undefined
    return row?.text
  }

  /**
   * Keep a file version's text.
   * @param key - the file version's key.
   * @param text - its text, possibly empty for a file with none.
   */
  async keepText(key: string, text: string): Promise<void> {
    const db = await this.open()
    db.prepare('INSERT INTO texts (key, text) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET text = excluded.text').run(key, text)
  }

  /**
   * The artifacts whose name, title, conversation context or own text match an expression, best first. The limit
   * counts only hits the reader may read: on a Host that stores several accounts, another account's matches never
   * take a place from the reader's own.
   * @param match - an expression from {@link matchExpression}.
   * @param limit - the most hits returned.
   * @param readable - whether the reader may read the files of an owner's Sessions.
   * @returns the hits, with the Session that made each.
   */
  async search(
    match: string, limit: number, readable: (hit: { owner: string | undefined; project: string | undefined }) => boolean,
  ): Promise<Array<SearchHit & { readonly session: string }>> {
    const db = await this.open()
    const { name, title, context, content } = RANK_WEIGHTS
    const rows = db.prepare(
      `SELECT m.artifact, m.owner, m.project, m.session FROM docs JOIN doc_meta AS m ON m.doc_rowid = docs.rowid
       WHERE docs MATCH ? ORDER BY bm25(docs, ${String(name)}, ${String(title)}, ${String(context)}, ${String(content)})`,
    ).iterate(match) as Iterable<{ artifact: string; owner: string | null; project: string | null; session: string }>
    const hits: Array<SearchHit & { readonly session: string }> = []
    for (const row of rows) {
      if (hits.length >= limit) break
      const owner = row.owner ?? undefined
      const project = row.project ?? undefined
      if (readable({ owner, project })) hits.push({ artifact: row.artifact, owner, project, session: row.session })
    }
    return hits
  }

  /**
   * The artifacts of some Sessions, newest first within each.
   * @param sessions - the Sessions.
   * @returns each Session's artifact ids, with their owner and project.
   */
  async artifactsOf(sessions: readonly string[]): Promise<Map<string, SearchHit[]>> {
    const found = new Map<string, SearchHit[]>()
    if (sessions.length === 0) return found
    for (const session of sessions) found.set(session, [])
    const unique = [...found.keys()]
    const db = await this.open()
    for (let offset = 0; offset < unique.length; offset += SESSION_BATCH) {
      const batch = unique.slice(offset, offset + SESSION_BATCH)
      const placeholders = batch.map(() => '?').join(', ')
      const rows = db.prepare(
        `SELECT session, artifact, owner, project FROM doc_meta WHERE session IN (${placeholders}) ORDER BY doc_rowid`,
      ).all(...batch) as Array<{ session: string; artifact: string; owner: string | null; project: string | null }>
      for (const row of rows) {
        found.get(row.session)?.push({
          artifact: row.artifact,
          owner: row.owner ?? undefined,
          project: row.project ?? undefined,
        })
      }
    }
    return found
  }

  /** Close the database. */
  async close(): Promise<void> {
    const opened = this.opened
    this.opened = undefined
    if (opened !== undefined) (await opened.catch(() => undefined))?.close()
  }
}
