/** The rows of a file table: every path beside its icon, scrolling sideways under the icon column. */
import type { MouseEvent } from 'react'
import { fileGlyph } from '@aeven/client-ui-primitives'
import type { ProducedFilesProps } from './ProducedFiles.tsx'
import { basename, type ProducedFile } from './turn-deliverables.ts'
import css from './ProducedFiles.module.css'

const GROUPED = new Intl.NumberFormat('en-US')
type Translate = ProducedFilesProps['t']

/** Props of {@link FileRows}. */
export interface FileRowsProps {
  readonly files: readonly ProducedFile[]
  /** Whether the Turn created these files; their rows carry no line counts. */
  readonly created: boolean
  readonly openFile: (file: ProducedFile) => void
  readonly menu: ((path: string) => (event: MouseEvent) => void) | undefined
  readonly t: Translate
}

/**
 * Added and deleted line counts in the card's colors.
 * @param props - the counts and the card's copy.
 * @returns both counts.
 */
export function Counts({ counts, t }: { counts: NonNullable<ProducedFile['counts']>; t: Translate }) {
  return <>
    <span className={css.added}>{t('changes.added', { count: GROUPED.format(counts.added) })}</span>
    <span className={css.deleted}>{t('changes.deleted', { count: GROUPED.format(counts.deleted) })}</span>
  </>
}

/**
 * Render a file table's rows.
 * @param props - the files and what their rows do.
 * @returns the scrolling list.
 */
export function FileRows({ files, created, openFile, menu, t }: FileRowsProps) {
  return (
    <div className={css.list}>
      <ul className={css.rows}>
        {files.map(file => (
          <li key={file.path} data-produced-file={created || undefined}>
            <button type="button" className={css.row} title={file.path}
              aria-label={t('produced.open', { name: file.path })}
              onClick={() => { openFile(file) }}
              onContextMenu={menu?.(file.path)}>
              <span className={css.rowName}>
                {fileGlyph(basename(file.path))}
                <span className={css.path}>{file.path}</span>
              </span>
              {!created && file.counts !== undefined && <span className={css.counts}><Counts counts={file.counts} t={t} /></span>}
            </button>
          </li>
        ))}
      </ul>
    </div>
  )
}
