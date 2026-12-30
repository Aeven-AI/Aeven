import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react'
import type { HTMLAttributes, ReactNode, Ref } from 'react'

/** Props of {@link ScrollFade}; attributes it does not name go to the region's element. */
export interface ScrollFadeProps extends Omit<HTMLAttributes<HTMLDivElement>, 'onScroll'> {
  /** The region's element, for a caller that scrolls it. */
  boxRef?: Ref<HTMLDivElement>
  className: string | undefined
  children: ReactNode
}

/** Scroll-edge slack below which a pixel of overflow is not worth a fade. */
const EDGE_TOLERANCE = 1

/**
 * A region that says at which of its edges more of its content lies beyond it, as `data-fade-top` and `data-fade-bottom`.
 * The caller's class makes it scroll and draws the fades.
 * @param props - the region's content, the class that styles it, and further attributes of its element.
 * @returns the region.
 */
export function ScrollFade({ boxRef, className, children, ...rest }: ScrollFadeProps): ReactNode {
  const ref = useRef<HTMLDivElement>(null)
  useImperativeHandle(boxRef, () => ref.current as HTMLDivElement, [])
  // Two plain values: React replays an update over an older state while another one waits, and a new object would then
  // count as a change after every layout, without end.
  const [top, setTop] = useState(false)
  const [bottom, setBottom] = useState(false)
  const measure = (): void => {
    const box = ref.current
    if (box === null) return
    setTop(box.scrollTop > EDGE_TOLERANCE)
    setBottom(box.scrollTop + box.clientHeight < box.scrollHeight - EDGE_TOLERANCE)
  }
  useLayoutEffect(measure)
  useEffect(() => {
    const box = ref.current
    if (box === null || typeof ResizeObserver === 'undefined') return undefined
    const observer = new ResizeObserver(measure)
    observer.observe(box)
    // Content can grow in a region that keeps its own height, without a render or a scroll.
    for (const part of box.children) observer.observe(part)
    return () => { observer.disconnect() }
  }, [])
  return (
    <div {...rest} ref={ref} className={className} onScroll={measure}
      data-fade-top={top || undefined} data-fade-bottom={bottom || undefined}>
      {children}
    </div>
  )
}
