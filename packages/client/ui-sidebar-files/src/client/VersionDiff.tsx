/**
 * What changed in one file since an earlier version: its lines, with the removed ones above the ones that took their
 * place and long unchanged runs folded, under the file's name and its counts where several files show. It is read-only
 * and coloured as the source view is; only the lines on screen are drawn.
 * @module
 */
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { getChunks, getOriginalDoc, unifiedMergeView } from '@codemirror/merge'
import { EditorState, type Text } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { syntaxHighlighting } from '@codemirror/language'
import type { TranslateNS } from '@aeven/client-ui-slots'
import { MAX_HIGHLIGHT_CHARS, PALETTE } from './CodeView.tsx'
import { grammarFor } from './grammar.ts'
import css from './VersionsDialog.module.css'

/** Unchanged lines kept on each side of a change, and the shortest run beyond them that folds. */
const FOLD = { margin: 3, minSize: 4 }

const ADDED = 'color-mix(in srgb, var(--dsw-alias-state-success-primary) 9%, transparent)'
const REMOVED = 'color-mix(in srgb, var(--dsw-alias-state-error-primary) 8%, transparent)'
/**
 * The diff's type and colours: the source view's type on the stage itself, and the app's added and removed colours
 * from edge to edge, each with its sign so a change reads without its colour. The code fades out towards a fold and back in after it.
 */
const LOOK = EditorView.theme({
  '&': { color: 'var(--dsw-alias-label-primary)', backgroundColor: 'transparent', font: 'var(--dsw-font-markdown-code-block)' },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': { fontFamily: 'inherit', lineHeight: 'inherit', overflowX: 'hidden' },
  '.cm-content': { padding: '0' },
  '.cm-line': { padding: '0 var(--versions-inset) 0 calc(var(--versions-inset) + 18px)' },
  '&.cm-merge-b .cm-changedLine': { position: 'relative', backgroundColor: ADDED },
  '.cm-deletedChunk': { padding: '0', backgroundColor: REMOVED },
  '.cm-deletedLine': { position: 'relative', padding: '0 var(--versions-inset) 0 calc(var(--versions-inset) + 18px)' },
  '.cm-changedLine::before, .cm-deletedLine::before': { position: 'absolute', left: 'var(--versions-inset)' },
  '.cm-changedLine::before': { content: '"+"', color: 'var(--dsw-alias-state-success-primary)' },
  '.cm-deletedLine::before': { content: '"−"', color: 'var(--dsw-alias-state-error-primary)' },
  '&.cm-merge-b .cm-collapsedLines': {
    position: 'relative',
    padding: '5px var(--versions-inset) 5px calc(var(--versions-inset) + 18px)',
    color: 'var(--dsw-alias-label-tertiary)',
    background: 'none',
    font: '400 0.875rem/1.375rem var(--dsw-font-family)',
    transition: 'color 160ms ease',
  },
  '&.cm-merge-b .cm-collapsedLines:hover': { color: 'var(--dsw-alias-label-primary)' },
  // Each fade lies over the unchanged lines beside the fold, never over a change: FOLD keeps three.
  '&.cm-merge-b .cm-collapsedLines::before, &.cm-merge-b .cm-collapsedLines::after': {
    position: 'absolute',
    zIndex: '1',
    right: '0',
    left: '0',
    height: '44px',
    margin: '0',
    content: '""',
    pointerEvents: 'none',
  },
  '&.cm-merge-b .cm-collapsedLines::before': { bottom: '100%', background: 'linear-gradient(to bottom, transparent, var(--dsw-alias-bg-module-platform))' },
  '&.cm-merge-b .cm-collapsedLines::after': { top: '100%', background: 'linear-gradient(to top, transparent, var(--dsw-alias-bg-module-platform))' },
  // A fold that opens or ends the file has nothing to fade on that side.
  '&.cm-merge-b .cm-content > .cm-collapsedLines:first-child::before, &.cm-merge-b .cm-content > .cm-collapsedLines:last-child::after': { display: 'none' },
  '.cm-selectionBackground, &.cm-focused .cm-selectionBackground, ::selection': { backgroundColor: 'var(--dsw-alias-interactive-bg-active)' },
})

/**
 * How many lines a run of changed text covers.
 * @param doc - the text.
 * @param from - the run's start.
 * @param to - the run's end, past its last line break; equal to `from` for an empty run.
 * @param end - the end of the run's last line.
 * @returns the number of lines.
 */
const linesIn = (doc: Text, from: number, to: number, end: number): number =>
  // An empty text has one empty line, which is no line of a file that is not there.
  from === to || doc.length === 0 ? 0 : doc.lineAt(end).number - doc.lineAt(from).number + 1

/**
 * One file's changes.
 * @param props.place - the file's name or its place in the app.
 * @param props.glyph - the file kind's glyph for the heading; absent where the dialog's title names the file.
 * @param props.before - the earlier version's text, empty when the version does not hold the file.
 * @param props.now - the text now, empty when the file is gone.
 * @param props.t - the pane's translations.
 * @returns the changes. The texts are fixed when it is made; another version is another element.
 */
export function VersionDiff({ place, glyph, before, now, t }: {
  readonly place: string
  readonly glyph?: ReactNode
  readonly before: string
  readonly now: string
  readonly t: TranslateNS<'sidebarFiles'>
}): ReactNode {
  const host = useRef<HTMLDivElement>(null)
  const [count, setCount] = useState({ added: 0, removed: 0 })
  const made = useRef({ before, now, place, folded: t('history.unchanged', { count: '$' }) })
  useLayoutEffect(() => {
    if (host.current === null) return undefined
    const { before, now, place, folded } = made.current
    const editor = new EditorView({
      parent: host.current,
      state: EditorState.create({
        doc: now,
        extensions: [
          unifiedMergeView({ original: before, mergeControls: false, gutter: false, highlightChanges: false, collapseUnchanged: FOLD }),
          EditorState.phrases.of({ '$ unchanged lines': folded, '$ more lines': folded }),
          EditorState.readOnly.of(true),
          EditorView.editable.of(false),
          EditorView.lineWrapping,
          EditorView.contentAttributes.of({ 'aria-label': place }),
          syntaxHighlighting(PALETTE),
          LOOK,
          now.length > MAX_HIGHLIGHT_CHARS ? [] : grammarFor(place),
        ],
      }),
    })
    const { doc } = editor.state
    const original = getOriginalDoc(editor.state)
    let added = 0
    let removed = 0
    for (const chunk of getChunks(editor.state)?.chunks ?? []) {
      added += linesIn(doc, chunk.fromB, chunk.toB, chunk.endB)
      removed += linesIn(original, chunk.fromA, chunk.toA, chunk.endA)
    }
    setCount({ added, removed })
    return () => { editor.destroy() }
  }, [])
  const slash = place.lastIndexOf('/') + 1
  return (
    <section className={css.file} aria-label={place}>
      {glyph !== undefined && (
        <header className={css.fileHead}>
          <span className={css.fileGlyph} aria-hidden="true">{glyph}</span>
          <span className={css.fileName} title={place}>
            <span className={css.folder}>{place.slice(0, slash)}</span>
            {place.slice(slash)}
          </span>
          {count.added > 0 && <span className={css.added}>+{count.added}</span>}
          {count.removed > 0 && <span className={css.removed}>−{count.removed}</span>}
        </header>
      )}
      <div ref={host} />
    </section>
  )
}
