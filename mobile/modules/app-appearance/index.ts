/** Keeps the phone's own surfaces (splash, status bar, keyboard) in the mode chosen in Æven. */

import { requireOptionalNativeModule } from 'expo'
import { Appearance } from 'react-native'

export type Preference = 'light' | 'dark' | 'system'

const native = requireOptionalNativeModule<{ setPreference(preference: Preference): void }>('AppAppearance')

let applied: Preference = 'system'

/** Apply a mode now, and on Android to the next cold start's splash screen. */
export function setAppearance(preference: Preference): void {
  if (preference === applied) return
  applied = preference
  Appearance.setColorScheme(preference === 'system' ? 'unspecified' : preference)
  native?.setPreference(preference)
}
