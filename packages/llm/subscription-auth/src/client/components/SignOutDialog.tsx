/** The confirmation every subscription card asks before it signs out. */

import { Button, Modal } from '@aeven/client-ui-primitives'
import type { GrokBuildSettingsInjected } from '../types.ts'
import { BusyLabel } from './BusyLabel.tsx'

/** Props of {@link SignOutDialog}. */
export interface SignOutDialogProps {
  t: GrokBuildSettingsInjected['t']
  open: boolean
  /** The subscription's name, as its card titles it. */
  provider: string
  /** The sign-out request is in flight; the dialog stays open and its actions wait. */
  busy: boolean
  onCancel: () => void
  onConfirm: () => void
}

/**
 * Ask whether to sign out of one subscription, in a modal over the Settings page.
 * @param props - the provider name, open and busy state, and the two answers.
 * @returns the dialog.
 */
export function SignOutDialog({ t, open, provider, busy, onCancel, onConfirm }: SignOutDialogProps) {
  return (
    <Modal
      open={open}
      onClose={() => { if (!busy) onCancel() }}
      title={t('logoutConfirmTitle', { provider })}
      description={t('logoutConfirmBody')}
      closeLabel={t('cancel')}
      footer={(
        <>
          <Button variant="outline" autoFocus disabled={busy} onClick={onCancel}>{t('cancel')}</Button>
          <Button
            variant="primary"
            style={{ background: 'var(--dsw-alias-state-error-primary)', color: '#fff' }}
            disabled={busy}
            onClick={onConfirm}
          >
            <BusyLabel busy={busy} label={t('logoutConfirmAction')} busyLabel={t('working')} />
          </Button>
        </>
      )}
    />
  )
}
