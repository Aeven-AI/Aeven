/** General Settings heading with the switch that shows or hides the Advanced rows that follow it in the section. */

import type { SnapshotStore } from '@aeven/client-store'
import type { InjectFace, PropsLocale, PropsRuntime } from '@aeven/client-ui-slots'
import { Switch } from '@aeven/client-ui-primitives'
import css from './AdvancedHeading.module.css'

/** Registration-side Advanced face. */
export interface AdvancedHeadingInjected {
  hooks: {
    /** Whether the Advanced rows show, bound as useAdvancedOpen. */
    advancedOpen: SnapshotStore<boolean>
  }
  /** Show or hide the Advanced rows. */
  setAdvancedOpen: (open: boolean) => void
}

/** Full Settings-row props. */
export type AdvancedHeadingProps =
  PropsRuntime<'settings.general.item'>
  & PropsLocale<'settings'>
  & InjectFace<AdvancedHeadingInjected>

/**
 * Render the Advanced heading and its switch; the rows registered after it, such as Notifications and Developer mode,
 * show only while the switch is on.
 * @param props - composed Settings slot props.
 * @returns the heading and the marker the hidden rows follow.
 */
export function AdvancedHeading({ useAdvancedOpen, setAdvancedOpen, t }: AdvancedHeadingProps) {
  const open = useAdvancedOpen(value => value)
  return (
    <>
      <div className={css.head}>
        <h3 className={css.title}>{t('general.advanced')}</h3>
        <Switch checked={open} onChange={setAdvancedOpen} label={t('general.advanced')} />
      </div>
      {/* The section's rows are siblings in order, so the rows after this marker are the Advanced rows. */}
      <span className={css.end} data-open={open ? '' : undefined} hidden />
    </>
  )
}
