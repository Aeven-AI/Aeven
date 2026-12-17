import { StyleSheet, Text, type TextProps } from 'react-native'

import type { ThemeColor } from '@/constants/theme'
import { useTheme } from '@/hooks/use-theme'

export interface ThemedTextProps extends TextProps {
  type?: keyof typeof styles
  themeColor?: ThemeColor
}

/** Text in the app's type styles and colours. */
export function ThemedText({ style, type = 'body', themeColor = 'text', ...rest }: ThemedTextProps) {
  const theme = useTheme()
  return <Text style={[{ color: theme[themeColor] }, styles[type], style]} {...rest} />
}

const styles = StyleSheet.create({
  title: { fontSize: 34, lineHeight: 41, fontWeight: '700' },
  subtitle: { fontSize: 20, lineHeight: 26, fontWeight: '600' },
  body: { fontSize: 17, lineHeight: 24 },
  small: { fontSize: 14, lineHeight: 20 },
})
