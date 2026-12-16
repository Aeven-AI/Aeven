/** General Settings row choosing whether a shared link shows the question with the reply. */

import type { SnapshotStore } from '@aeven/client-store'
import type { InjectFace, PropsLocale, PropsRuntime } from '@aeven/client-ui-slots'
import { SettingsRow, Switch } from '@aeven/client-ui-primitives'
import type {} from '@aeven/client-ui-settings/client'

/** Registration-side face of the row. */
export interface IncludePromptRowInjected {
  hooks: {
    /** The account's choice, bound as useIncludePrompt. */
    includePrompt: SnapshotStore<boolean>
  }
  /** Turn the question in shared links on or off. */
  setIncludePrompt: (enabled: boolean) => void
}

/** Full Settings-row props. */
export type IncludePromptRowProps =
  PropsRuntime<'settings.general.item'>
  & PropsLocale<'share'>
  & InjectFace<IncludePromptRowInjected>

/**
 * Render the switch.
 * @param props - composed Settings slot props.
 * @returns the preference row.
 */
export function IncludePromptRow({ useIncludePrompt, setIncludePrompt, t }: IncludePromptRowProps) {
  const enabled = useIncludePrompt(value => value)
  return (
    <SettingsRow
      title={t('settings.title')}
      description={t('settings.description')}
      control={<Switch checked={enabled} onChange={setIncludePrompt} label={t('settings.title')} />}
    />
  )
}
