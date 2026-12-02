/**
 * The card of a subscription this Host does not serve. While a desktop of the account that is on serves it, the card
 * says so and its body names that desktop; otherwise it is its header alone, which opens the desktop hand-off dialog.
 */

import { useState } from 'react'
import type { GrokBuildSettingsKey } from '../locales.ts'
import type { GrokBuildSettingsInjected } from '../types.ts'
import { bodyStyle, cardBodyStyle, foldoutStyle } from '../styles.ts'
import { CardHeader } from './CardHeader.tsx'

/**
 * Render the launcher card.
 * @param props - the translation function, the card's title and description keys, the name of the desktop that serves
 *   the subscription when one is on, and the hand-off opener.
 * @returns the card.
 */
export function DesktopHandoffCard(props: {
  t: GrokBuildSettingsInjected['t']
  titleKey: GrokBuildSettingsKey
  descriptionKey: GrokBuildSettingsKey
  /** The desktop that is on and serves the subscription; undefined when none does. */
  desktop?: string | undefined
  onOpen: () => void
}) {
  const { t, desktop } = props
  const [open, setOpen] = useState(false)
  if (desktop === undefined) {
    return (
      <li style={foldoutStyle(false)}>
        <CardHeader
          t={t}
          title={t(props.titleKey)}
          description={t(props.descriptionKey)}
          status="signed-out"
          statusLabel={t('signedOut')}
          open={false}
          onToggle={props.onOpen}
        />
      </li>
    )
  }
  const name = desktop === '' ? t('onDesktopUnnamed') : desktop
  return (
    <li style={foldoutStyle(open)}>
      <CardHeader
        t={t}
        title={t(props.titleKey)}
        description={t(props.descriptionKey)}
        status="signed-in"
        statusLabel={t('onDesktop', { name })}
        open={open}
        onToggle={() => { setOpen(!open) }}
      />
      {open ? (
        <div style={cardBodyStyle}>
          <p style={bodyStyle}>{t('onDesktopBody', { name })}</p>
        </div>
      ) : null}
    </li>
  )
}
