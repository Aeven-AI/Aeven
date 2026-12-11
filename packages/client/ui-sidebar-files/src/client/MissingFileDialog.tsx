/**
 * The dialog that tells the reader a file they opened is neither here nor stored, such as one another device of the
 * account wrote and has not synced. Every surface that opens a file through `ctx.sidebarFiles` shows it in place of
 * an empty Files pane or a "not found" page.
 */
import type { ReactNode } from 'react'
import { Button, Modal } from '@aeven/client-ui-primitives'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@aeven/client-ui-slots'
import type {} from '@aeven/client-ui-layout/client'

/** Registration-side business face for the dialog. */
export interface MissingFileDialogInjected {
  hooks: {
    /** The path of the file the dialog reports, undefined while it is closed; bound by the renderer as useMissing. */
    missing: HostObservable<{ readonly path: string | undefined }>
  }
  /** Close the dialog. */
  close: () => void
}

/** Composed props: standard kit, this entry's injected share, and the `sidebarFiles` dictionaries. */
export type MissingFileDialogProps = PropsRuntime<'shell.overlay'> & InjectFace<MissingFileDialogInjected> & PropsLocale<'sidebarFiles'>

/**
 * Render the dialog while a file is reported missing.
 * @param props - the reported path, the close action, and the translator.
 * @returns the dialog, or null while no file is reported.
 */
export function MissingFileDialog({ useMissing, close, t }: MissingFileDialogProps): ReactNode {
  const path = useMissing(snapshot => snapshot.path)
  if (path === undefined) return null
  const name = path.split(/[/\\]/u).filter(part => part !== '').pop() ?? path
  return (
    <Modal
      open
      onClose={close}
      closeLabel={t('missing.close')}
      title={t('missing.title')}
      description={t('missing.body', { name })}
      footer={<Button variant="outline" onClick={close}>{t('missing.close')}</Button>}
    />
  )
}
