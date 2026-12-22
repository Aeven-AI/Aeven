/**
 * The Mac's choice whether it makes Pages and Keynote files for the account's other devices, as Settings → Appearance
 * reads and writes it. `@aeven/mac-export` registers the section only on a Mac desktop Host; the names here are the
 * ones it registers.
 */

/** Settings namespace of the Mac's export preference. */
export const MAC_EXPORT_SETTINGS_NAMESPACE = 'mac-export'

/** Field holding whether other devices of the account may ask this Mac for Pages and Keynote files. */
export const MAC_EXPORT_ALLOW_FIELD = 'allowRequests'

/** This Mac's export preference. */
export interface MacExportSettings {
  /** Whether other devices of the account, such as Æven Cloud, may ask this Mac to make Pages and Keynote files. */
  allowRequests: boolean
}
