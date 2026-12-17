/**
 * The share dialog of one workspace file: the message share dialog with the
 * file's link; Manage swaps it for the link manager.
 * @module @aeven/client-ui-message-share/client/FileShare
 */

import { useCallback, useMemo, useState, type ComponentType, type ReactNode } from 'react'
import type { TranslateNS } from '@aeven/client-ui-slots'
import type { SessionId } from '@aeven/session/types'
import type { MessageShareFileLinksValue, MessageShareFileRequest, MessageShareLink, MessageSharePreview } from '@aeven/host-message-share/types'
import type { MessageShareInjected, ShareOutcome } from './slots.ts'
import { ManageLinksDialog } from './ManageLinksDialog.tsx'
import { ShareDialog } from './ShareDialog.tsx'

/** The link verbs of one file. */
export interface FileShareVerbs {
  /** Publish the file, or refresh the link it already has. */
  readonly share: () => Promise<ShareOutcome<MessageShareLink>>
  /** Draw the card the file's link will unfurl with; nothing is published. */
  readonly preview: () => Promise<ShareOutcome<MessageSharePreview>>
  /** The card last drawn for the file in this page, shown while it is drawn again; undefined when none was. */
  readonly drawn: () => MessageSharePreview | undefined
  /** Find the link the file already has; null when it has none. */
  readonly existing: () => Promise<ShareOutcome<MessageShareLink | null>>
  readonly list: MessageShareInjected['list']
  readonly remove: MessageShareInjected['remove']
  readonly removeAll: MessageShareInjected['removeAll']
}

/** Props of {@link FileShare}. */
export interface FileShareProps {
  readonly verbs: FileShareVerbs
  readonly onClose: () => void
  readonly t: TranslateNS<'share'>
}

/**
 * The open share dialog of one file, and the link manager it leads to.
 * @param props - the file's link verbs and the close callback.
 * @returns the dialog.
 */
export function FileShare({ verbs, onClose, t }: FileShareProps): ReactNode {
  const [managing, setManaging] = useState(false)
  const close = useCallback(() => { onClose() }, [onClose])
  return (
    <>
      <ShareDialog
        open={!managing}
        share={verbs.share}
        preview={verbs.preview}
        drawn={verbs.drawn}
        existing={verbs.existing}
        remove={verbs.remove}
        title={t('file.title')}
        description={t('file.description')}
        failureText={code => code === 'target-not-found' || code === 'too-large' ? t(`file.error.${code}`) : t(`error.${code}`)}
        onClose={close}
        onManage={() => { setManaging(true) }}
        t={t}
      />
      <ManageLinksDialog open={managing} list={verbs.list} remove={verbs.remove} removeAll={verbs.removeAll} onClose={close} t={t} />
    </>
  )
}

/** Props of the file share dialog {@link ShareLinks} hands out. */
export interface FileShareDialogProps {
  /** Session whose workspace holds the file. */
  readonly sessionId: SessionId
  /** Workspace-relative or absolute path of the file. */
  readonly path: string
  /** Attachment id of the file's stored copy, shared when the workspace holds no file at `path`. */
  readonly copy?: string | undefined
  readonly onClose: () => void
}

/** What another plugin needs to share a workspace file through a public link, as a message is shared. */
export interface ShareLinks {
  /** The open share dialog of one workspace file. */
  readonly FileShareDialog: ComponentType<FileShareDialogProps>
  /**
   * Find which of the named files already have a link.
   * @param files - the files, each by Session and path.
   * @returns the files that have one, with their links; a file without a link is left out.
   */
  readonly fileLinks: (files: readonly MessageShareFileRequest[]) => Promise<ShareOutcome<MessageShareFileLinksValue>>
}

/**
 * Bind the file share dialog to the link verbs and the copy.
 * @param verbs - the link verbs, given the file.
 * @param t - the `share` namespace's translate.
 * @returns the dialog component.
 */
export function fileShareDialog(
  verbs: (sessionId: SessionId, path: string, copy: string | undefined) => FileShareVerbs,
  t: TranslateNS<'share'>,
): ComponentType<FileShareDialogProps> {
  return function FileShareDialog({ sessionId, path, copy, onClose }: FileShareDialogProps): ReactNode {
    // One set of verbs per file, so the thumbnail draws its card once.
    const bound = useMemo(() => verbs(sessionId, path, copy), [copy, path, sessionId])
    return <FileShare verbs={bound} onClose={onClose} t={t} />
  }
}
