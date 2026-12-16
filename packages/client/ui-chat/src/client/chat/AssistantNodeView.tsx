import { memo, useCallback, useMemo } from 'react'
import type { ChatNodeViewProps, TurnTailOwnerProps } from '../contract/slots.ts'
import { AssistantMarkdown } from './AssistantMarkdown.tsx'
import type { ImageAttachmentRef } from '@aeven/attachment'
import { assistantImageUrl, decodeImageSource } from './workspace-images.ts'
import type { GeneratedImages } from '../contract/generated-images.ts'
import type { ReadImages } from '../conversation-nodes/read-images.ts'

/** A file of the Host's content-addressed attachment store (`attachments/v1/objects/<xx>/<sha256>`). */
const ATTACHMENT_OBJECT_PATH = /\/attachments\/v1\/objects\/[0-9a-f]{2}\/([0-9a-f]{64})$/

/** Streaming, settled, and interrupted Assistant states share one keyed renderer instance. */
export const AssistantNodeView = memo(function AssistantNodeView({
  node, sessionId, useTurnData, turnProcess, cwd, openFile, renderMessageImages, storedImageUrl, fileMentions,
  fileLinks, scrollDown, onFullscreenChange, t,
}: ChatNodeViewProps<'assistant-step'>) {
  const data = node.data
  const turn = node.location.kind === 'turn' || node.location.kind === 'step'
    ? node.location.turn
    : undefined
  const generated = useTurnData('generated-images')
  const read = useTurnData('read-images')
  // A reply shows its own images; the closed Turn's tail leaves out the ones a reply shows (`shownImages`).
  const imageVisible = useCallback(
    (source: string): boolean => replyImageVisible(source, { cwd, generated }),
    [cwd, generated],
  )
  // An authored image of a file this Turn read with read_image shows the copy
  // stored then: the file itself may be gone, or on another device's disk. A
  // path into the Host's attachment store names a stored image by its hash.
  // Every other local source loads through the Session's workspace route: a
  // Host serving several accounts mounts no `/api/file` to read it by path.
  const imageUrl = useCallback((source: string): string | undefined => assistantImageUrl(source, {
    sessionId,
    cwd,
    ...(read === undefined || storedImageUrl === undefined ? {} : {
      stored: (decoded: string) => {
        const stored = storedImage(read, cwd, decoded)
        return stored === undefined ? undefined : storedImageUrl(stored)
      },
    }),
  }), [cwd, read, sessionId, storedImageUrl])
  // A stored copy exists on the account even while its bytes have not reached this device, and an open Turn may still
  // store one when it closes; every other source that fails to load is missing.
  const turnOpen = turn !== undefined && turn.status !== 'closed'
  const imageSyncing = useCallback(
    (source: string): boolean => turnOpen || (read !== undefined && storedImage(read, cwd, decodeImageSource(source)) !== undefined),
    [cwd, read, turnOpen],
  )
  const blocks = useMemo(() => generated === undefined ? data.blocks
    : data.blocks.filter(block => block.kind !== 'image' || !generated.attachmentIds.has(String(block.attachment.attachmentId))),
  [data.blocks, generated])
  const tail = useTurnData('turn-tail')
  const owner = useMemo<TurnTailOwnerProps | undefined>(() => {
    if (turn?.status !== 'closed' || data.finalNode === undefined) return undefined
    if (tail?.closing?.finalNode.seq !== data.finalNode.seq) return undefined
    return { turn, seq: data.finalNode.seq, cwd, openFile, renderImages: renderMessageImages }
  }, [cwd, data.finalNode, openFile, renderMessageImages, tail, turn])
  const mentions = useMemo(
    () => owner === undefined ? undefined : fileMentions(owner),
    [fileMentions, owner],
  )
  // Every step resolves path links, not only the closing one: a reply that names a file it made earlier
  // still links to it.
  const links = useMemo(() => fileLinks({ cwd, openFile, turn }), [cwd, fileLinks, openFile, turn])
  const reasoningHidden = turnProcess !== undefined
    && turnProcess.foldable
    && ((turn?.status === 'open')
      || (turnProcess.spec.answerStep === data.step && turnProcess.spec.inlineReasoning))
    && !turnProcess.open
  const revealProcess = useCallback(() => { turnProcess?.setOpen(true) }, [turnProcess])
  return (
    <AssistantMarkdown
      blocks={blocks}
      imageVisible={imageVisible}
      imageUrl={imageUrl}
      imageSyncing={imageSyncing}
      streaming={data.status === 'running'}
      interrupted={data.status === 'interrupted'}
      renderMessageImages={renderMessageImages}
      reasoningHidden={reasoningHidden}
      revealProcess={revealProcess}
      mentions={mentions}
      links={links}
      scrollDown={scrollDown}
      onFullscreenChange={onFullscreenChange}
      t={t}
    />
  )
})

/**
 * The stored copy of an image a reply shows: the copy of the path `read_image` read or the reply showed, absolute or
 * under the workspace root, or the stored image a path into the Host's attachment store names by its hash.
 * @param read - the Turn's stored images.
 * @param cwd - the Session workspace root.
 * @param decoded - the image source with Markdown escapes decoded.
 * @returns the stored copy, or undefined when the Turn holds none.
 */
function storedImage(read: ReadImages, cwd: string | undefined, decoded: string): ImageAttachmentRef | undefined {
  const objectHash = ATTACHMENT_OBJECT_PATH.exec(decoded)?.[1]
  return read.byPath.get(decoded)
    ?? (cwd === undefined ? undefined : read.byPath.get(`${cwd.replace(/\/$/, '')}/${decoded}`))
    ?? (objectHash === undefined ? undefined : read.byAttachment.get(`sha256:${objectHash}`))
}

/** What decides whether a reply's Markdown image stays in the reply. */
export interface ReplyImageContext {
  /** The Session workspace root, against which a source may be written. */
  cwd: string | undefined
  /** The Turn's generated images, which their own frames show. */
  generated: GeneratedImages | undefined
}

/**
 * Whether a reply shows one of its Markdown images itself. An image a generated-image frame draws is left to it; every
 * other image stays where the reply put it, and the closed Turn's tail leaves out the ones a reply shows.
 * @param source - the image source as the reply wrote it.
 * @param context - the workspace root and the Turn's generated images.
 * @returns false when a generated-image frame draws the image.
 */
export function replyImageVisible(source: string, context: ReplyImageContext): boolean {
  const { cwd, generated } = context
  if (generated === undefined) return true
  let decoded = source
  try { decoded = decodeURI(source) } catch {
    // Malformed escapes retain the authored source for exact comparison.
  }
  const relative = cwd === undefined || !decoded.startsWith(`${cwd.replace(/\/$/, '')}/`)
    ? undefined
    : decoded.slice(cwd.replace(/\/$/, '').length + 1)
  if (generated.sources.has(decoded)) return false
  if (relative !== undefined && generated.sources.has(relative)) return false
  // The Host's attachment store names a stored image by its bare hash, as a model reads it beside the image.
  const objectHash = ATTACHMENT_OBJECT_PATH.exec(decoded)?.[1]
  if (objectHash !== undefined && generated.attachmentIds.has(`sha256:${objectHash}`)) return false
  const segments = decoded.split(/[/?#]/)
  return !segments.some(segment => generated.attachmentIds.has(segment) || generated.attachmentIds.has(segment.replace(/^image:/, '')))
}
