/** The composer's Options popup: the settings-2 disc opens a card whose rows
 * carry the permission mode and the context occupancy, and, while the user
 * keeps the model seat in the menu, the model chooser as the last row. Each row opens its own
 * card beside the open popup — the popup itself stays open, so a mode is picked
 * while the row it belongs to is still on screen. On a screen too narrow for
 * the card on either side, it is stacked over the popup above its row. */

import { useEffect, useRef, useState } from 'react'
import type { AriaRole, MouseEvent, ReactNode, RefObject } from 'react'
import clsx from 'clsx'
import type { PermissionSelect as PermissionSelectValue } from '@aeven/permission-presets/client'
import {
  IconChevronRightOutline14, IconLucideImages, IconLucideSettings2, IconLucidePlay,
  RiskConfirmation, Tooltip, useBesidePlacement, useDismissOnOutsidePointer, useDismissOnEscape, usePopupMotion, useViewportClamp,
} from '@aeven/client-ui-primitives'
import type { UseProjection } from '@aeven/api-session-controller/client'
// Type-only: the `contextPressure` / `contextBreakdown` projection key merges.
import type {} from '@aeven/token-meter/client'
import type { ComposerBarProps } from '../contract/slots.ts'
import { contextOccupancy } from '../context-occupancy.ts'
import { ContextActions, ContextPanel, ContextRing } from './ContextMeter.tsx'
import { FULL_ACCESS, PermissionList, permissionGlyph, permissionLabel } from './PermissionOptions.tsx'
import css from './ComposerOptions.module.css'

/** Which row's card is showing beside the popup; null while none is open. */
type Pane = 'permissions' | 'context'

/** The stylesheet's `.pane` step from the row seat: the popup card's 8px pad plus 2. */
const PANE_GAP = 10
/** Step between a card stacked over its row and the row's top edge. */
const PANE_LIFT = 4
/** Distance every card in the popup family keeps from the viewport edges; the stylesheets' `100vw - 32px` caps. */
const VIEWPORT_MARGIN = 16

/**
 * A row's own card, placed beside its seat on the side the viewport has room
 * for, or stacked over the row when neither side does. It stays drawn through
 * its leave animation after `open` turns false.
 */
function RowPane({ open, seatRef, className, role, ariaLabel, children }: {
  open: boolean
  seatRef: RefObject<HTMLDivElement | null>
  className: string | undefined
  role: AriaRole
  ariaLabel?: string
  children: ReactNode
}) {
  const paneRef = useRef<HTMLDivElement>(null)
  const motion = usePopupMotion(open, paneRef)
  const { side, style } = useBesidePlacement({
    open: motion.present, anchorRef: seatRef, panelRef: paneRef, gap: PANE_GAP, lift: PANE_LIFT, margin: VIEWPORT_MARGIN,
  })
  if (!motion.present) return null
  return (
    <div
      ref={paneRef}
      className={clsx(className, motion.className)}
      role={role}
      aria-label={ariaLabel}
      style={style}
      data-side={side}
      {...motion.props}
    >
      {children}
    </div>
  )
}

/**
 * One row of the popup: leading glyph, name, trailing chevron. The row keeps
 * the accessible name of the control it replaced, which states the current
 * value in the locale's own sentence.
 */
function OptionsRow({ glyph, label, ariaLabel, opens = false, open = false, disabled = false, busy = false, keepFocus, onToggle }: {
  glyph?: ReactNode
  label: string
  ariaLabel: string
  /** Whether the row discloses a card beside the popup; it drives the row's ARIA state, not its chevron. */
  opens?: boolean
  open?: boolean
  disabled?: boolean
  /** A pick from this row is in flight: the row keeps its look and drops presses. */
  busy?: boolean
  keepFocus: (event: MouseEvent<HTMLButtonElement>) => void
  /** Receives the row's own control: a row that opens a card elsewhere anchors it there. */
  onToggle: (trigger: HTMLButtonElement) => void
}) {
  return (
    <button
      type="button"
      role="menuitem"
      className={clsx(css.row, open && css.rowOpen)}
      aria-label={ariaLabel}
      aria-haspopup={opens ? 'menu' : undefined}
      aria-expanded={opens ? open : undefined}
      disabled={disabled}
      aria-busy={busy || undefined}
      onMouseDown={keepFocus}
      onClick={(event) => { if (!busy) onToggle(event.currentTarget) }}
    >
      {glyph !== undefined && <span className={css.rowIcon} aria-hidden>{glyph}</span>}
      <span className={css.rowLabel}>{label}</span>
      <span className={css.rowChevron} aria-hidden>
        <IconChevronRightOutline14 />
      </span>
    </button>
  )
}

export interface ComposerOptionsProps {
  /** Host-computed permission modes; absent on a permission-less host or a Draft. */
  permissions: PermissionSelectValue | undefined
  locked: boolean
  /** Command face; absent with the session, so the popup offers no mode pick. */
  command: ((line: string) => Promise<boolean>) | undefined
  /**
   * Opens the host's image-model picker, anchored to the row that asked; absent
   * when the bar has no command face.
   */
  onImageModel: ((anchor: Element) => void) | undefined
  /** Opens the host video-model picker beside its row; absent without a command face. */
  onVideoModel: ((anchor: Element) => void) | undefined
  useProjection: UseProjection
  /** The bar's pointerdown guard, so opening the popup or a row keeps the draft focused. */
  keepFocus: (event: MouseEvent<HTMLButtonElement>) => void
  /**
   * The composer's overlay seat, where a picker opened from a row renders. A
   * press inside it belongs to a popup this popup opened, so it does not
   * dismiss this one: the row keeps the popup it came from open while its
   * picker is in use.
   */
  overlayRef: RefObject<HTMLElement | null>
  /** Rows other plugins contribute, drawn after the built-in model rows and before the permission row. */
  optionsSlot?: ReactNode
  /** The model seat in its menu placement, drawn as the popup's last row; it renders nothing while the seat sits on the control row. */
  modelSlot?: ReactNode
  /** The owning bar's locale seat, passed down as a plain prop. */
  t: ComposerBarProps['t']
}

export function ComposerOptions({
  permissions, locked, command, onImageModel, onVideoModel, useProjection, keepFocus, overlayRef, optionsSlot, modelSlot, t,
}: ComposerOptionsProps) {
  const [open, setOpen] = useState(false)
  const [pane, setPane] = useState<Pane | null>(null)
  const [details, setDetails] = useState(false)
  const [pick, setPick] = useState<string | null>(null)
  const [confirmation, setConfirmation] = useState<string | null>(null)
  const [acknowledged, setAcknowledged] = useState(false)
  const rootRef = useRef<HTMLSpanElement>(null)
  const cardRef = useRef<HTMLDivElement>(null)
  const contextSeatRef = useRef<HTMLDivElement>(null)
  const permissionSeatRef = useRef<HTMLDivElement>(null)
  const cardMotion = usePopupMotion(open, cardRef)
  const cardStyle = useViewportClamp({ open: cardMotion.present, anchorRef: rootRef, panelRef: cardRef, margin: VIEWPORT_MARGIN })
  const context = contextOccupancy(useProjection('contextPressure'))
  const breakdown = useProjection('contextBreakdown')

  useDismissOnOutsidePointer(rootRef, open, setOpen, overlayRef)
  useEffect(() => {
    if (!open) setPane(null)
    setDetails(false)
  }, [open])
  useDismissOnEscape(open, setOpen)

  // A locked composer, a withdrawn projection, or a mode already on its way
  // through the command face leaves nothing to pick: the card closes rather
  // than offering a choice that cannot land.
  const pickable = permissions !== undefined && command !== undefined && !locked
  useEffect(() => {
    if (pickable || confirmation !== null) return
    setAcknowledged(false)
    setPane(current => (current === 'permissions' ? null : current))
  }, [confirmation, pickable])
  // A model switch can withdraw the capacity the reading is drawn from while
  // this popup stays mounted: drop the now-empty row with its card.
  useEffect(() => {
    if (context !== null) return
    setPane(current => (current === 'context' ? null : current))
    setDetails(false)
  }, [context])

  const submit = (id: string): void => {
    if (command === undefined) return
    setPick(id)
    void command(`/permission ${id}`)
      .catch(() => false)
      .then(() => { setPick(null) })
  }

  const choose = (id: string): void => {
    setPane(null)
    if (permissions === undefined || id === permissions.currentValue) return
    if (id === FULL_ACCESS) {
      setAcknowledged(false)
      setConfirmation(id)
      return
    }
    submit(id)
  }

  const closeConfirmation = (): void => {
    setAcknowledged(false)
    setConfirmation(null)
  }

  const currentValue = pick ?? permissions?.currentValue ?? ''
  const current = permissions?.options.find(option => option.value === currentValue)
  const currentLabel = current === undefined
    ? permissionLabel(currentValue, currentValue, t)
    : permissionLabel(current.value, current.name, t)
  const picking = pick !== null

  // Nothing to hold: a composer with none of the popup's rows keeps the disc
  // off the row rather than opening an empty card.
  if (permissions === undefined && context === null
    && onImageModel === undefined && onVideoModel === undefined && optionsSlot === undefined
    && modelSlot === undefined) return null

  return (
    <span ref={rootRef} className={css.root}>
      <Tooltip label={t('input.options')} side="top" disabled={open}>
        <button
          type="button"
          className={css.disc}
          aria-label={t('input.options')}
          aria-haspopup="menu"
          aria-expanded={open}
          onMouseDown={keepFocus}
          onClick={() => { setOpen(!open) }}
        >
          <IconLucideSettings2 />
        </button>
      </Tooltip>
      {cardMotion.present && (
        <div
          ref={cardRef}
          className={clsx(css.card, cardMotion.className)}
          style={cardStyle}
          role="menu"
          aria-label={t('input.options')}
          {...cardMotion.props}
          // One card hangs off the popup at a time: a row that opens its own, such as a model picker, closes the
          // pane of another row.
          onClickCapture={(event) => {
            const target = event.target as Node
            if (contextSeatRef.current?.contains(target) !== true && permissionSeatRef.current?.contains(target) !== true) setPane(null)
          }}
        >
          {context === null ? null : (
            <div ref={contextSeatRef} className={css.rowSeat}>
              <OptionsRow
                glyph={<ContextRing percent={context.percent} />}
                label={`${context.percent}%`}
                ariaLabel={t('context.aria', { percent: `${context.percent}%` })}
                opens
                open={pane === 'context'}
                keepFocus={keepFocus}
                onToggle={() => { setPane(current => (current === 'context' ? null : 'context')) }}
              />
              <RowPane open={pane === 'context' && !details} seatRef={contextSeatRef} className={css.pane} role="menu">
                <ContextActions
                  t={t}
                  onCompact={() => {
                    setOpen(false)
                    void command?.('/compact').catch(() => false)
                  }}
                  onDetails={() => { setDetails(true) }}
                />
              </RowPane>
              <RowPane open={pane === 'context' && details} seatRef={contextSeatRef} className={clsx(css.pane, css.paneDetails)} role="dialog" ariaLabel={t('context.used')}>
                <ContextPanel context={context} breakdown={breakdown} t={t} />
              </RowPane>
            </div>
          )}
          {onImageModel === undefined ? null : (
            <OptionsRow
              glyph={<IconLucideImages className={css.rowGlyph} />}
              label={t('options.imageModel')}
              ariaLabel={t('options.imageModel')}
              keepFocus={keepFocus}
              onToggle={(trigger) => { onImageModel(trigger) }}
            />
          )}
          {onVideoModel === undefined ? null : (
            <OptionsRow
              glyph={<IconLucidePlay className={css.rowGlyph} />}
              label={t('options.videoModel')}
              ariaLabel={t('options.videoModel')}
              keepFocus={keepFocus}
              onToggle={(trigger) => { onVideoModel(trigger) }}
            />
          )}
          {optionsSlot}
          {permissions === undefined ? null : (
            <div ref={permissionSeatRef} className={css.rowSeat}>
              <OptionsRow
                glyph={permissionGlyph(currentValue)}
                label={currentLabel}
                ariaLabel={t('input.accessMode', { name: currentLabel })}
                opens
                open={pane === 'permissions'}
                keepFocus={keepFocus}
                disabled={!pickable || confirmation !== null}
                busy={picking}
                onToggle={() => { setPane(current => (current === 'permissions' ? null : 'permissions')) }}
              />
              <RowPane open={pane === 'permissions'} seatRef={permissionSeatRef} className={css.pane} role="menu">
                <PermissionList
                  options={permissions.options}
                  current={currentValue}
                  disabled={!pickable || confirmation !== null}
                  busy={picking}
                  t={t}
                  onSelect={choose}
                />
              </RowPane>
            </div>
          )}
          {modelSlot}
        </div>
      )}
      <RiskConfirmation
        open={confirmation !== null}
        title={t('access.confirm.title')}
        description={t('access.confirm.description')}
        acknowledgeLabel={t('access.confirm.acknowledge')}
        cancelLabel={t('access.confirm.cancel')}
        closeLabel={t('close')}
        confirmLabel={t('access.confirm.enable')}
        acknowledged={acknowledged}
        disabled={locked}
        onAcknowledgedChange={setAcknowledged}
        onCancel={closeConfirmation}
        onConfirm={() => {
          if (locked || !acknowledged || confirmation === null) return
          const id = confirmation
          closeConfirmation()
          submit(id)
        }}
      />
    </span>
  )
}
