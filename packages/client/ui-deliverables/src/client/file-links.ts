/**
 * Where a produced file opens, and which file a prose link names.
 *
 * The produced-files row and the links an assistant writes in its prose open
 * a file the same way: the Files sidebar previews it, the Host opens the path
 * where it is the reader's own desktop, a PDF otherwise opens in a new browser
 * tab, and any other file downloads, from its stored copy when one was
 * recorded. A conversation may run on another device of the account, whose
 * folders this Host cannot read: where the Host has nothing at the path, the
 * stored copy downloads instead, and a file with neither opens the Files
 * sidebar's missing-file dialog rather than a "not found" page.
 */
import type { FileOpened } from '@aeven/client-ui-sidebar-files/client'
import type { MarkdownFileLinks } from '@aeven/client-ui-primitives'
import { resolveWorkspacePath } from '@aeven/util-workspace-path'

/**
 * A stored copy named by its place in the Host's content-addressed store:
 * `attachments/<xx>/<sha256>`, optionally under `v1/objects/`, where `<xx>` is
 * the digest's first two characters.
 */
const ATTACHMENT_LINK = /(?:^|\/)attachments\/(?:v1\/objects\/)?([0-9a-f]{2})\/([0-9a-f]{64})$/

/** The file a prose link names. */
export type FileLinkTarget =
  | { readonly kind: 'attachment'; readonly attachmentId: string }
  | { readonly kind: 'path'; readonly path: string }

/**
 * The file a scheme-less link destination names: a stored copy when it spells
 * a place in the attachment store, otherwise a workspace path.
 * @param href - The destination as authored, still percent-encoded.
 * @param cwd - The Session workspace root, when known.
 * @returns The stored copy's attachment id, or the path relative to `cwd` when
 * it lies inside it and as written otherwise; undefined when nothing remains.
 */
export function fileLinkTarget(href: string, cwd: string | undefined): FileLinkTarget | undefined {
  const decoded = safeDecode(href)
  const stored = ATTACHMENT_LINK.exec(decoded)
  if (stored !== null && stored[2]?.startsWith(stored[1] ?? '') === true) {
    return { kind: 'attachment', attachmentId: `sha256:${stored[2]}` }
  }
  let path = decoded.replace(/^(?:\.\/)+/, '')
  if (cwd !== undefined) {
    const root = cwd.replace(/[\\/]+$/, '')
    if (path === root) return undefined
    if (path.startsWith(`${root}/`)) path = path.slice(root.length + 1)
  }
  return path === '' ? undefined : { kind: 'path', path }
}

/** Markdown percent-encodes spaces and non-ASCII in a destination; the file routes want the path. */
function safeDecode(value: string): string {
  try {
    return decodeURI(value)
  } catch {
    // A lone `%` that is not an escape: the authored destination is already literal.
    return value
  }
}

/** What opening a produced file needs from the client. */
export interface FileOpening {
  /**
   * Show a file in the Session's Files sidebar.
   * @param path - the file's workspace path.
   * @param copy - URL of its stored copy, which a media file plays from.
   * @returns what the open did: `external` leaves the file to the caller, and `missing` already told the reader.
   */
  previewFile(path: string, copy?: string): Promise<FileOpened>
  /**
   * The URL of a workspace file's bytes.
   * @param path - the file's workspace path.
   * @param download - whether the browser saves the file instead of showing it.
   */
  fileUrl(path: string, download?: boolean): string
  /**
   * The URL of a stored copy the Session log cites.
   * @param attachmentId - the copy's attachment id.
   * @param download - whether the browser saves the file instead of showing it.
   */
  attachmentUrl(attachmentId: string, download?: boolean): string
  /** Whether the Host opens paths on the reader's own desktop. */
  canOpenPath(): boolean
  /**
   * Open a workspace path on the Host's desktop.
   * @param path - the path as written.
   * @param onMissing - runs instead of the refusal dialog when nothing exists at the path on this Host.
   */
  openFile(path: string, onMissing?: () => void): void
}

/** Files the browser shows itself; the Files sidebar has no viewer for them. */
const BROWSER_VIEWABLE = /\.pdf$/i

/**
 * Open one produced file: preview it in the sidebar, else open the path on the
 * reader's desktop, else show a PDF in a new browser tab, else download it. A
 * stored copy downloads wherever the path is missing on this Host.
 * @param file - the file's path and, when the tool result recorded one, its stored copy.
 * @param opening - the client's preview, opener, and file routes.
 */
export function openProducedFile(file: { path: string; attachmentId?: string | undefined }, opening: FileOpening): void {
  if (BROWSER_VIEWABLE.test(file.path) && !opening.canOpenPath()) {
    if (file.attachmentId !== undefined) {
      window.open(opening.attachmentUrl(file.attachmentId), '_blank', 'noopener')
      return
    }
    // The tab opens before any await, since it needs the click's user activation, which a later task may have lost;
    // it takes the file once the Host has it, and closes for the missing-file dialog otherwise.
    const tab = window.open('', '_blank')
    if (tab !== null) tab.opener = null
    void opening.previewFile(file.path).then((opened) => {
      if (opened === 'external' && tab !== null) tab.location.href = opening.fileUrl(file.path)
      else tab?.close()
    })
    return
  }
  const copy = file.attachmentId === undefined ? undefined : opening.attachmentUrl(file.attachmentId)
  const preview = copy === undefined ? opening.previewFile(file.path) : opening.previewFile(file.path, copy)
  void preview.then((opened) => {
    if (opened !== 'external') return
    const attachmentId = file.attachmentId
    if (opening.canOpenPath()) {
      if (attachmentId === undefined) opening.openFile(file.path)
      else opening.openFile(file.path, () => { downloadUrl(opening.attachmentUrl(attachmentId, true)) })
      return
    }
    downloadUrl(attachmentId === undefined ? opening.fileUrl(file.path, true) : opening.attachmentUrl(attachmentId, true))
  })
}

/**
 * Have the browser save the file a URL serves.
 * @param href - a URL on this app's origin that answers with a download.
 */
export function downloadUrl(href: string): void {
  const link = document.createElement('a')
  link.href = href
  // A save, never a navigation: an error answer must not replace the app.
  link.download = ''
  link.rel = 'noopener'
  link.click()
}

/**
 * Link resolver for an assistant's prose: a stored-copy link downloads that
 * copy, which names no path the sidebar could show, and a path link opens the
 * way a produced file does. A path naming a file the Turn produced opens that
 * produced path, with its stored copy, which a page that cannot reach the
 * Host's folders still serves.
 * @param cwd - The Session workspace root, when known.
 * @param produced - The step's Turn's produced files, read when a link resolves.
 * @param opening - the client's preview, opener, and file routes.
 * @returns The resolver MarkdownText consumes.
 */
export function producedFileLinks(
  cwd: string | undefined,
  produced: () => readonly { path: string; attachmentId?: string | undefined }[],
  opening: FileOpening,
): MarkdownFileLinks {
  return {
    resolve(href) {
      const target = fileLinkTarget(href, cwd)
      if (target === undefined) return undefined
      if (target.kind === 'attachment') {
        return {
          href: opening.attachmentUrl(target.attachmentId),
          open: () => { downloadUrl(opening.attachmentUrl(target.attachmentId, true)) },
        }
      }
      const absolute = resolveWorkspacePath(cwd, target.path)
      const relative = !/^(?:[A-Za-z]:[\\/]|[\\/])/.test(target.path)
      // A chat outside any project has no known root, so a relative link also names the one produced path ending in it.
      const matches = produced().filter(candidate => resolveWorkspacePath(cwd, candidate.path) === absolute
        || (relative && candidate.path.replaceAll('\\', '/').endsWith(`/${target.path}`)))
      const file = matches.length === 1 ? matches[0] : undefined
      if (file?.attachmentId !== undefined) {
        return {
          href: opening.attachmentUrl(file.attachmentId),
          title: target.path,
          open: () => { openProducedFile(file, opening) },
        }
      }
      // A relative link may name only the tail of the produced path, such as its basename; the produced path is the file.
      const path = file?.path ?? target.path
      return {
        href: opening.fileUrl(path),
        title: target.path,
        open: () => { openProducedFile({ path }, opening) },
      }
    },
  }
}
