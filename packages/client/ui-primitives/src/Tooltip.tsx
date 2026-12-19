// Host controls' tooltips are the Markdown engine's own tippy.js tooltip, so
// every tip in the app shares one placement engine, trigger, fade, arrow and
// skin with the engine's toolbar tips (copy, full screen). A bubble clamped
// against a viewport edge stops at the frame's page inset, the same gutter the
// frame's own controls keep.

import { useEffect, useRef } from 'react'
import type { ReactElement, Ref } from 'react'
import { TippyTooltip, type TippyTooltipHandle } from '@aeven/client-hypermarkdown'

/** Bubble placement relative to the anchor; `-start`/`-end` align the bubble to that anchor edge. */
export type TooltipSide =
  | 'top' | 'top-start' | 'top-end'
  | 'bottom' | 'bottom-start' | 'bottom-end'
  | 'right' | 'left'

type TooltipLabel = string | (() => string)

/**
 * The frame's page inset, which the bubble keeps from the viewport edge as the
 * frame's own chrome does. Read from the token when a tooltip is created
 * rather than during render, so no render forces a style flush; a page without
 * the theme sheet reports none and leaves tippy's gutter in place.
 * @returns the inset in pixels, or undefined when no token is mounted.
 */
function pageInset(): number | undefined {
  const raw = getComputedStyle(document.body).getPropertyValue('--dsw-aeven-page-inset')
  const parsed = Number.parseFloat(raw)
  return Number.isFinite(parsed) ? parsed : undefined
}

/**
 * The edge gutter of an icon-anchored bubble: 8px inside the page inset. The
 * frame's corner icons sit one page inset in, and an arrow keeps 11px of
 * bubble on each side (half its 16px width plus tippy's 3px arrow padding), so
 * a bubble clamped at the inset itself would hold the arrow off the glyph's
 * centre.
 * @returns the gutter in pixels, or undefined when no token is mounted.
 */
function iconGutter(): number | undefined {
  const inset = pageInset()
  return inset === undefined ? undefined : Math.max(0, inset - 8)
}

/**
 * How far past the glyph's own edge an icon-anchored bubble hangs, so it
 * clears the mark rather than touching it.
 */
const ICON_TIP = 1

/** Side of the mark an icon-anchored bubble is placed against, in pixels: the size of a control's glyph. */
const ICON_MARK = 16

/**
 * The box an icon-anchored bubble is placed against: a mark of `ICON_MARK` pixels centred on the control's glyph (its
 * `svg` or `img`), or on the control itself when it has none, so the arrow sits on the glyph's centre across the
 * placement axis and the bubble hangs `ICON_TIP` past the mark along it.
 *
 * The mark, not the control's box or the glyph's own size, is what makes every control in a row place its bubble on
 * one line: a control's padding is part of its box, a 12px chevron ends 2px before a 16px icon, and a text button is
 * taller than an icon circle, so measuring any of them puts neighbouring bubbles at different heights. A mark of one
 * size centred where the control centres its content states the geometry once.
 * @param reference - the tooltip's trigger element.
 * @param side - the bubble's placement.
 * @returns the placement box.
 */
function iconAnchorRect(reference: Element, side: TooltipSide): DOMRect {
  const box = reference.getBoundingClientRect()
  const glyph = reference.querySelector('svg, img')?.getBoundingClientRect() ?? box
  const middleX = glyph.left + glyph.width / 2
  const middleY = glyph.top + glyph.height / 2
  const half = ICON_MARK / 2
  if (side === 'left' || side === 'right') {
    const left = side === 'left' ? middleX - half - ICON_TIP : box.left
    const right = side === 'right' ? middleX + half + ICON_TIP : box.right
    return new DOMRect(left, middleY - half, right - left, ICON_MARK)
  }
  const top = side.startsWith('top') ? middleY - half - ICON_TIP : box.top
  const bottom = side.startsWith('bottom') ? middleY + half + ICON_TIP : box.bottom
  return new DOMRect(middleX - half, top, ICON_MARK, bottom - top)
}

/**
 * The nearest ancestor a column marks as the end of its controls' bubbles.
 * @param reference - the tooltip's anchor.
 * @returns the marked ancestor, or null when none is marked.
 */
function markedBoundary(reference: Element): Element | null {
  return reference.closest('[data-tooltip-boundary]')
}

/**
 * Attach a hover tooltip to an anchor element. The whole anchor triggers it,
 * and the bubble is placed against the anchor's own box — never against a
 * glyph inside it: an anchor's padding is part of its control, and measuring
 * the icon made one bubble sit closer than the next wherever glyphs differ in
 * size (a 15px mark in the same 40px row as an 18px one put its bubble a pixel
 * higher, and a 20px mark in a 40px button put its bubble flush against the
 * button's edge). The frame's icon-only chrome buttons opt out with
 * `anchor="icon"`: see {@link iconAnchorRect}.
 * @param props.label - bubble text, or a resolver evaluated when the anchor renders.
 * @param props.side - preferred placement relative to the anchor (default 'right'); the
 * bubble flips or shifts where the viewport refuses it.
 * @param props.anchor - `'icon'` places the bubble against a glyph-sized mark centred on the control's glyph; `'box'`
 * (default) places it against the whole anchor.
 * @param props.boundary - resolves the element the bubble stays inside, flush with its
 * edges (e.g. a chat column); omitted, the nearest ancestor marked `data-tooltip-boundary` is that element, and
 * without one, or when it resolves null, the viewport clamp at the page inset holds.
 * @param props.disabled - suppress the bubble while true, hiding one already open; the
 * anchor renders identically so toggling never remounts it.
 * @param props.children - a single anchor element; its own ref (callback or object) keeps receiving the element.
 * @returns the anchor; the bubble renders into `document.body` while open.
 */
export function Tooltip({ label, side = 'right', anchor = 'box', boundary, disabled = false, children }: {
  label: TooltipLabel
  side?: TooltipSide
  anchor?: 'box' | 'icon'
  boundary?: ((reference: Element) => Element | null) | undefined
  disabled?: boolean
  children: ReactElement<{ ref?: Ref<HTMLElement> }>
}) {
  const handle = useRef<TippyTooltipHandle>(null)

  // Disabling mid-hover (e.g. clicking a rail control expands the sidebar)
  // must drop an already-visible bubble: no mouseleave fires.
  useEffect(() => {
    if (disabled) handle.current?.hide()
  }, [disabled])

  return (
    <TippyTooltip
      ref={handle}
      content={typeof label === 'function' ? label() : label}
      placement={side}
      trigger={disabled ? 'manual' : 'mouseenter'}
      touch={false}
      placementRect={anchor === 'icon' ? reference => iconAnchorRect(reference, side) : undefined}
      overflowPadding={anchor === 'icon' ? iconGutter : pageInset}
      overflowBoundary={boundary ?? markedBoundary}
    >
      {children}
    </TippyTooltip>
  )
}
