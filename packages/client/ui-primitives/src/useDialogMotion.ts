/**
 * Open and close motion for a dialog over a page mask: the mask fades and the
 * card fades with a light zoom, and on close both play the reverse before the
 * dialog unmounts ([stylesheet](./DialogMotion.module.css)).
 * @module @aeven/client-ui-primitives/useDialogMotion
 */

import type { RefObject } from 'react'
import { useLeaveAnimation } from './usePopupMotion.ts'
import css from './DialogMotion.module.css'

/** Whether to mount the dialog and the props for its root, mask, and card. */
export interface DialogMotion {
  /** Whether the dialog is mounted: true while open and through its leave animation. */
  present: boolean
  /** Whether the dialog is playing its leave animation. */
  leaving: boolean
  /** Spread onto the full-screen root that holds the mask and the card. */
  root: { className: string; 'data-leaving': '' | undefined }
  /** Spread onto the mask. */
  mask: { className: string; 'data-leaving': '' | undefined }
  /** Spread onto the card; its leave animation's end unmounts the dialog. */
  dialog: { className: string } & ReturnType<typeof useLeaveAnimation>['props']
}

/**
 * Give a dialog the shared open and close motion.
 * @param open - whether the owner shows the dialog.
 * @param ref - the card element; see {@link useLeaveAnimation}.
 * @returns the mount state and the props for the root, mask, and card; the
 * owner merges each `className` with its own.
 */
export function useDialogMotion(open: boolean, ref: RefObject<HTMLElement | null>): DialogMotion {
  const { present, leaving, props } = useLeaveAnimation(open, ref)
  const marker = props['data-leaving']
  return {
    present,
    leaving,
    root: { className: css.root ?? '', 'data-leaving': marker },
    mask: { className: css.mask ?? '', 'data-leaving': marker },
    dialog: { className: css.dialog ?? '', ...props },
  }
}
