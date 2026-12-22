/** Heading over the general rows that follow the Appearance rows in the section. */

import type { PropsLocale, PropsRuntime } from '@aeven/client-ui-slots'
import { SettingsGroup } from '@aeven/client-ui-primitives'

/** Full Settings-row props. */
export type GeneralHeadingProps = PropsRuntime<'settings.general.item'> & PropsLocale<'settings'>

/**
 * Render the General heading; the rows registered after it, such as Language, read as its group.
 * @param props - composed Settings slot props.
 * @returns the heading.
 */
export function GeneralHeading({ t }: GeneralHeadingProps) {
  return <SettingsGroup title={t('general.heading')} />
}
