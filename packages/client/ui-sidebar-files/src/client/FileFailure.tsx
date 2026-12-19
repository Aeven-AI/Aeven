/** What the pane shows in place of a file it cannot open: what is wrong in plain words, and a button that tries again. */
import { useEffect, useState } from 'react'
import { Button, IconLucideCircleAlert, IconLucidePlug } from '@aeven/client-ui-primitives'
import type { TranslateNS } from '@aeven/client-ui-slots'
import css from './FilesPane.module.css'

/** Why a file did not open. */
export interface FileFailureReason {
  /** The reason as a sentence, or undefined when only the technical message is known, which goes to the console. */
  readonly line?: string | undefined
  /** Whether the app itself did not answer, as while it restarts; the pane then opens the file once it is back. */
  readonly lost: boolean
}

/**
 * The centred failure screen of the file viewer.
 * @param props.reason - why the file did not open; a new object for every attempt, which ends the button's spinner.
 * @param props.name - the file's name.
 * @param props.t - namespace-bound translate.
 * @param props.onRetry - opens the file again.
 * @returns the screen, filling its positioned parent.
 */
export function FileFailure({ reason, name, t, onRetry }: {
  reason: FileFailureReason
  name: string
  t: TranslateNS<'sidebarFiles'>
  onRetry: () => void
}) {
  const [trying, setTrying] = useState(false)
  useEffect(() => { setTrying(false) }, [reason])
  return (
    <div className={css.failure} role="alert">
      {reason.lost ? <IconLucidePlug /> : <IconLucideCircleAlert />}
      <div className={css.failureText}>
        <p className={css.failureTitle}>{reason.lost ? t('failure.lost') : t('failure.title', { name })}</p>
        <p>{reason.lost ? t('failure.lostText') : reason.line ?? t('failure.unknown')}</p>
      </div>
      <Button variant="primary" size="sm" busy={trying} onClick={() => { if (!trying) { setTrying(true); onRetry() } }}>{t('edit.retry')}</Button>
    </div>
  )
}
