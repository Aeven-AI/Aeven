/**
 * The Created page's quick search: what a reader types becomes an FTS5 expression, injected message blocks never reach
 * the index, and the index ranks a name above the file's text, counts only the reader's files toward its limit,
 * replaces a Session's documents whole, and forgets a removed Session.
 */

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { createToolResultMessage, ToolCallId } from '@aeven/llm'
import SessionStore, { SessionId, SessionLogOffset } from '@aeven/session'
import ArtifactsService, { type Config } from '@aeven/host-artifacts'
import { matchExpression, readableText, SearchIndex, type SearchDocument } from '../src/search.ts'

const indexes: SearchIndex[] = []
const contexts: Context[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const ctx of contexts.splice(0)) ctx.registry.delete(ArtifactsService)
  await Promise.all(indexes.splice(0).map(index => index.close()))
})

function open(): SearchIndex {
  const index = new SearchIndex(':memory:')
  indexes.push(index)
  return index
}

function doc(artifact: string, fields: Partial<SearchDocument> = {}): SearchDocument {
  return { artifact, session: 's1', owner: 'owner-1', name: '', title: '', context: '', content: '', ...fields }
}

describe('matchExpression', () => {
  it('requires every word and lets the last be the start of one', () => {
    expect(matchExpression('vase  reassembly')).toBe('"vase" "reassembly"*')
    expect(matchExpression('café')).toBe('"café"*')
  })

  it('drops quotes and punctuation-only input', () => {
    expect(matchExpression('"tesla" roadster')).toBe('"tesla" "roadster"*')
    expect(matchExpression('  -- ** ')).toBeUndefined()
    expect(matchExpression('')).toBeUndefined()
  })
})

describe('readableText', () => {
  it('removes the blocks an app adds for the model, trace markers, and runs of whitespace', () => {
    expect(readableText('make a <memory-context id="1">likes blue</memory-context> vase [trace:abc]\n\n now'))
      .toBe('make a vase now')
  })
})

describe('SearchIndex', () => {
  it('finds a document by a word prefix and ranks a name match above a match in the text', async () => {
    const index = open()
    await index.replace('s1', 'r1', [
      doc('in-text', { name: 'notes.md', content: 'a porcelain vase study' }),
      doc('in-name', { name: 'vase-reassembly index.html', title: 'Porcelain' }),
    ])
    const hits = await index.search(matchExpression('vas') ?? '', 10, () => true)
    expect(hits.map(hit => hit.artifact)).toEqual(['in-name', 'in-text'])
    expect(hits[0]).toEqual({ artifact: 'in-name', owner: 'owner-1', session: 's1' })
  })

  it('matches without diacritics', async () => {
    const index = open()
    await index.replace('s1', 'r1', [doc('menu', { title: 'Café menu' })])
    expect((await index.search(matchExpression('cafe') ?? '', 10, () => true)).map(hit => hit.artifact)).toEqual(['menu'])
  })

  it('counts only the files the reader may read toward the limit, however many of another account match better', async () => {
    const index = open()
    for (let n = 0; n < 5; n++) {
      await index.replace(`theirs-${String(n)}`, 'r1', [doc(`theirs-${String(n)}`, { session: `theirs-${String(n)}`, owner: 'owner-2', name: 'alan.jpg', title: 'Alan' })])
    }
    await index.replace('mine', 'r1', [
      doc('mine-1', { session: 'mine', context: 'a long conversation that names alan once' }),
      doc('mine-2', { session: 'mine', content: 'a letter that ends with alan' }),
    ])
    const hits = await index.search(matchExpression('alan') ?? '', 2, hit => hit.owner === 'owner-1')
    expect(hits.map(hit => hit.artifact).sort()).toEqual(['mine-1', 'mine-2'])
  })

  it('includes shared-project artifacts when the reader predicate allows them by project', async () => {
    const index = open()
    await index.replace('shared-1', 'r1', [
      doc('shared-doc', { session: 'shared-1', owner: 'owner-2', project: 'proj-1', name: 'roadmap.md', title: 'Roadmap' }),
    ])
    const hits = await index.search(matchExpression('roadmap') ?? '', 5, hit => hit.project === 'proj-1')
    expect(hits.map(hit => hit.artifact)).toEqual(['shared-doc'])
  })

  it('replaces a Session\'s documents whole and records the revision they were built from', async () => {
    const index = open()
    await index.replace('s1', 'r1', [doc('old', { name: 'old.html' })])
    await index.replace('s1', 'r2', [doc('new', { name: 'new.html' })])
    expect(await index.search(matchExpression('old') ?? '', 10, () => true)).toEqual([])
    expect((await index.artifactsOf(['s1'])).get('s1')).toEqual([{ artifact: 'new', owner: 'owner-1', project: undefined }])
    expect(await index.revisions()).toEqual(new Map([['s1', 'r2']]))
  })

  it('lists each Session\'s artifacts in the order they were written, and forgets a removed Session', async () => {
    const index = open()
    await index.replace('s1', 'r1', [doc('a'), doc('b', { owner: undefined })])
    await index.replace('s2', 'r1', [doc('c', { session: 's2' })])
    const found = await index.artifactsOf(['s1', 's2', 'gone'])
    expect(found.get('s1')).toEqual([{ artifact: 'a', owner: 'owner-1' }, { artifact: 'b', owner: undefined }])
    expect(found.get('gone')).toEqual([])
    await index.remove('s1')
    expect((await index.artifactsOf(['s1'])).get('s1')).toEqual([])
    expect([...(await index.revisions()).keys()]).toEqual(['s2'])
  })

  it('keeps the documents, revisions and texts of an index written without the per-Session table', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'artifact-search-'))
    const file = join(directory, 'search.sqlite')
    const old = new DatabaseSync(file)
    old.exec(`
      CREATE VIRTUAL TABLE docs USING fts5(
        name, title, context, content, artifact UNINDEXED, session UNINDEXED, owner UNINDEXED, project UNINDEXED,
        tokenize = "unicode61 remove_diacritics 2"
      );
      CREATE TABLE sessions (session TEXT PRIMARY KEY, revision TEXT NOT NULL);
      CREATE TABLE texts (key TEXT PRIMARY KEY, text TEXT NOT NULL);
      INSERT INTO docs VALUES ('report', '', '', '', 'a', 's1', 'owner-1', NULL), ('report', '', '', '', 'b', 's2', NULL, 'p1');
      INSERT INTO sessions VALUES ('s1', 'r1'), ('s2', 'r1');
      INSERT INTO texts VALUES ('k', 'kept');
      PRAGMA user_version = 4;
    `)
    old.close()
    const index = new SearchIndex(file)
    try {
      expect(await index.revisions()).toEqual(new Map([['s1', 'r1'], ['s2', 'r1']]))
      expect(await index.text('k')).toBe('kept')
      expect((await index.artifactsOf(['s2'])).get('s2')).toEqual([{ artifact: 'b', owner: undefined, project: 'p1' }])
      await index.replace('s1', 'r2', [doc('a2', { name: 'report' })])
      expect((await index.search('"report"', 10, () => true)).map(hit => hit.artifact).sort()).toEqual(['a2', 'b'])
      await index.remove('s2')
      expect((await index.search('"report"', 10, () => true)).map(hit => hit.artifact)).toEqual(['a2'])
      await index.close()
      // A Session's documents are found by index, not by reading every document.
      const upgraded = new DatabaseSync(file)
      const plan = upgraded.prepare('EXPLAIN QUERY PLAN SELECT artifact FROM doc_meta WHERE session = ?').all('s1') as Array<{ detail: string }>
      expect(plan.map(step => step.detail)).toEqual([expect.stringMatching(/^SEARCH doc_meta USING INDEX/)])
      expect(upgraded.prepare('SELECT doc_rowid AS id FROM doc_meta').all()).toEqual(upgraded.prepare('SELECT rowid AS id FROM docs').all())
      upgraded.close()
    } finally {
      await index.close()
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('keeps a file version\'s text, including an empty one, for the next indexing', async () => {
    const index = open()
    expect(await index.text('k1')).toBeUndefined()
    await index.keepText('k1', '')
    await index.keepText('k2', 'first')
    await index.keepText('k2', 'second')
    expect(await index.text('k1')).toBe('')
    expect(await index.text('k2')).toBe('second')
  })

  it('returns artifactsOf rows in rowid order across multiple sessions, with empty arrays for sessions without hits', async () => {
    const index = open()
    await index.replace('s1', 'r1', [
      doc('s1-first', { session: 's1' }),
      doc('s1-second', { session: 's1' }),
      doc('s1-third', { session: 's1', project: 'proj-1' }),
    ])
    await index.replace('s2', 'r1', [
      doc('s2-first', { session: 's2', owner: 'owner-2' }),
      doc('s2-second', { session: 's2', owner: 'owner-2' }),
    ])
    await index.replace('s3', 'r1', [])

    const found = await index.artifactsOf(['s2', 'missing', 's1', 's3'])
    expect([...found.keys()]).toEqual(['s2', 'missing', 's1', 's3'])
    expect(found.get('s1')).toEqual([
      { artifact: 's1-first', owner: 'owner-1', project: undefined },
      { artifact: 's1-second', owner: 'owner-1', project: undefined },
      { artifact: 's1-third', owner: 'owner-1', project: 'proj-1' },
    ])
    expect(found.get('s2')).toEqual([
      { artifact: 's2-first', owner: 'owner-2', project: undefined },
      { artifact: 's2-second', owner: 'owner-2', project: undefined },
    ])
    expect(found.get('s3')).toEqual([])
    expect(found.get('missing')).toEqual([])
    expect(await index.artifactsOf([])).toEqual(new Map())
  })
})

describe('ArtifactsService.search', () => {
  it('skips SearchIndex.artifactsOf when searchLimit is already met by direct hits', async () => {
    const makeSession = async (id: string, createdAt: number, paths: readonly string[]) => {
      const storeCtx = new Context()
      await storeCtx.plugin(SessionStore)
      const session = storeCtx.sessions.create(SessionId(id))
      session.append('turn/start', { turn: 1 })
      for (const [index, path] of paths.entries()) {
        const callId = ToolCallId(`${id}-call-${String(index)}`)
        session.append('tool/call', { turn: 1, step: 1, callId, name: 'write', arguments: JSON.stringify({ file_path: path, content: 'notes' }) })
        session.append('tool/result', {
          turn: 1,
          step: 1,
          message: createToolResultMessage({ callId, content: [{ type: 'text', text: `Created file ${path}` }], isError: false }),
        }, { surfaceOp: 'append' })
      }
      return { header: { ...session.header, createdAt, owner: 'owner-1' }, events: session.snapshotEvents() }
    }

    const s1 = await makeSession('s1', 2000, ['/work/alpha-one.md', '/work/alpha-two.md'])
    const sConv = await makeSession('s-conv', 1000, ['/work/companion.md'])
    const stored = [s1, sConv]

    const ctx = new Context()
    contexts.push(ctx)
    ctx.provide('sessionPersistence', {
      listSnapshots: async () => stored.map(entry => ({ header: entry.header, revision: `r${String(entry.events.length)}` })),
      inspect: async (id: string) => {
        const entry = stored.find(item => item.header.id === id)!
        return { meta: entry.header, inheritedEventCount: SessionLogOffset(0), events: entry.events }
      },
    })
    ctx.provide('identityUsers', {
      enforcing: true,
      mayReach: () => true,
      actingUser: () => ({ id: 'owner-1' }),
    })
    ctx.provide('sessionQuery', {
      searchSessions: async () => ({ items: [{ header: sConv.header }] }),
    })
    await ctx.plugin(ArtifactsService, ArtifactsService.Config({ searchLimit: 2 } as Config))
    const service = ctx.get('artifacts') as ArtifactsService

    // Prime the search index until both sessions are indexed.
    await vi.waitFor(async () => {
      const primed = await service.search({ query: 'alpha' }, new AbortController().signal)
      expect(primed.complete).toBe(true)
      expect(primed.ids).toHaveLength(2)
    })

    const artifactsOfSpy = vi.spyOn(SearchIndex.prototype, 'artifactsOf')

    // Direct hits already fill searchLimit (2), so artifactsOf must not be called for conversation matches.
    const full = await service.search({ query: 'alpha' }, new AbortController().signal)
    expect(full.ids).toHaveLength(2)
    expect(artifactsOfSpy).not.toHaveBeenCalled()

    // When direct hits are below searchLimit (1 < 2), artifactsOf is called to append conversation hits.
    const partial = await service.search({ query: 'alpha one' }, new AbortController().signal)
    expect(partial.ids).toHaveLength(2)
    expect(artifactsOfSpy).toHaveBeenCalledTimes(1)
    expect(artifactsOfSpy).toHaveBeenCalledWith(['s-conv'])
  })
})
