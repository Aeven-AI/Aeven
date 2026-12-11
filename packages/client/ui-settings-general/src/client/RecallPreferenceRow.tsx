/** General Settings row turning one recall preference on or off. */

import type { SnapshotStore } from '@aeven/client-store'
import type { InjectFace, PropsLocale, PropsRuntime } from '@aeven/client-ui-slots'
import { SettingsRow, Switch } from '@aeven/client-ui-primitives'

/** Registration-side recall-preference face. */
export interface RecallPreferenceRowInjected {
  hooks: {
    /** The account's stored choice, bound as useRecallPreference. */
    recallPreference: SnapshotStore<boolean>
  }
  /** Turn the preference on or off. */
  setRecallPreference: (enabled: boolean) => void
  /**
   * The row's copy: `recall` for the relevance judgment, `sharedMemory` for the account's own memory in shared
   * projects' chats.
   */
  copy: 'recall' | 'sharedMemory'
}

/** Full Settings-row props. */
export type RecallPreferenceRowProps =
  PropsRuntime<'settings.general.item'>
  & PropsLocale<'settings'>
  & InjectFace<RecallPreferenceRowInjected>

/**
 * Render one recall-preference switch.
 * @param props - composed Settings slot props.
 * @returns the preference row.
 */
export function RecallPreferenceRow({ useRecallPreference, setRecallPreference, copy, t }: RecallPreferenceRowProps) {
  const enabled = useRecallPreference(value => value)
  return (
    <SettingsRow
      title={t(`${copy}.title`)}
      description={t(`${copy}.description`)}
      info={{ title: t(`${copy}.title`), body: t(`${copy}.info`), closeLabel: t('close') }}
      control={<Switch checked={enabled} onChange={setRecallPreference} label={t(`${copy}.title`)} />}
    />
  )
}
