/**
 * The share action of one finalized assistant message. It renders inside the
 * message's IconActions row, directly before branch, and opens the share
 * dialog; the dialog's Manage links action swaps it for the link manager.
 * @module @aeven/client-ui-message-share/client/ShareAction
 */

import { useCallback, useState } from 'react'
import { IconLucideShare2, Tooltip } from '@aeven/client-ui-primitives'
import type { MessageShareActionProps } from './slots.ts'
import { ManageLinksDialog } from './ManageLinksDialog.tsx'
import { ShareDialog } from './ShareDialog.tsx'
import css from './ShareAction.module.css'

/**
 * One message's share action and its dialogs.
 * @param props - the owner's message identity, the injected link verbs, and the copy.
 * @returns the share button, with the share dialog or the link manager open above the page.
 */
export function ShareAction({
  messageId, share, preview, drawn, known, existing, list, thumbnails, remove, useIncludePrompt, t,
}: MessageShareActionProps) {
  const includePrompt = useIncludePrompt(value => value)
  const [dialog, setDialog] = useState<'share' | 'manage' | null>(null)
  const close = useCallback(() => { setDialog(null) }, [])
  const shareMessage = useCallback(async () => await share(messageId), [messageId, share])
  const sharePreview = useCallback(async () => await preview(messageId), [messageId, preview])
  const shareDrawn = useCallback(() => drawn(messageId), [drawn, messageId])
  const shareKnown = useCallback(() => known(messageId), [known, messageId])
  const shareExisting = useCallback(async () => await existing(messageId), [existing, messageId])

  return (
    <>
      <Tooltip label={t('action.share')} side="bottom">
        <button
          type="button"
          className={css.action}
          aria-label={t('action.share')}
          aria-haspopup="dialog"
          onClick={() => { setDialog('share') }}
        >
          <IconLucideShare2 />
        </button>
      </Tooltip>
      <ShareDialog
        open={dialog === 'share'}
        preview={sharePreview}
        drawn={shareDrawn}
        share={shareMessage}
        known={shareKnown}
        existing={shareExisting}
        remove={remove}
        title={t('dialog.title')}
        description={t(includePrompt ? 'dialog.descriptionWithPrompt' : 'dialog.description')}
        failureText={code => t(`error.${code}`)}
        onClose={close}
        onManage={() => { setDialog('manage') }}
        t={t}
      />
      <ManageLinksDialog
        open={dialog === 'manage'} list={list} thumbnails={thumbnails} remove={remove} onClose={close} t={t}
      />
    </>
  )
}
