/**
 * Marks in the source view's margin for changes that arrived from outside the editor, such as the agent's edits or a
 * synced device's: a bar beside each changed run of lines, green where lines were added, blue where they changed, and
 * red where lines were removed. Pressing a bar shows the lines as they were, with Keep, which drops the mark, and
 * Revert, which puts the old lines back as an ordinary edit, so the editor saves it. The reader's own typing is never
 * marked, and a mark follows its lines through later edits.
 * @module
 */

import { RangeSet, StateEffect, StateField, type ChangeSpec, type EditorState, type Extension, type Range, type Text } from '@codemirror/state'
import { Decoration, EditorView, GutterMarker, WidgetType, gutter, type DecorationSet } from '@codemirror/view'
import { Chunk, diff } from '@codemirror/merge'

/** One changed run of lines, in the coordinates of the document after the change. */
export interface ChangeMark {
  /** Added lines, changed lines, or lines removed between two lines. */
  readonly kind: 'added' | 'changed' | 'removed'
  /** Start of the run's first line. */
  readonly from: number
  /** End of the run's last line; equal to `from` for removed lines. */
  readonly to: number
  /** The lines as they were, without a trailing line break; empty for added lines. */
  readonly old: string
  /** The edit that undoes the change: replace `revertFrom`..`revertTo` with `insert`. */
  readonly revertFrom: number
  readonly revertTo: number
  readonly insert: string
}

/** One edit of a plain text: replace `from`..`to` with `insert`. */
interface TextEdit {
  readonly from: number
  readonly to: number
  readonly insert: string
}

/**
 * The edit that replaces whole lines `from`..`to` (exclusive) of a text with `insert`, in the text's own coordinates,
 * where the last line ends without a line break.
 * @param lines - the text's lines.
 * @param starts - each line's start offset, plus the text's length plus one past the last line.
 * @param from - the first line replaced, or the line the new lines go before.
 * @param to - the line after the last one replaced; equal to `from` for an insertion.
 * @param insert - the new lines.
 * @returns the edit.
 */
function lineEdit(lines: readonly string[], starts: readonly number[], from: number, to: number, insert: readonly string[]): TextEdit {
  const length = (starts[lines.length] ?? 1) - 1
  const start = (line: number): number => starts[line] ?? length
  if (to < lines.length) return { from: start(from), to: start(to), insert: insert.length > 0 ? `${insert.join('\n')}\n` : '' }
  // The edit reaches the end of the text, whose last line has no line break of its own.
  if (from === to) return { from: length, to: length, insert: `\n${insert.join('\n')}` }
  if (insert.length > 0) return { from: start(from), to: length, insert: insert.join('\n') }
  return from > 0 ? { from: start(from) - 1, to: length, insert: '' } : { from: 0, to: length, insert: '' }
}

/** The start offset of each line, plus one past the end. */
function lineStarts(lines: readonly string[]): number[] {
  const starts = [0]
  for (const line of lines) starts.push((starts.at(-1) ?? 0) + line.length + 1)
  return starts
}

/** The most distinct lines the line diff encodes, one UTF-16 unit each outside the surrogate range. */
const MAX_DISTINCT_LINES = 0xFFFF - 0x800 - 0x20

/**
 * The edits that turn `before` into `after`, one per changed run of lines, and a mark for each run. Lines are compared
 * whole, as a version control diff compares them, so an added line reads as added rather than as a changed neighbour.
 * @param before - the document the editor shows.
 * @param after - the document that arrived.
 * @returns the edits, in `before`'s coordinates, and the marks, in `after`'s.
 */
export function changesBetween(before: Text, after: Text): { readonly changes: ChangeSpec[]; readonly marks: ChangeMark[] } {
  const a = before.toString().split('\n')
  const b = after.toString().split('\n')
  const codes = new Map<string, string>()
  const encode = (line: string): string => {
    let code = codes.get(line)
    if (code === undefined) {
      const index = codes.size + 0x20
      code = String.fromCharCode(index < 0xD800 ? index : index + 0x800)
      codes.set(line, code)
    }
    return code
  }
  const encodedA = a.map(encode).join('')
  const encodedB = b.map(encode).join('')
  if (codes.size > MAX_DISTINCT_LINES) return chunkChanges(before, after)
  const startsA = lineStarts(a)
  const startsB = lineStarts(b)
  const changes: ChangeSpec[] = []
  const marks: ChangeMark[] = []
  for (const change of diff(encodedA, encodedB)) {
    const forward = lineEdit(a, startsA, change.fromA, change.toA, b.slice(change.fromB, change.toB))
    const back = lineEdit(b, startsB, change.fromB, change.toB, a.slice(change.fromA, change.toA))
    changes.push(forward)
    const kind = change.fromA === change.toA ? 'added' : change.fromB === change.toB ? 'removed' : 'changed'
    const from = startsB[change.fromB] ?? after.length
    marks.push({
      kind,
      from: Math.min(from, after.length),
      to: kind === 'removed' ? Math.min(from, after.length) : (startsB[change.toB] ?? after.length + 1) - 1,
      old: a.slice(change.fromA, change.toA).join('\n'),
      revertFrom: back.from,
      revertTo: back.to,
      insert: back.insert,
    })
  }
  return { changes, marks }
}

/**
 * The chunk diff, for documents with more distinct lines than the line diff encodes.
 * @param before - the document the editor shows.
 * @param after - the document that arrived.
 * @returns the edits, in `before`'s coordinates, and the marks, in `after`'s.
 */
function chunkChanges(before: Text, after: Text): { readonly changes: ChangeSpec[]; readonly marks: ChangeMark[] } {
  const changes: ChangeSpec[] = []
  const marks: ChangeMark[] = []
  for (const chunk of Chunk.build(before, after)) {
    // A chunk ends one past its last line break, which lies outside a document that does not end in one.
    const toA = Math.min(chunk.toA, before.length)
    const toB = Math.min(chunk.toB, after.length)
    changes.push({ from: chunk.fromA, to: toA, insert: after.sliceString(chunk.fromB, toB) })
    const kind = chunk.fromA === chunk.toA ? 'added' : chunk.fromB === chunk.toB ? 'removed' : 'changed'
    marks.push({
      kind,
      from: chunk.fromB,
      to: kind === 'removed' ? chunk.fromB : chunk.endB,
      old: kind === 'added' ? '' : before.sliceString(chunk.fromA, chunk.endA),
      revertFrom: chunk.fromB,
      revertTo: toB,
      insert: before.sliceString(chunk.fromA, toA),
    })
  }
  return { changes, marks }
}

/** A mark as the editor holds it, with the id its review and actions name it by. */
export interface HeldMark extends ChangeMark {
  readonly id: number
}

/** Add marks for changes the transaction applies; their positions are in the document after it. */
export const addChangeMarks = StateEffect.define<readonly ChangeMark[]>()
/** Drop one mark, as Keep and Revert do. */
export const dropMark = StateEffect.define<number>()
/** Show or hide one mark's review. */
export const toggleMark = StateEffect.define<number>()

let nextId = 1

/** The marks a document carries and the one whose review shows. A view that draws them itself reads them here. */
export const marks = StateField.define<{ readonly held: readonly HeldMark[]; readonly open: number | null }>({
  create: () => ({ held: [], open: null }),
  update(value, transaction) {
    // The same value tells readers that nothing moved, so a caret move redraws no mark.
    const acted = transaction.effects.some(effect => effect.is(addChangeMarks) || effect.is(dropMark) || effect.is(toggleMark))
    if (!acted && (!transaction.docChanged || value.held.length === 0)) return value
    let held: HeldMark[] = transaction.docChanged
      ? value.held.map(mark => ({
        ...mark,
        from: transaction.changes.mapPos(mark.from, -1),
        to: transaction.changes.mapPos(mark.to, 1),
        revertFrom: transaction.changes.mapPos(mark.revertFrom, -1),
        revertTo: transaction.changes.mapPos(mark.revertTo, 1),
      }))
      : [...value.held]
    let open = value.open
    for (const effect of transaction.effects) {
      if (effect.is(addChangeMarks)) held = [...held, ...effect.value.map(mark => ({ ...mark, id: nextId++ }))]
      else if (effect.is(dropMark)) {
        held = held.filter(mark => mark.id !== effect.value)
        if (open === effect.value) open = null
      } else if (effect.is(toggleMark)) open = open === effect.value ? null : effect.value
    }
    return { held, open }
  },
})

/** A margin bar for one line of a mark. */
class ChangeBar extends GutterMarker {
  constructor(readonly kind: ChangeMark['kind'], readonly id: number) {
    super()
  }

  override eq(other: ChangeBar): boolean {
    return other.kind === this.kind && other.id === this.id
  }

  override toDOM(): Node {
    const bar = document.createElement('span')
    bar.className = 'cm-changeBar'
    bar.dataset.kind = this.kind
    return bar
  }
}

/**
 * The margin bars of every marked line.
 * @param state - the editor state.
 * @returns one bar per line of each mark, in document order.
 */
function barsOf(state: EditorState): RangeSet<GutterMarker> {
  const { doc } = state
  const bars: Array<Range<GutterMarker>> = []
  for (const mark of state.field(marks).held) {
    const first = doc.lineAt(Math.min(mark.from, doc.length))
    if (mark.kind === 'removed') {
      bars.push(new ChangeBar(mark.kind, mark.id).range(first.from))
      continue
    }
    for (let line = first; ; line = doc.line(line.number + 1)) {
      bars.push(new ChangeBar(mark.kind, mark.id).range(line.from))
      if (line.to >= mark.to || line.number === doc.lines) break
    }
  }
  return RangeSet.of(bars, true)
}

/** The margin bars, built again only when a mark or the text changed: the gutter asks for them on every view update. */
const bars = StateField.define<RangeSet<GutterMarker>>({
  create: barsOf,
  update: (value, { state, startState }) => state.field(marks) === startState.field(marks) ? value : barsOf(state),
})

/** The lines a mark's review shows as they were, with its actions. */
class ChangeReview extends WidgetType {
  constructor(readonly mark: HeldMark, readonly labels: ChangeMarkLabels) {
    super()
  }

  override eq(other: ChangeReview): boolean {
    return other.mark.id === this.mark.id && other.mark.old === this.mark.old
  }

  override toDOM(view: EditorView): HTMLElement {
    // The editor measures a block widget by its border box, so the spacing around the review is the outer element's
    // padding, never a margin, which would put the line numbers below it out of step with their lines.
    const review = document.createElement('div')
    review.className = 'cm-changeReview'
    const box = document.createElement('div')
    box.className = 'cm-changeReviewBox'
    review.append(box)
    if (this.mark.old !== '') {
      const old = document.createElement('pre')
      old.className = 'cm-changeOld'
      old.textContent = this.mark.old
      box.append(old)
    }
    const actions = document.createElement('div')
    actions.className = 'cm-changeActions'
    const button = (label: string, kind: 'outline' | 'primary', run: () => void): HTMLButtonElement => {
      const element = document.createElement('button')
      element.type = 'button'
      element.className = 'cm-changeAction'
      element.dataset.kind = kind
      element.textContent = label
      element.addEventListener('mousedown', (event) => { event.preventDefault() })
      element.addEventListener('click', run)
      return element
    }
    const { id, revertFrom, revertTo, insert } = this.mark
    actions.append(
      button(this.labels.keep, 'outline', () => { view.dispatch({ effects: dropMark.of(id) }) }),
      button(this.labels.revert, 'primary', () => {
        view.dispatch({ changes: { from: revertFrom, to: revertTo, insert }, effects: dropMark.of(id), userEvent: 'input' })
      }),
    )
    box.append(actions)
    return review
  }

  override ignoreEvent(): boolean {
    return true
  }
}

/** The words a mark's review shows, in the reader's language. */
export interface ChangeMarkLabels {
  readonly keep: string
  readonly revert: string
}

/**
 * The change marks: the margin bars, a pressed bar's review, and its actions.
 * @param labels - the review's button labels.
 * @returns the editor extension.
 */
export function changeMarks(labels: ChangeMarkLabels): Extension {
  const decorations = EditorView.decorations.compute([marks], (state): DecorationSet => {
    const { held, open } = state.field(marks)
    const mark = held.find(candidate => candidate.id === open)
    if (mark === undefined) return Decoration.none
    const end = state.doc.lineAt(Math.min(mark.to, state.doc.length)).to
    const ranges = [Decoration.widget({ widget: new ChangeReview(mark, labels), block: true, side: 1 }).range(end)]
    if (mark.kind !== 'removed') {
      for (let line = state.doc.lineAt(mark.from); ; line = state.doc.line(line.number + 1)) {
        ranges.push(Decoration.line({ class: 'cm-changedLine', attributes: { 'data-kind': mark.kind } }).range(line.from))
        if (line.to >= mark.to || line.number === state.doc.lines) break
      }
    }
    return Decoration.set(ranges, true)
  })
  return [
    marks,
    bars,
    decorations,
    gutter({
      class: 'cm-changeGutter',
      markers: view => view.state.field(bars),
      domEventHandlers: {
        mousedown: (view, line) => {
          const mark = view.state.field(marks).held.find((candidate) => {
            const from = view.state.doc.lineAt(Math.min(candidate.from, view.state.doc.length)).from
            return line.from >= from && line.from <= Math.max(candidate.to, from)
          })
          if (mark === undefined) return false
          view.dispatch({ effects: toggleMark.of(mark.id) })
          return true
        },
      },
    }),
  ]
}
