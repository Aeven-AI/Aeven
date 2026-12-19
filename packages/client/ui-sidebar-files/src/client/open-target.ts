/**
 * Which Files pill a file request lands in.
 * @module
 */

import { resolveWorkspacePath } from '@aeven/util-workspace-path'

/** One mounted Files pill as the opener tracks it. */
export interface FilesPill {
  readonly sessionId: string
  readonly surfaceId: string
  /** The file it shows, or null while it shows only the tree. */
  readonly path: string | null
  /** The session workspace root its paths resolve against. */
  readonly root: string | null
  /** How an HTML file shows: running as its page, or as its source. */
  readonly view: 'page' | 'source'
  /** The page of the phone app whose code the file is, or null. */
  readonly app: string | null
}

/**
 * The pill a session's file request reuses: the one already showing the file in the asked view, else, for a source
 * request, one showing the code of the phone app whose page the file is, else the first that shows only the tree and
 * can open a file in place, such as one a reload returned to the root. A pill showing the page in the other view is
 * left as it is, so a page's running view and its source each keep a pill of their own.
 * @param pills - the mounted Files pills, by pane key.
 * @param sessionId - the requesting session.
 * @param path - the requested file, workspace-relative or absolute.
 * @param canOpen - whether the pill with this pane key opens files in place.
 * @param view - the view asked for: the file itself, or a page's source.
 * @returns the pill's key and surface and whether it already shows the file, or undefined when a new pill is needed.
 */
export function openTarget(
  pills: Iterable<readonly [key: string, pill: FilesPill]>,
  sessionId: string,
  path: string,
  canOpen: (key: string) => boolean,
  view: FilesPill['view'] = 'page',
): { readonly key: string; readonly surfaceId: string; readonly showing: boolean } | undefined {
  let idle: { readonly key: string; readonly surfaceId: string; readonly showing: boolean } | undefined
  let code: { readonly key: string; readonly surfaceId: string; readonly showing: boolean } | undefined
  for (const [key, pill] of pills) {
    if (pill.sessionId !== sessionId) continue
    if (pill.path === null) {
      if (idle === undefined && canOpen(key)) idle = { key, surfaceId: pill.surfaceId, showing: false }
      continue
    }
    if (showsPath(pill, path)) {
      if (pill.view === view) return { key, surfaceId: pill.surfaceId, showing: true }
      continue
    }
    const appCode = pill.app !== null && showsPath({ ...pill, path: pill.app }, path)
    if (view === 'source' && code === undefined && appCode && canOpen(key)) {
      code = { key, surfaceId: pill.surfaceId, showing: false }
    }
  }
  return code ?? idle
}

/**
 * Whether a pill shows one file.
 * @param pill - the mounted Files pill.
 * @param path - the file, workspace-relative or absolute.
 * @returns true when the pill's open file resolves to the same path.
 */
export function showsPath(pill: FilesPill, path: string): boolean {
  if (pill.path === null) return false
  const root = pill.root ?? undefined
  return resolveWorkspacePath(root, pill.path) === resolveWorkspacePath(root, path)
}
