import { View, type ViewProps } from 'react-native'

import type { ThemeColor } from '@/constants/theme'
import { useTheme } from '@/hooks/use-theme'

export interface ThemedViewProps extends ViewProps {
  themeColor?: ThemeColor
}

/** A view filled with one of the app's colours. */
export function ThemedView({ style, themeColor = 'background', ...rest }: ThemedViewProps) {
  const theme = useTheme()
  return <View style={[{ backgroundColor: theme[themeColor] }, style]} {...rest} />
}
