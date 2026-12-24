import { Children, Fragment, isValidElement, useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { createPortal } from 'react-dom'
import clsx from 'clsx'
import { IconCloseOutline16 } from './icons/index.tsx'
import { ScrollFade } from './ScrollFade.tsx'
import { useDialogMotion } from './useDialogMotion.ts'
import css from './Modal.module.css'

interface ModalBaseProps {
  open: boolean
  onClose: () => void
  title: string
  description?: string
  children?: ReactNode
  footer?: ReactNode
  stackFooterOnMobile?: boolean
  className?: string
  contentClassName?: string
  /** Card width override; absent keeps the dialog's own 380px measure. */
  width?: string
}

type ModalProps = ModalBaseProps & (
  | { headless: true; closeLabel?: never }
  | { headless?: false; closeLabel: string }
)

/**
 * Count the actions a footer renders as direct children of its row, looking through fragments.
 * @param node - the footer content.
 * @returns the number of rendered top-level elements and text runs.
 */
function footerActionCount(node: ReactNode): number {
  return Children.toArray(node).reduce<number>((count, child) => {
    if (isValidElement<{ children?: ReactNode }>(child) && child.type === Fragment) {
      return count + footerActionCount(child.props.children)
    }
    return count + 1
  }, 0)
}

/**
 * Render a centered, body-portaled modal over a blurred page mask.
 * @param props.open - whether the dialog is showing.
 * @param props.onClose - Escape or mask click.
 * @param props.title - dialog heading (aria-label in every mode).
 * @param props.closeLabel - localized accessible close-button label.
 * @param props.description - optional supporting sentence under the title.
 * @param props.children - body (inputs, etc.).
 * @param props.footer - action row (Cancel / Create); three or more actions
 * stack full-width, one per row, in DOM order.
 * @param props.stackFooterOnMobile - also stack footers with fewer actions on mobile.
 * @param props.contentClassName - optional class for a scrollable content region.
 * @param props.width - optional CSS width for the card, for dialogs that carry a
 * full-bleed surface instead of a form column.
 * @param props.headless - render children directly in the card (no default
 * header/close/body chrome); mask, card, Escape, and aria-label remain.
 * @returns null when closed; otherwise the overlay tree, which fades and
 * zooms in, and on close plays the reverse over the content it last showed.
 */
export function Modal({
  open, onClose, title, closeLabel, description, children, footer, stackFooterOnMobile, className, contentClassName, width,
  headless = false,
}: ModalProps) {
  const dialogRef = useRef<HTMLDivElement>(null)
  const motion = useDialogMotion(open, dialogRef)
  // Owners often clear what a dialog shows as they close it; the leaving
  // dialog draws what it showed while open instead.
  const [shown, setShown] = useState({ title, description, children, footer })
  if (open && (shown.title !== title || shown.description !== description || shown.children !== children || shown.footer !== footer)) {
    setShown({ title, description, children, footer })
  }
  const content = open ? { title, description, children, footer } : shown

  useEffect(() => {
    if (!open) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => { document.removeEventListener('keydown', onKeyDown) }
  }, [open, onClose])

  if (!motion.present) return null

  return createPortal((
    <div {...motion.root} className={clsx(css.root, motion.root.className)} role="presentation">
      <div {...motion.mask} className={clsx(css.mask, motion.mask.className)} aria-hidden="true" onClick={onClose} />
      <div
        {...motion.dialog}
        ref={dialogRef}
        className={clsx(css.dialog, headless && css.headless, className, motion.dialog.className)}
        style={width === undefined ? undefined : { width }}
        role="dialog"
        aria-modal="true"
        aria-label={content.title}
      >
        {headless
          ? content.children
          : (
            <>
              <div className={clsx(css.content, contentClassName)}>
                <div className={css.header}>
                  <h2 className={css.title}>{content.title}</h2>
                  <button type="button" className={css.close} aria-label={closeLabel} onClick={onClose}>
                    <IconCloseOutline16 size={14} />
                  </button>
                </div>
                {content.description !== undefined && content.description !== '' && (
                  <p className={css.description}>{content.description}</p>
                )}
                {content.children !== undefined && <ScrollFade className={css.body}>{content.children}</ScrollFade>}
              </div>
              {content.footer !== undefined && (
                <div
                  className={css.footer}
                  data-stacked={footerActionCount(content.footer) >= 3 ? '' : undefined}
                  data-stack-on-mobile={stackFooterOnMobile ? '' : undefined}
                >
                  {content.footer}
                </div>
              )}
            </>
          )}
      </div>
    </div>
  ), document.body)
}
