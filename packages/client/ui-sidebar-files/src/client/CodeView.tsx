/**
 * The source of an open text file in the Files pane: a CodeMirror view with line numbers, set in the pane's code
 * type (the code font at 14/22, the label colour on the pane's own background) and coloured from the theme's
 * highlight palette, the same tokens the conversation's code blocks use. Long lines wrap, as the explorer's source
 * view always has. It takes edits when the file can be saved, with undo and redo, Tab indenting, and ⌘S/Ctrl+S
 * handed to the owner; otherwise it is read-only. Only the lines on screen are drawn, so a long file scrolls without
 * laying out every line.
 */
import { useEffect, useLayoutEffect, useRef, type MouseEvent as ReactMouseEvent } from 'react'
import { Annotation, Compartment, EditorState, Transaction, type Text } from '@codemirror/state'
import { Decoration, EditorView, ViewPlugin, WidgetType, keymap, lineNumbers, type DecorationSet, type ViewUpdate } from '@codemirror/view'
import type { WorkspaceClippedLine } from '@aeven/api-workspace-files/types'
import { assertNever } from '@aeven/util-values'
import type { SourceEdit, SourceEditState } from './source-menu.ts'
import { defaultKeymap, history, historyKeymap, indentWithTab, redo, redoDepth, selectAll, undo, undoDepth } from '@codemirror/commands'
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language'
import { tags } from '@lezer/highlight'
import { grammarFor } from './grammar.ts'
import { addChangeMarks, changeMarks, changesBetween, clearChangeMarks, type ChangeMarkLabels } from './change-marks.ts'
import css from './FilesPane.module.css'

/** The theme's highlight palette (ui-theme highlight.css) over the grammar's tags, as highlight.js maps its classes. */
const PALETTE = HighlightStyle.define([
  { tag: [tags.keyword, tags.typeName, tags.standard(tags.name), tags.tagName], color: 'var(--hljs-keyword)' },
  { tag: [tags.string, tags.attributeValue, tags.special(tags.string)], color: 'var(--hljs-string)' },
  { tag: [tags.comment, tags.quote], color: 'var(--hljs-comment)' },
  { tag: [tags.number, tags.bool, tags.null, tags.atom], color: 'var(--hljs-number)' },
  { tag: [tags.function(tags.variableName), tags.function(tags.propertyName), tags.heading, tags.className], color: 'var(--hljs-function)' },
  { tag: [tags.attributeName, tags.propertyName, tags.variableName], color: 'var(--hljs-params)' },
  { tag: [tags.punctuation, tags.operator, tags.angleBracket], color: 'var(--hljs-punctuation)' },
  { tag: [tags.link, tags.regexp, tags.url], color: 'var(--hljs-link)' },
  { tag: tags.strong, fontWeight: 'bold' },
  { tag: tags.emphasis, fontStyle: 'italic' },
])

/**
 * The explorer's source type on CodeMirror's parts. The text keeps the 16px top inset the source always had inside
 * the pane's 20px body inset; the gutter starts on the pane's page inset and the code follows it.
 */
const LOOK = EditorView.theme({
  '&': {
    height: '100%',
    color: 'var(--dsw-alias-label-primary)',
    backgroundColor: 'transparent',
    font: 'var(--dsw-font-markdown-code-block)',
  },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': {
    fontFamily: 'inherit',
    lineHeight: 'inherit',
    scrollbarWidth: 'none',
  },
  '.cm-content': {
    padding: '36px 0 56px',
    caretColor: 'var(--dsw-alias-label-primary)',
  },
  '.cm-line': { padding: '0 calc(var(--dsw-aeven-page-inset) + 16px) 0 0' },
  '.cm-gutters': {
    // 2px past the page inset lines the numbers up with the close and Files glyphs above them.
    paddingLeft: 'calc(var(--dsw-aeven-page-inset) + 2px)',
    border: 'none',
    backgroundColor: 'transparent',
    color: 'var(--dsw-alias-label-tertiary)',
  },
  // The numbers' 16px space before the code holds the change margin: 6px after the number, then the 10px margin.
  '.cm-lineNumbers .cm-gutterElement': { padding: '0 6px 0 0', minWidth: '2ch', textAlign: 'left' },
  '.cm-changeGutter .cm-gutterElement': { display: 'flex', width: '10px', padding: '0', cursor: 'pointer' },
  '.cm-changeBar': { display: 'block', width: '3px', height: '100%', borderRadius: '2px' },
  '.cm-changeBar[data-kind="added"]': { backgroundColor: 'var(--hljs-string)' },
  '.cm-changeBar[data-kind="changed"]': { backgroundColor: 'var(--hljs-number)' },
  '.cm-changeBar[data-kind="removed"]': { height: '6px', backgroundColor: 'var(--hljs-keyword)', transform: 'translateY(-3px)' },
  '.cm-changedLine[data-kind="added"]': { backgroundColor: 'color-mix(in srgb, var(--hljs-string) 10%, transparent)' },
  '.cm-changedLine[data-kind="changed"]': { backgroundColor: 'color-mix(in srgb, var(--hljs-number) 10%, transparent)' },
  '.cm-clipped': { color: 'var(--dsw-alias-label-tertiary)' },
  '.cm-changeReview': { padding: '4px 0 8px' },
  '.cm-changeReviewBox': {
    padding: '8px',
    borderRadius: 'var(--dsw-aeven-radius-compact)',
    backgroundColor: 'var(--dsw-alias-interactive-bg-hover)',
  },
  '.cm-changeOld': {
    margin: '0',
    padding: '0 8px',
    borderRadius: '8px',
    font: 'inherit',
    whiteSpace: 'pre-wrap',
    wordBreak: 'break-all',
    color: 'var(--dsw-alias-label-secondary)',
    backgroundColor: 'color-mix(in srgb, var(--hljs-keyword) 10%, transparent)',
  },
  '.cm-changeActions': { display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '8px' },
  // The app's small buttons: the outline one first, the primary one last.
  '.cm-changeAction': {
    height: '32px',
    padding: '0 12px',
    borderRadius: 'var(--dsw-aeven-radius-compact)',
    font: '400 0.875rem/1.25rem var(--dsw-font-family)',
    cursor: 'pointer',
  },
  '.cm-changeAction[data-kind="outline"]': {
    border: '0.5px solid var(--dsw-alias-border-l3)',
    backgroundColor: 'transparent',
    color: 'var(--dsw-alias-label-primary)',
  },
  '.cm-changeAction[data-kind="outline"]:hover': { backgroundColor: 'var(--dsw-alias-interactive-bg-hover)' },
  '.cm-changeAction[data-kind="primary"]': {
    border: 'none',
    backgroundColor: 'var(--dsw-alias-button-primary-fill)',
    color: 'var(--dsw-alias-label-primary-foreground)',
  },
  '.cm-selectionBackground, &.cm-focused .cm-selectionBackground, ::selection': {
    backgroundColor: 'var(--dsw-alias-interactive-bg-active)',
  },
  // Unwrapped lines scroll sideways under the margin, which takes the sidebar's fill to cover them; a fade after the
  // margin shows once the text is scrolled, and one at the right edge while text runs past it.
  '&[data-unwrapped] .cm-gutters': { backgroundColor: 'var(--dsw-specific-sidebar-fill)' },
  '&[data-unwrapped] .cm-gutters::after, &[data-unwrapped]::after': {
    content: '""',
    position: 'absolute',
    top: '0',
    bottom: '0',
    width: '24px',
    opacity: '0',
    pointerEvents: 'none',
    transition: 'opacity 150ms ease',
  },
  '&[data-unwrapped] .cm-gutters::after': {
    right: '-24px',
    background: 'linear-gradient(to right, var(--dsw-specific-sidebar-fill), transparent)',
  },
  '&[data-unwrapped]::after': {
    right: '0',
    zIndex: '300',
    background: 'linear-gradient(to left, var(--dsw-specific-sidebar-fill), transparent)',
  },
  '&[data-scrolled-left] .cm-gutters::after, &[data-more-right]::after': { opacity: '1' },
})

/** Marks an unwrapped editor, and whether text lies past its left or right edge, for the fades the theme draws. */
const sidewaysEdges = ViewPlugin.fromClass(class {
  constructor(readonly view: EditorView) {
    view.dom.setAttribute('data-unwrapped', '')
    view.scrollDOM.addEventListener('scroll', this.measure, { passive: true })
    this.measure()
  }

  update(update: ViewUpdate): void {
    if (update.geometryChanged || update.docChanged) this.measure()
  }

  readonly measure = (): void => {
    this.view.requestMeasure({
      read: ({ scrollDOM }) => ({
        left: scrollDOM.scrollLeft > 0,
        right: scrollDOM.scrollLeft + scrollDOM.clientWidth < scrollDOM.scrollWidth - 1,
      }),
      write: ({ left, right }, { dom }) => {
        dom.toggleAttribute('data-scrolled-left', left)
        dom.toggleAttribute('data-more-right', right)
      },
    })
  }

  destroy(): void {
    this.view.scrollDOM.removeEventListener('scroll', this.measure)
    for (const name of ['data-unwrapped', 'data-scrolled-left', 'data-more-right']) this.view.dom.removeAttribute(name)
  }
})

/** The end of a shortened line: an ellipsis, as code editors draw a line they stop rendering. */
class ClippedTail extends WidgetType {
  override eq(): boolean {
    return true
  }

  override toDOM(): HTMLElement {
    const tail = document.createElement('span')
    tail.className = 'cm-clipped'
    tail.textContent = '…'
    tail.setAttribute('aria-hidden', 'true')
    return tail
  }
}

/**
 * The ellipses that end the shortened lines.
 * @param doc - the document shown.
 * @param clipped - the shortened lines.
 * @returns the decorations.
 */
function clippedTails(doc: Text, clipped: readonly WorkspaceClippedLine[]): DecorationSet {
  return Decoration.set(clipped.filter(entry => entry.line <= doc.lines).map(entry =>
    Decoration.widget({ widget: new ClippedTail(), side: 1 }).range(doc.line(entry.line).to)))
}

/** The longest text the view colours by its grammar; a longer one shows uncoloured. */
const MAX_HIGHLIGHT_CHARS = 4 * 1024 * 1024

/** Marks the transaction that loads the file's text, so loading is not reported as an edit. */
const loading = Annotation.define<true>()

/** What the source view hands back to the file that owns it. */
export interface CodeViewHandle {
  /** The editor's whole text now. */
  readonly text: () => string
  /**
   * Replace the whole text as an edit of the reader's, which saves and can be undone.
   * @param text - the new text.
   */
  readonly replace: (text: string) => void
  /** What the right-click menu's edit actions can do now. */
  readonly editState: () => SourceEditState
  /**
   * Run one edit action of the right-click menu on the editor, as the platform's own menu would.
   * @param action - the action.
   */
  readonly edit: (action: SourceEdit) => void
}

/**
 * Show one file's text, editable when the file can be saved.
 * @param props - whether line numbers show and long lines wrap, where an unwrapped line scrolls sideways; a right-click
 * handler for the view's menu; the numbers beside the shown lines when they differ from the file's; an earlier
 * version to mark the differences from, or null; the button labels of a change mark's review; the shortened lines,
 * which end in an ellipsis; the text to show and its load count, which a reload bumps so even an unchanged text
 * replaces the editor's own; the file name its grammar is chosen by, whether the view is on screen, its accessible
 * name, whether it takes edits, and the owner's callbacks: `onEdited` after each edit, `onSaveNow` for ⌘S/Ctrl+S,
 * and `onReady` with the handle that reads the text.
 * @returns the source view.
 */
export function CodeView({
  text, loads, baseline, name, visible, label, editable, markLabels, clipped, numberOf, reviewable = true, showLineNumbers, wrapLines,
  onContextMenu, onEdited, onSaveNow, onReady,
}: {
  text: string
  showLineNumbers: boolean
  wrapLines: boolean
  onContextMenu?: ((event: ReactMouseEvent<HTMLDivElement>) => void) | undefined
  /** Whether pressing a change bar opens its old lines with Keep and Revert; false shows the bars only. */
  reviewable?: boolean | undefined
  numberOf?: ((line: number) => string) | undefined
  baseline: string | null
  loads: number
  markLabels: ChangeMarkLabels
  clipped: readonly WorkspaceClippedLine[]
  name: string
  visible: boolean
  label: string
  editable: boolean
  onEdited?: (() => void) | undefined
  onSaveNow?: (() => void) | undefined
  onReady?: ((handle: CodeViewHandle | null) => void) | undefined
}) {
  const host = useRef<HTMLDivElement>(null)
  const view = useRef<EditorView | null>(null)
  const access = useRef(new Compartment())
  const numbers = useRef(new Compartment())
  const wrapping = useRef(new Compartment())
  // The layout the editor is made with; later changes reconfigure it in place.
  const layout = useRef({ showLineNumbers, wrapLines })
  layout.current = { showLineNumbers, wrapLines }
  // The owner's latest callbacks, read when an edit or a key press happens rather than fixed when the editor was made.
  const callbacks = useRef({ onEdited, onSaveNow })
  callbacks.current = { onEdited, onSaveNow }
  // The shortened lines of the text shown, read whenever the editor draws.
  const clipping = useRef(clipped)
  clipping.current = clipped
  // The numbers beside the shown lines when they are not the file's own, as for a split long line.
  const numbering = useRef(numberOf)
  numbering.current = numberOf
  // A hidden view reads as scrolled to the top, so the last position the reader scrolled to is kept for its return.
  const scrolled = useRef(0)
  // The text the editor was made with; later texts load into the same editor, keeping its place.
  const initial = useRef(text)

  useEffect(() => {
    const parent = host.current
    if (parent === null) return undefined
    const editor = new EditorView({
      parent,
      state: EditorState.create({
        doc: initial.current,
        extensions: [
          numbers.current.of(layout.current.showLineNumbers ? numberGutter(numbering) : []),
          changeMarks(reviewable ? markLabels : null),
          history(),
          keymap.of([
            { key: 'Mod-s', preventDefault: true, run: () => { callbacks.current.onSaveNow?.(); return true } },
            ...defaultKeymap,
            ...historyKeymap,
            indentWithTab,
          ]),
          wrapping.current.of(layout.current.wrapLines ? EditorView.lineWrapping : sidewaysEdges),
          access.current.of(EditorState.readOnly.of(true)),
          EditorView.contentAttributes.of({ 'aria-label': label }),
          EditorView.updateListener.of((update) => {
            if (update.docChanged && !update.transactions.some(transaction => transaction.annotation(loading) === true)) {
              callbacks.current.onEdited?.()
            }
          }),
          EditorView.decorations.of(view => clippedTails(view.state.doc, clipping.current)),
          syntaxHighlighting(PALETTE),
          LOOK,
          // Colouring a text of many megabytes would keep the parser busy for longer than the reader waits.
          initial.current.length > MAX_HIGHLIGHT_CHARS ? [] : grammarFor(name),
        ],
      }),
    })
    view.current = editor
    scrolled.current = 0
    const keep = (): void => { scrolled.current = editor.scrollDOM.scrollTop }
    editor.scrollDOM.addEventListener('scroll', keep, { passive: true })
    onReady?.({
      text: () => editor.state.doc.toString(),
      replace: (next) => { editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: next }, userEvent: 'input' }) },
      editState: () => ({
        editable: !editor.state.readOnly,
        undo: undoDepth(editor.state) > 0,
        redo: redoDepth(editor.state) > 0,
        selection: editor.state.selection.ranges.some(range => !range.empty),
      }),
      edit: (action) => { runEdit(editor, action) },
    })
    return () => {
      onReady?.(null)
      editor.scrollDOM.removeEventListener('scroll', keep)
      editor.destroy()
      view.current = null
    }
    // The editor lives as long as the file's name and accessible name; texts and callbacks reach it without a remake.
  }, [label, name])

  // A new text from disk changes only the lines that differ, outside the undo history and not as an edit, so the
  // reader keeps their place, and each changed run of lines gets a mark in the margin.
  useEffect(() => {
    const editor = view.current
    if (editor === null || editor.state.doc.toString() === text) return
    const { changes, marks } = changesBetween(editor.state.doc, editor.state.toText(text))
    editor.dispatch({
      changes,
      effects: addChangeMarks.of(marks),
      annotations: [loading.of(true), Transaction.addToHistory.of(false)],
    })
  }, [text, loads])

  useEffect(() => {
    view.current?.dispatch({ effects: access.current.reconfigure(EditorState.readOnly.of(!editable)) })
  }, [editable])

  useEffect(() => {
    view.current?.dispatch({ effects: [
      numbers.current.reconfigure(showLineNumbers ? numberGutter(numbering) : []),
      wrapping.current.reconfigure(wrapLines ? EditorView.lineWrapping : sidewaysEdges),
    ] })
  }, [showLineNumbers, wrapLines])

  // A comparison marks every run of lines that differs from the earlier version; leaving it drops the marks.
  useEffect(() => {
    const editor = view.current
    if (editor === null) return
    const marks = baseline === null ? [] : changesBetween(editor.state.toText(baseline), editor.state.doc).marks
    editor.dispatch({ effects: [clearChangeMarks.of(null), addChangeMarks.of(marks)] })
  }, [baseline])

  useLayoutEffect(() => {
    const editor = view.current
    if (editor === null || !visible) return
    editor.scrollDOM.scrollTop = scrolled.current
    editor.requestMeasure()
  }, [visible])

  return <div ref={host} className={css.codeView} onContextMenu={onContextMenu} />
}

/**
 * Run one edit action on the editor. Cut and Copy go through the page's copy command, which the editor answers as it
 * answers the keyboard; Paste reads the clipboard, which a browser may ask the reader to allow.
 * @param editor - the editor.
 * @param action - the action.
 */
function runEdit(editor: EditorView, action: SourceEdit): void {
  editor.focus()
  switch (action) {
    case 'undo': undo(editor); return
    case 'redo': redo(editor); return
    case 'selectAll': selectAll(editor); return
    case 'cut':
    case 'copy':
      // `execCommand` is deprecated but remains the only call that raises the editor's own copy and cut handling.
      // oxlint-disable-next-line typescript/no-deprecated -- no replacement fires the editor's copy and cut events.
      document.execCommand(action)
      return
    case 'paste':
      void navigator.clipboard.readText().then((text) => {
        if (!editor.state.readOnly) editor.dispatch(editor.state.replaceSelection(text), { userEvent: 'input.paste', scrollIntoView: true })
      }, () => {
        // The reader refused clipboard access, or the page may not read it: nothing is pasted, as when the clipboard is empty.
      })
      return
    default: assertNever(action)
  }
}

/**
 * The line-number margin.
 * @param numbering - the numbers beside the shown lines when they are not the file's own.
 * @returns the margin's extension.
 */
function numberGutter(numbering: { readonly current: ((line: number) => string) | undefined }) {
  return lineNumbers({ formatNumber: line => numbering.current?.(line) ?? String(line) })
}
