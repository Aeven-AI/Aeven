import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'

/** Props of {@link ScrollFade}. */
export interface ScrollFadeProps {
  className: string | undefined
  children: ReactNode
}

/** Scroll-edge slack below which a pixel of overflow is not worth a fade. */
const EDGE_TOLERANCE = 1

/**
 * A region that says at which of its edges more of its content lies beyond it, as `data-fade-top` and `data-fade-bottom`.
 * The caller's class makes it scroll and draws the fades.
 * @param props - the region's content and the class that styles it.
 * @returns the region.
 */
export function ScrollFade({ className, children }: ScrollFadeProps): ReactNode {
  const ref = useRef<HTMLDivElement>(null)
  const [fade, setFade] = useState({ top: false, bottom: false })
  const measure = (): void => {
    const box = ref.current
    if (box === null) return
    const top = box.scrollTop > EDGE_TOLERANCE
    const bottom = box.scrollTop + box.clientHeight < box.scrollHeight - EDGE_TOLERANCE
    setFade(current => current.top === top && current.bottom === bottom ? current : { top, bottom })
  }
  useLayoutEffect(measure)
  useEffect(() => {
    const box = ref.current
    if (box === null || typeof ResizeObserver === 'undefined') return undefined
    const observer = new ResizeObserver(measure)
    observer.observe(box)
    return () => { observer.disconnect() }
  }, [])
  return (
    <div ref={ref} className={className} onScroll={measure}
      data-fade-top={fade.top || undefined} data-fade-bottom={fade.bottom || undefined}>
      {children}
    </div>
  )
}
