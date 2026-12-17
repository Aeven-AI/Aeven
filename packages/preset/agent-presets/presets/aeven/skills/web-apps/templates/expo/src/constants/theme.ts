/** The app's colours, in light and dark. Components read them with `useTheme()`. */
export const Colors = {
  light: {
    text: '#000000',
    textSecondary: '#60646c',
    background: '#ffffff',
    backgroundElement: '#f0f0f3',
    backgroundSelected: '#e0e1e6',
    tint: '#0a7ea4',
  },
  dark: {
    text: '#ffffff',
    textSecondary: '#b0b4ba',
    background: '#000000',
    backgroundElement: '#212225',
    backgroundSelected: '#2e3135',
    tint: '#5cc8ee',
  },
} as const

export type ThemeColor = keyof typeof Colors.light

/** Distances, in points. */
export const Spacing = {
  half: 2,
  one: 4,
  two: 8,
  three: 16,
  four: 24,
  five: 32,
  six: 64,
} as const
