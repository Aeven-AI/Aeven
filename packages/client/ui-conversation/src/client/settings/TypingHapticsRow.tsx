/** General Settings row turning the vibration for each keystroke on or off on this phone. */
import type { SnapshotStore } from '@aeven/client-store'
import type { InjectFace, PropsLocale, PropsRuntime } from '@aeven/client-ui-slots'
import { SettingsRow, Switch } from '@aeven/client-ui-primitives'

/** Registration-side switch face. */
export interface TypingHapticsRowInjected {
  hooks: {
    /** This device's switch, bound as useTypingHaptics. */
    typingHaptics: SnapshotStore<boolean>
  }
  /** Turn typing vibration on or off on this device. */
  setTypingHaptics: (enabled: boolean) => void
}

/** Full Settings-row props. */
export type TypingHapticsRowProps =
  PropsRuntime<'settings.general.item'>
  & PropsLocale<'conversation'>
  & InjectFace<TypingHapticsRowInjected>

/**
 * Render the typing vibration switch.
 * @param props - composed Settings slot props.
 * @returns the preference row.
 */
export function TypingHapticsRow({ useTypingHaptics, setTypingHaptics, t }: TypingHapticsRowProps) {
  const enabled = useTypingHaptics(value => value)
  return (
    <SettingsRow
      title={t('settings.haptics.title')}
      description={t('settings.haptics.description')}
      info={{ title: t('settings.haptics.title'), body: t('settings.haptics.info'), closeLabel: t('settings.haptics.close') }}
      control={<Switch checked={enabled} onChange={setTypingHaptics} label={t('settings.haptics.title')} />}
    />
  )
}
