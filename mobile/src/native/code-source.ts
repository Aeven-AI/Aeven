/**
 * An open text file without a page to draw it in: CodeMirror's own state, history, grammars and change marks, which
 * need no browser, with the caret and selection the native lines show.
 */

import { history, insertNewlineAndIndent, redo, redoDepth, undo, undoDepth } from '@codemirror/commands'
import { ensureSyntaxTree, syntaxTreeAvailable } from '@codemirror/language'
import { Annotation, Compartment, EditorState, Transaction, type TransactionSpec } from '@codemirror/state'
import { highlightTree, tagHighlighter } from '@lezer/highlight'
import * as Clipboard from 'expo-clipboard'
import { addChangeMarks, changeMarks, changesBetween, dropMark, marks, toggleMark, type ChangeMarkLabels, type HeldMark } from '@aeven/client-ui-sidebar-files/src/client/change-marks.ts'
import { MAX_HIGHLIGHT_CHARS, PALETTE } from '@aeven/client-ui-sidebar-files/src/client/CodeView.tsx'
import { grammarFor } from '@aeven/client-ui-sidebar-files/src/client/grammar.ts'
import type { SourceEdit, SourceEditState } from '@aeven/client-ui-sidebar-files/src/client/source-menu.ts'

/** A stretch of a line in one colour; `tone` counts in {@link TONES}. */
export interface Run { readonly text: string; readonly tone: number | undefined; readonly selected: boolean }
/** The palette's colours and weights, as CSS. */
export const TONES = PALETTE.specs.map(({ tag: _tag, ...style }) => style as Readonly<Record<string, string>>)
const highlighter = tagHighlighter(PALETTE.specs.map(({ tag }, index) => ({ tag, class: String(index) })))

const loading = Annotation.define<true>()
/** CodeMirror's own width of a tab, in characters. */
export const TAB = 4
/** Lines coloured beyond those asked for. */
const AHEAD = 200
/** How long one idle slice colours, in ms. */
const SLICE_MS = 8

/** Text as drawn: a tab fills up to the next stop. */
export function untabbed(text: string, column = 0): string {
  if (!text.includes('\t')) return text
  let drawn = ''
  for (const part of text.split(/(\t)/u)) drawn += part === '\t' ? ' '.repeat(TAB - (column + drawn.length) % TAB) : part
  return drawn
}

export class CodeSource {
  state: EditorState
  /** The line the reader types in, and where its caret starts out. */
  active: { readonly line: number; readonly caret: number } | undefined
  /** Counts the times the caret was put somewhere other than by the field itself. */
  moves = 0
  /** Names each line for as long as it exists, so the field stays mounted, and the keyboard open, while lines come and go around it. */
  ids: number[]
  private nextId = 0
  /** What a field may still hold from before a line break, until the text it has to show reaches it. */
  private passed = ''
  /** Counts what the lines have to be drawn again for. */
  version = 0
  /** Counts how far the grammar has come. */
  colours = 0
  onEdited: (() => void) | undefined
  /** Where the finger last went down. */
  touched = 0
  private readonly access = new Compartment()
  private readonly listeners = new Set<() => void>()
  private readonly coloured: boolean
  private slice: ReturnType<typeof setTimeout> | undefined
  private wanted = 0
  /** How far the lines are drawn in their colours. */
  private reached = 0

  constructor(text: string, name: string, labels: ChangeMarkLabels) {
    this.coloured = text.length <= MAX_HIGHLIGHT_CHARS
    this.state = EditorState.create({ doc: text, extensions: [changeMarks(labels), this.access.of(EditorState.readOnly.of(true)), history(), this.coloured ? grammarFor(name) : []] })
    this.ids = Array.from({ length: this.state.doc.lines }, () => this.nextId++)
  }

  readonly subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }
  private changed(): void { this.version++; for (const listener of [...this.listeners]) listener() }

  lineOf(id: number): number { return this.ids.indexOf(id) + 1 }

  readonly dispatch = (transaction: Transaction): void => {
    const { doc: before } = this.state
    this.state = transaction.state
    if (transaction.docChanged) {
      const { doc } = this.state
      // From the last change to the first, so earlier places still hold. The text after a change keeps its line's name.
      const spans: { readonly at: number; readonly gone: number; readonly come: number }[] = []
      transaction.changes.iterChangedRanges((fromA, toA, fromB, toB) => {
        const at = before.lineAt(fromA).number
        spans.unshift({ at: at - 1, gone: before.lineAt(toA).number - at, come: doc.lineAt(toB).number - doc.lineAt(fromB).number })
      })
      for (const { at, gone, come } of spans) this.ids = [...this.ids.slice(0, at), ...Array.from({ length: come }, () => this.nextId++), ...this.ids.slice(at + gone)]
      this.reached = 0
      this.colour(this.wanted, 120)
      if (transaction.annotation(loading) !== true) this.onEdited?.()
    }
    this.changed()
  }
  run(spec: TransactionSpec): void { this.dispatch(this.state.update(spec)) }

  /** Take the file's new text from disk: outside the history, with a mark on each changed run of lines. */
  load(text: string): void {
    if (this.state.doc.toString() === text) return
    const { changes, marks } = changesBetween(this.state.doc, this.state.toText(text))
    this.active = undefined
    this.run({ changes, effects: addChangeMarks.of(marks), annotations: [loading.of(true), Transaction.addToHistory.of(false)] })
  }
  set editable(on: boolean) { this.run({ effects: this.access.reconfigure(EditorState.readOnly.of(!on)) }) }
  get editable(): boolean { return !this.state.readOnly }

  /** Parse up to a line, a slice at a time, and draw again once it is reached; `after` lets typing go first. */
  colour(line: number, after = 0): void {
    // Well past what is asked for, so a fling neither outruns the colours nor draws the lines again at every step.
    this.wanted = Math.min(line > this.wanted ? line + AHEAD : this.wanted, this.state.doc.lines)
    if (!this.coloured || this.slice !== undefined || this.wanted <= this.reached) return
    this.slice = setTimeout(() => {
      this.slice = undefined
      const to = this.state.doc.line(Math.min(this.wanted, this.state.doc.lines)).to
      const done = ensureSyntaxTree(this.state, to, SLICE_MS) !== null
      if (!done) { this.colour(this.wanted); return }
      this.reached = this.wanted
      this.colours++
      this.changed()
    }, after)
  }

  /** One line in its colours, uncoloured where the grammar has not been yet; a field needs its tabs as they are. */
  runs(number: number, raw = false): readonly Run[] {
    const { from, to, text } = this.state.doc.line(number)
    const { from: start, to: end } = this.state.selection.main
    const picks = this.active === undefined && end > start && end > from && start <= to
    const cuts: { readonly at: number; readonly end: number; readonly tone: number | undefined }[] = []
    let at = from
    // The tree kept in the state ends where the grammar was at the last edit; this one goes as far as it has come.
    const tree = this.coloured && syntaxTreeAvailable(this.state, to) ? ensureSyntaxTree(this.state, to, 0) : null
    if (tree !== null) {
      highlightTree(tree, highlighter, (a, b, classes) => {
        const [first, last] = [Math.max(a, at), Math.min(b, to)]
        if (first >= last) return
        if (first > at) cuts.push({ at, end: first, tone: undefined })
        // Of several matching tags the web's last rule wins.
        cuts.push({ at: first, end: last, tone: Math.max(...classes.split(' ').map(Number)) })
        at = last
      }, from, to)
    }
    if (at < to) cuts.push({ at, end: to, tone: undefined })
    const runs: Run[] = []
    let column = 0
    const put = (a: number, b: number, tone: number | undefined, selected: boolean): void => {
      if (a >= b) return
      const drawn = raw ? text.slice(a - from, b - from) : untabbed(text.slice(a - from, b - from), column)
      column += drawn.length
      runs.push({ text: drawn, tone, selected })
    }
    for (const cut of cuts) {
      if (!picks) { put(cut.at, cut.end, cut.tone, false); continue }
      const [a, b] = [Math.min(Math.max(start, cut.at), cut.end), Math.max(Math.min(end, cut.end), cut.at)]
      put(cut.at, a, cut.tone, false)
      put(a, b, cut.tone, true)
      put(b, cut.end, cut.tone, false)
    }
    // A selected empty line shows as a sliver, as an editor draws it.
    if (picks && runs.length === 0) runs.push({ text: ' ', tone: undefined, selected: true })
    return runs
  }

  /** The place in the text of a column as drawn. */
  place(number: number, column: number): number {
    const { from, text } = this.state.doc.line(number)
    let drawn = 0
    let at = 0
    while (at < text.length && drawn < column) { drawn += text[at] === '\t' ? TAB - drawn % TAB : 1; at++ }
    return from + at
  }

  /** Type at a place, or put the caret there. */
  edit(at: number): void {
    const line = this.state.doc.lineAt(at)
    if (this.editable) this.active = { line: line.number, caret: at - line.from }
    this.moves++
    this.passed = ''
    this.run({ selection: { anchor: at } })
  }
  leave(id: number): void {
    if (this.active?.line !== this.lineOf(id)) return
    this.active = undefined
    this.changed()
  }
  /** Take the field along to the caret's line after an edit that may have moved it. */
  private follow(id: number, held: string | undefined): void {
    const { head } = this.state.selection.main
    const line = this.state.doc.lineAt(head)
    const [was, now] = [this.ids.indexOf(id), line.number - 1]
    // A field whose text stays the same is not told to drop the line break it holds, so a new one takes over.
    const to = line.text === held && now > 0 ? now - 1 : now
    const ids = [...this.ids]
    ;[ids[was], ids[to]] = [ids[to]!, ids[was]!]
    this.ids = ids
    this.active = { line: line.number, caret: head - line.from }
    this.moves++
    if (to !== now) this.passed = ''
    this.changed()
  }

  /** What was typed on the active line, as the field reports it: its whole text now. */
  typed(id: number, field: string): void {
    if (this.active === undefined || !this.editable || this.active.line !== this.lineOf(id)) return
    const { from, text } = this.state.doc.line(this.active.line)
    const late = this.passed !== '' && field.startsWith(this.passed)
    const next = late ? text.slice(0, this.active.caret) + field.slice(this.passed.length) : field
    if (!late) this.passed = ''
    if (next === text) return
    let start = 0
    while (start < next.length && start < text.length && next[start] === text[start]) start++
    let tail = 0
    while (tail < next.length - start && tail < text.length - start && next[next.length - 1 - tail] === text[text.length - 1 - tail]) tail++
    const insert = next.slice(start, next.length - tail)
    const range = { from: from + start, to: from + text.length - tail }
    if (insert.includes('\n')) this.passed = next.slice(0, start + insert.lastIndexOf('\n') + 1)
    if (insert === '\n') {
      this.state = this.state.update({ selection: { anchor: range.from, head: range.to } }).state
      insertNewlineAndIndent({ state: this.state, dispatch: this.dispatch })
      this.follow(id, text)
      return
    }
    this.run({ changes: { ...range, insert }, selection: { anchor: range.from + insert.length }, userEvent: insert === '' ? 'delete.backward' : 'input.type' })
    if (insert.includes('\n')) this.follow(id, text)
  }
  /** Backspace at the start of a line joins it to the one above. */
  join(id: number): void {
    if (this.active === undefined || this.active.line === 1 || !this.editable || this.active.line !== this.lineOf(id)) return
    const { from } = this.state.doc.line(this.active.line)
    this.run({ changes: { from: from - 1, to: from }, selection: { anchor: from - 1 }, userEvent: 'delete.backward' })
    this.follow(id, undefined)
  }

  /** Select the word under the finger, unless something is selected already. */
  hold(): void {
    if (!this.state.selection.main.empty) return
    const at = Math.min(this.touched, this.state.doc.length)
    const line = this.state.doc.lineAt(at)
    const word = this.state.wordAt(at) ?? line
    this.run({ selection: { anchor: word.from, head: word.to } })
  }

  /** Stretch the selection from the end that stays to a place. */
  stretch(anchor: number, head: number): void { this.run({ selection: { anchor, head } }) }

  replace(text: string): void { this.active = undefined; this.run({ changes: { from: 0, to: this.state.doc.length, insert: text }, userEvent: 'input' }) }
  can(): SourceEditState {
    return { editable: this.editable, undo: undoDepth(this.state) > 0, redo: redoDepth(this.state) > 0, selection: !this.state.selection.main.empty }
  }
  /** Run one action of the pane's menu. */
  act(action: SourceEdit): void {
    const { from, to } = this.state.selection.main
    switch (action) {
      case 'undo': this.active = undefined; undo(this); return
      case 'redo': this.active = undefined; redo(this); return
      case 'selectAll': this.active = undefined; this.run({ selection: { anchor: 0, head: this.state.doc.length } }); return
      case 'cut': case 'copy':
        if (from === to) return
        void Clipboard.setStringAsync(this.state.sliceDoc(from, to))
        if (action === 'cut' && this.editable) this.run({ changes: { from, to }, selection: { anchor: from }, userEvent: 'delete.cut' })
        return
      case 'paste':
        void Clipboard.getStringAsync().then((text) => { if (this.editable && text !== '') { this.active = undefined; this.run({ ...this.state.replaceSelection(text), userEvent: 'input.paste' }) } })
    }
  }

  /** The change mark on a line, if one is. */
  markOn(number: number): HeldMark | undefined {
    const { held } = this.state.field(marks)
    if (held.length === 0) return undefined
    const { from, to } = this.state.doc.line(number)
    return held.find(mark => mark.kind === 'removed' ? mark.from >= from && mark.from <= to : from <= mark.to && to >= mark.from)
  }
  /** The mark whose review shows, and the line it shows under. */
  get review(): { readonly mark: HeldMark; readonly line: number } | undefined {
    const { held, open } = this.state.field(marks)
    const mark = open === null ? undefined : held.find(entry => entry.id === open)
    return mark === undefined ? undefined : { mark, line: this.state.doc.lineAt(Math.min(mark.to, this.state.doc.length)).number }
  }
  toggle(mark: HeldMark): void { this.run({ effects: toggleMark.of(mark.id) }) }
  keep(mark: HeldMark): void { this.run({ effects: dropMark.of(mark.id) }) }
  revert(mark: HeldMark): void { this.run({ changes: { from: mark.revertFrom, to: mark.revertTo, insert: mark.insert }, effects: dropMark.of(mark.id), userEvent: 'input' }) }

  dispose(): void { clearTimeout(this.slice); this.slice = undefined; this.listeners.clear() }
}
