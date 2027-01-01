/** @jsxImportSource @aeven-native/dom */
/** The boot cover: the markup of `apps/web/index.html`, styled by the same `preloader.css`. */

import { useRef, useState, type ReactNode } from 'react'
import { onSeen } from '../modules/motion'
import { window } from './dom/document'
import { useEffect } from './dom/effects'

const { ResizeObserver } = window as unknown as typeof globalThis

/** Matches the fade length in `apps/web/src/preloader.css`. */
const FADE_MS = 400

/**
 * Draw the cover while it is shown, and fade it out once it is not.
 * @param props - `onDrawn` runs once, when the logo is on the screen or there is none to wait for.
 */
export function Preloader({ shown, onDrawn }: { shown: boolean; onDrawn: () => void }): ReactNode {
  const logo = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (logo.current === null) { onDrawn(); return }
    const mark = logo.current as unknown as { readonly native?: { readonly __nativeTag?: number } }
    let forget: (() => void) | undefined
    const watch = new ResizeObserver(() => {
      watch.disconnect()
      forget = onSeen(mark.native?.__nativeTag, onDrawn)
    })
    watch.observe(logo.current)
    return () => { watch.disconnect(); forget?.() }
  }, [onDrawn])
  const [present, setPresent] = useState(shown)
  useEffect(() => {
    if (shown) { setPresent(true); return }
    const timer = setTimeout(() => { setPresent(false) }, FADE_MS)
    return () => { clearTimeout(timer) }
  }, [shown])
  // The page watches for this class to know that the cover is gone.
  if (!present && !shown) return <div id="avn-preloader" className="hide screen-hidden" aria-hidden="true" />
  return (
    <div id="avn-preloader" className={shown ? 'animate entering' : 'animate hide'} style={{ backgroundColor: 'var(--avn-preloader-bg)', ...shown ? {} : { pointerEvents: 'none' } }} aria-hidden="true">
      <div className="container">
        <div ref={logo} className="logo">
          <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 671 581">
            <g fill="currentColor" fillRule="evenodd">
              <path d="m225.301 0 305.5 529.142-43.301 25L182 25z" />
              <path d="M140 529.141 445.5 0l43.302 25-305.5 529.141z" />
              <path d="M167.901 530.059h335v50h-335z" />
              <path d="m43.302 264.5 167.5 290.119-43.302 25L0 289.5zM503.302 0l167.5 290.119-43.302 25L460 25z" />
              <path d="M460 554.618 627.5 264.5l43.301 25-167.5 290.118zM0 290.118 167.5 0 210.8 25l-167.5 290.118z" />
              <path d="M167.5 0h57.8v50h-57.8zM445.5 0h57.8v50h-57.8zM72.5 405.3 306.5 0l43.302 25-234 405.3z" />
              <path d="m364.301 0 234 405.3-43.3 25L321 25z" />
              <path d="M306.5 0h57.8v50h-57.8z" />
            </g>
          </svg>
        </div>
        <div className="spinner active">
          <svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
            <path d="M16 16L19 19M18 12H22M8 8L5 5M16 8L19 5M8 16L5 19M2 12H6M12 2V6M12 18V22" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </div>
      </div>
    </div>
  )
}
