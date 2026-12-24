/**
 * The notifications question after sign-in: Aeven's standard modal with Enable and Close actions, and the
 * dialog explaining Brave's push setting when turning the switch on fails there. The question waits until no other
 * dialog has shown for {@link QUIET_MS}, so it comes after the passkey popup that follows a sign-in.
 */
import { useEffect, useState } from 'react'
import type { ObservableSnapshot } from '@aeven/client-store'
import type { InjectFace, PropsLocale, PropsRuntime } from '@aeven/client-ui-slots'
import type {} from '@aeven/client-ui-layout/client'
import { Button, Modal } from '@aeven/client-ui-primitives'
import type { NotificationsState } from './NotificationsRow.tsx'
import css from './NotificationsPrompt.module.css'

/** How long no other dialog must show before the question opens. */
const QUIET_MS = 3_000

/** Registration-side face of the overlay. */
export interface NotificationsPromptInjected {
  hooks: {
    /** This device's switch, bound as useNotifications. */
    notifications: ObservableSnapshot<NotificationsState>
    /** Whether the question is waiting for the reader, bound as useAsking. */
    asking: ObservableSnapshot<boolean>
  }
  /** Turn notifications on or off for this device. */
  setNotifications: (enabled: boolean) => void
  /** The reader closed the question. */
  dismiss: () => void
  /** Close the Brave push dialog. */
  closeBraveHelp: () => void
}

/** Full overlay props. */
export type NotificationsPromptProps =
  PropsRuntime<'shell.overlay'>
  & PropsLocale<'push'>
  & InjectFace<NotificationsPromptInjected>

/**
 * Whether no dialog has shown on the page for {@link QUIET_MS}, watched only while `active`.
 * @param active - whether the caller waits for a quiet page.
 * @returns true once the page stayed quiet; it stays true afterwards.
 */
function useQuietPage(active: boolean): boolean {
  const [quiet, setQuiet] = useState(false)
  useEffect(() => {
    if (!active || quiet) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const check = (): void => {
      const open = document.querySelector('[role="dialog"]') !== null
      if (open) {
        clearTimeout(timer)
        timer = undefined
      } else {
        timer ??= setTimeout(() => { setQuiet(true) }, QUIET_MS)
      }
    }
    // Modals portal themselves into the body.
    const observer = new MutationObserver(check)
    observer.observe(document.body, { childList: true, subtree: true })
    check()
    return () => {
      observer.disconnect()
      clearTimeout(timer)
    }
  }, [active, quiet])
  return quiet
}

/**
 * Render the question while it waits and the page is quiet, and the Brave dialog while it is open.
 * @param props - composed overlay slot props.
 * @returns the dialogs, or nothing.
 */
export function NotificationsPrompt(props: NotificationsPromptProps) {
  const { useNotifications, useAsking, setNotifications, dismiss, closeBraveHelp, t } = props
  const state = useNotifications(value => value)
  const asking = useAsking(value => value)
  const quiet = useQuietPage(asking)
  return (
    <>
      <Modal
        open={asking && quiet}
        onClose={dismiss}
        title={t('title')}
        description={t('description')}
        closeLabel={t('close')}
        footer={(
          <div className={css.actions}>
            <Button variant="primary" onClick={() => { setNotifications(true) }}>{t('enable')}</Button>
            <Button variant="outline" onClick={dismiss}>{t('close')}</Button>
          </div>
        )}
      >
        {state.blocked ? <p className={css.blocked}>{t('blocked')}</p> : undefined}
      </Modal>
      <Modal open={state.braveHelp} onClose={closeBraveHelp} title={t('braveTitle')} description={t('braveBody')} closeLabel={t('close')} />
    </>
  )
}
