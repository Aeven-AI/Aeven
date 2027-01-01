/** @jsxImportSource @aeven-native/dom */
/**
 * What changed in one file since an earlier version, in the lines, folds and colours of the web's VersionDiff.tsx.
 * That one draws in CodeMirror, which needs a browser's page; this one takes the changes and the grammar from it.
 */

import { memo, useEffect, useMemo, useState, useSyncExternalStore, type ReactElement } from 'react'
import { Chunk } from '@codemirror/merge'
import type { Text } from '@codemirror/state'
import type { VersionDiff as WebVersionDiff } from '@aeven/client-ui-sidebar-files/src/client/VersionDiff.tsx'
import css from '@aeven/client-ui-sidebar-files/src/client/VersionsDialog.module.css'
import { CodeSource, TONES } from './code-source'

/** Unchanged lines kept on each side of a change, and the shortest run beyond them that folds. */
const FOLD = { margin: 3, minSize: 4 }
/** Lines drawn in one go; a long file's others follow, a frame each time. */
const BATCH = 80
const LABELS = { keep: '', revert: '' }

/** A run of lines of one of the two texts, or of unchanged ones folded away. */
interface Block { readonly kind: 'same' | 'added' | 'removed' | 'fold'; readonly from: number; readonly to: number }

/** One line of the text before or after. */
interface Line { readonly kind: Exclude<Block['kind'], 'fold'>; readonly line: number }

/** The numbers of the lines a changed run covers; none in a text without any. */
function covered(doc: Text, from: number, to: number, end: number): readonly [number, number] | undefined {
  return from === to || doc.length === 0 ? undefined : [doc.lineAt(from).number, doc.lineAt(end).number]
}

function blocksOf(before: Text, now: Text): { readonly blocks: readonly Block[]; readonly added: number; readonly removed: number } {
  const blocks: Block[] = []
  let [added, removed, next, first] = [0, 0, 1, true]
  const unchanged = (to: number, last: boolean): void => {
    const [from, until] = [first ? next : next + FOLD.margin, last ? to : to - FOLD.margin]
    if (until - from + 1 < FOLD.minSize) { if (next <= to) blocks.push({ kind: 'same', from: next, to }); return }
    if (next < from) blocks.push({ kind: 'same', from: next, to: from - 1 })
    blocks.push({ kind: 'fold', from, to: until })
    if (until < to) blocks.push({ kind: 'same', from: until + 1, to })
  }
  for (const chunk of Chunk.build(before, now)) {
    const gone = covered(before, chunk.fromA, chunk.toA, chunk.endA)
    const come = covered(now, chunk.fromB, chunk.toB, chunk.endB)
    // Lines removed at the very end stand after the last line.
    const at = chunk.fromB > now.length ? now.lines + 1 : now.lineAt(chunk.fromB).number
    unchanged(at - 1, false)
    first = false
    if (gone !== undefined) { blocks.push({ kind: 'removed', from: gone[0], to: gone[1] }); removed += gone[1] - gone[0] + 1 }
    if (come !== undefined) { blocks.push({ kind: 'added', from: come[0], to: come[1] }); added += come[1] - come[0] + 1 }
    next = come === undefined ? at : come[1] + 1
  }
  if (now.length > 0) unchanged(now.lines, true)
  return { blocks, added, removed }
}

const CLASSES = { same: 'cm-line', added: 'cm-line cm-changedLine', removed: 'cm-deletedLine' } as const

/** One line; `colours` tells it that the grammar has come further. */
const Row = memo(function Row({ source, line, kind }: { readonly source: CodeSource; readonly line: number; readonly kind: keyof typeof CLASSES; readonly colours: number }): ReactElement {
  const runs = source.runs(line)
  return (
    <div className={CLASSES[kind]}>
      {runs.length === 0 ? '\u200B' : runs.map((run, index) => <span key={String(index)} style={run.tone === undefined ? undefined : TONES[run.tone]}>{run.text}</span>)}
    </div>
  )
})

export function VersionDiff({ place, glyph, before, now, t }: Parameters<typeof WebVersionDiff>[0]): ReactElement {
  const [made] = useState(() => {
    const texts = { before: new CodeSource(before, place, LABELS), now: new CodeSource(now, place, LABELS) }
    return { ...texts, ...blocksOf(texts.before.state.doc, texts.now.state.doc) }
  })
  const [opened, setOpened] = useState<ReadonlySet<Block>>(() => new Set())
  const [drawn, setDrawn] = useState(BATCH)
  useSyncExternalStore(made.now.subscribe, () => made.now.colours)
  useSyncExternalStore(made.before.subscribe, () => made.before.colours)
  useEffect(() => () => { made.before.dispose(); made.now.dispose() }, [made])
  const rows = useMemo(() => made.blocks.flatMap((block): readonly (Block | Line)[] => block.kind === 'fold' && !opened.has(block)
    ? [block]
    : Array.from({ length: block.to - block.from + 1 }, (_, index) => ({ kind: block.kind === 'fold' ? 'same' : block.kind, line: block.from + index }))), [made, opened])
  useEffect(() => {
    if (drawn >= rows.length) return
    const frame = requestAnimationFrame(() => { setDrawn(drawn + BATCH) })
    return () => { cancelAnimationFrame(frame) }
  }, [drawn, rows.length])
  const visible = useMemo(() => rows.slice(0, drawn), [rows, drawn])
  useEffect(() => {
    const last = (removed: boolean): number => visible.reduce((most, row) => 'line' in row && (row.kind === 'removed') === removed ? Math.max(most, row.line) : most, 0)
    made.now.colour(last(false))
    made.before.colour(last(true))
  }, [made, visible])
  const slash = place.lastIndexOf('/') + 1
  return (
    <section className={css['file']} aria-label={place}>
      {glyph !== undefined && (
        <header className={css['fileHead']}>
          <span className={css['fileGlyph']} aria-hidden="true">{glyph}</span>
          <span className={css['fileName']} title={place}>
            <span className={css['folder']}>{place.slice(0, slash)}</span>
            {place.slice(slash)}
          </span>
          {made.added > 0 && <span className={css['added']}>+{made.added}</span>}
          {made.removed > 0 && <span className={css['removed']}>−{made.removed}</span>}
        </header>
      )}
      <div className="cm-editor">
        {visible.map((row) => {
          if (!('line' in row)) {
            return <div key={`fold${String(row.from)}`} className="cm-collapsedLines" onClick={() => { setOpened(now => new Set([...now, row])) }}>{t('history.unchanged', { count: String(row.to - row.from + 1) })}</div>
          }
          const source = row.kind === 'removed' ? made.before : made.now
          return <Row key={`${row.kind === 'removed' ? '-' : ''}${String(row.line)}`} source={source} line={row.line} kind={row.kind} colours={source.colours} />
        })}
      </div>
    </section>
  )
}
