/**
 * Whether Settings › General shows its Advanced rows, stored per account in the Host user-settings document.
 */

/** Settings namespace carrying the Advanced switch. */
export const ADVANCED_SETTINGS_NAMESPACE = 'ui-advanced'

/** Field carrying whether the Advanced rows show. */
export const ADVANCED_OPEN_FIELD = 'open'

/** Durable Advanced section. */
export interface AdvancedSettings {
  /** Whether the rows after the Advanced switch show. */
  open: boolean
}
