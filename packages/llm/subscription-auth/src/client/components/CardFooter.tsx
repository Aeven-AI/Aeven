/** The action row at the foot of an open subscription card: sign out, cancel the sign-in, or sign in. */

import type { ReactNode } from 'react'
import type { GrokBuildSettingsInjected } from '../types.ts'
import { cardFooterStyle, primaryButtonStyle, secondaryButtonStyle } from '../styles.ts'
import { BusyLabel } from './BusyLabel.tsx'

/**
 * Render the actions the card's sign-in state allows.
 * @param props - the translation function, the sign-in state, whether an action runs, and the three actions.
 * @returns the action row.
 */
export function CardFooter(props: {
  t: GrokBuildSettingsInjected['t']
  status: 'signed-out' | 'signing-in' | 'signed-in' | 'error'
  busy: boolean
  onSignOut: () => void
  onCancelLogin: () => void
  onSignIn: () => void
  /** Optional secondary actions placed immediately to the left of the primary footer action. */
  leadingActions?: ReactNode
}) {
  const { t, status, busy, leadingActions } = props
  return (
    <div style={cardFooterStyle}>
      {leadingActions}
      {status === 'signed-in' ? (
        <button type="button" style={secondaryButtonStyle} disabled={busy} onClick={props.onSignOut}>
          {t('logout')}
        </button>
      ) : null}
      {status === 'signing-in' ? (
        <button type="button" style={secondaryButtonStyle} disabled={busy} onClick={props.onCancelLogin}>
          {t('cancelLogin')}
        </button>
      ) : null}
      {status === 'signed-out' || status === 'error' ? (
        <button type="button" style={primaryButtonStyle} disabled={busy} onClick={props.onSignIn}>
          <BusyLabel busy={busy} label={t('signIn')} busyLabel={t('working')} />
        </button>
      ) : null}
    </div>
  )
}
