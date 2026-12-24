/** @jsxImportSource @aeven-native/dom */
/**
 * The rows of a file table. A native scroll view holds everything inside it, so the icons, which the web hangs in the
 * column beside the scroller, are a column of their own here.
 */

import type { MouseEvent, UIEvent } from 'react'
import { fileGlyph } from '@aeven/client-ui-primitives'
import css from '@aeven/client-ui-deliverables/src/client/ProducedFiles.module.css'
import { useState } from 'react'

interface ProducedFile { readonly path: string; readonly counts?: { readonly added: number; readonly deleted: number } | undefined }
type Translate = (key: string, values?: Record<string, string>) => string

const GROUPED = new Intl.NumberFormat('en-US')
const name = (path: string): string => path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1)
const FADE = { left: 'transparent, #000 24px', right: '#000 calc(100% - 24px), transparent' }

export function Counts({ counts, t }: { readonly counts: NonNullable<ProducedFile['counts']>; readonly t: Translate }): React.JSX.Element {
  return (
    <>
      <span className={css['added']}>{t('changes.added', { count: GROUPED.format(counts.added) })}</span>
      <span className={css['deleted']}>{t('changes.deleted', { count: GROUPED.format(counts.deleted) })}</span>
    </>
  )
}

export function FileRows({ files, created, openFile, menu, t }: {
  readonly files: readonly ProducedFile[]
  readonly created: boolean
  readonly openFile: (file: ProducedFile) => void
  readonly menu: ((path: string) => (event: MouseEvent) => void) | undefined
  readonly t: Translate
}): React.JSX.Element {
  // Each side fades only while text is hidden past it, as the web's scroll-driven animation has it.
  const [hidden, setHidden] = useState({ left: false, right: true })
  const follow = ({ currentTarget: { scrollLeft, scrollWidth, clientWidth } }: UIEvent<HTMLElement>): void => {
    const next = { left: scrollLeft > 1, right: scrollLeft + clientWidth < scrollWidth - 1 }
    if (next.left !== hidden.left || next.right !== hidden.right) setHidden(next)
  }
  const mask = hidden.left || hidden.right ? `linear-gradient(to right, ${hidden.left ? FADE.left : '#000 0px'}, ${hidden.right ? FADE.right : '#000 100%'})` : 'none'
  return (
    <div className={css['list']}>
      <div className={css['icons']}>
        {files.map(file => <span key={file.path} className={css['icon']}>{fileGlyph(name(file.path))}</span>)}
      </div>
      <ul className={css['rows']} style={{ maskImage: mask }} onScroll={follow}>
        {files.map(file => (
          <li key={file.path}>
            <button type="button" className={css['row']} aria-label={t('produced.open', { name: file.path })} onClick={() => { openFile(file) }} onContextMenu={menu?.(file.path)}>
              <span className={css['rowName']}><span className={css['path']}>{file.path}</span></span>
              {!created && file.counts !== undefined && <span className={css['counts']}><Counts counts={file.counts} t={t} /></span>}
            </button>
          </li>
        ))}
      </ul>
    </div>
  )
}
