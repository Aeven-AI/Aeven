/**
 * A change from outside the editor arrives as the edits that turn the shown text into the new one, one per changed
 * run of lines, with a mark per run: added, changed, or removed lines, the lines as they were, and the edit that puts
 * them back.
 */
import { describe, expect, it } from 'vitest'
import { ChangeSet, Text } from '@codemirror/state'
import { changesBetween } from '../src/client/change-marks.ts'

const doc = (text: string) => Text.of(text.split('\n'))

/** Apply every mark's revert to `after`, last first so earlier positions hold. */
function revertAll(after: Text, marks: ReturnType<typeof changesBetween>['marks']): string {
  let text = after
  for (const mark of [...marks].reverse()) {
    text = ChangeSet.of({ from: mark.revertFrom, to: mark.revertTo, insert: mark.insert }, text.length).apply(text)
  }
  return text.toString()
}

describe('changesBetween', () => {
  it.each([
    ['a changed line', 'one\ntwo\nthree', 'one\nTWO\nthree'],
    ['added lines', 'one\nthree', 'one\ntwo\n2.5\nthree'],
    ['removed lines', 'one\ntwo\nthree\nfour', 'one\nfour'],
    ['a change in the last line without a line break', 'one\ntwo', 'one\nzwei'],
    ['lines added at the end', 'one', 'one\ntwo\nthree'],
    ['several runs', 'a\nb\nc\nd\ne\nf', 'a\nB\nc\nd\nf\ng'],
    ['every line removed', 'one\ntwo', ''],
    ['lines added to an empty file', '', 'one\ntwo'],
    ['the last lines removed', 'one\ntwo\nthree', 'one'],
    ['the first line removed', 'one\ntwo', 'two'],
    ['a trailing line break added', 'one', 'one\n'],
  ])('turns the old text into the new one and back for %s', (_name, before, after) => {
    const { changes, marks } = changesBetween(doc(before), doc(after))
    expect(ChangeSet.of(changes, before.length).apply(doc(before)).toString()).toBe(after)
    expect(revertAll(doc(after), marks)).toBe(before)
  })

  it('marks a changed line with the line as it was', () => {
    const { marks } = changesBetween(doc('one\ntwo\nthree'), doc('one\nTWO\nthree'))
    expect(marks).toEqual([expect.objectContaining({ kind: 'changed', from: 4, to: 7, old: 'two' })])
  })

  it('marks added lines with nothing to show as they were', () => {
    const { marks } = changesBetween(doc('one\nthree'), doc('one\ntwo\nthree'))
    expect(marks).toEqual([expect.objectContaining({ kind: 'added', from: 4, to: 7, old: '' })])
  })

  it('marks removed lines at the line that follows them, with the removed lines', () => {
    const { marks } = changesBetween(doc('one\ntwo\nthree'), doc('one\nthree'))
    expect(marks).toEqual([expect.objectContaining({ kind: 'removed', from: 4, to: 4, old: 'two' })])
  })

  it('tells an added line from a removed one nearby, as a version control diff does', () => {
    const { marks } = changesBetween(doc('first\nsecond\nthird'), doc('first\nadded\nsecond'))
    expect(marks.map(mark => [mark.kind, mark.old])).toEqual([['added', ''], ['removed', 'third']])
  })

  it('marks nothing when the texts are the same', () => {
    expect(changesBetween(doc('same\ntext'), doc('same\ntext'))).toEqual({ changes: [], marks: [] })
  })
})
