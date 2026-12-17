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
  /** The link this page last saw on the file: null when it had none, undefined when nothing asked yet. */
  readonly known: () => MessageShareLink | null | undefined
  /** Find the link the file already has; null when it has none. */
  readonly existing: () => Promise<ShareOutcome<MessageShareLink | null>>
  readonly list: MessageShareInjected['list']
  readonly thumbnails: MessageShareInjected['thumbnails']
  readonly remove: MessageShareInjected['remove']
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
        known={verbs.known}
        existing={verbs.existing}
        remove={verbs.remove}
        title={t('file.title')}
        description={t('file.description')}
        failureText={code => code === 'target-not-found' || code === 'too-large' ? t(`file.error.${code}`) : t(`error.${code}`)}
        onClose={close}
        onManage={() => { setManaging(true) }}
        t={t}
      />
      <ManageLinksDialog
        open={managing} list={verbs.list} thumbnails={verbs.thumbnails} remove={verbs.remove} onClose={close} t={t}
      />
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

/** One file with a thumbnail of its own. */
export interface PicturedFile {
  readonly file: MessageShareFileRequest
  /** Addresses of its picture, in the order to try them. */
  readonly urls: readonly string[]
}

/**
 * Lists the files of some Sessions that have thumbnails.
 * @param sessionIds - the Sessions.
 * @returns their files.
 */
export type FilePictures = (sessionIds: ReadonlySet<SessionId>) => Promise<readonly PicturedFile[]>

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
  /**
   * Get a file's share dialog ready before it opens: load the stored card of the link it has.
   * @param file - the file.
   * @param draw - also have the Aeven API draw the card of a file without a link, which sends it the file's picture
   * and name; for when the reader reaches for the share action.
   */
  readonly prepare: (file: MessageShareFileRequest, draw: boolean) => Promise<void>
  /**
   * Give the link manager the thumbnails of shared files; without them a file link shows its link card.
   * @param pictures - lists the files that have thumbnails.
   * @returns the disposer.
   */
  readonly registerPictures: (pictures: FilePictures) => () => void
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
