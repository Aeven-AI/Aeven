/**
 * The sign-in picture's own drawing for the app: the mark on the black half that stands beside the form on screens wider
 * than 1024 points, such as a tablet. Phones have no such half and draw none of it.
 *
 * The layers are pictures of the web's own (`packages/client/ui-auth-aeven/src/vendor/aeven-auth.css`, `.auth-graphic`),
 * because the app has no blur or cut-out in its styles. Sizes, times and curves are the web's: change them together.
 */

import PackagedMaskedView from '@react-native-masked-view/masked-view'
import { useEffect, useRef, type ComponentRef, type ComponentType, type ReactElement, type ReactNode } from 'react'
import { Image, StyleSheet, useWindowDimensions, View, type ViewProps } from 'react-native'
import Animated, { cancelAnimation, Easing, useAnimatedStyle, useReducedMotion, useSharedValue, withDelay, withRepeat, withTiming } from 'react-native-reanimated'
import { window as page, type DomEvent } from '../dom/document'

// The package's own types build on `NativeMethods`, which React Native does not export; these are the properties used.
const MaskedView = PackagedMaskedView as unknown as ComponentType<ViewProps & { readonly maskElement: ReactElement }>

/** Below this width the form stands alone, as on the web. */
const BESIDE_FORM = 1024
/** The mark's share of the window's height, and its proportions. */
const HEIGHT = 0.66
const RATIO = 671 / 581
/** The layers were drawn at this height; the glows reach past the mark by the given room on each side. */
const DRAWN_AT = 900
const TIGHT_ROOM = 70
const WIDE_ROOM = 260
/** How long the light rests where a finger left it before it walks on its own. */
const IDLE_AFTER_MS = 2600
const WALK_MS = 8500

const POWER_1 = Easing.inOut(Easing.quad)
const POWER_3 = Easing.out(Easing.poly(4))
const SINE = Easing.inOut(Easing.sin)

const PICTURES = {
  corner: require('../../assets/sign-in/auth-corner.png') as number,
  mark: require('../../assets/sign-in/auth-mark.png') as number,
  mask: require('../../assets/sign-in/auth-mark-mask.png') as number,
  tight: require('../../assets/sign-in/auth-glow-tight.png') as number,
  torch: require('../../assets/sign-in/auth-torch.png') as number,
  wide: require('../../assets/sign-in/auth-glow-wide.png') as number,
}

/** @returns the mark, or nothing where the form has the screen to itself. */
export function MarkBackdrop(): ReactNode {
  const { width, height } = useWindowDimensions()
  // Turning the screen starts the picture anew at its new size.
  return width > BESIDE_FORM ? <Mark key={`${String(width)}x${String(height)}`} half={width / 2} height={height * HEIGHT} /> : null
}

function Mark({ half, height }: { half: number; height: number }): ReactNode {
  const width = height * RATIO
  const still = useReducedMotion()
  const settled = (value: number): number => still ? value : 0
  const corner = useSharedValue(settled(0.9))
  const arrived = useSharedValue(settled(1))
  const shown = useSharedValue(settled(1))
  const mark = useSharedValue(settled(1))
  const tight = useSharedValue(settled(0.62))
  const wide = useSharedValue(settled(0.4))
  const breath = useSharedValue(1)
  const x = useSharedValue(-width * 0.24)
  const y = useSharedValue(-height * 0.28)
  const place = useRef<ComponentRef<typeof View>>(null)

  useEffect(() => {
    let resting: ReturnType<typeof setTimeout> | undefined
    const walk = (): void => {
      if (still) return
      x.value = withRepeat(withTiming(-width * 0.18, { duration: WALK_MS, easing: SINE }), -1, true)
      y.value = withRepeat(withTiming(height * 0.05, { duration: WALK_MS, easing: SINE }), -1, true)
    }
    const follow = (event: DomEvent): void => {
      const { clientX, clientY } = event as unknown as { readonly clientX: number; readonly clientY: number }
      clearTimeout(resting)
      resting = setTimeout(walk, IDLE_AFTER_MS)
      place.current?.measureInWindow((left, top, across, tall) => {
        const within = (value: number, room: number): number => Math.max(-room / 2, Math.min(room / 2, value))
        x.value = withTiming(within(clientX - left - across / 2, width), { duration: 300, easing: POWER_3 })
        y.value = withTiming(within(clientY - top - tall / 2, height), { duration: 340, easing: POWER_3 })
      })
    }
    walk()
    if (!still) {
      corner.value = withTiming(0.9, { duration: 2600, easing: SINE })
      arrived.value = withDelay(120, withTiming(1, { duration: 1900, easing: POWER_3 }))
      shown.value = withDelay(120, withTiming(1, { duration: 1700, easing: POWER_1 }))
      mark.value = withDelay(550, withTiming(1, { duration: 1500, easing: POWER_1 }))
      tight.value = withDelay(600, withTiming(0.62, { duration: 2000, easing: POWER_1 }))
      wide.value = withDelay(700, withTiming(0.4, { duration: 2200, easing: POWER_1 }))
      breath.value = withDelay(2800, withRepeat(withTiming(1.014, { duration: 17_000, easing: SINE }), -1, true))
    }
    page.addEventListener('pointermove', follow)
    return () => {
      page.removeEventListener('pointermove', follow)
      clearTimeout(resting)
      for (const value of [corner, arrived, shown, mark, tight, wide, breath, x, y]) cancelAnimation(value)
    }
  }, [arrived, breath, corner, height, mark, shown, still, tight, wide, width, x, y])

  const cornerStyle = useAnimatedStyle(() => ({ opacity: corner.value }))
  const graphic = useAnimatedStyle(() => ({ opacity: shown.value, transform: [{ translateX: (arrived.value - 1) * 0.92 * width }, { scale: breath.value }] }), [width])
  const markStyle = useAnimatedStyle(() => ({ opacity: mark.value }))
  const tightStyle = useAnimatedStyle(() => ({ opacity: tight.value }))
  const wideStyle = useAnimatedStyle(() => ({ opacity: wide.value }))
  const light = useAnimatedStyle(() => ({ transform: [{ translateX: x.value }, { translateY: y.value }] }))
  const reach = (room: number): object => ({ position: 'absolute', left: -room * height / DRAWN_AT, right: -room * height / DRAWN_AT, top: -room * height / DRAWN_AT, bottom: -room * height / DRAWN_AT })
  const beam = width * 0.54

  return (
    <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.clip]} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Animated.Image source={PICTURES.corner} style={[{ position: 'absolute', top: '-24%', right: -half * 0.2, width: half * 0.84, height: half * 0.84 }, cornerStyle]} />
      <View ref={place} collapsable={false} style={{ position: 'absolute', left: -width / 4, top: '50%', marginTop: -height / 2, width, height }}>
        <Animated.View style={[StyleSheet.absoluteFill, styles.origin, graphic]}>
          <Animated.Image source={PICTURES.wide} style={[reach(WIDE_ROOM), styles.picture, wideStyle]} />
          <Animated.Image source={PICTURES.tight} style={[reach(TIGHT_ROOM), styles.picture, tightStyle]} />
          <Animated.View style={[StyleSheet.absoluteFill, markStyle]}>
            <Image source={PICTURES.mark} style={{ width, height }} />
            <MaskedView style={StyleSheet.absoluteFill} maskElement={<Image source={PICTURES.mask} style={{ width, height }} />}>
              <Animated.Image source={PICTURES.torch} style={[{ position: 'absolute', left: (width - beam) / 2, top: (height - beam) / 2, width: beam, height: beam }, light]} />
            </MaskedView>
          </Animated.View>
        </Animated.View>
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  clip: { overflow: 'hidden' },
  origin: { transformOrigin: '62% 38%' },
  // `left` and `right` alone leave a picture its own size.
  picture: { width: 'auto', height: 'auto' },
})

export default MarkBackdrop
