/** Host loader entry for the browser implementation exported from `./client`. */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type {} from '@aeven/settings'
import { DEVELOPER_SETTINGS_NAMESPACE, type DeveloperSettings } from './developer-settings.ts'
import { ADVANCED_SETTINGS_NAMESPACE, type AdvancedSettings } from './advanced-settings.ts'

export {
  DEVELOPER_ENABLED_FIELD, DEVELOPER_SETTINGS_NAMESPACE,
  type DeveloperSettings, type DeveloperSettingsNamespace,
} from './developer-settings.ts'

/**
 * Durable settings namespace for product-wide GUI onboarding facts. It stays
 * registered with its one historical field so existing documents keep a valid
 * home for the value; no shipped surface reads or writes it today.
 */
const ONBOARDING_SETTINGS_NAMESPACE = 'ui-onboarding'

interface OnboardingSettings {
  /** Version of the product notice the user last acknowledged. Retained only. */
  welcomeNoticeVersion?: string
}

const OnboardingSettingsSchema: z<OnboardingSettings> = z.object({
  welcomeNoticeVersion: z.string(),
})

const DeveloperSettingsSchema: z<DeveloperSettings> = z.object({
  enabled: z.boolean().default(false),
})

const AdvancedSettingsSchema: z<AdvancedSettings> = z.object({
  open: z.boolean().default(false),
})

/** Register the durable GUI-onboarding, Developer mode and Advanced sections when a settings provider exists. */
export function apply(ctx: Context): void {
  ctx.inject(['settings'], (settingsCtx) => {
    settingsCtx.settings.register(
      ONBOARDING_SETTINGS_NAMESPACE,
      OnboardingSettingsSchema,
      // Each person's own acknowledgement on a Host that serves many people.
      { perAccount: true },
    )
    settingsCtx.settings.register(
      DEVELOPER_SETTINGS_NAMESPACE,
      DeveloperSettingsSchema,
    )
    settingsCtx.settings.register(ADVANCED_SETTINGS_NAMESPACE, AdvancedSettingsSchema, { perAccount: true })
  })
}
