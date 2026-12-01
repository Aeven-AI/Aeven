/**
 * The editor saves once typing pauses or at ⌘S, always over the version the edit started from: edits made during a
 * save follow in the next one, a change on disk loads when nothing is unsaved and becomes a conflict when something
 * is, and the reader settles a conflict by reloading or by keeping their own version.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorkspaceFileVersion } from '@aeven/api-workspace-files/types'
import { createAutosave, type SaveOutcome, type SaveState } from '../src/client/autosave.ts'

const v = (name: string) => name as WorkspaceFileVersion

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

/** An autosaver over a fake editor and Host; `answer` decides each save's outcome. */
function setup(answer: (text: string, base: WorkspaceFileVersion) => SaveOutcome | Promise<SaveOutcome> = text => ({ kind: 'saved', version: v(`saved:${text}`) })) {
  let text = 'start'
  const saves: Array<{ text: string; base: WorkspaceFileVersion }> = []
  const states: SaveState['kind'][] = []
  const saver = createAutosave({
    base: v('v0'),
    delayMs: 1000,
    read: () => text,
    save: async (written, base) => {
      saves.push({ text: written, base })
      return await answer(written, base)
    },
    onState: (state) => { states.push(state.kind) },
  })
  return { saver, saves, states, type: (next: string) => { text = next; saver.edited() } }
}

describe('autosave', () => {
  it('saves once typing pauses, over the version the file was opened at', async () => {
    const { saver, saves, type } = setup()
    type('a')
    await vi.advanceTimersByTimeAsync(500)
    type('ab')
    await vi.advanceTimersByTimeAsync(999)
    expect(saves).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(saves).toEqual([{ text: 'ab', base: v('v0') }])
    expect(saver.state()).toEqual({ kind: 'saved' })
  })

  it('saves at once on flush, and the next save starts from the version the last one wrote', async () => {
    const { saver, saves, type } = setup()
    type('one')
    await saver.flush()
    type('two')
    await saver.flush()
    expect(saves).toEqual([{ text: 'one', base: v('v0') }, { text: 'two', base: v('saved:one') }])
  })

  it('carries an edit made during a save into the next save', async () => {
    let release: (outcome: SaveOutcome) => void = () => {}
    const { saver, saves, type } = setup((text) => {
      if (text !== 'first') return { kind: 'saved', version: v(`saved:${text}`) }
      return new Promise<SaveOutcome>((resolve) => { release = resolve })
    })
    type('first')
    const saving = saver.flush()
    type('second')
    release({ kind: 'saved', version: v('saved:first') })
    await saving
    expect(saver.state()).toEqual({ kind: 'dirty' })
    await vi.advanceTimersByTimeAsync(1000)
    expect(saves.map(save => save.text)).toEqual(['first', 'second'])
    expect(saves[1]?.base).toBe(v('saved:first'))
  })

  it('loads a change on disk while nothing is unsaved, and ignores its own save coming back', () => {
    const { saver } = setup()
    expect(saver.external(v('v0'))).toBe('keep')
    expect(saver.external(v('agent'))).toBe('replace')
    expect(saver.state()).toEqual({ kind: 'saved' })
  })

  it('turns a change on disk into a conflict while edits are unsaved, and saves nothing until it is settled', async () => {
    const { saver, saves, type } = setup()
    type('mine')
    expect(saver.external(v('agent'))).toBe('keep')
    expect(saver.state()).toEqual({ kind: 'conflict', version: v('agent') })
    type('more of mine')
    await vi.advanceTimersByTimeAsync(5000)
    expect(saves).toEqual([])
  })

  it('settles a conflict by reloading the file on disk', async () => {
    const { saver, saves, type } = setup()
    type('mine')
    saver.external(v('agent'))
    saver.reloaded(v('agent'))
    expect(saver.state()).toEqual({ kind: 'saved' })
    type('after reload')
    await saver.flush()
    expect(saves).toEqual([{ text: 'after reload', base: v('agent') }])
  })

  it('settles a conflict by saving the reader\'s version over the one on disk', async () => {
    const { saver, saves, type } = setup()
    type('mine')
    saver.external(v('agent'))
    await saver.keepMine()
    expect(saves).toEqual([{ text: 'mine', base: v('agent') }])
    expect(saver.state()).toEqual({ kind: 'saved' })
  })

  it('reports a disk change seen during a save as a conflict unless it was that save', async () => {
    let release: (outcome: SaveOutcome) => void = () => {}
    const { saver, type } = setup(() => new Promise<SaveOutcome>((resolve) => { release = resolve }))
    type('mine')
    const saving = saver.flush()
    expect(saver.external(v('saved:mine'))).toBe('keep')
    release({ kind: 'saved', version: v('saved:mine') })
    await saving
    expect(saver.state()).toEqual({ kind: 'saved' })

    type('again')
    const second = saver.flush()
    saver.external(v('agent'))
    release({ kind: 'saved', version: v('saved:again') })
    await second
    expect(saver.state()).toEqual({ kind: 'conflict', version: v('agent') })
  })

  it('reports a refused save as a conflict and a failed one as failed, which a flush retries', async () => {
    let outcome: SaveOutcome = { kind: 'conflict', version: v('agent') }
    const { saver, saves, type } = setup(() => outcome)
    type('mine')
    await saver.flush()
    expect(saver.state()).toEqual({ kind: 'conflict', version: v('agent') })

    const failing = setup(() => outcome)
    outcome = { kind: 'failed', message: 'disk full' }
    failing.type('mine')
    await failing.saver.flush()
    expect(failing.saver.state()).toEqual({ kind: 'failed', message: 'disk full' })
    outcome = { kind: 'saved', version: v('ok') }
    await failing.saver.flush()
    expect(failing.saver.state()).toEqual({ kind: 'saved' })
    expect(saves).toHaveLength(1)
  })

  it('saves nothing after it is disposed', async () => {
    const { saver, saves, type } = setup()
    type('mine')
    saver.dispose()
    await vi.advanceTimersByTimeAsync(5000)
    expect(saves).toEqual([])
  })
})
