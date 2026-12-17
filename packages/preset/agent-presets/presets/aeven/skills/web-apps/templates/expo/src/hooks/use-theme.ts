import { useColorScheme } from 'react-native'

import { Colors } from '@/constants/theme'

/** The colours of the phone's appearance, light or dark; they change with it. */
export function useTheme() {
  return Colors[useColorScheme() === 'dark' ? 'dark' : 'light']
}
