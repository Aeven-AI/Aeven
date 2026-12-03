/** General Settings row letting the account's other devices ask this Mac for Pages and Keynote files. */

import type { SnapshotStore } from '@aeven/client-store'
import type { InjectFace, PropsLocale, PropsRuntime } from '@aeven/client-ui-slots'
import { SettingsRow, Switch } from '@aeven/client-ui-primitives'

/** Registration-side Mac-export face. */
export interface MacExportRowInjected {
  hooks: {
    /** This Mac's stored choice, bound as useMacExport; undefined where the Host offers none. */
    macExport: SnapshotStore<boolean | undefined>
  }
  /** Allow or refuse requests from the account's other devices. */
  setMacExport: (allowed: boolean) => void
}

/** Full Settings-row props. */
export type MacExportRowProps =
  PropsRuntime<'settings.general.item'>
  & PropsLocale<'settings'>
  & InjectFace<MacExportRowInjected>

/**
 * Render the Mac-export switch, or nothing on a Host that is not a Mac desktop.
 * @param props - composed Settings slot props.
 * @returns the preference row, or null.
 */
export function MacExportRow({ useMacExport, setMacExport, t }: MacExportRowProps) {
  const allowed = useMacExport(value => value)
  if (allowed === undefined) return null
  return (
    <SettingsRow
      title={t('macExport.title')}
      description={t('macExport.description')}
      info={{ title: t('macExport.title'), body: t('macExport.info'), closeLabel: t('close') }}
      control={<Switch checked={allowed} onChange={setMacExport} label={t('macExport.title')} />}
    />
  )
}
