/**
 * The window's answer to the model's `sidebar_files` requests: which mounted Files pane an action reaches, and what
 * each action does to it. Panes register a control while mounted; opening a path stays with the plugin's opener.
 * @module
 */

import type {
  PhoneAppWindow, WorkspaceExplorerAction, WorkspaceExplorerPane, WorkspaceExplorerResult, WorkspaceExplorerView, WorkspaceExplorerWindowId,
} from '@aeven/api-workspace-files/types'
import type { ClipMedia } from '@aeven/client-ui-primitives'
import { assertNever } from '@aeven/util-values'
import { resolveWorkspacePath } from '@aeven/util-workspace-path'

/** A change `view` makes to one pane. */
export type ExplorerViewChange = Omit<Extract<WorkspaceExplorerAction, { operation: 'view' }>, 'operation' | 'path'>

/** One mounted Files pane, as the explorer requests reach it. */
export interface ExplorerPaneControl {
  readonly sessionId: string
  readonly surfaceId: string
  /** The session workspace root the pane's paths resolve against, or null before the pane learns it. */
  readonly root: () => string | null
  /** The pane's state now. */
  readonly status: () => WorkspaceExplorerPane
  /** Close the open file's viewer, leaving the tree. */
  readonly closeFile: () => void
  /**
   * Fill the search field, showing the tree.
   * @param query - the name text; empty clears the search.
   * @returns the file whose viewer closed to show the tree, in a pane too narrow to dock it beside the file, else null.
   */
  readonly search: (query: string) => string | null
  /**
   * Change how the open file is shown.
   * @param change - the fields to change.
   * @returns false when the change moves a playhead or playback and the pane shows nothing that plays.
   */
  readonly view: (change: ExplorerViewChange) => boolean
}

/** What answering a request needs beyond the session's mounted panes. */
export interface ExplorerHost {
  /** This window, as its status names it. */
  readonly window: WorkspaceExplorerWindowId
  /** When the reader last pressed, typed in, or brought forward this window, in epoch milliseconds. */
  readonly activeAt: () => number
  /**
   * Open a file in a viewer pane or expand the tree to a folder.
   * @param path - the file as the model gave it, or a workspace-relative folder.
   * @param type - which of the two it is.
   * @returns false for a file without a viewer.
   */
  readonly open: (path: string, type: 'file' | 'directory') => Promise<boolean>
  /**
   * Show one pane: its pill comes forward and the sidebar opens.
   * @param surfaceId - the pane's pill.
   */
  readonly front: (surfaceId: string) => void
  /**
   * Open a Files pane on the tree and search it once it mounts, for a session with no Files pane.
   * @param query - the name text.
   */
  readonly searchNew: (query: string) => void
  /**
   * Show a phone app's page and open its Install or Launch window.
   * @param window - the app's page and the window.
   * @returns false for a page that cannot be shown.
   */
  readonly phoneApp: (window: PhoneAppWindow) => Promise<boolean>
}

/**
 * Whether a pane shows `path`.
 * @param pane - the pane.
 * @param path - workspace-relative or absolute.
 * @returns true when the pane's file resolves to the same path.
 */
function shows(pane: ExplorerPaneControl, path: string): boolean {
  const file = pane.status().file
  if (file === null) return false
  const root = pane.root() ?? undefined
  return resolveWorkspacePath(root, file) === resolveWorkspacePath(root, path)
}

/**
 * The pane an action on `path` reaches: the pane showing it, or, for null, the pane on screen when it shows a file,
 * else the first pane that does.
 * @param panes - the session's mounted panes.
 * @param path - the file, or null.
 * @returns the pane, or undefined when none shows a matching file.
 */
export function paneFor(panes: readonly ExplorerPaneControl[], path: string | null): ExplorerPaneControl | undefined {
  if (path !== null) return panes.find(pane => shows(pane, path))
  const withFile = panes.filter(pane => pane.status().file !== null)
  return withFile.find(pane => pane.status().onScreen) ?? withFile[0]
}

/**
 * Answer one explorer request for a session.
 * @param action - what to read or change.
 * @param panes - the session's mounted Files panes.
 * @param host - opening, bringing forward, and searching a new pane.
 * @returns the answer the model's tool reads.
 */
export async function answerExplorer(
  action: WorkspaceExplorerAction,
  panes: readonly ExplorerPaneControl[],
  host: ExplorerHost,
): Promise<WorkspaceExplorerResult> {
  switch (action.operation) {
    case 'status':
      return { kind: 'status', window: host.window, activeAt: host.activeAt(), panes: panes.map(pane => pane.status()) }
    case 'open':
      return await host.open(action.path, action.type) ? { kind: 'done' } : { kind: 'not-previewable' }
    case 'close': {
      const closing = action.path === null ? panes.filter(pane => pane.status().file !== null) : panes.filter(pane => shows(pane, action.path ?? ''))
      if (closing.length === 0) return { kind: 'not-open' }
      for (const pane of closing) pane.closeFile()
      return { kind: 'done' }
    }
    case 'search': {
      const pane = panes.find(candidate => candidate.status().onScreen) ?? panes[0]
      if (pane === undefined) {
        host.searchNew(action.query)
        return { kind: 'done' }
      }
      const closed = pane.search(action.query)
      host.front(pane.surfaceId)
      return closed === null ? { kind: 'done' } : { kind: 'done', closed }
    }
    case 'view': {
      const pane = paneFor(panes, action.path)
      if (pane === undefined) return { kind: 'not-open' }
      const { operation: _operation, path: _path, ...change } = action
      if (!pane.view(change)) return { kind: 'no-player' }
      host.front(pane.surfaceId)
      return { kind: 'done' }
    }
    case 'phone-app': {
      const { operation: _operation, ...window } = action
      return await host.phoneApp(window) ? { kind: 'done' } : { kind: 'not-previewable' }
    }
    default:
      return assertNever(action)
  }
}

/**
 * The status answer of the window the reader used last: this window's, or the one the windows after it gave.
 * @param mine - this window's status.
 * @param rest - what the windows after this one answered.
 * @returns the status of whichever window the reader pressed, typed in, or brought forward last.
 */
export function latestStatus(
  mine: Extract<WorkspaceExplorerResult, { kind: 'status' }>,
  rest: WorkspaceExplorerResult,
): WorkspaceExplorerResult {
  return rest.kind === 'status' && rest.activeAt > mine.activeAt ? rest : mine
}

/** Every view a pane's viewer can mark itself with. */
const VIEWS: readonly WorkspaceExplorerView[] = ['page', 'source', 'film', 'markdown', 'text', 'image', 'video', 'audio']

/**
 * The video or audio element playing in a pane.
 * @param element - the pane's root element.
 * @returns the player, driven through the same members as a video element, or null when nothing plays there.
 */
export function playerOf(element: Element | null): ClipMedia | null {
  return element?.querySelector<HTMLElement>('video, audio') as (HTMLElement & ClipMedia) | null ?? null
}

/**
 * One pane's state as the model reads it.
 * @param state - what the pane remembers and whether it is on screen.
 * @param element - the pane's root element, whose viewer marks how the file is shown.
 * @returns the pane's status.
 */
export function paneStatus(
  state: {
    readonly file: string | null
    readonly expanded: Iterable<string>
    readonly query: string
    readonly tree: boolean
    readonly onScreen: boolean
  },
  element: Element | null,
): WorkspaceExplorerPane {
  const marked = state.file === null ? null : element?.querySelector('[data-file-view]')?.getAttribute('data-file-view') ?? null
  const view = VIEWS.find(candidate => candidate === marked) ?? null
  const player = view === 'film' || view === 'video' || view === 'audio' ? playerOf(element) : null
  return {
    file: state.file,
    view,
    playback: player === null
      ? null
      : { seconds: player.currentTime, duration: Number.isFinite(player.duration) ? player.duration : null, playing: !player.paused },
    tree: state.tree,
    query: state.query,
    expanded: [...state.expanded],
    onScreen: state.onScreen,
  }
}
