/** General Settings row turning the suggested next message on or off. */
import type { SnapshotStore } from '@aeven/client-store'
import type { InjectFace, PropsLocale, PropsRuntime } from '@aeven/client-ui-slots'
import { SettingsRow, Switch } from '@aeven/client-ui-primitives'

/** Registration-side switch face. */
export interface NextPromptRowInjected {
  hooks: {
    /** The account's choice, bound as useNextPromptEnabled. */
    nextPromptEnabled: SnapshotStore<boolean>
  }
  /** Turn the suggestion on or off for the account. */
  setNextPromptEnabled: (enabled: boolean) => void
}

/** Full Settings-row props. */
export type NextPromptRowProps =
  PropsRuntime<'settings.general.item'>
  & PropsLocale<'conversation'>
  & InjectFace<NextPromptRowInjected>

/**
 * Render the suggestion switch.
 * @param props - composed Settings slot props.
 * @returns the preference row.
 */
export function NextPromptRow({ useNextPromptEnabled, setNextPromptEnabled, t }: NextPromptRowProps) {
  const enabled = useNextPromptEnabled(value => value)
  return (
    <SettingsRow
      title={t('settings.nextPrompt.title')}
      description={t('settings.nextPrompt.description')}
      info={{ title: t('settings.nextPrompt.title'), body: t('settings.nextPrompt.info'), closeLabel: t('settings.nextPrompt.close') }}
      control={<Switch checked={enabled} onChange={setNextPromptEnabled} label={t('settings.nextPrompt.title')} />}
    />
  )
}
