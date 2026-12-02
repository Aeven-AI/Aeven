/** The card of a subscription this Host does not serve: its header alone, which opens the desktop hand-off dialog. */

import type { GrokBuildSettingsKey } from '../locales.ts'
import type { GrokBuildSettingsInjected } from '../types.ts'
import { foldoutStyle } from '../styles.ts'
import { CardHeader } from './CardHeader.tsx'

/**
 * Render the launcher card.
 * @param props - the translation function, the card's title and description keys, and the hand-off opener.
 * @returns the card.
 */
export function DesktopHandoffCard(props: {
  t: GrokBuildSettingsInjected['t']
  titleKey: GrokBuildSettingsKey
  descriptionKey: GrokBuildSettingsKey
  onOpen: () => void
}) {
  const { t } = props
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
