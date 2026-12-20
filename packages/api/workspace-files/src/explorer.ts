/**
 * The model-facing text of the Files sidebar: the context line each turn's first step carries while a Files tab is
 * open beside the Session, and the sentence each `sidebar_files` action returns.
 * @module
 */

import { assertNever } from '@aeven/util-values'
import type {
  WorkspaceExplorerAction, WorkspaceExplorerPane, WorkspaceExplorerPlayback, WorkspaceExplorerResult, WorkspaceExplorerView,
} from './types.ts'

/** How many expanded folders one pane's line names before it counts the rest. */
const NAMED_FOLDERS = 5

/** Each view as the model reads it. */
const VIEW_TEXT: { readonly [V in WorkspaceExplorerView]: string } = {
  page: 'as a rendered page',
  source: 'as source text',
  film: 'as a Motion film',
  markdown: 'as rendered Markdown',
  text: 'as text',
  image: 'as an image',
  video: 'as a video',
  audio: 'as audio',
}

/**
 * A time in seconds as `m:ss.s`.
 * @param seconds - non-negative seconds.
 * @returns the clock text.
 */
export function clock(seconds: number): string {
  const tenths = Math.round(Math.max(0, seconds) * 10)
  const minutes = Math.floor(tenths / 600)
  const rest = (tenths - minutes * 600) / 10
  return `${String(minutes)}:${rest < 10 ? '0' : ''}${rest.toFixed(1)}`
}

/**
 * A playhead as one clause.
 * @param playback - the playhead.
 * @returns e.g. `paused at 0:31.4 of 1:40.0`.
 */
function playbackText(playback: WorkspaceExplorerPlayback): string {
  const of = playback.duration === null ? '' : ` of ${clock(playback.duration)}`
  return `${playback.playing ? 'playing' : 'paused'} at ${clock(playback.seconds)}${of}`
}

/**
 * One Files tab as one line.
 * @param pane - the tab's state.
 * @returns the line, without a leading bullet.
 */
function paneText(pane: WorkspaceExplorerPane): string {
  const parts: string[] = []
  if (pane.file === null) parts.push('the folder tree')
  else {
    const view = pane.view === null ? 'loading' : VIEW_TEXT[pane.view]
    parts.push(`${pane.file}, shown ${view}${pane.playback === null ? '' : `, ${playbackText(pane.playback)}`}`)
    if (pane.tree) parts.push('with the folder tree beside it')
  }
  if (pane.tree && pane.query !== '') parts.push(`searching names for "${pane.query}"`)
  else if (pane.tree && pane.expanded.length > 0) {
    const named = pane.expanded.slice(-NAMED_FOLDERS).map(path => `${path}/`).join(', ')
    const more = pane.expanded.length - NAMED_FOLDERS
    parts.push(`expanded: ${named}${more > 0 ? ` and ${String(more)} more` : ''}`)
  }
  return parts.join('; ')
}

/**
 * Every open Files tab, the one on screen first.
 * @param panes - the tabs as the window reported them.
 * @returns one line per tab, or the sentence saying none is open.
 */
export function describePanes(panes: readonly WorkspaceExplorerPane[]): string {
  if (panes.length === 0) return 'No Files tab is open beside this chat.'
  const ordered = [...panes].sort((left, right) => Number(right.onScreen) - Number(left.onScreen))
  return ordered.map(pane => `- ${pane.onScreen ? 'On screen' : 'Open in another tab, not on screen'}: ${paneText(pane)}`).join('\n')
}

/**
 * The context a turn's first step carries while at least one Files tab is open beside the Session.
 * @param panes - the tabs as the window reported them.
 * @returns the context text, or null when no Files tab is open.
 */
export function renderExplorerContext(panes: readonly WorkspaceExplorerPane[]): string | null {
  if (panes.length === 0) return null
  return [
    'The user has the Files sidebar open beside this chat, showing workspace files:',
    describePanes(panes),
    'When the user refers to what they see in the sidebar, this is it. sidebar_files reads it again (status) and opens, closes, searches, seeks, or switches what it shows.',
  ].join('\n')
}

/**
 * The context a turn's first step carries when the reader saved files in the Files sidebar's editor since the
 * previous turn.
 * @param paths - the saved files, workspace-relative, in the order they were first saved.
 * @returns the context text, or null when the reader saved nothing.
 */
export function renderUserEdits(paths: readonly string[]): string | null {
  if (paths.length === 0) return null
  return [
    'Since your last turn, the user edited and saved these files themselves in the Files sidebar:',
    ...paths.map(path => `- ${path}`),
    'Read a file again before you change it, so their edits are kept.',
  ].join('\n')
}

/** The plugin name the Files context message is logged under. */
export const EXPLORER_CONTEXT = 'sidebar-files'

/**
 * What one `sidebar_files` action returns to the model.
 * @param action - the action sent to the window.
 * @param result - the window's answer.
 * @returns the sentence the tool returns.
 * @throws Error when no window answered, the file has no viewer, or no tab shows the named file.
 */
export function explorerOutcome(action: WorkspaceExplorerAction, result: WorkspaceExplorerResult): string {
  switch (result.kind) {
    case 'no-window':
      throw new Error('No window is showing this chat, so the Files sidebar could not be reached. Ask the user to open this chat.')
    case 'not-previewable':
      throw new Error(`"${action.operation === 'open' ? action.path : ''}" has no viewer in the Files sidebar, so it was not opened`)
    case 'not-open': {
      const path = action.operation === 'close' || action.operation === 'view' ? action.path : null
      throw new Error(path === null
        ? 'No Files tab shows a file to change. Call sidebar_files with action status to see what is open.'
        : `No Files tab shows "${path}". Call sidebar_files with action status to see what is open.`)
    }
    case 'no-player':
      throw new Error('That Files tab shows no film, video, or audio file, so it has no playhead to move or playback to change.')
    case 'status':
      return describePanes(result.panes)
    case 'done':
      return result.closed === undefined
        ? doneText(action)
        : `${doneText(action)} The sidebar is too narrow to show the folder tree beside "${result.closed}", so that file's viewer closed to show the results.`
    default:
      return assertNever(result)
  }
}

/**
 * The sentence a completed change returns.
 * @param action - the change.
 * @returns what was done.
 */
function doneText(action: WorkspaceExplorerAction): string {
  switch (action.operation) {
    case 'status':
      return 'Read the Files sidebar.'
    case 'open':
      return action.type === 'directory'
        ? `Showing the folder "${action.path || '.'}" in the Files sidebar.`
        : `Showing "${action.path}" in the Files sidebar.`
    case 'close':
      return action.path === null ? 'Closed every file viewer in the Files sidebar.' : `Closed "${action.path}" in the Files sidebar.`
    case 'search':
      return action.query === '' ? 'Cleared the Files sidebar search.' : `Searching the Files sidebar for "${action.query}".`
    case 'view': {
      const changes: string[] = []
      if (action.html !== undefined) changes.push(action.html === 'page' ? 'showing the rendered page' : 'showing the source')
      if (action.tree !== undefined) changes.push(action.tree ? 'folder tree shown' : 'folder tree hidden')
      if (action.seconds !== undefined) changes.push(`playhead at ${clock(action.seconds)}`)
      if (action.playing !== undefined) changes.push(action.playing ? 'playing' : 'paused')
      return `Updated ${action.path === null ? 'the Files tab on screen' : `the Files tab showing "${action.path}"`}: ${changes.join(', ')}.`
    }
    case 'phone-app':
      return `Showing the ${action.sheet === 'install' ? 'Install' : 'Launch'} window of "${action.path}" beside the chat.`
    default:
      return assertNever(action)
  }
}
