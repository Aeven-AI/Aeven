/** The native view the whole client draws in: window facts, touches turned into web events, and body-level popups. */

import { useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore, type ReactNode } from 'react'
import { AccessibilityInfo, Appearance, AppState, Dimensions, View, type GestureResponderEvent } from 'react-native'
import { BackdropSource } from '../../modules/motion'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { setBackgroundColorAsync } from 'expo-system-ui'
import { compute } from './computed'
import { busyFor, dispatch, document, DomEvent, window, type DomElement } from './document'
import { behindPopups, BodyPortals, mark, owners, QUIET_MS, restylePage, setContainer, stylePage, SurroundingsContext, useStyleVersion } from './elements'
import { getEnv, updateEnv } from './env'
import { beforePaint } from './priority'
import { mounted } from './react-dom'
import { ACTIVE, type StyleNode } from './sheet'

/** Distance a finger may drift before its press stops being a click. */
const SLOP = 10
const LONG_PRESS_MS = 500
/** A press shows after this long, so a scroll does not flash what it starts on; a tap shows for as long after it. */
const PRESS_MS = 60

function ownerOf(target: unknown): DomElement {
  for (let node = target as { parentNode?: unknown } | null | undefined; node !== null && node !== undefined; node = node.parentNode as typeof node) {
    const owner = owners.get(node)
    if (owner !== undefined) return owner
  }
  return document.body
}

interface Press { readonly element: DomElement; readonly x: number; readonly y: number; moved: boolean; takesFocus?: boolean; held: ReturnType<typeof setTimeout>; shown: ReturnType<typeof setTimeout> }

function useTouches(): object {
  const press = useRef<Press | undefined>(undefined)
  const fields = (event: GestureResponderEvent): Record<string, unknown> => {
    const { pageX, pageY, identifier } = event.nativeEvent
    const touch = { clientX: pageX, clientY: pageY, pageX, pageY, identifier }
    return { bubbles: true, clientX: pageX, clientY: pageY, pageX, pageY, screenX: pageX, screenY: pageY, button: 0, buttons: 1, detail: 1, pointerId: Number(identifier) + 1, pointerType: 'touch', isPrimary: true,
      ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, touches: event.nativeEvent.touches.map(entry => ({ clientX: entry.pageX, clientY: entry.pageY, identifier: entry.identifier })), changedTouches: [touch] }
  }
  const release = (): void => { mark(ACTIVE, null) }
  const drop = (): void => { if (press.current !== undefined) { clearTimeout(press.current.held); clearTimeout(press.current.shown) } press.current = undefined }
  return {
    onTouchStart: (event: GestureResponderEvent) => {
      const element = ownerOf(event.target)
      const at = fields(event)
      busyFor(QUIET_MS)
      drop()
      const { pageX: x, pageY: y } = event.nativeEvent
      press.current = { element, x, y, moved: false, held: setTimeout(() => {
        if (press.current === undefined || press.current.moved) return
        // A long press opens the context menu where one is offered; the release that follows is not a click.
        if (!dispatch(element, new DomEvent('contextmenu', at))) press.current = undefined
      }, LONG_PRESS_MS), shown: setTimeout(() => { mark(ACTIVE, element) }, PRESS_MS) }
      dispatch(element, new DomEvent('pointerdown', at))
      dispatch(element, new DomEvent('touchstart', at))
      press.current.takesFocus = dispatch(element, new DomEvent('mousedown', at))
    },
    onTouchMove: (event: GestureResponderEvent) => {
      const current = press.current
      if (current === undefined) return
      busyFor(QUIET_MS)
      const { pageX, pageY } = event.nativeEvent
      if (Math.hypot(pageX - current.x, pageY - current.y) > SLOP && !current.moved) { current.moved = true; clearTimeout(current.shown); release() }
      dispatch(current.element, new DomEvent('pointermove', fields(event)))
      dispatch(current.element, new DomEvent('touchmove', fields(event)))
    },
    onTouchEnd: (event: GestureResponderEvent) => {
      const current = press.current
      drop()
      if (current === undefined) return
      const at = { ...fields(event), buttons: 0 }
      dispatch(current.element, new DomEvent('pointerup', at))
      dispatch(current.element, new DomEvent('touchend', at))
      dispatch(current.element, new DomEvent('mouseup', at))
      if (current.moved) return
      // As in a browser a tap takes the focus from a field, unless the page refused `mousedown`; a scroll leaves it.
      const active = document.activeElement
      if (current.takesFocus === true && active !== null && isField(active) && !within(current.element, node => isField(node) || node.localName === 'label')) active.blur()
      dispatch(current.element, new DomEvent('tap', at))
      // The pressed look goes to the screen first: the click's own work, however long, then follows what the finger saw.
      beforePaint(() => { mark(ACTIVE, current.element) })
      setImmediate(() => {
        beforePaint(() => { dispatch(current.element, new DomEvent('click', at)) })
        setTimeout(() => { if (press.current === undefined) release() }, PRESS_MS * 2)
      })
    },
    onTouchCancel: (event: GestureResponderEvent) => {
      const current = press.current
      drop()
      release()
      if (current === undefined) return
      dispatch(current.element, new DomEvent('pointercancel', fields(event)))
      dispatch(current.element, new DomEvent('touchcancel', fields(event)))
    },
  }
}

/** Whether an element takes typed text: a field, or an editable element such as the composer's draft. */
const isField = (element: DomElement): boolean => element.localName === 'input' || element.localName === 'textarea' || element.props['contenteditable'] === true
/** Whether an element or one of its ancestors passes a test. */
function within(element: DomElement, test: (node: DomElement) => boolean): boolean {
  for (let node: DomElement | null = element; node !== null; node = node.parentElement) if (test(node)) return true
  return false
}

/** The mount fills the window; a definite height is what the frame's `height: 100%` measures against. */
const FILL = { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, width: undefined, height: undefined } as const

const subscribe = (listener: () => void): (() => void) => { mounted.listeners.add(listener); return () => { mounted.listeners.delete(listener) } }

/**
 * Android starts a window anew when a phone is folded to a screen of another density. The page in the new one mounts
 * before the old one goes, which therefore clears an entry they share only while it is still its own.
 * @param holder - what holds the entry.
 * @param key - the entry's name.
 * @returns the ref that keeps it, the same one for each draw.
 */
function seat<Holder extends object>(holder: Holder, key: keyof Holder): (view: unknown) => () => void {
  let known = seats.get(holder)
  if (known === undefined) seats.set(holder, known = (view) => {
    holder[key] = view as Holder[keyof Holder]
    return () => { if (holder[key] === view) holder[key] = null as Holder[keyof Holder] }
  })
  return known
}
const seats = new WeakMap<object, (view: unknown) => () => void>()

/** Draw the mounted client. */
export function DomRoot({ container, children }: { container: DomElement; children?: ReactNode }): ReactNode {
  const version = useStyleVersion()
  const contents = useMemo(() => ({ element: container, inText: false }), [container])
  const insets = useSafeAreaInsets()
  const content = useSyncExternalStore(subscribe, () => mounted.content)
  const touches = useTouches()

  useEffect(() => {
    const follow = (): void => { const { width, height } = Dimensions.get('window'); updateEnv({ width, height }); window.dispatchEvent(new DomEvent('resize')) }
    const size = Dimensions.addEventListener('change', follow)
    const app = AppState.addEventListener('change', (state) => {
      document.visibilityState = state === 'active' ? 'visible' : 'hidden'
      document.dispatchEvent(new DomEvent('visibilitychange'))
      window.dispatchEvent(new DomEvent('visibilitychange'))
      window.dispatchEvent(new DomEvent(state === 'active' ? 'focus' : 'blur'))
    })
    const motion = AccessibilityInfo.addEventListener('reduceMotionChanged', (reducedMotion) => { updateEnv({ reducedMotion }) })
    void AccessibilityInfo.isReduceMotionEnabled().then((reducedMotion) => { updateEnv({ reducedMotion }) })
    // At once: "system" has the page's theme wait for this answer.
    const mode = Appearance.addChangeListener(({ colorScheme }) => { updateEnv({ dark: colorScheme === 'dark' }) })
    return () => { size.remove(); app.remove(); motion.remove(); mode.remove() }
  }, [])
  useEffect(() => {
    const { width, height } = Dimensions.get('window')
    updateEnv({ width, height, insets: { top: insets.top, right: insets.right, bottom: insets.bottom, left: insets.left }, dark: Appearance.getColorScheme() === 'dark' })
  }, [insets.top, insets.right, insets.bottom, insets.left])

  stylePage()
  const body = document.body.node as StyleNode
  const nodeUnder = (parent: StyleNode): StyleNode => parent.child('div', '', { ...container.attributes }, 0, undefined, undefined)
  container.nodeUnder = nodeUnder
  container.node = nodeUnder(body)
  document.body.childElements.add(container)
  setContainer(container)
  const style = compute(container.node)
  const ground = compute(body).box.backgroundColor
  // The window shows wherever the page is not, such as behind a leaving keyboard.
  useEffect(() => { if (typeof ground === 'string') void setBackgroundColorAsync(ground) }, [ground])
  // The window, the theme or the sheets changed: what is mounted follows without rendering the application again.
  useLayoutEffect(restylePage, [version])
  return (
    <View style={{ flex: 1, backgroundColor: ground }} {...touches}>
      <BackdropSource ref={seat(behindPopups, 'current')} style={FILL}>
        <View ref={seat(container, 'native')} collapsable={false} style={[style.box, FILL] as never}>
          <SurroundingsContext value={contents}>{content}</SurroundingsContext>
        </View>
      </BackdropSource>
      <BodyPortals />
      {children}
    </View>
  )
}
