/** @jsxImportSource @aeven-native/dom */
/**
 * A diagram's pan and zoom. The web moves the drawing from pointer events in JavaScript; here the system's own
 * gestures move it on the thread that draws, so one finger drags, two fingers pinch, and the buttons glide to their
 * step without a round trip through JavaScript for each frame. The elements and their classes are the web's.
 */

import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Gesture, GestureDetector } from 'react-native-gesture-handler'
import Animated, { Easing, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'
import { defaultUi, type UiConfig } from '@aeven/client-hypermarkdown/src/engine/config.ts'

interface PanZoomProps {
  enabled: boolean
  fullscreen: boolean
  svg: string
  ui?: UiConfig | undefined
}

// The web's own limits, step, hold timing and glide (`pan-zoom.tsx`, `.mermaid-pan-zoom-content`).
const INITIAL_ZOOM = 1
const MAX_ZOOM = 3
const MIN_ZOOM = 0.5
const ZOOM_STEP = 0.1
const HOLD_DELAY = 350
const HOLD_INTERVAL = 80
const GLIDE = { duration: 150, easing: Easing.out(Easing.ease) }

const within = (zoom: number): number => Number(Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoom)).toFixed(4))

export default function PanZoom({ enabled, fullscreen, svg, ui = defaultUi }: PanZoomProps): ReactNode {
  const { icons, translations } = ui
  // What the buttons show as reached; the drawing itself follows the values below.
  const [zoom, setZoom] = useState(INITIAL_ZOOM)
  const scale = useSharedValue(INITIAL_ZOOM)
  const x = useSharedValue(0)
  const y = useSharedValue(0)
  // Each gesture starts from its own: a second finger begins the pinch while the drag goes on.
  const dragged = useSharedValue({ x: 0, y: 0 })
  const pinched = useSharedValue(INITIAL_ZOOM)
  const hold = useRef<{ wait?: ReturnType<typeof setTimeout>; repeat?: ReturnType<typeof setInterval>; repeated: boolean }>({ repeated: false })

  const step = (delta: number): void => {
    setZoom((now) => {
      const next = within(now + delta)
      scale.value = withTiming(next, GLIDE)
      return next
    })
  }
  const reset = (): void => {
    setZoom(INITIAL_ZOOM)
    scale.value = withTiming(INITIAL_ZOOM, GLIDE)
    x.value = withTiming(0, GLIDE)
    y.value = withTiming(0, GLIDE)
  }
  const endHold = (): void => {
    clearTimeout(hold.current.wait)
    clearInterval(hold.current.repeat)
  }
  const startHold = (delta: number): void => {
    endHold()
    hold.current.repeated = false
    hold.current.wait = setTimeout(() => {
      hold.current.repeated = true
      hold.current.repeat = setInterval(() => { step(delta) }, HOLD_INTERVAL)
    }, HOLD_DELAY)
  }
  // A hold has already zoomed; the click that ends it adds no step.
  const click = (delta: number): void => {
    if (hold.current.repeated) { hold.current.repeated = false; return }
    step(delta)
  }
  useEffect(() => endHold, [])
  useEffect(() => { if (!enabled) reset() }, [enabled]) // eslint-disable-line react-hooks/exhaustive-deps -- a diagram that can no longer move returns to its place

  const drag = Gesture.Pan().enabled(enabled).maxPointers(2)
    .onBegin(() => { dragged.value = { x: x.value, y: y.value } })
    .onUpdate((event) => { x.value = dragged.value.x + event.translationX; y.value = dragged.value.y + event.translationY })
  const pinch = Gesture.Pinch().enabled(enabled)
    .onBegin(() => { pinched.value = scale.value })
    .onUpdate((event) => { scale.value = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, pinched.value * event.scale)) })
    .onEnd(() => { scheduleOnRN(setZoom, Number(scale.value.toFixed(4))) })
  const moved = useAnimatedStyle(() => ({ transform: [{ translateX: x.value }, { translateY: y.value }, { scale: scale.value }] }))

  const button = (place: string, label: string, icon: string, delta: number, disabled: boolean): ReactNode => (
    <button
      type="button" className={`mermaid-pan-zoom-button${place}`} aria-label={label} title={label} disabled={disabled}
      onClick={() => { click(delta) }} onPointerDown={() => { startHold(delta) }} onPointerUp={endHold} onPointerLeave={endHold} onPointerCancel={endHold}
    >
      <span className="button-icon" dangerouslySetInnerHTML={{ __html: icon }}></span>
    </button>
  )
  return (
    <div className={`mermaid-pan-zoom${fullscreen ? ' fullscreen' : ''}`} data-pan-zoom={enabled ? 'true' : 'false'}>
      {!enabled ? null : (
        <div className="mermaid-pan-zoom-controls">
          {button(' first', translations.zoomIn, icons.zoomIn, ZOOM_STEP, zoom >= MAX_ZOOM)}
          {button('', translations.zoomOut, icons.zoomOut, -ZOOM_STEP, zoom <= MIN_ZOOM)}
          <button type="button" className="mermaid-pan-zoom-button last" aria-label={translations.resetView} title={translations.resetView} onClick={reset}>
            <span className="button-icon" dangerouslySetInnerHTML={{ __html: icons.resetView }}></span>
          </button>
        </div>
      )}
      <div className="mermaid-pan-zoom-viewport">
        <GestureDetector gesture={Gesture.Simultaneous(drag, pinch)}>
          <Animated.View collapsable={false} style={[{ width: '100%', height: fullscreen ? '100%' : undefined }, moved]}>
            <div className="mermaid-pan-zoom-content">
              <div className="mermaid-svg" role="img" aria-label={translations.diagram} dangerouslySetInnerHTML={{ __html: svg }}></div>
            </div>
          </Animated.View>
        </GestureDetector>
      </div>
    </div>
  )
}
