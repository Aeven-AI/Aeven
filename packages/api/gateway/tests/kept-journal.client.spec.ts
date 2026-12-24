/** A journal that shows the window of an earlier visit until its source answers. */

import { describe, expect, it, vi } from 'vitest'
import {
  RemoteJournalStream,
  RemoteStream,
  type KeptJournal,
  type RemoteJournalChange,
  type RemoteJournalFrame,
} from '../src/client/index.ts'

interface Page { readonly entries: readonly number[]; readonly marker: string; readonly hiddenThrough?: number }
type Kept = KeptJournal<Page, number>

const CONNECTION = { generation: { getSnapshot: () => ({ id: 1, host: { home: '/home/fixture' } }), subscribe: () => () => {} } }
const page = (marker: string, ...entries: number[]): Page => ({ marker, entries })

class Journal extends RemoteJournalStream<Page, number, number> {
  readonly changes: RemoteJournalChange<Page, number>[]
  readonly failures: unknown[]
  /** What the store holds now. */
  stored: () => Kept | undefined

  constructor(kept: Promise<Kept | undefined>, private readonly source: () => AsyncIterable<RemoteJournalFrame<number, number, Page>>) {
    const changes: RemoteJournalChange<Page, number>[] = []
    const failures: unknown[] = []
    super({ $stream: options => new RemoteStream(CONNECTION, options) }, {
      name: 'fixture journal',
      emptyCursor: -1,
      entries: value => value.entries,
      hasMore: () => true,
      hiddenThrough: value => value.hiddenThrough,
      first: entry => entry,
      last: entry => entry,
      compare: (left, right) => left - right,
      follows: (left, right) => right === left + 1,
      publish: (change) => { changes.push(change) },
      failed: (error) => { failures.push(error) },
      kept: {
        read: () => kept,
        write: (make) => { this.stored = make },
        extended: (value, entries) => ({ ...value, entries: [...value.entries, ...entries] }),
      },
    })
    this.changes = changes
    this.failures = failures
    this.stored = () => undefined
  }

  /** @inheritdoc */
  protected override async * follow(_request: undefined, signal: AbortSignal): AsyncIterable<RemoteJournalFrame<number, number, Page>> {
    yield* this.source()
    if (!signal.aborted) await new Promise<void>((resolve) => { signal.addEventListener('abort', () => { resolve() }, { once: true }) })
  }

  /** @inheritdoc */
  protected override readPage(): Promise<Page> { throw new Error('no page is read') }
  /** @inheritdoc */
  protected override repairRequest(): undefined { return undefined }
}

/** A source that answers with the frames once `answer` is called. */
function source(...frames: RemoteJournalFrame<number, number, Page>[]) {
  const answer = Promise.withResolvers<undefined>()
  const answered = async function* () { await answer.promise; yield* frames }
  return {
    answer: () => { answer.resolve(undefined) },
    frames: () => answered(),
  }
}
const opened = (value: Page): RemoteJournalFrame<number, number, Page> => ({ type: 'opened', cursor: value.entries.at(-1) ?? -1, page: value })
const kept = (value: Page): Promise<Kept> => Promise.resolve({ cursor: value.entries.at(-1) ?? -1, page: value })

describe('a kept journal window', () => {
  it('opens the journal before the source answers, which then confirms it without drawing it again', async () => {
    const live = source(opened(page('live', 4, 5)), { type: 'entry', entry: 6 })
    const journal = new Journal(kept(page('kept', 3, 4, 5)), live.frames)
    await journal.open()
    expect(journal.changes).toMatchObject([{ type: 'replace', entries: [3, 4, 5] }])
    live.answer()
    await vi.waitFor(() => { expect(journal.changes).toHaveLength(3) })
    expect(journal.changes.slice(1)).toMatchObject([{ type: 'confirm', page: { marker: 'live' } }, { type: 'append', entry: 6 }])
    expect(journal.stored()).toEqual({ cursor: 6, page: page('live', 4, 5, 6) })
    await journal.dispose()
  })

  it.each([
    ['has grown', page('live', 4, 5, 6)],
    ['starts earlier', page('live', 2, 3, 4, 5)],
    ['ends earlier, as after a restore', page('live', 2, 3)],
    ['hides more of its start', { ...page('live', 4, 5), hiddenThrough: 3 }],
  ])('is replaced when the journal %s', async (_name, value) => {
    const live = source(opened(value))
    const journal = new Journal(kept(page('kept', 3, 4, 5)), live.frames)
    await journal.open()
    live.answer()
    await vi.waitFor(() => { expect(journal.changes).toHaveLength(2) })
    expect(journal.changes[1]).toMatchObject({ type: 'replace', page: value })
    expect(journal.failures).toEqual([])
    await journal.dispose()
  })

  it('is left out when the source answers first', async () => {
    const live = source(opened(page('live', 1)))
    const late = Promise.withResolvers<Kept>()
    const journal = new Journal(late.promise, live.frames)
    live.answer()
    await journal.open()
    late.resolve({ cursor: 0, page: page('kept', 0) })
    expect(journal.changes).toMatchObject([{ type: 'replace', page: { marker: 'live' } }])
    await journal.dispose()
  })

  it.each([
    ['nothing is kept', Promise.resolve(undefined)],
    ['the kept window has a gap', Promise.resolve({ cursor: 3, page: page('kept', 1, 3) })],
    ['the kept window ends elsewhere', Promise.resolve({ cursor: 9, page: page('kept', 1, 2) })],
  ])('waits for the source when %s', async (_name, stored) => {
    const live = source(opened(page('live', 1)))
    const journal = new Journal(stored, live.frames)
    const opening = journal.open()
    live.answer()
    await opening
    expect(journal.changes).toMatchObject([{ type: 'replace', page: { marker: 'live' } }])
    await journal.dispose()
  })

  it('is forgotten when the source refuses the journal', async () => {
    const refused = Promise.withResolvers<never>()
    const journal = new Journal(kept(page('kept', 1)), async function* () { yield await refused.promise })
    journal.stored = () => ({ cursor: 1, page: page('kept', 1) })
    await journal.open()
    refused.reject(new Error('gone'))
    await vi.waitFor(() => { expect(journal.failures).toMatchObject([{ message: 'gone' }]) })
    expect(journal.stored()).toBeUndefined()
    await journal.dispose()
  })
})
