/**
 * Open and close motion for an element the owner mounts while it is open.
 *
 * {@link useLeaveAnimation} keeps the element mounted after `open` turns false
 * until the leave animation its owner's stylesheet starts on `[data-leaving]`
 * ends. {@link usePopupMotion} adds the shared popup animation: the popup grows
 * out of its origin when it mounts and returns to it when it leaves. The owner
 * names the origin with the `--avn-popup-origin` and `--avn-popup-shift` custom
 * properties ([stylesheet](./PopupMotion.module.css)).
 * @module @aeven/client-ui-primitives/usePopupMotion
 */

import { useCallback, useLayoutEffect, useState, type AnimationEvent, type RefObject } from 'react'
import css from './PopupMotion.module.css'

/** Whether to mount the element and the props that mark and end its leave. */
export interface LeaveAnimation {
  /** Whether the element is mounted: true while open and through its leave animation. */
  present: boolean
  /** Whether the element is playing its leave animation. */
  leaving: boolean
  /** Spread onto the element: the leave marker and the end handler that unmounts it. */
  props: {
    'data-leaving': '' | undefined
    onAnimationEnd: (event: AnimationEvent<HTMLElement>) => void
  }
}

/** {@link LeaveAnimation} plus the class carrying the shared popup animation. */
export interface PopupMotion extends LeaveAnimation {
  /** Class carrying the open and leave animations; add it to the popup's own classes. */
  className: string
}

/**
 * Keep an element mounted through its leave animation.
 * @param open - whether the owner shows the element.
 * @param ref - the element, read when it starts leaving: an element with no
 * running animation (reduced motion, or a DOM without the Web Animations API)
 * unmounts at once instead of waiting for an end that never comes.
 * @returns the mount state and the props for the element.
 */
export function useLeaveAnimation(open: boolean, ref: RefObject<HTMLElement | null>): LeaveAnimation {
  const [mounted, setMounted] = useState(open)
  // Mounting on open happens in the same render: an effect would paint one
  // frame without the element and start its animation a frame late.
  if (open && !mounted) setMounted(true)
  const leaving = !open && mounted

  useLayoutEffect(() => {
    if (!leaving) return
    const element = ref.current
    if (element === null || typeof element.getAnimations !== 'function' || element.getAnimations().length === 0) {
      setMounted(false)
    }
  }, [leaving, ref])

  const onAnimationEnd = useCallback((event: AnimationEvent<HTMLElement>) => {
    // Animations inside the element (a nested card's own leave) bubble here.
    if (leaving && event.target === event.currentTarget) setMounted(false)
  }, [leaving])

  return {
    present: open || mounted,
    leaving,
    props: { 'data-leaving': leaving ? '' : undefined, onAnimationEnd },
  }
}

/**
 * Give a popup the shared open and close motion.
 * @param open - whether the owner shows the popup.
 * @param ref - the popup element; see {@link useLeaveAnimation}.
 * @returns the mount state, the class, and the props for the popup element.
 */
export function usePopupMotion(open: boolean, ref: RefObject<HTMLElement | null>): PopupMotion {
  return { ...useLeaveAnimation(open, ref), className: css.motion ?? '' }
}
