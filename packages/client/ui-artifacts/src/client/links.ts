/**
 * An artifact's own address: its conversation, `/c/<uuid>`, with the file and its stored copy named in the hashbang
 * fragment, as `#!file=…&copy=…`, and `&view=source` while an app's page shows as its code.
 * Opened on its own, such as in a new tab, the conversation loads from the address and the Artifacts plugin
 * opens the named file in the right sidebar; the address keeps the fragment while the file is on show, so a reload
 * opens it again.
 */
import type { Artifact } from '@aeven/host-artifacts/types'

/** What an artifact address names: the conversation, the file, and the file's stored copy when it has one. */
export interface ArtifactLink {
  readonly sessionId: Artifact['sessionId']
  readonly path: string
  readonly attachmentId?: string | undefined
  /** `source` for an app's page shown as its code; absent for the page running, or any other file. */
  readonly view?: 'source' | undefined
}

/** The address part that names the file an artifact link opens. */
const FILE_PARAM = 'file'
/** The address part that names that file's stored copy. */
const STORED_FILE_PARAM = 'copy'
/** The address part that names how an app's page shows. */
const VIEW_PARAM = 'view'

/**
 * A conversation's address, as `/c/<uuid>`: the Host mints chat ids as `session-<uuid>`, which the address
 * spells without the prefix, and a bare id takes the `agent-` marker.
 * @param sessionId - the conversation's id.
 * @returns its absolute path.
 */
export function conversationPath(sessionId: string): string {
  return sessionId.startsWith('session-') ? `/c/${sessionId.slice('session-'.length)}` : `/c/agent-${sessionId}`
}

/**
 * The fragment that names one artifact's file and its stored copy.
 * @param artifact - the artifact.
 * @returns the fragment, with its `#!`.
 */
export function artifactFragment(artifact: ArtifactLink): string {
  const fragment = new URLSearchParams({ [FILE_PARAM]: artifact.path })
  if (artifact.attachmentId !== undefined) fragment.set(STORED_FILE_PARAM, artifact.attachmentId)
  if (artifact.view !== undefined) fragment.set(VIEW_PARAM, artifact.view)
  return `#!${fragment.toString()}`
}

/**
 * The address that opens one artifact: its conversation, with the file and its stored copy named after `#!`.
 * @param artifact - the artifact.
 * @returns the absolute path with its fragment.
 */
export function artifactHref(artifact: ArtifactLink): string {
  return `${conversationPath(artifact.sessionId)}${artifactFragment(artifact)}`
}

/**
 * The conversation and file an artifact link names, from an address.
 * @param pathname - the address's path.
 * @param hash - the address's fragment, with its `#!`; any other fragment names no artifact.
 * @returns the conversation's id, the file's path, its stored copy and view, or undefined when the address names no
 * artifact.
 */
export function linkedArtifact(pathname: string, hash: string): ArtifactLink | undefined {
  if (!hash.startsWith('#!')) return undefined
  const fragment = new URLSearchParams(hash.slice(2))
  const path = fragment.get(FILE_PARAM)
  const match = /^\/c\/(agent-)?([0-9a-f-]{36})$/iu.exec(pathname)
  if (path === null || path === '' || match === null) return undefined
  const sessionId = (match[1] === undefined ? `session-${match[2] ?? ''}` : match[2] ?? '') as Artifact['sessionId']
  const attachmentId = fragment.get(STORED_FILE_PARAM)
  return {
    sessionId, path,
    ...attachmentId === null ? {} : { attachmentId },
    ...fragment.get(VIEW_PARAM) === 'source' ? { view: 'source' as const } : {},
  }
}

/**
 * Whether an artifact opens nowhere on this device: a file another device holds, with no stored copy here. A page
 * stays openable, since the Host may serve it on its preview site from the copy another device kept of its folder.
 * @param artifact - the artifact as the Created page lists it.
 * @returns true for a missing file without a stored copy that is not a page.
 */
export function opensNowhere(artifact: Pick<Artifact, 'missing' | 'attachmentId' | 'kind'>): boolean {
  return artifact.missing === true && artifact.attachmentId === undefined && artifact.kind !== 'page'
}

/**
 * An artifact link with the stored copy the kept list names for its file, when the link itself names none: an
 * address written before the file had a copy still opens the copy stored since.
 * @param link - the link as its address spelled it.
 * @param kept - the last list of the account's artifacts, when one is kept.
 * @returns the link, with the listed copy when it had none.
 */
export function withKnownCopy(link: ArtifactLink, kept: readonly Artifact[] | undefined): ArtifactLink {
  if (link.attachmentId !== undefined) return link
  const attachmentId = kept?.find(item => item.sessionId === link.sessionId && item.path === link.path)?.attachmentId
  return attachmentId === undefined ? link : { ...link, attachmentId }
}
