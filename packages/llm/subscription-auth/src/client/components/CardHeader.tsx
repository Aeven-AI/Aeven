/** The header row every subscription card shares: name, description, sign-in state, and the disclosure chevron. */

import { IconChevronDownOutline14, Spinner, StateDot } from '@aeven/client-ui-primitives'
import { cardDescriptionStyle, cardHeaderStyle, cardNameStyle, chevronStyle, statusLabelStyle } from '../styles.ts'
import type { GrokBuildSettingsInjected } from '../types.ts'

/** Props of {@link CardHeader}. */
export interface CardHeaderProps {
  t: GrokBuildSettingsInjected['t']
  title: string
  description: string
  /** The card's sign-in or install state. */
  status: 'signed-in' | 'signed-out' | 'signing-in' | 'installing' | 'error'
  /** The state worded for the header. */
  statusLabel: string
  open: boolean
  onToggle: () => void
}

/**
 * Render a card header that discloses the card body.
 * @param props - the card's name, description, state, and disclosure.
 * @returns the header button.
 */
export function CardHeader({ t, title, description, status, statusLabel, open, onToggle }: CardHeaderProps) {
  return (
    <button
      type="button"
      style={cardHeaderStyle}
      aria-expanded={open}
      aria-label={`${t(open ? 'collapse' : 'expand')}: ${title}`}
      onClick={onToggle}
    >
      <span style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 4 }}>
        <span style={cardNameStyle}>{title}</span>
        <span style={cardDescriptionStyle}>{description}</span>
      </span>
      {/* Signed in is the resting state, so its dot stands alone and the
          label stays available to assistive technology and on hover. */}
      {status === 'signed-in'
        ? (
          <span style={statusLabelStyle} role="img" aria-label={statusLabel} title={statusLabel}>
            <StateDot state="done" />
          </span>
        )
        : status === 'installing'
          ? (
            <span style={statusLabelStyle} role="status" aria-label={statusLabel} title={statusLabel}>
              <Spinner />
            </span>
          )
          : status === 'signed-out'
            // Signed out shows nothing: the card's sign-in action says it.
            ? null
            : (
              <span style={statusLabelStyle}>
                <StateDot state={status === 'signing-in' ? 'ongoing' : 'error'} />
                {statusLabel}
              </span>
            )}
      <span style={chevronStyle(open)}><IconChevronDownOutline14 /></span>
    </button>
  )
}
