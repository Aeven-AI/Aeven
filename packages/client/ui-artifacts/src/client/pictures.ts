/**
 * Where a card on the Artifacts page reads its picture from: the Host's card picture, a small still drawn once per
 * file version, and the stored copy or file it falls back to.
 */
import type { Artifact } from '@aeven/host-artifacts/types'

/** Extensions of the Office and iWork files whose card shows the PDF exported beside them. */
export const EXPORTED_AS_PDF = /\.(docx|pptx|xlsx|key|pages|numbers)$/iu

/**
 * The URL of a stored copy a Session's log cites.
 * @param artifact - an artifact whose tool result stored a copy.
 * @param attachmentId - that copy's attachment id.
 * @returns the absolute `/api/attachment-file` URL on this app's origin.
 */
export function attachmentUrl(artifact: Pick<Artifact, 'sessionId'>, attachmentId: string): string {
  const url = new URL('api/attachment-file', document.baseURI)
  url.searchParams.set('sessionId', artifact.sessionId)
  url.searchParams.set('id', attachmentId)
  return url.href
}

/**
 * The Host's card picture of one artifact.
 * @param artifact - the artifact, or the one whose picture stands for it.
 * @param copy - a stored copy's id, to draw a file not on this device from that copy.
 * @returns the absolute `/api/artifact-preview` URL on this app's origin.
 */
export function previewUrl(artifact: Artifact, copy?: string): string {
  const url = new URL('api/artifact-preview', document.baseURI)
  url.searchParams.set('sessionId', artifact.sessionId)
  url.searchParams.set('path', artifact.path)
  if (copy !== undefined) url.searchParams.set('copy', copy)
  // A Motion film's picture is a frame of the film: of its stored copy, else of the film its folder bundles into.
  if (artifact.kind === 'motion') url.searchParams.set('film', '1')
  // An app's picture also shows the edits its Session made beside its page.
  if (artifact.edited !== undefined) url.searchParams.set('edited', String(artifact.edited))
  // An address naming the picture's id never changes its answer, so the Host lets the browser keep it for good and
  // a reloaded page asks for nothing.
  if (artifact.thumb !== undefined) url.searchParams.set('id', artifact.thumb)
  return url.href
}

/** What the page knows beside the artifact itself. */
export interface PictureContext {
  /**
   * The PDF the same Session exported beside an Office or iWork file, whose first page is that file's picture.
   * @param artifact - the Office or iWork file.
   * @returns the listed PDF, or undefined when the Session exported none.
   */
  pdfBeside(artifact: Artifact): Artifact | undefined
  /**
   * The URL the file itself is read from on this Host; absent where no files panel is mounted.
   * @param sessionId - the Session that made the file.
   * @param path - the file's path as the Session logged it.
   * @returns the absolute URL.
   */
  fileUrl?: ((sessionId: Artifact['sessionId'], path: string) => string) | undefined
}

/**
 * Where a card's picture comes from, in the order to try them. Every kind asks the Host's card picture first, drawn
 * once per file version by any device of the account and a fraction of the file's size; an Office or iWork file asks
 * first for the picture of the PDF exported beside it, which is the same page. A picture then falls back to its
 * stored copy, because this Host may not hold the file itself, and to the file. A video's picture is a frame of it,
 * and the card plays its stored copy or file only when no picture is drawn. A Motion film's picture is drawn from its
 * stored copy, else from its folder, and the card plays the film only when neither is drawn.
 * @param artifact - the card's artifact.
 * @param context - the PDF beside it and the Host's file URL.
 * @returns the sources, first to last.
 */
export function pictureSources(artifact: Artifact, context: PictureContext): readonly string[] {
  if (artifact.kind === 'motion') return [previewUrl(artifact, artifact.attachmentId)]
  // The stored copy stands for the file; the file itself is asked for only when no copy was kept and it is here.
  const original = artifact.attachmentId !== undefined
    ? [attachmentUrl(artifact, artifact.attachmentId)]
    : artifact.missing === true || context.fileUrl === undefined ? [] : [context.fileUrl(artifact.sessionId, artifact.path)]
  const originals = artifact.kind === 'image' || artifact.kind === 'video' ? original : []
  // A stored-only artifact, such as a generated picture or clip, is its copy: the Host draws from the copy.
  if (artifact.kind === 'video' || artifact.stored === true) {
    return [previewUrl(artifact, artifact.missing === true || artifact.stored === true ? artifact.attachmentId : undefined), ...originals]
  }
  const pdf = context.pdfBeside(artifact)
  const beside = pdf === undefined ? [] : [previewUrl(pdf, pdf.missing === true ? pdf.attachmentId : undefined)]
  // A file not on this device is drawn from its stored copy, or shown by the picture another device stored for it.
  return [...beside, previewUrl(artifact, artifact.missing === true ? artifact.attachmentId : undefined), ...originals]
}
