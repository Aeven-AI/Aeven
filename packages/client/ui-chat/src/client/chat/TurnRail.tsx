import { memo, useId, useLayoutEffect, useRef, useState, type CSSProperties, type MouseEvent, type PointerEvent } from 'react'
import { useNarrowerThan } from '@aeven/client-ui-primitives'
import type { ChatViewSlotProps } from '../contract/slots.ts'
import type { TurnRailMark } from './turn-rail-marks.ts'
import type { SessionSeq } from '@aeven/session/types'
import css from './TurnRail.module.css'

interface TurnRailProps {
  readonly marks: readonly TurnRailMark[]
  /** Seq of the mark at the reader's line, from the parent's intersection tracking. */
  readonly activeMark: SessionSeq | null
  /** Jump to a mark: scroll locally when loaded, anchor a new window otherwise. */
  readonly onNavigate: (mark: TurnRailMark) => void
  readonly t: ChatViewSlotProps['t']
}

/** Spacing between neighbouring ticks: a 1px line with room to aim at it under the pointer. */
const PITCH_PX = 8
/** Space above the first tick and below the last, so neither end tick's 8px box is clipped. */
const LADDER_INSET_PX = 8
/**
 * Gap between the transcript column and the scroller's edge that keeps the rail
 * off the column: its 24px edge plus 16px clear.
 */
const RAIL_MIN_GAP_PX = 40

type RailStyle = CSSProperties & {
  readonly '--avn-turn-pitch': string
  readonly '--avn-turn-band': string
}

/**
 * Mark under a pointer.
 *
 * The rail owns pointer input for its whole column: a 1px line is not a
 * pointer target, so the mark comes from the pointer's place along the ladder
 * rather than from hit-testing the ticks, which stay `pointer-events: none`.
 * @param ladder - the ladder element, which moves with the window's scroll.
 * @param marks - the rendered ladder.
 * @param clientY - the pointer's viewport y.
 * @returns the nearest mark, or undefined when the ladder is empty.
 */
function markAtPointer(ladder: HTMLElement, marks: readonly TurnRailMark[], clientY: number): TurnRailMark | undefined {
  const index = Math.round((clientY - ladder.getBoundingClientRect().top - LADDER_INSET_PX) / PITCH_PX)
  return marks[Math.max(0, Math.min(marks.length - 1, index))]
}

/**
 * Which ends of the rail's window have ladder scrolled out past them.
 * @param view - the rail's scrolling window.
 * @returns `top`, `bottom`, `both`, or undefined when the whole ladder shows.
 */
function hiddenEnds(view: HTMLElement): 'top' | 'bottom' | 'both' | undefined {
  const above = view.scrollTop > 0
  const below = view.scrollTop + view.clientHeight < view.scrollHeight - 1
  if (above && below) return 'both'
  if (above) return 'top'
  if (below) return 'bottom'
  return undefined
}

function TurnRailLadder(props: TurnRailProps) {
  // One mark is the whole session: there is nothing to navigate between.
  if (props.marks.length < 2) return null
  return <TurnRailBand {...props} />
}

/**
 * The rail over two marks or more. Its slot mounts with it, so the crowding check observes the slot from the band's
 * first render, including when a session's second turn arrives after the rail rendered nothing.
 * @param props - the rail's props.
 * @returns the sticky slot holding the ladder.
 */
function TurnRailBand({ marks, activeMark, onNavigate, t }: TurnRailProps) {
  const [previewMark, setPreviewMark] = useState<SessionSeq | null>(null)
  const [scrollTop, setScrollTop] = useState(0)
  const [ends, setEnds] = useState<ReturnType<typeof hiddenEnds>>(undefined)
  const previewId = useId()
  const slotRef = useRef<HTMLDivElement | null>(null)
  const windowRef = useRef<HTMLDivElement | null>(null)
  const ladderRef = useRef<HTMLDivElement | null>(null)
  // The pointer's last viewport y while it is over the rail, so scrolling the window under a still pointer moves the
  // preview to the tick that arrives under it; null while the pointer is elsewhere, when the window follows the reader.
  const pointerYRef = useRef<number | null>(null)
  const settledRef = useRef(false)
  const crowded = useNarrowerThan(slotRef, RAIL_MIN_GAP_PX)

  const style: RailStyle = {
    '--avn-turn-pitch': `${String(PITCH_PX)}px`,
    '--avn-turn-band': `${String((marks.length - 1) * PITCH_PX)}px`,
  }
  const preview = marks.find(mark => mark.seq === previewMark)
  const previewIndex = preview === undefined ? -1 : marks.indexOf(preview)
  const activeIndex = marks.findIndex(mark => mark.seq === activeMark)

  // The window keeps the reader's Turn in view: once its tick nears an edge, the window centres it. The first placement
  // is instant, so a chat opens with the rail already on its Turn; later ones follow the CSS scroll behaviour. While
  // the pointer is on the rail the reader is steering it, so it stays where they put it. A crowded rail is not laid
  // out and cannot scroll, so the placement waits until it shows.
  useLayoutEffect(() => {
    const view = windowRef.current
    if (view === null || crowded) return
    if (activeIndex >= 0 && pointerYRef.current === null) {
      const tick = LADDER_INSET_PX + activeIndex * PITCH_PX
      const margin = 2 * PITCH_PX
      if (tick < view.scrollTop + margin || tick > view.scrollTop + view.clientHeight - margin) {
        const top = Math.max(0, tick - view.clientHeight / 2)
        if (settledRef.current) {
          view.scrollTop = top
        } else {
          view.style.scrollBehavior = 'auto'
          view.scrollTop = top
          view.style.scrollBehavior = ''
        }
      }
    }
    settledRef.current = true
    setScrollTop(view.scrollTop)
    setEnds(hiddenEnds(view))
  }, [activeIndex, marks.length, crowded])

  const previewAt = (clientY: number) => {
    const ladder = ladderRef.current
    if (ladder !== null) setPreviewMark(markAtPointer(ladder, marks, clientY)?.seq ?? null)
  }

  return (
    <div ref={slotRef} className={css.slot} data-crowded={crowded ? '' : undefined}>
      <nav className={css.rail} style={style} aria-label={t('chat.turnNavigation.label')}>
        <div
          ref={windowRef}
          className={css.window}
          data-hidden={ends}
          onScroll={(event) => {
            setScrollTop(event.currentTarget.scrollTop)
            setEnds(hiddenEnds(event.currentTarget))
            if (pointerYRef.current !== null) previewAt(pointerYRef.current)
          }}
          onClick={(event: MouseEvent<HTMLElement>) => {
            const ladder = ladderRef.current
            const mark = ladder === null ? undefined : markAtPointer(ladder, marks, event.clientY)
            if (mark !== undefined) onNavigate(mark)
          }}
          onPointerMove={(event: PointerEvent<HTMLElement>) => {
            pointerYRef.current = event.clientY
            previewAt(event.clientY)
          }}
          onPointerLeave={() => {
            pointerYRef.current = null
            setPreviewMark(null)
          }}
        >
          <div ref={ladderRef} className={css.ladder}>
            {marks.map((mark, index) => {
              const active = mark.seq === activeMark
              const classes = [css.tick]
              if (active) classes.push(css.tickActive)
              else if (mark.seq === previewMark) classes.push(css.tickPreview)
              if (!mark.loaded) classes.push(css.tickUnloaded)
              return (
                <button
                  key={mark.seq}
                  type="button"
                  className={classes.join(' ')}
                  style={{ top: `${String(LADDER_INSET_PX + index * PITCH_PX)}px` }}
                  aria-label={t(mark.loaded ? 'chat.turnNavigation.jump' : 'chat.turnNavigation.jumpLoad', { message: mark.message })}
                  aria-current={active ? 'true' : undefined}
                  aria-describedby={mark.seq === previewMark ? previewId : undefined}
                  onClick={(event) => {
                    event.stopPropagation()
                    onNavigate(mark)
                  }}
                  onFocus={() => { setPreviewMark(mark.seq) }}
                  onBlur={() => { setPreviewMark(null) }}
                />
              )
            })}
          </div>
        </div>
        {preview !== undefined && (
          // Outside the scrolling window, which would clip a card wider than the rail.
          <div
            id={previewId}
            role="tooltip"
            className={css.preview}
            style={{ top: `${String(LADDER_INSET_PX + previewIndex * PITCH_PX - scrollTop)}px` }}
          >
            <div className={css.previewPrompt}>
              {preview.prompt === ''
                ? t('chat.turnNavigation.message', { message: preview.message })
                : preview.prompt}
            </div>
            {preview.response !== '' && (
              <div className={css.previewResponse}>{preview.response}</div>
            )}
          </div>
        )}
      </nav>
    </div>
  )
}

/**
 * Fixed-pitch tick ladder over every human message of the session: loaded
 * messages scroll, unloaded ones anchor a window on their seq first. Hovering
 * or focusing a tick shows that message and its response preview. A ladder
 * taller than the rail's window scrolls inside it, and the window keeps the
 * reader's Turn in view.
 *
 * Memoized because it renders one host element per mark while the enclosing
 * view re-renders on every streaming delta; its props must stay referentially
 * stable across those commits.
 */
export const TurnRail = memo(TurnRailLadder)
