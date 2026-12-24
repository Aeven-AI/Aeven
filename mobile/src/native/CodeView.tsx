/** @jsxImportSource @aeven-native/dom */
/**
 * The source of an open text file in the Files pane. The web shows it in CodeMirror, which draws and measures in a
 * browser's page; here CodeMirror keeps the text, its history, colours and change marks, and native lines show them.
 */

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type ReactElement } from 'react'
import { MAX_HIGHLIGHT_CHARS, PALETTE, type CodeView as WebCodeView, type CodeViewHandle } from '@aeven/client-ui-sidebar-files/src/client/CodeView.tsx'
import type { HeldMark } from '@aeven/client-ui-sidebar-files/src/client/change-marks.ts'
import css from '@aeven/client-ui-sidebar-files/src/client/FilesPane.module.css'
import type { CodeLinesProps } from './code-lines'
import './code-lines'
import { CodeSource } from './code-source'

export { MAX_HIGHLIGHT_CHARS, PALETTE, type CodeViewHandle }
type Props = Parameters<typeof WebCodeView>[0]
/** The element the native lines stand in; its properties go to them. */
const Lines = 'avn-code' as 'div'

export function CodeView({ text, loads, name, label, editable, markLabels, clipped, numberOf, showLineNumbers, wrapLines, onContextMenu, onEdited, onReady }: Props): ReactElement {
  const first = useRef(text)
  const source = useMemo(() => new CodeSource(first.current, name, markLabels), [name]) // eslint-disable-line react-hooks/exhaustive-deps -- a file keeps its editor, as on the web
  const [edges, setEdges] = useState({ left: false, right: false, gutter: 0 })
  source.onEdited = onEdited
  useEffect(() => {
    onReady?.({ text: () => source.state.doc.toString(), replace: (next) => { source.replace(next) }, editState: () => source.can(), edit: (action) => { source.act(action) } })
    return () => { onReady?.(null); source.dispose() }
  }, [source]) // eslint-disable-line react-hooks/exhaustive-deps -- once for each editor
  useEffect(() => { source.load(text) }, [source, text, loads])
  useLayoutEffect(() => { source.editable = editable }, [source, editable])
  const shortened = useMemo(() => new Set(clipped.map(entry => entry.line)), [clipped])
  const review = (mark: HeldMark): ReactElement => (
    <div className="cm-changeReview">
      <div className="cm-changeReviewBox">
        {mark.old !== '' && <pre className="cm-changeOld">{mark.old}</pre>}
        <div className="cm-changeActions">
          <button type="button" className="cm-changeAction" data-kind="outline" onClick={() => { source.keep(mark) }}>{markLabels.keep}</button>
          <button type="button" className="cm-changeAction" data-kind="primary" onClick={() => { source.revert(mark) }}>{markLabels.revert}</button>
        </div>
      </div>
    </div>
  )
  const onEdges = (left: boolean, right: boolean, gutter: number): void => {
    setEdges(now => now.left === left && now.right === right && now.gutter === gutter ? now : { left, right, gutter })
  }
  const lines: CodeLinesProps = { source, numberOf, numbered: showLineNumbers, wrapped: wrapLines, clipped: shortened, review, onEdges }
  return (
    <div
      className={css['codeView']}
      onContextMenuCapture={(event: MouseEvent) => { if (source.active !== undefined) event.stopPropagation(); else source.hold() }}
      onContextMenu={onContextMenu}
    >
      <Lines className="cm-editor" aria-label={label} {...lines} />
      {!wrapLines && <div className="cm-edge" data-side="left" data-on={edges.left ? '' : undefined} style={{ left: edges.gutter }} />}
      {!wrapLines && <div className="cm-edge" data-side="right" data-on={edges.right ? '' : undefined} />}
    </div>
  )
}
