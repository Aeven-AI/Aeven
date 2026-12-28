import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties, ReactNode } from 'react'
import { createPortal } from 'react-dom'
import clsx from 'clsx'
import { IconCheckOutline16 } from './icons/index.tsx'
import { usePointerGrace } from './pointer-grace.ts'
import { usePopupMotion } from './usePopupMotion.ts'
import css from './Menu.module.css'

/** Selectable row (optionally with a nested submenu). */
export interface MenuItem {
  id: string
  label: ReactNode
  disabled?: boolean
  /** Leading icon (figma .Menu_cell gap 8). */
  icon?: ReactNode
  /** Right-aligned secondary text, used by the composer command rows. */
  description?: string
  /** Destructive row: error-colored text/icon and danger hover fill. */
  danger?: boolean
  /** Nested card opened to the right on hover/focus. */
  submenu?: readonly MenuItem[]
  /**
   * Choosing the row opens something in the main area, such as a New Session: the row carries `data-opens-in-place`,
   * which a panel laid over that area reads to get out of the way.
   */
  opens?: boolean
}

/** Hairline between item groups (not selectable). */
export interface MenuSeparator {
  type: 'separator'
  id: string
  /** Leave the separator's spacing without drawing the hairline. */
  blank?: boolean
}

/** Non-interactive heading row above a group of items. */
export interface MenuLabel {
  type: 'label'
  id: string
  text: string
}

/** Non-interactive line that reports a state at the item size, with an optional leading icon; long text wraps. */
export interface MenuStatus {
  type: 'status'
  id: string
  text: string
  icon?: ReactNode
  /** Right-aligned value beside the text, such as a percentage. */
  trailing?: string
}

/** One primary-menu entry: a row, a separator, a heading label, or a status line. */
export type MenuEntry = MenuItem | MenuSeparator | MenuLabel | MenuStatus

function isSeparator(entry: MenuEntry): entry is MenuSeparator {
  return 'type' in entry && entry.type === 'separator'
}

function isLabel(entry: MenuEntry): entry is MenuLabel {
  return 'type' in entry && entry.type === 'label'
}

function isStatus(entry: MenuEntry): entry is MenuStatus {
  return 'type' in entry && entry.type === 'status'
}

/** Unplaced portal card: hidden but laid out at a fixed origin so offsetWidth/offsetHeight are real. */
const MEASURE_STYLE: CSSProperties = { visibility: 'hidden', left: 0, top: 0 }

/* Where the macOS desktop shell draws its window controls over the page's top-left corner: the right end and the foot
   of their row, with a menu's 4px gap (desktop main.ts `trafficLightPosition`, `--dsw-aeven-window-controls-gutter`). */
const WINDOW_CONTROLS = { right: 84, bottom: 52 }

/* Gap between a submenu card and its row: the parent card's own 8px pad plus
   2px, so the two outer edges read as one step rather than touching. */
const SUBMENU_GAP = 10

/**
 * Render an anchored dropdown menu.
 * @param props.open - whether the list is showing (owner-controlled).
 * @param props.anchor - the trigger element (rendered in place).
 * @param props.items - selectable rows and optional separators.
 * @param props.selectedId - row shown as selected.
 * @param props.selectedIds - rows shown as selected when a menu contains independent option groups.
 * @param props.onSelect - row click callback (not called for disabled rows or submenu parents that only open children).
 * @param props.onClose - invoked on outside click or Escape.
 * @param props.align - list alignment against the anchor (default 'start').
 * @param props.side - open below (`bottom`, default) or above (`top`) the anchor.
 * @param props.portal - render the list into document.body, fixed-positioned
 * from the anchor rect (repositions on scroll/resize while open, and closes
 * when the anchor's pane is hidden). Use when an
 * ancestor's overflow clipping would crop the in-place list; default false
 * keeps the pure-CSS in-place behavior.
 * @param props.closeOnPointerLeave - close the list once the pointer has left
 * both trigger and list for the pointer grace (default false keeps it open
 * until outside click/Escape/selection). The grace makes the 4px trigger->list
 * gap and a brief overshoot survivable; coming back cancels the close.
 * @param props.dense - reduce vertical row spacing without changing the standard typography or card width.
 * @param props.compact - use reduced menu typography and spacing.
 * @param props.getAnchorRect - portal mode only: supply the anchor rect
 * directly (e.g. from a host-owned trigger button) instead of measuring the
 * Menu's own wrapper span. Required when the wrapper isn't itself laid out at
 * the trigger (render-prop anchors, effect-positioned proxies — measuring the
 * wrapper there races the host's layout effects). Called on open and on every
 * scroll/resize; return null to skip placement for that frame.
 * @param props.footer - rows pinned below the scrolling items area, separated
 * by a hairline; they stay visible while the items above scroll.
 * @returns anchor wrapper with the conditional list.
 */
export function Menu({ open, anchor, items, selectedId, selectedIds, onSelect, onClose, align = 'start', side = 'bottom', portal = false, closeOnPointerLeave = false, dense = false, compact = false, hideScrollbar = false, getAnchorRect, footer, className, listClassName }: {
  open: boolean
  anchor: ReactNode
  items: readonly MenuEntry[]
  footer?: readonly MenuEntry[]
  selectedId?: string | undefined
  selectedIds?: readonly string[] | undefined
  onSelect: (id: string) => void
  onClose: () => void
  align?: 'start' | 'end'
  side?: 'bottom' | 'top' | 'right'
  portal?: boolean
  closeOnPointerLeave?: boolean
  dense?: boolean
  compact?: boolean
  /** Hide the vertical scrollbar while keeping scrollability. */
  hideScrollbar?: boolean
  getAnchorRect?: () => DOMRect | null
  className?: string
  /** Class of the popup card itself, which in portal mode lies outside the root. */
  listClassName?: string | undefined
}) {
  const rootRef = useRef<HTMLSpanElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const submenuRef = useRef<HTMLDivElement>(null)
  /* The row a submenu hangs off. It is read at placement time rather than kept
     in state: the row moves with the list, and the card follows it. */
  const submenuRowRef = useRef<HTMLElement | null>(null)
  const [openSubmenuId, setOpenSubmenuId] = useState<string | null>(null)
  // The submenu last opened, still drawn while it plays its leave animation.
  const [shownSubmenuId, setShownSubmenuId] = useState<string | null>(null)
  if (openSubmenuId !== null && openSubmenuId !== shownSubmenuId) setShownSubmenuId(openSubmenuId)
  const listMotion = usePopupMotion(open, listRef)
  const submenuMotion = usePopupMotion(openSubmenuId !== null, submenuRef)
  const placedSubmenuId = submenuMotion.present ? shownSubmenuId : null
  const [submenuPos, setSubmenuPos] = useState<CSSProperties | null>(null)
  const [fixedPos, setFixedPos] = useState<CSSProperties | null>(null)
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  const { arm: armClose, cancel: cancelClose } = usePointerGrace(onClose)
  // The submenu card is portaled away from its row, so crossing the 10px gap
  // leaves the row: the same grace keeps it open across that gap.
  const { arm: armSubmenuClose, cancel: cancelSubmenuClose } = usePointerGrace(() => { setOpenSubmenuId(null) })

  // Portal mode: fixed-position the list from the anchor rect before paint;
  // track the anchor while open (capture-phase scroll catches nested panes).
  // getAnchorRect trumps measuring the wrapper span: a child layout effect
  // runs before the parent's, so a wrapper the host positions in its own
  // effect measures stale here — the host callback owns the truth instead.
  useLayoutEffect(() => {
    if (!listMotion.present || !portal) { setFixedPos(null); return }
    const place = () => {
      let r: DOMRect | null
      if (getAnchorRect !== undefined) {
        r = getAnchorRect()
      } else {
        /* v8 ignore next 2 -- the ref is attached before the layout effect runs and the listeners die with it. */
        r = rootRef.current?.getBoundingClientRect() ?? null
      }
      if (r === null) return
      const MARGIN = 12
      const vw = window.innerWidth
      const vh = window.innerHeight
      const listEl = listRef.current
      const lw = listEl?.offsetWidth ?? 0
      const lh = listEl?.offsetHeight ?? 0

      let x: number
      let y: number
      if (side === 'right') {
        x = r.right + 4
        y = r.top
      } else if (align === 'start') {
        x = r.left
        y = side === 'bottom' ? r.bottom + 4 : r.top - lh - 4
      } else {
        x = r.right - lw
        y = side === 'bottom' ? r.bottom + 4 : r.top - lh - 4
      }

      if (lw > 0) x = Math.min(Math.max(x, MARGIN), vw - lw - MARGIN)
      // A card that reaches up beside the window controls stops under them; `.scrollable` leaves it the height for that.
      const top = x < WINDOW_CONTROLS.right && document.documentElement.hasAttribute('data-avn-traffic-lights')
        ? WINDOW_CONTROLS.bottom : MARGIN
      if (lh > 0) y = Math.max(Math.min(y, vh - lh - MARGIN), top)

      setFixedPos({ left: x, top: y })
    }
    // First run measures the hidden pre-render (same commit as `open`), so
    // end/top alignment and clamping use real dimensions before anything
    // paints — no visible jump from a zero-size first guess.
    const stop = observePlacement(place)
    const root = rootRef.current
    // Hiding the anchor's pane scrolls and resizes nothing, so the anchor is watched for leaving the screen. An anchor
    // in a hidden pane has no box, and a list placed from it would sit in the page's corner, so the list closes.
    const watch = root === null || getAnchorRect !== undefined || typeof IntersectionObserver === 'undefined'
      ? undefined
      : new IntersectionObserver(() => { if (root.getClientRects().length === 0) closeRef.current() })
    if (root !== null) watch?.observe(root)
    return () => {
      stop()
      watch?.disconnect()
    }
  }, [listMotion.present, portal, align, side, getAnchorRect])

  // The submenu card is portaled to the page rather than nested in its row: an
  // element with `backdrop-filter` is a backdrop root, so a card inside the
  // parent's would sample the parent instead of the page and show whatever
  // hangs past the parent unblurred. Placement is therefore fixed, from the
  // row's rect — the card's foot past the row's by the card's own bottom pad,
  // so its last row lines up with the row it hangs off and, off a menu's last
  // row, the two cards' feet align; to the row's right, or to its left when the
  // right would leave the viewport.
  useLayoutEffect(() => {
    if (placedSubmenuId === null) { setSubmenuPos(null); return }
    const place = () => {
      const row = submenuRowRef.current
      const card = submenuRef.current
      if (row === null || card === null) return
      const r = row.getBoundingClientRect()
      const MARGIN = 8
      const cw = card.offsetWidth
      const ch = card.offsetHeight
      let x = r.right + SUBMENU_GAP
      const flipped = x + cw > window.innerWidth - MARGIN
      if (flipped) x = r.left - SUBMENU_GAP - cw
      let y = r.bottom + parseFloat(getComputedStyle(card).paddingBottom) - ch
      if (cw > 0) x = Math.min(Math.max(x, MARGIN), window.innerWidth - cw - MARGIN)
      if (ch > 0) y = Math.min(Math.max(y, MARGIN), window.innerHeight - ch - MARGIN)
      // On a screen too narrow for the card beside the list, the card lies over the list: it then starts no higher
      // than the list does, which keeps it below a phone's status bar and where the reader's eyes are.
      const list = listRef.current?.getBoundingClientRect()
      if (list !== undefined && ch > 0 && x < list.right && x + cw > list.left) {
        y = Math.min(Math.max(y, list.top), Math.max(window.innerHeight - ch - MARGIN, MARGIN))
      }
      // The card grows out of the row it hangs off: its foot lines up with
      // the row's, on whichever side it took.
      setSubmenuPos({ left: x, top: y, '--avn-popup-origin': flipped ? 'bottom right' : 'bottom left' } as CSSProperties)
    }
    return observePlacement(place)
  }, [placedSubmenuId])

  useEffect(() => {
    if (!open) {
      setOpenSubmenuId(null)
      return
    }
    const onPointerDown = (e: PointerEvent) => {
      if (!(e.target instanceof Node)) return
      // The portaled list and submenu are outside the anchor subtree; check all
      // three, or a press on a submenu row would close the menu before the row's
      // own click lands and the row would never fire.
      if (rootRef.current?.contains(e.target) === true) return
      if (listRef.current?.contains(e.target) === true) return
      if (submenuRef.current?.contains(e.target) === true) return
      onClose()
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open, onClose])

  // A close from selection/Escape/outside click outruns a pending grace close;
  // left armed it would shut a list reopened inside the grace window. Its own
  // effect, not the listener effect above: that one re-runs on every `onClose`
  // identity change and would cancel the grace mid-transit.
  useEffect(() => {
    if (!open) cancelClose()
  }, [open, cancelClose])

  // The submenu card is absolutely positioned outside the list box; the
  // scroll clip would crop it, so only submenu-free menus get the height cap.
  const scrollable = !items.some(entry => !isSeparator(entry) && !isLabel(entry) && !isStatus(entry)
    && entry.submenu !== undefined && entry.submenu.length > 0)

  const selectRef = useRef(onSelect)
  selectRef.current = onSelect
  const submenuLeaving = submenuMotion.leaving
  const submenuEnded = submenuMotion.props.onAnimationEnd
  // The rows are drawn again only when one of their own values changes: placing the list and its enter and leave
  // steps render this component without touching them.
  const [rows, footerRows] = useMemo(() => {
    const renderEntry = (entry: MenuEntry) => {
      if (isSeparator(entry)) {
        return <div key={entry.id} className={clsx(css.separator, entry.blank === true && css.blank)} role="separator" />
      }
      if (isLabel(entry)) {
        return <div key={entry.id} className={css.label} role="presentation">{entry.text}</div>
      }
      if (isStatus(entry)) {
        return (
          <div key={entry.id} className={css.status} role="status">
            {entry.icon !== undefined && <span className={css.itemIcon} aria-hidden="true">{entry.icon}</span>}
            <span className={css.statusText}>{entry.text}</span>
            {entry.trailing !== undefined && <span className={css.statusTrailing}>{entry.trailing}</span>}
          </div>
        )
      }
      const hasSub = entry.submenu !== undefined && entry.submenu.length > 0
      const subOpen = hasSub && openSubmenuId === entry.id
      const subShown = hasSub && placedSubmenuId === entry.id
      const selected = entry.id === selectedId || selectedIds?.includes(entry.id) === true
      return (
        <div
          key={entry.id}
          className={css.itemWrap}
          onMouseEnter={(event) => {
            submenuRowRef.current = event.currentTarget
            cancelSubmenuClose()
            setOpenSubmenuId(hasSub ? entry.id : null)
          }}
          onMouseLeave={() => {
            // The card is portaled, so leaving the row is leaving the card's
            // subtree: the grace is what lets the pointer cross to it.
            if (hasSub) armSubmenuClose()
            else setOpenSubmenuId(null)
          }}
        >
          <button
            type="button"
            role="menuitem"
            className={clsx(css.item, selected && css.selected, entry.danger === true && css.danger)}
            data-has-description={entry.description === undefined ? undefined : ''}
            data-opens-in-place={entry.opens === true ? '' : undefined}
            disabled={entry.disabled}
            aria-haspopup={hasSub ? 'menu' : undefined}
            aria-expanded={hasSub ? subOpen : undefined}
            onFocus={(event) => {
              submenuRowRef.current = event.currentTarget
              setOpenSubmenuId(hasSub ? entry.id : null)
            }}
            onClick={(event) => {
              if (hasSub) {
                // A tap brings neither a pointer entering nor focus, so the row the card hangs off is named here too.
                submenuRowRef.current = event.currentTarget
                setOpenSubmenuId(entry.id)
                return
              }
              selectRef.current(entry.id)
            }}
          >
            {entry.icon !== undefined && <span className={css.itemIcon}>{entry.icon}</span>}
            <span className={css.itemLabel}>{entry.label}</span>
            {entry.description !== undefined && <span className={css.itemDescription}>{entry.description}</span>}
            {/* Selection marker is a trailing check (figma .Menu_cell), not a fill. */}
            {selected && <IconCheckOutline16 className={css.check} />}
          </button>
          {subShown && entry.submenu !== undefined && createPortal(
            <div
              ref={submenuRef}
              className={clsx(css.submenu, compact && css.compactList, submenuMotion.className)}
              style={submenuPos ?? MEASURE_STYLE}
              role="menu"
              data-leaving={submenuLeaving ? '' : undefined}
              onAnimationEnd={submenuEnded}
              onMouseEnter={cancelSubmenuClose}
              onMouseLeave={armSubmenuClose}
            >
              {entry.submenu.map(sub => (
                <button
                  key={sub.id}
                  type="button"
                  role="menuitem"
                  className={css.item}
                  data-has-description={sub.description === undefined ? undefined : ''}
                  disabled={sub.disabled}
                  onClick={() => { selectRef.current(sub.id) }}
                >
                  {sub.icon !== undefined && <span className={css.itemIcon}>{sub.icon}</span>}
                  <span className={css.itemLabel}>{sub.label}</span>
                  {sub.description !== undefined && <span className={css.itemDescription}>{sub.description}</span>}
                </button>
              ))}
            </div>,
            document.body,
          )}
        </div>
      )
    }
    return [items.map(renderEntry), footer?.map(renderEntry)]
  }, [
    items, footer, openSubmenuId, placedSubmenuId, selectedId, selectedIds, submenuPos, submenuMotion.className, submenuLeaving,
    submenuEnded, compact, armSubmenuClose, cancelSubmenuClose,
  ])

  // Portal lists render hidden until placed: the placement effect measures
  // this pre-render in the same commit, so the first painted frame is
  // already at the final position (with getAnchorRect returning null the
  // list simply stays hidden).
  const list = listMotion.present && (
    <div
      ref={listRef}
      className={clsx(css.list, dense && css.denseList, compact && css.compactList, scrollable && css.scrollable, hideScrollbar && css.hideScrollbar, portal && css.portal, side === 'top' && !portal && css.sideTop, align === 'end' && !portal && css.alignEnd, listMotion.className, listClassName)}
      style={portal ? fixedPos ?? MEASURE_STYLE : undefined}
      role="menu"
      data-side={side}
      data-align={align}
      {...listMotion.props}
      // React portals bubble synthetic events through the REACT tree: without
      // this stop, an item click re-fires the anchor row's own onClick
      // (open/toggle) after onSelect.
      onClick={(e) => { e.stopPropagation() }}
    >
      <div className={css.viewport} role="presentation">
        {rows}
      </div>
      {footer !== undefined && footer.length > 0 && (
        <div className={css.footer} role="presentation">
          {footerRows}
        </div>
      )}
    </div>
  )

  // Pointer-leave dismissal watches the WRAPPER, not the list: React's
  // enter/leave traversal runs over the React tree, so trigger and portaled
  // list are one region here. Aiming back at the trigger, or crossing the 4px
  // gap between them, therefore never counts as leaving.
  return (
    <span
      ref={rootRef}
      className={clsx(css.root, className)}
      onPointerEnter={closeOnPointerLeave ? cancelClose : undefined}
      // A finger leaves with every tap it ends: only a pointer that can hover says the reader moved away. Otherwise
      // the tap that opens a row's submenu would close the menu under it a grace later.
      onPointerLeave={closeOnPointerLeave ? (event) => { if (open && event.pointerType !== 'touch') armClose() } : undefined}
    >
      {anchor}
      {portal ? (list !== false && createPortal(list, document.body)) : list}
    </span>
  )
}

/** Measure a floating menu and follow viewport changes until cleanup. */
function observePlacement(place: () => void): () => void {
  place()
  window.addEventListener('scroll', place, true)
  window.addEventListener('resize', place)
  return () => {
    window.removeEventListener('scroll', place, true)
    window.removeEventListener('resize', place)
  }
}
