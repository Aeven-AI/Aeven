/** General Settings row turning the vibration while Æven's reply streams on or off on this phone. */
import type { SnapshotStore } from '@aeven/client-store'
import type { InjectFace, PropsLocale, PropsRuntime } from '@aeven/client-ui-slots'
import { SettingsRow, Switch } from '@aeven/client-ui-primitives'

/** Registration-side switch face. */
export interface ReplyHapticsRowInjected {
  hooks: {
    /** This device's switch, bound as useReplyHaptics. */
    replyHaptics: SnapshotStore<boolean>
  }
  /** Turn reply vibration on or off on this device. */
  setReplyHaptics: (enabled: boolean) => void
}

/** Full Settings-row props. */
export type ReplyHapticsRowProps =
  PropsRuntime<'settings.general.item'>
  & PropsLocale<'conversation'>
  & InjectFace<ReplyHapticsRowInjected>

/**
 * Render the reply vibration switch.
 * @param props - composed Settings slot props.
 * @returns the preference row.
 */
export function ReplyHapticsRow({ useReplyHaptics, setReplyHaptics, t }: ReplyHapticsRowProps) {
  const enabled = useReplyHaptics(value => value)
  return (
    <SettingsRow
      title={t('settings.haptics.title')}
      description={t('settings.haptics.description')}
      info={{ title: t('settings.haptics.title'), body: t('settings.haptics.info'), closeLabel: t('settings.haptics.close') }}
      control={<Switch checked={enabled} onChange={setReplyHaptics} label={t('settings.haptics.title')} />}
    />
  )
}
