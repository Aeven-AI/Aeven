/**
 * The settings sheet's motion: the web's springs, with the finger followed on the UI thread. It stands in for
 * `ui-settings-general`'s sheetMotion.ts, whose touch listeners would move the sheet through JavaScript.
 */

import { useRef, type RefObject } from 'react'
import { applyCurve, CLOSE_RESPONSE, OPEN_RESPONSE, springCurve } from '../../../packages/client/ui-settings-general/src/client/sheetSpring'
import { window, type DomElement } from '../dom/document'
// The panel is portaled: these wait until it is there.
import { useEffect, useLayoutEffect } from '../dom/effects'
import { pullSheet } from '../../modules/motion'

/**
 * Give the settings sheet its motion and let a finger pull it down to close it.
 * @param sheetRef - the panel element.
 * @param shown - whether the panel is mounted as a dialog.
 * @param leaving - whether the panel is playing its leave animation.
 * @param onClose - closes the panel.
 */
export function useSheetMotion(sheetRef: RefObject<DomElement | null>, shown: boolean, leaving: boolean, onClose: () => void): void {
  const close = useRef(onClose)
  useEffect(() => { close.current = onClose })
  useLayoutEffect(() => {
    if (!shown || sheetRef.current === null) return
    applyCurve(sheetRef.current as never, springCurve(window.innerHeight, 0, leaving ? CLOSE_RESPONSE : OPEN_RESPONSE))
  }, [shown, leaving, sheetRef])
  useLayoutEffect(() => {
    const tag = sheetRef.current?.native?.__nativeTag
    return shown && tag !== undefined ? pullSheet(tag, () => { close.current() }) : undefined
  }, [shown, sheetRef])
}
