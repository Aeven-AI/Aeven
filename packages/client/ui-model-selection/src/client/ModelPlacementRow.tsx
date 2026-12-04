/** Appearance Settings row choosing where the composer shows the model seat. */

import { SettingsRow, SettingsSelect } from '@aeven/client-ui-primitives'
import type { InjectFace, PropsLocale, PropsRuntime } from '@aeven/client-ui-slots'
// Type-only: pulls the ui-settings SlotMap merge (the settings.appearance.item seat).
import type {} from '@aeven/client-ui-settings/client'
import type { SnapshotStore } from '@aeven/client-store'
import type { ModelSeatPlacement } from '../model-selection-settings.ts'
import type { ModelKey } from './locales.ts'

/** Registration-side placement preference face. */
export interface ModelPlacementRowInjected {
  hooks: {
    /** Persisted placement preference bound as useModelPlacement. */
    modelPlacement: SnapshotStore<ModelSeatPlacement>
  }
  /** Change where the composer shows the model seat. */
  setModelPlacement: (placement: ModelSeatPlacement) => void
}

/** Full Settings-row props. */
export type ModelPlacementRowProps =
  PropsRuntime<'settings.appearance.item'>
  & PropsLocale<'model'>
  & InjectFace<ModelPlacementRowInjected>

const OPTIONS: readonly { id: ModelSeatPlacement; label: ModelKey }[] = [
  { id: 'menu', label: 'settings.placement.menu' },
  { id: 'composer', label: 'settings.placement.composer' },
]

/**
 * Render the model-seat placement selector.
 * @param props - composed Settings slot props.
 * @returns the preference row.
 */
export function ModelPlacementRow({ useModelPlacement, setModelPlacement, t }: ModelPlacementRowProps) {
  const placement = useModelPlacement(value => value)

  return (
    <SettingsRow
      title={t('settings.placement.title')}
      description={t('settings.placement.description')}
      control={(
        <SettingsSelect
          items={OPTIONS.map(option => ({ id: option.id, label: t(option.label) }))}
          selectedId={placement}
          onSelect={(id) => { setModelPlacement(id as ModelSeatPlacement) }}
        />
      )}
    />
  )
}
