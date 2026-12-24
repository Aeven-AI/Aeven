/** The Appearance rows that open the section: theme, text size, and how conversations look. */
import { SettingsGroup } from '@aeven/client-ui-primitives'
import type { PropsRenderSlots, PropsRuntime } from '@aeven/client-ui-slots'
import type {} from '@aeven/client-ui-settings/client'

/** Full component props: General item owner share, and item render share. */
export type AppearanceSectionComponentProps =
  PropsRuntime<'settings.general.item'> & PropsRenderSlots<'settings.appearance.item'>

/**
 * Render the contributed rows; the section's own Appearance title heads them.
 * @param props - composed slot props.
 * @returns the group element tree.
 */
export function AppearanceSection({ renderSlot }: AppearanceSectionComponentProps) {
  return (
    <SettingsGroup>
      {renderSlot('settings.appearance.item', {})}
    </SettingsGroup>
  )
}
