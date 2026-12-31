// Button: token-styled button atom. Variants map to the --dsw-alias-button-*
// fill families; no framework imports, all behavior via props.

import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react'
import clsx from 'clsx'
import { Spinner } from './Spinner.tsx'
import css from './Button.module.css'

/** Visual variant, each backed by its --dsw-alias-button-* token family. */
export type ButtonVariant = 'primary' | 'ghost' | 'outline' | 'toolbar'

/**
 * Render a button.
 * @param props.variant - visual family (default 'ghost').
 * @param props.size - 'md' 36px capsule (figma Button) or 'sm' 28px compact.
 * @param props.icon - optional leading 16px icon node.
 * @param props.busy - when given, the button reports work in flight: `true`
 *   sets `aria-busy` and draws the spinner, in the button's text colour, over
 *   the hidden label, so the button keeps its width. The owner still drops
 *   presses while busy.
 * @param props.children - the label. Every label stays on one line; a text
 *   label wider than the space its row leaves ends in an ellipsis.
 * @param ref - receives the button element, which a Tooltip around the button hangs on.
 * @returns the button element; native button attributes pass through.
 */
export const Button = forwardRef<HTMLButtonElement, {
  variant?: ButtonVariant
  size?: 'md' | 'sm'
  icon?: ReactNode
  busy?: boolean | undefined
  className?: string | undefined
  children?: ReactNode
} & ButtonHTMLAttributes<HTMLButtonElement>>(function Button({ variant = 'ghost', size = 'md', icon, busy, className, children, ...rest }, ref) {
  // A text label sits in its own box, the only kind text-overflow applies to; element children keep their flex layout.
  const text = typeof children === 'string' || typeof children === 'number'
  const content = (
    <>
      {icon != null && <span className={css.icon}>{icon}</span>}
      {text ? <span className={css.label}>{children}</span> : children}
    </>
  )
  if (busy === undefined) {
    return <button ref={ref} type="button" className={clsx(css.button, text && css.text, css[variant], css[size], className)} {...rest}>{content}</button>
  }
  return (
    <button ref={ref} type="button" className={clsx(css.button, text && css.text, css.busyable, css[variant], css[size], className)} {...rest} aria-busy={busy || undefined}>
      <span className={css.content}>{content}</span>
      {busy && <span className={css.busySpinner}><Spinner /></span>}
    </button>
  )
})
