/** Model-seat placement preference stored in the Host user-settings document. */

import z from '@deepseek-ai/schemastery'

/** Settings namespace owned by the model selection plugin. */
export const MODEL_SELECTION_SETTINGS_NAMESPACE = 'ui-model-selection'

/** Field carrying where the composer shows the model seat. */
export const MODEL_SEAT_PLACEMENT_FIELD = 'placement'

/** Model-seat placements accepted at settings boundaries. */
export const MODEL_SEAT_PLACEMENTS = ['menu', 'composer'] as const

/** Where the composer shows the model seat: the last row of its Options menu, or its own disc on the control row. */
export type ModelSeatPlacement = typeof MODEL_SEAT_PLACEMENTS[number]

/** Default keeps the control row short by seating the model chooser in the Options menu. */
export const DEFAULT_MODEL_SEAT_PLACEMENT: ModelSeatPlacement = 'menu'

/** Durable model selection section shared by the Host schema and browser scope. */
export interface ModelSelectionSettings {
  /** Where the composer shows the model seat. */
  placement: ModelSeatPlacement
}

/** Durable model selection schema; also the wire envelope the browser scope validates against. */
export const ModelSelectionSettingsSchema: z<ModelSelectionSettings> = z.object({
  [MODEL_SEAT_PLACEMENT_FIELD]: z.union([...MODEL_SEAT_PLACEMENTS]).default(DEFAULT_MODEL_SEAT_PLACEMENT),
})
