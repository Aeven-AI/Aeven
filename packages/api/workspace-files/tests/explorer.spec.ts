/**
 * The Files sidebar's model-facing text: the context line names every open Files tab with the one on screen first,
 * a film's playhead, and the folders or search the tree shows; each `sidebar_files` answer becomes one sentence or a
 * refusal that says what to do next.
 */
import { describe, expect, it } from 'vitest'
import { clock, describePanes, explorerOutcome, renderExplorerContext } from '../src/explorer.ts'
import type { WorkspaceExplorerPane, WorkspaceExplorerWindowId } from '../src/types.ts'

const FILM: WorkspaceExplorerPane = {
  file: 'motion/aeven-machine-pls/index.html',
  view: 'film',
  playback: { seconds: 31.44, duration: 100, playing: false },
  tree: false,
  query: '',
  expanded: [],
  onScreen: true,
}

const TREE: WorkspaceExplorerPane = {
  file: null, view: null, playback: null, tree: true, query: '', expanded: ['motion', 'motion/aeven-machine-pls'], onScreen: false,
}

describe('clock', () => {
  it.each([[0, '0:00.0'], [9.96, '0:10.0'], [31.44, '0:31.4'], [100, '1:40.0'], [-1, '0:00.0']])('formats %d as %s', (seconds, text) => {
    expect(clock(seconds)).toBe(text)
  })
})

describe('describePanes', () => {
  it('names the tab on screen first, with a film’s playhead, then the tree tab with its expanded folders', () => {
    expect(describePanes([TREE, FILM])).toBe([
      '- On screen: motion/aeven-machine-pls/index.html, shown as a Motion film, paused at 0:31.4 of 1:40.0',
      '- Open in another tab, not on screen: the folder tree; expanded: motion/, motion/aeven-machine-pls/',
    ].join('\n'))
  })

  it('names a search instead of folders, and a docked tree beside a file', () => {
    const pane: WorkspaceExplorerPane = { ...FILM, view: 'source', playback: null, tree: true, query: 'hero', expanded: ['src'] }
    expect(describePanes([pane])).toBe('- On screen: motion/aeven-machine-pls/index.html, shown as source text; with the folder tree beside it; searching names for "hero"')
  })

  it('counts folders past the fifth instead of naming them', () => {
    const expanded = ['a', 'b', 'c', 'd', 'e', 'f', 'g']
    expect(describePanes([{ ...TREE, onScreen: true, expanded }])).toBe('- On screen: the folder tree; expanded: c/, d/, e/, f/, g/ and 2 more')
  })

  it('says a file still loading is loading', () => {
    expect(describePanes([{ ...FILM, view: null, playback: null }])).toBe('- On screen: motion/aeven-machine-pls/index.html, shown loading')
  })

  it('says when no Files tab is open', () => {
    expect(describePanes([])).toBe('No Files tab is open beside this chat.')
  })
})

describe('renderExplorerContext', () => {
  it('adds no context while no Files tab is open', () => {
    expect(renderExplorerContext([])).toBeNull()
  })

  it('tells the model what the sidebar shows and which tool reads and changes it', () => {
    expect(renderExplorerContext([FILM])).toBe([
      'The user has the Files sidebar open beside this chat, showing workspace files:',
      '- On screen: motion/aeven-machine-pls/index.html, shown as a Motion film, paused at 0:31.4 of 1:40.0',
      'When the user refers to what they see in the sidebar, this is it. sidebar_files reads it again (status) and opens, closes, searches, seeks, or switches what it shows.',
    ].join('\n'))
  })
})

describe('explorerOutcome', () => {
  it('reports status as the panes', () => {
    const window = 'window-1' as WorkspaceExplorerWindowId
    expect(explorerOutcome({ operation: 'status' }, { kind: 'status', window, activeAt: 1, panes: [FILM] })).toBe(describePanes([FILM]))
  })

  it.each([
    [{ operation: 'open', path: 'docs', type: 'directory' } as const, 'Showing the folder "docs" in the Files sidebar.'],
    [{ operation: 'open', path: '', type: 'directory' } as const, 'Showing the folder "." in the Files sidebar.'],
    [{ operation: 'open', path: 'a.md', type: 'file' } as const, 'Showing "a.md" in the Files sidebar.'],
    [{ operation: 'close', path: null } as const, 'Closed every file viewer in the Files sidebar.'],
    [{ operation: 'close', path: 'a.md' } as const, 'Closed "a.md" in the Files sidebar.'],
    [{ operation: 'search', query: 'hero' } as const, 'Searching the Files sidebar for "hero".'],
    [{ operation: 'search', query: '' } as const, 'Cleared the Files sidebar search.'],
    [
      { operation: 'view', path: null, html: 'source', tree: true, seconds: 31.4, playing: false } as const,
      'Updated the Files tab on screen: showing the source, folder tree shown, playhead at 0:31.4, paused.',
    ],
  ])('describes a completed %j', (action, text) => {
    expect(explorerOutcome(action, { kind: 'done' })).toBe(text)
  })

  it('says when a search closed a viewer to show the tree', () => {
    expect(explorerOutcome({ operation: 'search', query: 'hero' }, { kind: 'done', closed: 'a.html' })).toBe(
      'Searching the Files sidebar for "hero". The sidebar is too narrow to show the folder tree beside "a.html", so that file\'s viewer closed to show the results.',
    )
  })

  it('refuses when no window shows the chat', () => {
    expect(() => explorerOutcome({ operation: 'status' }, { kind: 'no-window' })).toThrow(/No window is showing this chat/)
  })

  it('refuses a file without a viewer', () => {
    expect(() => explorerOutcome({ operation: 'open', path: 'deck.pptx', type: 'file' }, { kind: 'not-previewable' }))
      .toThrow('"deck.pptx" has no viewer in the Files sidebar, so it was not opened')
  })

  it('points at status when no tab shows the named file', () => {
    expect(() => explorerOutcome({ operation: 'view', path: 'gone.mp4', seconds: 2 }, { kind: 'not-open' }))
      .toThrow('No Files tab shows "gone.mp4". Call sidebar_files with action status to see what is open.')
  })

  it('refuses a playhead change where nothing plays', () => {
    expect(() => explorerOutcome({ operation: 'view', path: null, seconds: 2 }, { kind: 'no-player' })).toThrow(/no playhead to move/)
  })
})
