/** The centered loading state every section shows while its own data is in flight. */
import { useLayoutEffect, useRef } from 'react'
import { Spinner } from './Spinner.tsx'
import css from './LoadingBlock.module.css'

/** Attribute that fades in an element which arrived in the place of a loading block (`.block` CSS). */
const ARRIVED_ATTRIBUTE = 'data-loaded-in'

/**
 * A section's loading state: one spinner, horizontally centered, and nothing
 * else — no visible copy and no rule. The mark stays decorative; `label` is the
 * surface's own localized status text, carried into the accessibility tree.
 *
 * When the block leaves, the elements that arrived beside it in the same render, the loaded content, fade in.
 * Content drawn without a loading block, content that loads while hidden, and later updates of loaded content, show
 * at once.
 * @param label - the status text announced while the section loads.
 * @param className - Additional class for surface-specific spacing.
 * @returns the centered loading block.
 */
export function LoadingBlock({ label, className }: { label: string; className?: string | undefined }) {
  const block = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const parent = block.current?.parentElement
    if (parent === null || parent === undefined) return
    const present = new Set(parent.children)
    return () => {
      // React inserts the loaded content after this cleanup in the same commit; the microtask runs before paint.
      queueMicrotask(() => {
        // Content that loads while hidden (a section mounted in the background) shows with whatever reveals it.
        if (!parent.isConnected || parent.getClientRects().length === 0) return
        for (const child of parent.children) {
          if (!present.has(child)) child.setAttribute(ARRIVED_ATTRIBUTE, '')
        }
      })
    }
  }, [])
  return (
    <div ref={block} className={className === undefined ? css.block : `${css.block} ${className}`} role="status">
      <span className={css.label}>{label}</span>
      <Spinner />
    </div>
  )
}
