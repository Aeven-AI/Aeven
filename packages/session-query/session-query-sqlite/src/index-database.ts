/** The derived index database: its connection and every statement run against it. Only the index worker opens one. */

import type { DatabaseSync } from 'node:sqlite'
import { deflateRawSync } from 'node:zlib'
import type { SessionHeader } from '@aeven/session'
import type { SessionEventSearchDocument } from '@aeven/session-query'
import { type JournalMode, openSearchDatabase } from './schema.ts'
import {
  CJK_RUN,
  FTS_HIGHLIGHT_END,
  FTS_HIGHLIGHT_START,
  makeSnippet,
  mergedSpanCount,
  sanitizeFtsText,
  tokenMatchExpression,
  withCjkBreaks,
  withoutCjkBreaks,
} from './text.ts'

/**
 * FTS5 pages one compaction step merges. On an index five times its compact size a step took at most 186 ms; the step
 * is a work quantum that bounds how long a search waits for the worker, not a deployment choice.
 */
const COMPACTION_MERGE_PAGES = 500

/** How to open the index and shape its results. */
export interface IndexOptions {
  /** Dedicated derived-index path or `:memory:`. */
  readonly path: string
  readonly journalMode: JournalMode
  /** Milliseconds a statement waits for another process's write lock. */
  readonly busyTimeout: number
  /** Shortest final query token that also matches as a prefix; `0` disables prefix matching. */
  readonly prefixMinChars: number
  /** Maximum snippet length in Unicode code points. */
  readonly snippetChars: number
}

/** One session's index body. */
export interface IndexedSession {
  readonly header: SessionHeader
  readonly inheritedEventCount: number
  readonly documents: readonly SessionEventSearchDocument[]
}

/** A live session's new state: a full replacement, or the documents its log grew by. */
export interface LiveChange extends IndexedSession {
  /** Identity stamp of the header and inherited cut. */
  readonly fingerprint: string
  /** Log length this change covers. */
  readonly seq: number
  /** First seq of `documents` when they extend the indexed row; absent for a full replacement. */
  readonly appendFrom?: number
  /** Surface of every seq, present for an append that added events. */
  readonly surfaces?: ReadonlyMap<number, string>
  /** Whether the session also has a stored log. */
  readonly persisted: boolean
}

/** Index writes committed together. */
export interface IndexChanges {
  /** Stored sessions that no longer exist. */
  readonly persistedDeletes: readonly string[]
  /** Live sessions that no longer exist. */
  readonly liveDeletes: readonly string[]
  readonly live: readonly LiveChange[]
  /** Newest generation this process gave a live row. */
  readonly localGeneration: number
}

/** What a write left behind. */
export interface WriteResult {
  /** Newest generation the write assigned. */
  readonly generation: number
  /** Persisted documents deleted since the last compaction, as a share of the indexed ones. */
  readonly deletedShare: number
}

/** Identity of one indexed stored session. */
export interface IndexedPersistedRow {
  id: string
  revision: string
  generation: number
}

/** Identity of one indexed live session. */
export interface IndexedLiveRow {
  id: string
  fingerprint: string
  indexed_seq: number
  persisted: number
  generation: number
}

/** Header columns of an indexed session. */
export interface SessionHeaderRow {
  session_id: string
  version: number
  created_at: number
  cwd: string | null
  parent_session: string | null
  seed_length: number | null
  delegation_depth: number | null
  agent_preset: string | null
  owner: string | null
  project: string | null
}

/** One search hit with its session's header columns. */
export interface SearchRow extends SessionHeaderRow {
  live: number
  persisted: number
  seq: number
  type: string
  time: number
  surface: string
  snippet: string
}

/** The indexed session a within-session search reads. */
export interface TargetRow extends SessionHeaderRow {
  source: 'persisted' | 'live'
  generation: number
}

/** One search over the indexed documents, its filters compiled to SQL. */
export interface DocumentSearch {
  readonly query: string
  /** Whether stored sessions count: false while no persistence service is mounted. */
  readonly persistenceVisible: boolean
  /** Parameterized filter over the combined document columns, without `WHERE`. */
  readonly where: string
  readonly whereParams: readonly (string | number)[]
  readonly scope: CandidateScope | undefined
  /** Keep each session's strongest event, or every event. */
  readonly partitionBySession: boolean
  readonly limit: number
  readonly offset: number
}

/**
 * The owners and shared projects, or the single session, a search is limited to, used to prune candidates before
 * counting.
 */
export type CandidateScope =
  | { readonly kind: 'owners'; readonly owners: readonly string[]; readonly projects: readonly string[] }
  | { readonly kind: 'session'; readonly sessionId: string }

/** A query's tokens in order, and per token the CJK run it came from, or -1 outside any run. */
interface QueryTokens {
  readonly tokens: readonly string[]
  readonly phrases: readonly number[]
}

/** The index of one path. Every method runs its statements to completion before returning. */
export class IndexDatabase {
  private readonly db: DatabaseSync
  private readonly options: IndexOptions

  private constructor(db: DatabaseSync, options: IndexOptions) {
    this.db = db
    this.options = options
  }

  /**
   * Open, validate, and initialize the index.
   * @param options - the path and the result limits.
   * @returns the open index, owned by the caller.
   */
  static async open(options: IndexOptions): Promise<IndexDatabase> {
    return new IndexDatabase(await openSearchDatabase(options.path, options.journalMode, options.busyTimeout), options)
  }

  /** Close the connection; its live rows are lost. */
  close(): void {
    this.db.close()
  }

  /**
   * Read which sessions are indexed.
   * @returns the identity of every indexed session.
   */
  rows(): { persisted: IndexedPersistedRow[]; live: IndexedLiveRow[] } {
    return {
      persisted: this.db.prepare(
        'SELECT id, revision, generation FROM persisted_sessions',
      ).all() as unknown as IndexedPersistedRow[],
      live: this.db.prepare(
        'SELECT id, fingerprint, indexed_seq, persisted, generation FROM temp.live_sessions',
      ).all() as unknown as IndexedLiveRow[],
    }
  }

  /**
   * Index one stored revision in its own transaction.
   * @param entry - the session's header and documents.
   * @param revision - the stored revision they were read from.
   * @returns the generation the session was indexed under.
   */
  commit(entry: IndexedSession, revision: string): WriteResult {
    let generation = 0
    this.transaction(() => {
      generation = this.generation() + 1
      this.replacePersistedSession(entry, revision, generation)
      this.db.prepare('UPDATE search_state SET global_generation = ? WHERE singleton = 1').run(generation)
    })
    return { generation, deletedShare: this.deletedShare() }
  }

  /**
   * Apply deletions and live changes in one transaction.
   * @param changes - the sessions to remove and the live sessions to bring up to date.
   * @returns the newest generation given to a live row.
   */
  apply(changes: IndexChanges): WriteResult {
    let generation = changes.localGeneration
    this.transaction(() => {
      let main = this.generation()
      if (changes.persistedDeletes.length > 0) {
        main += 1
        for (const id of changes.persistedDeletes) this.deleteSession('persisted', id)
        this.db.prepare('UPDATE search_state SET global_generation = ? WHERE singleton = 1').run(main)
      }
      for (const id of changes.liveDeletes) this.deleteSession('live', id)
      for (const entry of changes.live) {
        generation = Math.max(generation, main) + 1
        this.replaceLiveSession(entry, generation)
      }
    })
    return { generation, deletedShare: this.deletedShare() }
  }

  /**
   * Find the indexed session a within-session search reads; a live row shadows the stored one.
   * @param sessionId - the session.
   * @param persistenceVisible - whether stored sessions count.
   * @returns its header columns and generation, or `undefined` when it is not indexed.
   */
  target(sessionId: string, persistenceVisible: boolean): TargetRow | undefined {
    const read = (source: 'persisted' | 'live', table: string): TargetRow | undefined => this.db.prepare(
      `SELECT
        '${source}' AS source,
        id AS session_id, version, created_at, cwd, parent_session, seed_length, delegation_depth, agent_preset, owner, project, generation
      FROM ${table}
      WHERE id = ?`,
    ).get(sessionId) as TargetRow | undefined
    return read('live', 'temp.live_sessions') ?? (persistenceVisible ? read('persisted', 'persisted_sessions') : undefined)
  }

  private deletedShare(): number {
    const { deleted, indexed } = this.db.prepare(
      'SELECT deleted_documents AS deleted, indexed_documents AS indexed FROM search_state WHERE singleton = 1',
    ).get() as { deleted: number; indexed: number }
    return deleted / Math.max(indexed, 1)
  }

  /** Remove one session's rows; FTS rows are addressed through the indexed meta table. */
  private deleteSession(source: 'persisted' | 'live', id: string): void {
    const { db } = this
    if (source === 'persisted') {
      // An external-content FTS5 table removes a row's tokens only when given the text it indexed.
      db.prepare(`
        INSERT INTO persisted_docs(persisted_docs, rowid, text)
        SELECT 'delete', c.doc_rowid, c.text FROM persisted_doc_content AS c
        JOIN persisted_doc_meta AS m ON m.doc_rowid = c.doc_rowid WHERE m.session_id = ?
      `).run(id)
      db.prepare('DELETE FROM persisted_doc_texts WHERE doc_rowid IN (SELECT doc_rowid FROM persisted_doc_meta WHERE session_id = ?)').run(id)
      const { changes } = db.prepare('DELETE FROM persisted_doc_meta WHERE session_id = ?').run(id)
      db.prepare(`
        UPDATE search_state SET indexed_documents = indexed_documents - ?1, deleted_documents = deleted_documents + ?1
        WHERE singleton = 1
      `).run(Number(changes))
      db.prepare('DELETE FROM persisted_sessions WHERE id = ?').run(id)
    } else {
      db.prepare('DELETE FROM temp.live_docs WHERE rowid IN (SELECT doc_rowid FROM temp.live_doc_meta WHERE session_id = ?)').run(id)
      db.prepare('DELETE FROM temp.live_doc_meta WHERE session_id = ?').run(id)
      db.prepare('DELETE FROM temp.live_sessions WHERE id = ?').run(id)
    }
  }

  private replacePersistedSession(
    entry: IndexedSession,
    revision: string,
    generation: number,
  ): void {
    this.deleteSession('persisted', entry.header.id)
    this.db.prepare(`
      INSERT INTO persisted_sessions
        (id, version, created_at, cwd, parent_session, seed_length, delegation_depth, agent_preset, owner, project, revision, generation)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      ...headerBindings(entry.header, entry.inheritedEventCount),
      revision,
      generation,
    )
    this.insertDocuments('persisted', entry.documents)
  }

  /**
   * Bring one live row up to its observation: a full replacement, or for an
   * append, the new tail's documents plus any surface an append reclassified.
   */
  private replaceLiveSession(entry: LiveChange, generation: number): void {
    const { db } = this
    if (entry.appendFrom === undefined) {
      this.deleteSession('live', entry.header.id)
      db.prepare(`
        INSERT INTO temp.live_sessions
          (id, version, created_at, cwd, parent_session, seed_length, delegation_depth, agent_preset, owner, project, fingerprint, indexed_seq, persisted, generation)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        ...headerBindings(entry.header, entry.inheritedEventCount),
        entry.fingerprint,
        entry.seq,
        entry.persisted ? 1 : 0,
        generation,
      )
    } else {
      db.prepare(
        'UPDATE temp.live_sessions SET indexed_seq = ?, persisted = ?, generation = ? WHERE id = ?',
      ).run(entry.seq, entry.persisted ? 1 : 0, generation, entry.header.id)
      if (entry.surfaces !== undefined) this.updateLiveSurfaces(entry.header.id, entry.surfaces)
    }
    this.insertDocuments('live', entry.documents)
  }

  /** Rewrite the surface of indexed live documents an append reclassified. */
  private updateLiveSurfaces(id: string, surfaces: ReadonlyMap<number, string>): void {
    const { db } = this
    const rows = db.prepare(
      'SELECT doc_rowid, seq, surface FROM temp.live_doc_meta WHERE session_id = ?',
    ).all(id) as unknown as Array<{ doc_rowid: number; seq: number; surface: string }>
    const update = db.prepare('UPDATE temp.live_doc_meta SET surface = ? WHERE doc_rowid = ?')
    for (const row of rows) {
      const surface = surfaces.get(row.seq)
      if (surface !== undefined && surface !== row.surface) update.run(surface, row.doc_rowid)
    }
  }

  /**
   * Insert FTS text rows and their metadata rows, linked by FTS rowid. A persisted document's indexed text is stored
   * deflated in `persisted_doc_texts` under the same rowid, which the external-content FTS table reads through its view.
   */
  private insertDocuments(source: 'persisted' | 'live', documents: readonly SessionEventSearchDocument[]): void {
    const { db } = this
    const store = db.prepare('INSERT INTO persisted_doc_texts (deflated) VALUES (?)')
    const index = db.prepare('INSERT INTO persisted_docs (rowid, text) VALUES (?, ?)')
    const live = db.prepare('INSERT INTO temp.live_docs (text) VALUES (?)')
    const meta = db.prepare(`
      INSERT INTO ${source === 'persisted' ? 'persisted_doc_meta' : 'temp.live_doc_meta'}
        (doc_rowid, session_id, seq, type, time, surface, codepoint_length)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `)
    if (source === 'persisted' && documents.length > 0) {
      db.prepare('UPDATE search_state SET indexed_documents = indexed_documents + ? WHERE singleton = 1').run(documents.length)
    }
    for (const document of documents) {
      const text = sanitizeFtsText(document.text)
      const indexed = withCjkBreaks(text)
      let rowid: number
      if (source === 'persisted') {
        rowid = Number(store.run(deflateRawSync(indexed)).lastInsertRowid)
        index.run(rowid, indexed)
      } else {
        rowid = Number(live.run(indexed).lastInsertRowid)
      }
      meta.run(
        rowid,
        document.sessionId,
        document.seq,
        document.type,
        document.time,
        document.surface,
        Array.from(text).length,
      )
    }
  }

  /**
   * Tokenize a normalized query with the same rules as the index. Each run of CJK characters is tokenized apart and
   * recorded as one phrase, so the match expression requires its characters adjacent and in order.
   */
  private queryTokens(query: string): QueryTokens {
    const { db } = this
    const clear = db.prepare('DELETE FROM temp.query_probe')
    const insert = db.prepare('INSERT INTO temp.query_probe(text) VALUES (?)')
    const terms = db.prepare('SELECT term FROM temp.query_probe_inst ORDER BY offset')
    const tokens: string[] = []
    const phrases: number[] = []
    const probe = (text: string, phrase: number): void => {
      if (text === '') return
      clear.run()
      insert.run(withCjkBreaks(text))
      for (const row of terms.all() as unknown as Array<{ term: string }>) {
        tokens.push(row.term)
        phrases.push(phrase)
      }
    }
    let cursor = 0
    let phrase = 0
    for (const run of query.matchAll(CJK_RUN)) {
      probe(query.slice(cursor, run.index), -1)
      probe(run[0], phrase)
      phrase += 1
      cursor = run.index + run[0].length
    }
    probe(query.slice(cursor), -1)
    return { tokens, phrases }
  }

  /**
   * Fill `temp.match_counts` with every document holding all query tokens, in any order.
   *
   * `match_count` is the number of token instances the document holds; `phrase_count` is the number of merged
   * exact-phrase spans, so documents with the tokens adjacent and in order rank first. The final token also matches
   * as a prefix once it reaches `prefixMinChars`. Both counts come from the token index and compare across the
   * persisted and live tables.
   */
  private fillMatchCounts(query: QueryTokens, scope: CandidateScope | undefined): void {
    const { tokens } = query
    const { db } = this
    db.prepare('DELETE FROM temp.match_counts').run()
    db.prepare('DELETE FROM temp.term_hits').run()
    const last = tokens.length - 1
    const prefix = this.isPrefixToken(tokens[last] as string)
    const expression = tokenMatchExpression(tokens, query.phrases, () => prefix)
    const sources = [
      ['persisted', 'persisted_docs', 'persisted_docs', 'persisted_docs_inst'],
      ['live', 'temp.live_docs', 'live_docs', 'temp.live_docs_inst'],
    ] as const
    for (const [source, table, name, vocab] of sources) {
      // FTS5 intersects the token doclists to find the documents holding every token; the instance vocabulary then
      // counts hits only for those candidates.
      db.prepare('DELETE FROM temp.match_candidates').run()
      db.prepare(`INSERT INTO temp.match_candidates(doc) SELECT rowid FROM ${table} WHERE ${name} MATCH ?`).run(expression)
      this.pruneCandidates(source, scope)
      const exact = db.prepare(`
        INSERT INTO temp.term_hits(position, source, doc, hits)
        SELECT ?, ?, i.doc, COUNT(*) FROM ${vocab} AS i JOIN temp.match_candidates AS c ON c.doc = i.doc
        WHERE i.term = ? AND i.col = 'text' GROUP BY i.doc
      `)
      // The vocabulary orders terms by byte, so every term starting with the token sorts below token + U+10FFFF.
      const ranged = db.prepare(`
        INSERT INTO temp.term_hits(position, source, doc, hits)
        SELECT ?, ?, i.doc, COUNT(*) FROM ${vocab} AS i JOIN temp.match_candidates AS c ON c.doc = i.doc
        WHERE i.term >= ? AND i.term < ? AND i.col = 'text' GROUP BY i.doc
      `)
      tokens.forEach((token, position) => {
        if (position === last && prefix) ranged.run(position, source, token, `${token}\u{10FFFF}`)
        else exact.run(position, source, token)
      })
      db.prepare(`
        INSERT INTO temp.match_counts(source, doc_rowid, phrase_count, match_count)
        SELECT ?, doc, 0, SUM(hits) FROM temp.term_hits WHERE source = ? GROUP BY doc
        HAVING COUNT(DISTINCT position) = ?
      `).run(source, source, tokens.length)
    }
    if (tokens.length === 1) {
      db.prepare('UPDATE temp.match_counts SET phrase_count = match_count').run()
      return
    }
    const update = db.prepare(
      'UPDATE temp.match_counts SET phrase_count = ? WHERE source = ? AND doc_rowid = ?',
    )
    const write = (source: 'persisted' | 'live', starts: readonly PhraseStart[]): void => {
      let doc = -1
      let offsets: number[] = []
      const flush = (): void => {
        if (doc === -1) return
        update.run(mergedSpanCount(offsets, tokens.length), source, doc)
      }
      for (const start of starts) {
        if (start.doc !== doc) {
          flush()
          doc = start.doc
          offsets = []
        }
        offsets.push(start.offset)
      }
      flush()
    }
    write('persisted', this.phraseStarts('persisted_docs_inst', tokens, prefix))
    write('live', this.phraseStarts('temp.live_docs_inst', tokens, prefix))
  }

  /**
   * Drop candidates outside the request's owner or session scope before their hits are counted. The rank query
   * applies the same filter again, so pruning only saves work.
   *
   * @param source - which document table the candidates came from.
   * @param scope - the owners or the one session the request is limited to.
   */
  private pruneCandidates(source: 'persisted' | 'live', scope: CandidateScope | undefined): void {
    if (scope === undefined) return
    const meta = source === 'persisted' ? 'persisted_doc_meta' : 'temp.live_doc_meta'
    const sessions = source === 'persisted' ? 'persisted_sessions' : 'temp.live_sessions'
    const { db } = this
    if (scope.kind === 'session') {
      db.prepare(`
        DELETE FROM temp.match_candidates WHERE NOT EXISTS (
          SELECT 1 FROM ${meta} AS m WHERE m.doc_rowid = temp.match_candidates.doc AND m.session_id = ?
        )
      `).run(scope.sessionId)
      return
    }
    db.prepare(`
      DELETE FROM temp.match_candidates WHERE NOT EXISTS (
        SELECT 1 FROM ${meta} AS m JOIN ${sessions} AS s ON s.id = m.session_id
        WHERE m.doc_rowid = temp.match_candidates.doc
          AND (s.owner IN (SELECT value FROM json_each(?)) OR s.project IN (SELECT value FROM json_each(?)))
      )
    `).run(JSON.stringify(scope.owners), JSON.stringify(scope.projects))
  }

  /** Whether the final query token also matches longer tokens it begins. */
  private isPrefixToken(token: string): boolean {
    return this.options.prefixMinChars > 0 && Array.from(token).length >= this.options.prefixMinChars
  }

  /**
   * Phrase start positions, ordered by document then token offset.
   *
   * Each later token's instances are read once into a keyed temp table, and
   * the first token's instances probe it. Joining the vocabulary table to
   * itself instead rescans a whole token instance list for every outer row.
   *
   * @param vocab - the instance vocabulary of the document table.
   * @param tokens - the query tokens, in order.
   * @param lastIsPrefix - whether the final token also matches the longer tokens it begins.
   * @returns phrase starts, by document then offset.
   */
  private phraseStarts(vocab: string, tokens: readonly string[], lastIsPrefix: boolean): PhraseStart[] {
    const { db } = this
    db.prepare('DELETE FROM temp.phrase_terms').run()
    const fill = db.prepare(`
      INSERT OR IGNORE INTO temp.phrase_terms(position, doc, token_offset)
      SELECT ?, doc, offset FROM ${vocab} WHERE term = ? AND col = 'text'
    `)
    const fillPrefix = db.prepare(`
      INSERT OR IGNORE INTO temp.phrase_terms(position, doc, token_offset)
      SELECT ?, doc, offset FROM ${vocab} WHERE term >= ? AND term < ? AND col = 'text'
    `)
    const joins: string[] = []
    for (let index = 1; index < tokens.length; index += 1) {
      const token = tokens[index] as string
      if (index === tokens.length - 1 && lastIsPrefix) fillPrefix.run(index, token, `${token}\u{10FFFF}`)
      else fill.run(index, token)
      const alias = `t${index}`
      // CROSS JOIN keeps the vocabulary scan as the outer loop.
      joins.push(
        `CROSS JOIN temp.phrase_terms ${alias} ON ${alias}.position = ${index} AND ${alias}.doc = i0.doc AND ${alias}.token_offset = i0.offset + ${index}`,
      )
    }
    const rows = db.prepare(`
      SELECT i0.doc AS doc, i0.offset AS token_offset
      FROM ${vocab} i0
      ${joins.join('\n')}
      WHERE i0.term = ? AND i0.col = 'text'
      ORDER BY i0.doc, i0.offset
    `).all(tokens[0] as string) as unknown as Array<{ doc: number; token_offset: number }>
    return rows.map(row => ({ doc: row.doc, offset: row.token_offset }))
  }

  /** Highlight one page of already-ranked documents. */
  private attachSnippets(rows: readonly RankedDocument[], query: string): SearchRow[] {
    const marked = new Map<string, string>()
    const remember = (source: 'persisted' | 'live', texts: ReadonlyMap<number, string>): void => {
      for (const [rowid, text] of texts) marked.set(`${source}:${rowid}`, text)
    }
    remember('persisted', this.highlight(
      'persisted_docs',
      rows.filter(row => row.source === 'persisted').map(row => row.doc_rowid),
      query,
    ))
    remember('live', this.highlight(
      'live_docs',
      rows.filter(row => row.source === 'live').map(row => row.doc_rowid),
      query,
    ))
    return rows.map((row) => {
      const markedText = marked.get(`${row.source}:${row.doc_rowid}`)
      // Rank and highlight read the same rows in one request.
      /* v8 ignore next -- a token hit is still present when its page is highlighted */
      return { ...row, snippet: markedText === undefined ? '' : makeSnippet(markedText, this.options.snippetChars) }
    })
  }

  /**
   * Highlight specific FTS rows for the quoted query.
   * @param table - `persisted_docs` or the TEMP name `live_docs`.
   * @param rowids - ranked document ids from that table.
   * @param query - normalized caller query.
   * @returns highlighted text keyed by rowid.
   */
  private highlight(table: 'persisted_docs' | 'live_docs', rowids: readonly number[], query: string): Map<number, string> {
    const marked = new Map<number, string>()
    if (rowids.length === 0) return marked
    const { db } = this
    const { tokens, phrases } = this.queryTokens(query)
    const expression = tokenMatchExpression(tokens, phrases, this.isPrefixToken.bind(this))
    const from = table === 'live_docs' ? 'temp.live_docs' : 'persisted_docs'
    // Three bindings plus the rowid list stay under SQLite's variable limit.
    const batchSize = 500
    for (let start = 0; start < rowids.length; start += batchSize) {
      const batch = rowids.slice(start, start + batchSize)
      const placeholders = batch.map(() => '?').join(', ')
      const hits = db.prepare(`
        SELECT rowid AS doc_rowid, highlight(${table}, 0, ?, ?) AS marked_text
        FROM ${from}
        WHERE ${table} MATCH ? AND rowid IN (${placeholders})
      `).all(FTS_HIGHLIGHT_START, FTS_HIGHLIGHT_END, expression, ...batch) as unknown as Array<{
        doc_rowid: number
        marked_text: string
      }>
      for (const hit of hits) marked.set(hit.doc_rowid, withoutCjkBreaks(hit.marked_text))
    }
    return marked
  }

  /**
   * Run one bounded FTS5 merge of the persisted documents.
   * @returns true when nothing was left to merge and the deletion count was reset.
   */
  mergeStep(): boolean {
    const { db } = this
    const changes = (): number => (db.prepare('SELECT total_changes() AS n').get() as { n: number }).n
    const before = changes()
    db.exec(`INSERT INTO persisted_docs(persisted_docs, rank) VALUES('merge', -${String(COMPACTION_MERGE_PAGES)})`)
    // FTS5 merged nothing when the change count grew by less than two.
    if (changes() - before >= 2) return false
    db.prepare('UPDATE search_state SET deleted_documents = 0 WHERE singleton = 1').run()
    return true
  }

  /**
   * Rank indexed documents, then highlight only the page.
   *
   * Match counts come from the token index. Reading `highlight()` for every hit would copy each matching document,
   * including tool results the caller is about to filter out.
   * @param request - the normalized query and its compiled filters.
   * @returns up to `limit + 1` ranked rows; the extra one tells the caller a further page exists.
   */
  search(request: DocumentSearch): SearchRow[] {
    const query = this.queryTokens(request.query)
    if (query.tokens.length === 0) return []
    this.fillMatchCounts(query, request.scope)
    const visible = request.persistenceVisible ? 1 : 0
    // The browser fixture mirrors these rank keys in
    // `packages/client/connection/src/client/fixture.ts`; update both together.
    const ranked = this.db.prepare(documentRankSql(request.partitionBySession, request.where))
      .all(visible, visible, ...request.whereParams, request.limit + 1, request.offset) as unknown as RankedDocument[]
    return this.attachSnippets(ranked, request.query)
  }

  /**
   * Run index writes in one immediate transaction.
   * @param write - synchronous writes; a throw rolls every one back.
   */
  private transaction(write: () => void): void {
    const { db } = this
    let began = false
    try {
      db.exec('BEGIN IMMEDIATE')
      began = true
      write()
      db.exec('COMMIT')
    } catch (error: unknown) {
      /* v8 ignore next -- a BEGIN failure has no transaction to roll back; the common wrapper still reports it. */
      if (began) {
        /* v8 ignore next 5 -- ROLLBACK failure requires a SQLite double fault; the original failure remains actionable. */
        try {
          db.exec('ROLLBACK')
        } catch {
          // The original SQLite failure remains the actionable cause.
        }
      }
      throw error
    }
  }

  /**
   * Read the stored corpus generation.
   * @returns the generation, which every process sharing the file advances.
   */
  generation(): number {
    const row = this.db.prepare(
      'SELECT global_generation FROM search_state WHERE singleton = 1',
    ).get() as { global_generation: number }
    return row.global_generation
  }

}

/**
 * The header columns both session upserts bind, in the order their INSERT
 * lists them. The two statements differ only in what they append after these.
 * @param header - the session header being written.
 * @returns one bound value per header column.
 */
function headerBindings(
  header: SessionHeader,
  inheritedEventCount: number,
): (string | number | null)[] {
  return [
    header.id,
    header.version,
    header.createdAt,
    header.cwd ?? null,
    header.parentSession ?? null,
    header.isSeeded ? inheritedEventCount : null,
    header.delegationDepth ?? null,
    header.agentPreset ?? null,
    header.owner ?? null,
    header.project ?? null,
  ]
}

interface RankedDocument extends SessionHeaderRow {
  doc_rowid: number
  source: 'persisted' | 'live'
  live: number
  persisted: number
  seq: number
  type: string
  time: number
  surface: string
  phrase_count: number
  match_count: number
  document_length: number
}

interface PhraseStart {
  doc: number
  offset: number
}

/**
 * Rank `temp.match_counts` without reading document text.
 * @param partitionBySession - keep each session's strongest event, or every event.
 * @param where - parameterized filter over the combined document columns, without `WHERE`.
 * @returns the SQL statement. Bindings are the persisted-visibility flag twice, the
 * filter parameters, `limit + 1`, and the offset.
 */
function documentRankSql(partitionBySession: boolean, where: string): string {
  const filter = where.length === 0 ? '' : `WHERE ${where}`
  const projection = partitionBySession
    ? `,
      ranked AS (
        SELECT *, ROW_NUMBER() OVER (
          PARTITION BY session_id
          ORDER BY phrase_count DESC, match_count DESC, document_length ASC, time DESC, seq DESC
        ) AS event_rank
        FROM filtered
      )
      SELECT * FROM ranked
      WHERE event_rank = 1
      ORDER BY phrase_count DESC, match_count DESC, document_length ASC, time DESC, session_id ASC, seq DESC`
    : `
      SELECT * FROM filtered
      ORDER BY phrase_count DESC, match_count DESC, document_length ASC, time DESC, seq DESC`
  return `WITH persisted_hits AS (
      SELECT
        m.doc_rowid AS doc_rowid,
        'persisted' AS source,
        c.phrase_count AS phrase_count,
        c.match_count AS match_count,
        ps.version AS version,
        ps.created_at AS created_at,
        ps.cwd AS cwd,
        ps.parent_session AS parent_session,
        ps.seed_length AS seed_length,
        ps.delegation_depth AS delegation_depth,
        ps.agent_preset AS agent_preset,
        ps.owner AS owner,
        ps.project AS project,
        0 AS live,
        1 AS persisted,
        m.session_id AS session_id,
        m.seq AS seq,
        m.type AS type,
        m.time AS time,
        m.surface AS surface,
        m.codepoint_length AS document_length
      FROM temp.match_counts AS c
      JOIN persisted_doc_meta AS m ON m.doc_rowid = c.doc_rowid
      JOIN persisted_sessions AS ps ON ps.id = m.session_id
      WHERE c.source = 'persisted'
        AND ? = 1
        AND NOT EXISTS (SELECT 1 FROM temp.live_sessions AS ls WHERE ls.id = m.session_id)
    ),
    live_hits AS (
      SELECT
        m.doc_rowid AS doc_rowid,
        'live' AS source,
        c.phrase_count AS phrase_count,
        c.match_count AS match_count,
        ls.version AS version,
        ls.created_at AS created_at,
        ls.cwd AS cwd,
        ls.parent_session AS parent_session,
        ls.seed_length AS seed_length,
        ls.delegation_depth AS delegation_depth,
        ls.agent_preset AS agent_preset,
        ls.owner AS owner,
        ls.project AS project,
        1 AS live,
        CASE WHEN ? = 1 THEN ls.persisted ELSE 0 END AS persisted,
        m.session_id AS session_id,
        m.seq AS seq,
        m.type AS type,
        m.time AS time,
        m.surface AS surface,
        m.codepoint_length AS document_length
      FROM temp.match_counts AS c
      JOIN temp.live_doc_meta AS m ON m.doc_rowid = c.doc_rowid
      JOIN temp.live_sessions AS ls ON ls.id = m.session_id
      WHERE c.source = 'live'
    ),
    combined AS (
      SELECT * FROM persisted_hits
      UNION ALL
      SELECT * FROM live_hits
    ),
    filtered AS (
      SELECT * FROM combined
      ${filter}
    )${projection}
    LIMIT ? OFFSET ?`
}
