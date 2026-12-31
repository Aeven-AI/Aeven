/**
 * The Æven mark on the black half of the authentication screens.
 *
 * The picture and its motion are the Aeven website's sign-in graphic: the mark
 * drawn out of the dark it sits on, arriving from under the paper beside it and
 * left standing in its own light, with a light inside it that answers the
 * pointer and walks on its own whenever the pointer rests.
 *
 * The arrival and the breathing after it are animations of the stylesheet, which
 * the browser runs apart from the page's scripts: this screen is up while the
 * page still loads. The stylesheet also holds the settled picture for
 * `prefers-reduced-motion`. This component moves the light only.
 * @module
 */

import { useEffect, useRef, type RefObject } from 'react'
import gsap from 'gsap'

/** How long the pointer rests before the light wanders on its own. */
const IDLE_AFTER_MS = 2600

/**
 * The black half's mark, arriving and then standing in its own light.
 * @returns the mark's layers, in the order they catch the light.
 */
export function MarkBackdrop(): React.JSX.Element {
  const graphic: RefObject<HTMLSpanElement> = useRef(null)
  const core: RefObject<HTMLElement> = useRef(null)

  useEffect(() => {
    const graphicEl = graphic.current
    const coreEl = core.current
    if (graphicEl === null || coreEl === null) return

    // A reader who asks for reduced motion gets a light that moves with the pointer only.
    const reduceMotion = typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches
    /** The walk the light takes while no pointer is moving. */
    let idle: gsap.core.Timeline | undefined
    /** When the resting pointer's walk is due to start. */
    let idleTimer: number | undefined
    /** Where the light is sent, once the arrival has parked it. */
    let move: { readonly x: ReturnType<typeof gsap.quickTo>; readonly y: ReturnType<typeof gsap.quickTo> } | undefined
    /** Whether the pointer has taken the light over from where it was waiting. */
    let active = false

    /**
     * The pointer's light starts where the mark's own light comes from, and follows the
     * pointer from there.
     */
    const parkTorch = (): void => {
      move = {
        x: gsap.quickTo(coreEl, 'x', { duration: 0.3, ease: 'power3' }),
        y: gsap.quickTo(coreEl, 'y', { duration: 0.34, ease: 'power3' }),
      }

      gsap.set(coreEl, {
        x: -graphicEl.offsetWidth * 0.24,
        y: -graphicEl.offsetHeight * 0.28,
      })
    }

    /**
     * A phone has no pointer to answer, and a mouse that stops should not leave a dead
     * spotlight behind: the light wanders instead.
     */
    const armIdle = (): void => {
      const width = graphicEl.offsetWidth
      const height = graphicEl.offsetHeight

      if (reduceMotion || width < 1 || height < 1 || idle !== undefined) return

      idle = gsap
        .timeline({
          repeat: -1,
          yoyo: true,
          defaults: { duration: 8.5, ease: 'sine.inOut' },
        })
        .to(coreEl, { x: width * 0.05, y: -height * 0.1 }, 0)
        .to(coreEl, { x: -width * 0.18, y: height * 0.05 }, 0)
    }

    /**
     * The light walks with the pointer wherever it is on the page, and never leaves the
     * mark it lights: past the mark's edge it waits at the edge rather than sliding away.
     */
    const follow = (event: PointerEvent): void => {
      if (move === undefined) return

      const rect = graphicEl.getBoundingClientRect()
      let x = event.clientX - rect.left - rect.width / 2
      let y = event.clientY - rect.top - rect.height / 2

      if (idle !== undefined) {
        idle.kill()
        idle = undefined
      }

      if (idleTimer !== undefined) clearTimeout(idleTimer)

      idleTimer = window.setTimeout(() => { armIdle() }, IDLE_AFTER_MS)

      x = Math.max(-rect.width / 2, Math.min(rect.width / 2, x))
      y = Math.max(-rect.height / 2, Math.min(rect.height / 2, y))

      // The first move puts the light where the pointer already is, instead of letting it
      // travel there from where it was waiting.
      if (!active) {
        active = true

        gsap.killTweensOf(coreEl)
        gsap.set(coreEl, { x, y })

        return
      }

      move.x(x)
      move.y(y)
    }

    // The pointer's light is there from the first frame, waiting where the mark's own light comes from, and it answers
    // the pointer anywhere on the page rather than only over the black half.
    parkTorch()
    armIdle()

    window.addEventListener('pointermove', follow)

    return () => {
      window.removeEventListener('pointermove', follow)

      idle?.kill()

      if (idleTimer !== undefined) clearTimeout(idleTimer)
    }
  }, [])

  return (
    <>
      <span className="auth-corner" aria-hidden="true" />
      <span className="auth-graphic" ref={graphic} aria-hidden="true">
        <span className="auth-glow wide"><span><span /></span></span>
        <span className="auth-glow tight"><span><span /></span></span>
        <span className="auth-mark">
          <span className="auth-torch"><i ref={core} /></span>
        </span>
      </span>
    </>
  )
}

export default MarkBackdrop
