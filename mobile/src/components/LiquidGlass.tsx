/**
 * Native iOS 26+ Liquid Glass surface (`expo-glass-effect` `UIGlassEffect`) with an exact CSS-matched
 * fallback on Android and pre-iOS 26 (`InputBar.module.css` `.add, .primary`).
 */

import type { ReactElement, ReactNode } from 'react'
import { Platform, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native'
import { GlassView, isLiquidGlassAvailable } from 'expo-glass-effect'

const USE_NATIVE_GLASS = Platform.OS === 'ios' && isLiquidGlassAvailable()

export interface LiquidGlassCircleProps {
  readonly dark: boolean
  readonly interactive?: boolean
  readonly style?: StyleProp<ViewStyle>
  readonly children: ReactNode
}

/**
 * 40px circular Liquid Glass button surface: renders real native `UIGlassEffect` on iOS 26+,
 * and the exact desktop translucent glass ring + soft elevation on Android and older iOS.
 */
export function LiquidGlassCircle({
  dark,
  interactive = true,
  style,
  children,
}: LiquidGlassCircleProps): ReactElement {
  if (USE_NATIVE_GLASS) {
    return (
      <GlassView
        glassEffectStyle="regular"
        isInteractive={interactive}
        colorScheme={dark ? 'dark' : 'light'}
        style={[styles.base, style]}
      >
        {children}
      </GlassView>
    )
  }

  return (
    <View style={[styles.base, dark ? styles.fallbackDark : styles.fallbackLight, style]}>
      {children}
    </View>
  )
}

const styles = StyleSheet.create({
  base: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  fallbackLight: {
    backgroundColor: 'rgba(248, 248, 248, 0.92)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(0, 0, 0, 0.08)',
    shadowColor: '#000000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.05,
    shadowRadius: 4,
    elevation: 1,
  },
  fallbackDark: {
    backgroundColor: 'rgba(255, 255, 255, 0.08)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255, 255, 255, 0.16)',
  },
})
