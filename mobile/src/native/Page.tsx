/** The room the client is drawn in: the window, less the keyboard while that is up. */

import { useEffect, type ReactNode } from 'react'
import { KeyboardEvents, useKeyboardHandler, useReanimatedKeyboardAnimation } from 'react-native-keyboard-controller'
import Animated, { useAnimatedStyle, useSharedValue } from 'react-native-reanimated'
import { Platform } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { canRide } from '../../modules/motion'
import { checkVisibility, document, DomEvent, window } from '../dom/document'
import { ridesKeyboard } from '../dom/elements'
import { coverFoot, wholeHeight } from '../dom/env'

/** Whether the system animates a layout made as the keyboard starts to move, along with the keyboard. */
const SYSTEM_MOVES_LAYOUT = Platform.OS === 'ios'

export function Page({ children }: { children: ReactNode }): ReactNode {
  // Where the writing box stands on the keyboard by itself (`rides-keyboard`), the page takes its new height once: after
  // the keyboard has risen and before it sinks. Elsewhere the foot follows the keyboard frame by frame, off the JavaScript
  // thread. The page's own measures change once either way, when the keyboard is at rest: restyling meanwhile would hold
  // the motion up.
  const { bottom } = useSafeAreaInsets()
  const { height } = useReanimatedKeyboardAnimation()
  const riding = useSharedValue(false)
  const rested = useSharedValue(0)
  useKeyboardHandler({
    onStart: (event) => {
      'worklet'
      if (event.height !== 0) return
      // iOS would move a layout made here a second time, beside the box that rides; a frame later it lands at once.
      if (SYSTEM_MOVES_LAYOUT) requestAnimationFrame(() => { rested.value = 0 })
      else rested.value = 0
    },
    onEnd: (event) => { 'worklet'; rested.value = event.height },
  }, [])
  const room = useAnimatedStyle(() => ({ paddingBottom: Math.max(0, (riding.value ? rested.value : Math.abs(height.value)) - bottom) }), [bottom])
  useEffect(() => {
    // What the keyboard uncovers comes into view without a scroll or a layout of its own: those who watch for it are told.
    const cover = (points: number): void => { coverFoot(points); window.dispatchEvent(new DomEvent('resize')); checkVisibility() }
    // The box rides for a field the keyboard would cover. For one above it, such as a search field at the head of the
    // page, nothing above the keyboard has to move, and the native side leaves the box where it is.
    const covered = (keyboard: number): boolean => (document.activeElement?.getBoundingClientRect().bottom ?? 0) > wholeHeight() - keyboard
    const rising = KeyboardEvents.addListener('keyboardWillShow', (event) => { riding.value = canRide && ridesKeyboard(document.activeElement) && covered(event.height) })
    const up = KeyboardEvents.addListener('keyboardDidShow', (event) => { cover(event.height) })
    const down = KeyboardEvents.addListener('keyboardDidHide', () => { cover(0) })
    return () => { rising.remove(); up.remove(); down.remove() }
  }, [riding])
  return <Animated.View style={[{ flex: 1 }, room]}>{children}</Animated.View>
}
