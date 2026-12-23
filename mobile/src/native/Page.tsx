/** The room the client is drawn in: the window, less the keyboard while that is up. */

import { useEffect, type ReactNode } from 'react'
import { KeyboardEvents, useReanimatedKeyboardAnimation } from 'react-native-keyboard-controller'
import Animated, { useAnimatedStyle } from 'react-native-reanimated'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { DomEvent, window } from '../dom/document'
import { coverFoot } from '../dom/env'

export function Page({ children }: { children: ReactNode }): ReactNode {
  // The foot follows the keyboard frame by frame, off the JavaScript thread; the page's own measures change once, when it is at rest: restyling meanwhile would hold the motion up.
  const { bottom } = useSafeAreaInsets()
  const { height } = useReanimatedKeyboardAnimation()
  const room = useAnimatedStyle(() => ({ paddingBottom: Math.max(0, Math.abs(height.value) - bottom) }), [bottom])
  useEffect(() => {
    const cover = (points: number): void => { coverFoot(points); window.dispatchEvent(new DomEvent('resize')) }
    const up = KeyboardEvents.addListener('keyboardDidShow', (event) => { cover(event.height) })
    const down = KeyboardEvents.addListener('keyboardDidHide', () => { cover(0) })
    return () => { up.remove(); down.remove() }
  }, [])
  return <Animated.View style={[{ flex: 1 }, room]}>{children}</Animated.View>
}
