/**
 * Pure UI-thread 120fps native drawer matching Æven's exact web phone sidebar geometry:
 * width `calc(100vw - 72px)`, `30px` top-right corner radius, `400ms cubic-bezier(0.23, 1, 0.32, 1)` slide,
 * and the 40px circular fold disc riding beside the panel edge (`16px` past the panel).
 */

import { useEffect, type ReactElement, type ReactNode } from 'react'
import { Keyboard, Pressable, StyleSheet, View, useWindowDimensions } from 'react-native'
import { Gesture, GestureDetector } from 'react-native-gesture-handler'
import Animated, {
  Easing,
  Extrapolation,
  interpolate,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { scheduleOnRN } from 'react-native-worklets'
import { MenuLeftIcon } from './Icons'

/** Exact web `--dsw-aeven-sidebar-transition-duration` and `-timing`. */
const DURATION = 400
const EASING = Easing.bezier(0.23, 1, 0.32, 1)
const EDGE_WIDTH = 28
/** Exact web `--dsw-aeven-sidebar-width: calc(100vw - 72px)`. */
const SIDEBAR_MARGIN = 72
/** 40px circular fold disc centred in the 56px navigation band. */
const FOLD_SIZE = 40
const FOLD_TOP = (56 - FOLD_SIZE) / 2
const FOLD_INSET = 16

export interface NativeDrawerProps {
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
  readonly scrimColor: string
  readonly backgroundColor: string
  readonly discColor: string
  readonly discInk: string
  readonly drawerContent: ReactNode
  readonly children: ReactNode
}

export function NativeDrawer({
  open,
  onOpenChange,
  scrimColor,
  backgroundColor,
  discColor,
  discInk,
  drawerContent,
  children,
}: NativeDrawerProps): ReactElement {
  const insets = useSafeAreaInsets()
  const { width: windowWidth } = useWindowDimensions()
  const drawerWidth = Math.max(0, windowWidth - SIDEBAR_MARGIN)
  const progress = useSharedValue(open ? 1 : 0)
  const startProgress = useSharedValue(0)
  const widthSV = useSharedValue(drawerWidth)

  useEffect(() => {
    widthSV.value = drawerWidth
  }, [drawerWidth, widthSV])

  useEffect(() => {
    if (open) Keyboard.dismiss()
    progress.value = withTiming(open ? 1 : 0, { duration: DURATION, easing: EASING })
  }, [open, progress])

  const notify = (next: boolean): void => {
    if (next) Keyboard.dismiss()
    onOpenChange(next)
  }

  const edgePan = Gesture.Pan()
    .enabled(!open)
    .hitSlop({ left: 0, width: EDGE_WIDTH })
    .activeOffsetX(10)
    .failOffsetY([-15, 15])
    .onBegin(() => {
      startProgress.value = progress.value
    })
    .onUpdate((event) => {
      const next = startProgress.value + event.translationX / widthSV.value
      progress.value = Math.min(Math.max(next, 0), 1)
    })
    .onEnd((event) => {
      const projected = progress.value + (event.velocityX * 0.15) / widthSV.value
      const shouldOpen = projected > 0.45
      progress.value = withTiming(shouldOpen ? 1 : 0, { duration: DURATION, easing: EASING })
      scheduleOnRN(notify, shouldOpen)
    })

  const closePan = Gesture.Pan()
    .enabled(open)
    .activeOffsetX(-10)
    .failOffsetY([-15, 15])
    .onBegin(() => {
      startProgress.value = progress.value
    })
    .onUpdate((event) => {
      const next = startProgress.value + event.translationX / widthSV.value
      progress.value = Math.min(Math.max(next, 0), 1)
    })
    .onEnd((event) => {
      const projected = progress.value + (event.velocityX * 0.15) / widthSV.value
      const shouldOpen = projected > 0.55
      progress.value = withTiming(shouldOpen ? 1 : 0, { duration: DURATION, easing: EASING })
      scheduleOnRN(notify, shouldOpen)
    })

  const panelStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: (progress.value - 1) * widthSV.value }],
  }))

  const foldStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: progress.value * widthSV.value }],
    opacity: interpolate(progress.value, [0, 0.05, 1], [0, 1, 1], Extrapolation.CLAMP),
  }))

  const scrimStyle = useAnimatedStyle(() => ({
    opacity: interpolate(progress.value, [0, 1], [0, 1], Extrapolation.CLAMP),
  }))

  return (
    <GestureDetector gesture={edgePan}>
      <View style={styles.root}>
        <View style={styles.content}>{children}</View>

        <GestureDetector gesture={closePan}>
          <View style={[StyleSheet.absoluteFill, styles.overlay]} pointerEvents={open ? 'box-none' : 'none'}>
            <Animated.View
              pointerEvents={open ? 'auto' : 'none'}
              style={[StyleSheet.absoluteFill, { backgroundColor: scrimColor }, scrimStyle]}
            >
              <Pressable
                style={StyleSheet.absoluteFill}
                accessibilityRole="button"
                accessibilityLabel="Close sidebar"
                onPress={() => { onOpenChange(false) }}
              />
            </Animated.View>

            <Animated.View
              pointerEvents={open ? 'auto' : 'none'}
              style={[styles.panel, { width: drawerWidth, backgroundColor }, panelStyle]}
            >
              {drawerContent}
            </Animated.View>

            <Animated.View
              pointerEvents={open ? 'auto' : 'none'}
              style={[styles.fold, { top: insets.top + FOLD_TOP, backgroundColor: discColor }, foldStyle]}
            >
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Close sidebar"
                style={styles.foldPress}
                onPress={() => { onOpenChange(false) }}
              >
                <MenuLeftIcon size={18} color={discInk} />
              </Pressable>
            </Animated.View>
          </View>
        </GestureDetector>
      </View>
    </GestureDetector>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  content: { flex: 1 },
  overlay: { zIndex: 100, elevation: 24 },
  panel: {
    position: 'absolute',
    left: 0,
    top: 0,
    bottom: 0,
    borderTopRightRadius: 30,
    overflow: 'hidden',
  },
  fold: {
    position: 'absolute',
    left: FOLD_INSET,
    width: FOLD_SIZE,
    height: FOLD_SIZE,
    borderRadius: FOLD_SIZE / 2,
  },
  foldPress: { flex: 1, alignItems: 'center', justifyContent: 'center' },
})
