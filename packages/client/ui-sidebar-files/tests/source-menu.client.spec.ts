/**
 * The source view's right-click menu: the platform's edit actions, enabled as the platform's own menu enables them,
 * then the two layout options.
 */
import { describe, expect, it } from 'vitest'
import { sourceMenuRows, switchedLayout } from '../src/client/source-menu.ts'
import { en } from '../src/client/locales.ts'
import type { FilesPaneProps } from '../src/client/FilesPane.tsx'

const t = ((key: keyof typeof en) => en[key]) as FilesPaneProps['t']
const OFF = { showLineNumbers: false, wrapLines: false }
const labels = (rows: ReturnType<typeof sourceMenuRows>) => rows.map(row => (row.type === 'row' ? row.label : '—'))

describe('the source menu', () => {
  it('lists Undo, Redo and the clipboard actions in an editable file, then Wrap lines above Show line numbers', () => {
    const state = { editable: true, undo: true, redo: false, selection: false }
    const rows = sourceMenuRows({ showLineNumbers: true, wrapLines: false }, state, t)
    expect(labels(rows)).toEqual(['Undo', 'Redo', '—', 'Cut', 'Copy', 'Paste', 'Select All', '—', 'Wrap lines', 'Show line numbers'])
    expect(rows.slice(-2)).toMatchObject([{ checked: false }, { checked: true }])
    expect(rows.filter(row => row.type === 'row' && row.role !== undefined).map(row => row.type === 'row' && [row.role, row.enabled]))
      .toEqual([['undo', true], ['redo', false], ['cut', false], ['copy', false], ['paste', true], ['selectAll', true]])
  })

  it('leaves Undo and Redo out of a read-only file, and offers Copy with a selection but never Cut or Paste', () => {
    const rows = sourceMenuRows(OFF, { editable: false, undo: false, redo: false, selection: true }, t)
    expect(labels(rows)).toEqual(['Cut', 'Copy', 'Paste', 'Select All', '—', 'Wrap lines', 'Show line numbers'])
    expect(rows.slice(0, 4).map(row => row.type === 'row' && row.enabled)).toEqual([false, true, false, true])
  })

  it('switches the chosen option and leaves the layout alone for any other row', () => {
    expect(switchedLayout(OFF, 'wrap-lines')).toEqual({ showLineNumbers: false, wrapLines: true })
    expect(switchedLayout(OFF, 'line-numbers')).toEqual({ showLineNumbers: true, wrapLines: false })
    expect(switchedLayout(OFF, 'copy')).toBe(OFF)
  })
})
