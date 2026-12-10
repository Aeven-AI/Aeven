/**
 * ModelSelect: the composer's model seat (`conversation.input.model`), an
 * icon-only control on the composer's own 40px disc — the current model and
 * effort are the card's own first row rather than the trigger's label, so the
 * row keeps one control width whatever the catalog names. Hovering names the
 * seat in the shared tooltip instead of opening it, as the Options disc beside
 * it does; the card opens on a press, or on the trigger's own focus for the
 * seat's keyboard path, and closes on the press after that, on a press
 * outside, on focus leaving, or on Escape.
 * Two levels, each keeping the picker its list fits:
 *
 * - the Model row hands over to the shared popupSelect shell, so the composer
 *   button and the `/model` line open one searchable catalog list;
 * - the Effort row opens the seat's own pane (Figma 496:26454's drilled list),
 *   because an adapter advertises three or four levels that are all on screen
 *   at once — a search input would cost the card a row of height and filter
 *   nothing a reader could not pick by eye. The pane and the selection it
 *   submits read ONE derivation (`effort.ts`), so it cannot offer a level the
 *   adapter does not serve.
 *
 * The seat owns the chooser, the trigger's tooltip, and the trigger's
 * accessible name (the model name and the effective effort), and nothing else.
 * Data rides the per-session ModelDirectory, so a switch made anywhere is what
 * these labels show next.
 */
import {
  useEffect, useId, useRef, useState, useSyncExternalStore,
  type FocusEvent, type KeyboardEvent, type MouseEvent as ReactMouseEvent,
} from 'react'
import clsx from 'clsx'
import {
  Button, IconCheckOutline16, IconChevronRightOutline14, IconLucideDatabaseCheck,
  Modal, Tooltip, useBesidePlacement, usePopupMotion,
} from '@aeven/client-ui-primitives'
import type { PropsLocale } from '@aeven/client-ui-slots'
import type { ModelSeatOwnerProps } from '@aeven/client-ui-conversation/client'
import { effectiveEffortOf, effortLevelsOf, type EffortLevel } from './effort.ts'
import type { ModelSelectInjected } from './slots.ts'
import css from './ModelSelect.module.css'

/** Which pane the seat's card shows: the two-cell root or the drilled effort list. */
type Pane = 'root' | 'effort'

/** The Options popup's beside-card step from the row seat: the popup card's 8px pad plus 2. */
const BESIDE_GAP = 10
/** Step between a card stacked over its row and the row's top edge. */
const BESIDE_LIFT = 4
/** Distance the popup family keeps from the viewport edges. */
const VIEWPORT_MARGIN = 16

/** Keep the draft focused when the menu row is pressed, as the Options popup's own rows do. */
function keepFocus(event: ReactMouseEvent<HTMLButtonElement>): void {
  event.preventDefault()
}

/**
 * Render the composer model seat: the trigger and, while open, its card.
 * @param props - owner share (locked) + injected face (shared directory store,
 * its refresh, the shell opener, and the effort submit verb) + the standard
 * locale seat.
 * @returns the trigger and the card.
 */
export function ModelSelect(
  { locked, placement, available, directory, placementSetting, load, openModel, selectEffort, t }:
  ModelSelectInjected & ModelSeatOwnerProps & PropsLocale<'model'>,
) {
  const state = useSyncExternalStore(
    fn => directory.subscribe(fn),
    () => directory.getSnapshot(),
  )
  const preferred = useSyncExternalStore(
    fn => placementSetting.subscribe(fn),
    () => placementSetting.getSnapshot(),
  )
  const inMenu = placement === 'menu'
  const [open, setOpen] = useState(false)
  // Whether a press has claimed the open card. The trigger's own focus opens
  // the card ahead of the click of that same press, so the click claims the
  // card instead of reading as the press that closes it.
  const [claimed, setClaimed] = useState(false)
  const [pane, setPane] = useState<Pane>('root')
  // Whether the pane showing was reached by a move within the open card, so it
  // slides in; the pane the card opens on arrives with the card instead.
  const [drilled, setDrilled] = useState(false)
  // A refused selection opens a dialog until dismissed; catalog-load failures
  // keep the shell's own retry strip, which the Model row shows.
  const [failure, setFailure] = useState<string | null>(null)
  const rootRef = useRef<HTMLDivElement | null>(null)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)
  const modelRowRef = useRef<HTMLButtonElement | null>(null)
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([])
  const id = useId()

  // A picker this seat's rows open renders in the composer's overlay seat, not
  // inside the seat's own card: presses and focus there belong to that picker,
  // so they neither dismiss the card nor count as leaving it.
  const inOverlaySeat = (node: Node | null): boolean => {
    if (node === null) return false
    const seat = rootRef.current
      ?.closest<HTMLElement>('[data-composer-card]')
      ?.querySelector('[data-slot="conversation.input.overlay"]')
    return seat?.contains(node) === true
  }

  useEffect(() => {
    if (!open) return
    const closeOutside = (event: MouseEvent): void => {
      const target = event.target as Node
      if (rootRef.current?.contains(target) === true || inOverlaySeat(target)) return
      setOpen(false)
    }
    document.addEventListener('mousedown', closeOutside)
    return () => { document.removeEventListener('mousedown', closeOutside) }
  }, [open])

  // In the Options popup the card opens beside the row, as that popup's other row cards do.
  const motion = usePopupMotion(open, menuRef)
  const beside = useBesidePlacement({
    open: motion.present && inMenu,
    anchorRef: rootRef,
    panelRef: menuRef,
    gap: BESIDE_GAP,
    lift: BESIDE_LIFT,
    margin: VIEWPORT_MARGIN,
  })

  if (!available || preferred !== placement) return null

  // The current selection's catalog row supplies the display name (a route
  // serving a model it stopped advertising keeps its raw id instead); the
  // levels and the effort in force come from `effort.ts`, so the pane renders
  // exactly the levels a pick can resolve to, and no Effort row appears for an
  // adapter that advertises no level at all.
  const current = state.current
  const currentModelName = current === null
    ? undefined
    : state.groups
      .find(group => group.id === current.provider)
      ?.models.find(model => model.id === current.model)?.name
  const levels = effortLevelsOf(state)
  const effectiveEffort = effectiveEffortOf(state)
  const effortLabel = levels.length === 0
    ? undefined
    : levels.find(level => level.effort === effectiveEffort)?.name ?? t('effort.providerDefault')

  const waiting = current === null && state.status === 'loading'
  const modelLabel = waiting
    ? t('trigger.loading')
    : currentModelName
      ?? (current === null ? t('trigger.fallback') : `${current.provider}/${current.model}`)
  const triggerAria = waiting
    ? t('trigger.loading')
    : current === null
      ? t('trigger.selectAria')
      : effortLabel === undefined
        ? t('trigger.aria', { model: modelLabel })
        : t('trigger.ariaEffort', { model: modelLabel, effort: effortLabel })
  const busy = state.status === 'selecting'

  /**
   * Move the open card to another pane.
   * @param next - the pane to show.
   */
  const drill = (next: Pane): void => {
    setDrilled(true)
    setPane(next)
  }

  const show = (): void => {
    setDrilled(false)
    setPane('root')
    setOpen(true)
    load()
  }

  // The pane stays as it is: the card fades out showing what it showed, and
  // `show` starts the next open on the root pane.
  const close = (restoreFocus = false): void => {
    setOpen(false)
    setClaimed(false)
    if (restoreFocus) queueMicrotask(() => { triggerRef.current?.focus() })
  }

  /** Open from the trigger's own focus: the seat's keyboard path onto the card. */
  const openFromFocus = (): void => {
    if (!open) show()
  }

  const moveFocus = (offset: number): void => {
    const items = itemRefs.current.filter(item => item !== null)
    if (items.length === 0) return
    const active = items.findIndex(item => item === document.activeElement)
    const next = (Math.max(active, 0) + offset + items.length) % items.length
    items[next]?.focus()
  }

  const onRootKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === 'Escape' && open) {
      event.preventDefault()
      // Escape backs out of the drilled pane first, then closes.
      if (pane !== 'root') drill('root')
      else close(true)
      return
    }
    if (!open) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      moveFocus(event.key === 'ArrowDown' ? 1 : -1)
    }
  }

  const onBlur = (event: FocusEvent<HTMLDivElement>): void => {
    if (event.relatedTarget instanceof Node
      && (rootRef.current?.contains(event.relatedTarget) === true || inOverlaySeat(event.relatedTarget))) return
    close()
  }

  /**
   * Back to the seat's rows after an effort pick. The card stays open — the
   * pick changed what its Effort row states — and the picked row unmounts with
   * the pane, so the trigger takes the focus back to keep the card alive.
   */
  const returnToRows = (): void => {
    drill('root')
    queueMicrotask(() => { triggerRef.current?.focus() })
  }

  const chooseEffort = (level: EffortLevel): void => {
    if (level.effort === effectiveEffort) {
      returnToRows()
      return
    }
    void selectEffort(level.id).then((accepted) => {
      if (accepted) {
        returnToRows()
        return
      }
      const message = directory.getSnapshot().error
      if (message !== null) {
        setFailure(message)
      }
    })
  }

  itemRefs.current = []
  let itemIndex = 0
  const itemRef = () => {
    const at = itemIndex++
    return (node: HTMLButtonElement | null) => { itemRefs.current[at] = node }
  }
  const modelCellRef = itemRef()

  return (
    <div
      ref={rootRef}
      className={css.root}
      onKeyDown={onRootKeyDown}
      onBlur={onBlur}
    >
      {inMenu ? (
        <button
          ref={triggerRef}
          type="button"
          role="menuitem"
          className={clsx(css.row, open && css.rowOpen)}
          aria-label={triggerAria}
          aria-haspopup="menu"
          aria-expanded={open}
          aria-controls={open ? `${id}-menu` : undefined}
          disabled={locked}
          onMouseDown={keepFocus}
          onClick={() => {
            if (open) close()
            else show()
          }}
        >
          <span className={css.rowIcon} aria-hidden><IconLucideDatabaseCheck /></span>
          <span className={css.rowLabel}>{t('trigger.tooltip')}</span>
          <span className={css.rowChevron} aria-hidden><IconChevronRightOutline14 /></span>
        </button>
      ) : (
        <Tooltip label={t('trigger.tooltip')} side="top" disabled={open}>
          <button
            ref={triggerRef}
            type="button"
            className={css.trigger}
            aria-label={triggerAria}
            aria-haspopup="menu"
            aria-expanded={open}
            aria-controls={open ? `${id}-menu` : undefined}
            disabled={locked}
            onFocus={openFromFocus}
            onClick={() => {
              // The press after the one that opened the card closes it.
              if (claimed) {
                close()
                return
              }
              setClaimed(true)
              if (!open) show()
            }}
          >
            <IconLucideDatabaseCheck />
          </button>
        </Tooltip>
      )}

      {motion.present && (
        <div
          ref={menuRef}
          id={`${id}-menu`}
          className={clsx(css.menu, inMenu && css.menuBeside, motion.className)}
          style={inMenu ? beside.style : undefined}
          role="menu"
          aria-label={t('menu.aria')}
          aria-busy={state.status === 'loading' || busy}
          data-side={inMenu ? beside.side : undefined}
          {...motion.props}
        >
          {pane === 'root' && (
            <div key="root" className={css.pane} data-pane="root" data-drilled={drilled ? '' : undefined}>
              <button
                ref={(node) => {
                  modelCellRef(node)
                  modelRowRef.current = node
                }}
                type="button"
                role="menuitem"
                className={css.cell}
                onClick={() => {
                  // The shell owns that list; the row hands the seat its own
                  // control, so the list opens beside this card rather than at
                  // the composer's edge — and the card stays open around it.
                  openModel(modelRowRef.current)
                }}
              >
                <span className={css.cellLabel}>{t('menu.model')}</span>
                <span className={css.cellValue}>{modelLabel}</span>
                <IconChevronRightOutline14 className={css.cellChevron} />
              </button>
              {levels.length > 0 && (
                <button
                  ref={itemRef()}
                  type="button"
                  role="menuitem"
                  className={css.cell}
                  onClick={() => { drill('effort') }}
                >
                  <span className={css.cellLabel}>{t('menu.effort')}</span>
                  <span className={css.cellValue}>{effortLabel}</span>
                  <IconChevronRightOutline14 className={css.cellChevron} />
                </button>
              )}
            </div>
          )}

          {pane === 'effort' && (
            <div key="effort" className={css.pane} data-pane="effort" data-drilled={drilled ? '' : undefined}>
              {levels.map((level) => {
                const selected = level.effort === effectiveEffort
                const label = level.name ?? t('effort.providerDefault')
                return (
                  <button
                    ref={itemRef()}
                    type="button"
                    role="menuitemradio"
                    aria-checked={selected}
                    className={clsx(css.option, selected && css.selected)}
                    key={level.id}
                    title={label}
                    aria-busy={busy || undefined}
                    onClick={() => { if (!busy) chooseEffort(level) }}
                  >
                    <span className={css.optionCopy}>
                      <span className={css.optionName}>{label}</span>
                    </span>
                    <span className={css.check}>
                      {selected ? <IconCheckOutline16 /> : null}
                    </span>
                  </button>
                )
              })}
            </div>
          )}
        </div>
      )}

      {failure !== null && (
        <Modal
          open
          onClose={() => { setFailure(null) }}
          closeLabel={t('error.close')}
          title={t('error.title')}
          description={failure}
          footer={<Button variant="primary" onClick={() => { setFailure(null) }}>{t('error.dismiss')}</Button>}
        />
      )}
    </div>
  )
}
