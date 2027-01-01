// @vitest-environment jsdom
/**
 * The change marks in an editor: a bar stands beside each changed line and follows the text, and a caret move or a
 * scroll, which change no mark, build no bar again.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EditorState, RangeSet, Text } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { addChangeMarks, changeMarks, changesBetween, dropMark, marks } from '../src/client/change-marks.ts'

let view: EditorView | undefined
afterEach(() => { view?.destroy(); view = undefined; vi.restoreAllMocks() })

/** An editor whose text changed from `before` to `after` from outside. */
function changed(before: string, after: string): EditorView {
  const change = changesBetween(Text.of(before.split('\n')), Text.of(after.split('\n')))
  view = new EditorView({
    parent: document.body,
    state: EditorState.create({ doc: before, extensions: [changeMarks({ keep: 'Keep', revert: 'Revert' })] }),
  })
  view.dispatch({ changes: change.changes, effects: addChangeMarks.of(change.marks) })
  return view
}

const bars = (editor: EditorView): (string | undefined)[] =>
  [...editor.dom.querySelectorAll<HTMLElement>('.cm-changeBar')].map(bar => bar.dataset.kind)

describe('change marks in the editor', () => {
  it('draws one bar per changed line, keeps them through typing, and drops them with their mark', () => {
    const editor = changed('one\ntwo\nthree', 'one\nTWO\nthree\nfour\nfive')
    expect(bars(editor)).toEqual(['changed', 'added', 'added'])
    editor.dispatch({ changes: { from: 0, insert: 'zero\n' } })
    expect(bars(editor)).toEqual(['changed', 'added', 'added'])
    const [first] = editor.state.field(marks).held
    editor.dispatch({ effects: dropMark.of(first!.id) })
    expect(bars(editor)).toEqual(['added', 'added'])
  })

  it('builds no bar again when only the caret moves', () => {
    const editor = changed('', Array.from({ length: 200 }, (_, line) => `line ${line}`).join('\n'))
    const held = editor.state.field(marks)
    const build = vi.spyOn(RangeSet, 'of')
    for (let at = 0; at < 10; at += 1) editor.dispatch({ selection: { anchor: at } })
    expect(build.mock.calls.filter(([ranges]) => Array.isArray(ranges) && ranges.length > 100)).toHaveLength(0)
    expect(editor.state.field(marks)).toBe(held)
  })
})
