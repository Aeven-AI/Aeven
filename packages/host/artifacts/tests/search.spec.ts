/**
 * The Created page's quick search: what a reader types becomes an FTS5 expression, injected message blocks never reach
 * the index, and the index ranks a name above the file's text, counts only the reader's files toward its limit,
 * replaces a Session's documents whole, and forgets a removed Session.
 */

import { afterEach, describe, expect, it } from 'vitest'
import { matchExpression, readableText, SearchIndex, type SearchDocument } from '../src/search.ts'

const indexes: SearchIndex[] = []
afterEach(async () => { await Promise.all(indexes.splice(0).map(index => index.close())) })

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

  it('keeps a file version\'s text, including an empty one, for the next indexing', async () => {
    const index = open()
    expect(await index.text('k1')).toBeUndefined()
    await index.keepText('k1', '')
    await index.keepText('k2', 'first')
    await index.keepText('k2', 'second')
    expect(await index.text('k1')).toBe('')
    expect(await index.text('k2')).toBe('second')
  })
})
