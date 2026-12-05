/**
 * Model selection plugin, node half: registers the durable model-seat
 * placement section when a settings provider exists. The browser half ships
 * via exports["./client"], discovered through the package.json avn.client
 * declaration.
 */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@aeven/settings'
import { MODEL_SELECTION_SETTINGS_NAMESPACE, ModelSelectionSettingsSchema } from './model-selection-settings.ts'

export {
  DEFAULT_MODEL_SEAT_PLACEMENT, MODEL_SEAT_PLACEMENT_FIELD, MODEL_SEAT_PLACEMENTS,
  MODEL_SELECTION_SETTINGS_NAMESPACE, type ModelSeatPlacement, type ModelSelectionSettings,
} from './model-selection-settings.ts'

/**
 * Register the durable model selection settings section.
 * @param ctx - Host plugin context.
 */
export function apply(ctx: Context): void {
  ctx.inject(['settings'], (settingsCtx) => {
    settingsCtx.settings.register(
      MODEL_SELECTION_SETTINGS_NAMESPACE,
      ModelSelectionSettingsSchema,
      // One device's choice; each person's own on a Host that serves many people.
      { reach: 'device', perAccount: true },
    )
  })
}
