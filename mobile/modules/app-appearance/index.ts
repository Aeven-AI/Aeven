/** Keeps the phone's own surfaces (splash, status bar, keyboard) in the mode chosen in Æven. */

import { requireOptionalNativeModule } from 'expo'
import { Appearance } from 'react-native'

export type Preference = 'light' | 'dark' | 'system'

const native = requireOptionalNativeModule<{ setPreference(preference: Preference): Promise<void> }>('AppAppearance')

/** Undefined until the first call of a start: Android keeps the last start's choice, which the app's own may no longer be. */
let applied: Preference | undefined

/** Apply a mode now, and on Android to the next cold start's splash screen. */
export function setAppearance(preference: Preference): void {
  if (preference === applied) return
  applied = preference
  Appearance.setColorScheme(preference === 'system' ? 'unspecified' : preference)
  void native?.setPreference(preference)
}
