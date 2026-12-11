/**
 * Replaced copies: each produced file keeps only its newest stored copy. A copy that a later copy of the same path
 * replaced goes once no log names it elsewhere, and the replaced copies gathered over the delay share one pass.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AttachmentId } from '@aeven/attachment'
import { AttachmentCollector } from '../src/collector.ts'

const X = AttachmentId(`sha256:${'1'.repeat(64)}`)
const Y = AttachmentId(`sha256:${'2'.repeat(64)}`)
const Z = AttachmentId(`sha256:${'3'.repeat(64)}`)
const NAV = '/Users/me/site/src/Navigation.jsx'

/** A `tool/result-file` copy of `path`, replacing `replaces` when given. */
function copy(path: string, attachmentId: AttachmentId, replaces?: AttachmentId) {
  return { type: 'tool/result-file', data: { turn: 1, path, file: { attachmentId }, ...replaces === undefined ? {} : { replaces } } }
}

/** A stored log's text: a header line, then one event per line. */
function stored(events: readonly unknown[]): string {
  return [JSON.stringify({ id: 'session' }), ...events.map(event => JSON.stringify(event))].join('\n')
}

afterEach(() => { vi.useRealTimers() })

/** A collector over fixed logs that records what it removes. */
function collector(logs: { live?: readonly unknown[][]; stored?: readonly string[] }, delayMs = 0) {
  const removed: string[] = []
  const subject = new AttachmentCollector({
    liveLogs: () => logs.live ?? [],
    storedLogs: async function* () { yield* logs.stored ?? [] },
    staged: () => false,
    remove: async (id) => {
      removed.push(id)
      return true
    },
  }, new AbortController().signal, () => {}, delayMs)
  return { subject, removed }
}

/** Let the queued pass run. */
async function settle(): Promise<void> {
  for (let turn = 0; turn < 5; turn += 1) await new Promise(resolve => setImmediate(resolve))
}

describe('replaced copies of a produced file', () => {
  it('removes a copy a later copy of the same file replaced, and keeps the newest', async () => {
    const { subject, removed } = collector({ stored: [stored([copy(NAV, X), copy(NAV, Y, X)])] })
    subject.collectReplaced(X)
    subject.collectReplaced(Y)
    await new Promise(resolve => setTimeout(resolve, 0))
    await settle()
    expect(removed).toEqual([X])
  })

  it('keeps a replaced copy another event names, or another file\'s copy holds', async () => {
    const result = { type: 'tool/result', data: { meta: { producedFiles: [{ attachmentId: X }] } } }
    const other = '/Users/me/site/src/Footer.jsx'
    const { subject, removed } = collector({
      live: [[copy(NAV, X), copy(NAV, Y, X), result]],
      stored: [stored([copy(other, Z), copy(NAV, Z), copy(NAV, Y, Z)])],
    })
    subject.collectReplaced(X)
    subject.collectReplaced(Z)
    await new Promise(resolve => setTimeout(resolve, 0))
    await settle()
    expect(removed).toEqual([])
  })

  it('keeps a copy whose content a later version of the file returned to', async () => {
    const { subject, removed } = collector({ stored: [stored([copy(NAV, X), copy(NAV, Y, X), copy(NAV, X, Y)])] })
    subject.collectReplaced(X)
    subject.collectReplaced(Y)
    await new Promise(resolve => setTimeout(resolve, 0))
    await settle()
    expect(removed).toEqual([Y])
  })

  it('keeps every candidate a stored log it cannot parse mentions', async () => {
    const { subject, removed } = collector({ stored: [`header\n${JSON.stringify(copy(NAV, X))}\n{not json ${Y}`] })
    subject.collectReplaced(X)
    subject.collectReplaced(Y)
    await new Promise(resolve => setTimeout(resolve, 0))
    await settle()
    expect(removed).toEqual([])
  })

  it('gathers the copies replaced over the delay into one pass', async () => {
    vi.useFakeTimers()
    const passes: number[] = []
    let reads = 0
    const subject = new AttachmentCollector({
      liveLogs: () => [],
      storedLogs: async function* () {
        reads += 1
        yield stored([copy(NAV, X), copy(NAV, Y, X), copy(NAV, Z, Y)])
      },
      staged: () => false,
      remove: async (id) => {
        passes.push(reads)
        return id !== Z
      },
    }, new AbortController().signal, () => {}, 60_000)
    subject.collectReplaced(X)
    await vi.advanceTimersByTimeAsync(30_000)
    subject.collectReplaced(Y)
    expect(reads).toBe(0)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(reads).toBe(1)
    expect(passes).toEqual([1, 1])
  })
})
