/** General Settings row turning notifications on or off for this device. */

import type { ObservableSnapshot } from '@aeven/client-store'
import type { InjectFace, PropsLocale, PropsRuntime } from '@aeven/client-ui-slots'
import { Modal, SettingsRow, Switch } from '@aeven/client-ui-primitives'

/** The row's state: the switch, whether the operating system refuses notifications to Æven, and whether Brave's push help shows. */
export interface NotificationsState {
  readonly enabled: boolean
  readonly blocked: boolean
  /** Turning on just failed because Brave's push messaging is off; the dialog explaining the setting is open. */
  readonly braveHelp: boolean
}

/** Registration-side notifications face. */
export interface NotificationsRowInjected {
  hooks: {
    /** This device's switch, bound as useNotifications. */
    notifications: ObservableSnapshot<NotificationsState>
  }
  /** Turn notifications on or off for this device. */
  setNotifications: (enabled: boolean) => void
  /** Close the Brave push dialog. */
  closeBraveHelp: () => void
}

/** Full Settings-row props. */
export type NotificationsRowProps =
  PropsRuntime<'settings.general.item'>
  & PropsLocale<'push'>
  & InjectFace<NotificationsRowInjected>

/**
 * Render the notifications switch.
 * @param props - composed Settings slot props.
 * @returns the preference row.
 */
export function NotificationsRow({ useNotifications, setNotifications, closeBraveHelp, t }: NotificationsRowProps) {
  const state = useNotifications(value => value)
  return (
    <>
      <SettingsRow
        title={t('title')}
        description={state.blocked ? t('blocked') : t('description')}
        info={{ title: t('title'), body: t('info'), closeLabel: t('close') }}
        control={<Switch checked={state.enabled} onChange={setNotifications} label={t('title')} />}
      />
      <Modal open={state.braveHelp} onClose={closeBraveHelp} title={t('braveTitle')} description={t('braveBody')} closeLabel={t('close')} />
    </>
  )
}
