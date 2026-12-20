/**
 * @vitest-environment jsdom
 */
/**
 * The window's answer to the model's `sidebar_files` requests: status lists every mounted Files pane of the session;
 * close, view, and search reach the pane showing the named file, else the pane on screen; a playhead change needs a
 * player; and a pane's status reads how its viewer shows the file and where a film or video stands.
 */
import { describe, expect, it, vi } from 'vitest'
import type { WorkspaceExplorerPane, WorkspaceExplorerWindowId } from '@aeven/api-workspace-files/types'
import {
  answerExplorer, latestStatus, paneFor, paneStatus, type ExplorerHost, type ExplorerPaneControl,
} from '../src/client/explorer.ts'

const HERE = 'window-here' as WorkspaceExplorerWindowId
const THERE = 'window-there' as WorkspaceExplorerWindowId

const PANE: WorkspaceExplorerPane = { file: null, view: null, playback: null, tree: true, query: '', expanded: [], onScreen: false }

/** One mounted pane with recorded calls. */
function control(surfaceId: string, state: Partial<WorkspaceExplorerPane>, plays = false) {
  const calls: string[] = []
  const pane: ExplorerPaneControl = {
    sessionId: 's1',
    surfaceId,
    root: () => '/work/repo',
    status: () => ({ ...PANE, ...state }),
    closeFile: () => { calls.push('close') },
    search: (query) => {
      calls.push(`search:${query}`)
      return state.file !== undefined && state.file !== null && state.tree === false ? state.file : null
    },
    view: (change) => {
      calls.push(`view:${JSON.stringify(change)}`)
      return plays || (change.seconds === undefined && change.playing === undefined)
    },
  }
  return { pane, calls }
}

function host(): ExplorerHost & { fronts: string[]; opened: string[]; searched: string[]; windows: unknown[] } {
  const fronts: string[] = []
  const opened: string[] = []
  const searched: string[] = []
  const windows: unknown[] = []
  return {
    windows,
    fronts,
    opened,
    searched,
    window: HERE,
    activeAt: () => 50,
    open: (path, type) => {
      opened.push(`${type}:${path}`)
      return Promise.resolve(!path.endsWith('.pptx'))
    },
    front: (surfaceId) => { fronts.push(surfaceId) },
    searchNew: (query) => { searched.push(query) },
    phoneApp: (window) => {
      windows.push(window)
      return Promise.resolve(window.path.endsWith('index.html'))
    },
  }
}

describe('paneFor', () => {
  const film = control('files:1', { file: 'motion/film/index.html' })
  const notes = control('files:2', { file: 'notes.md', onScreen: true })
  const tree = control('files:3', {})

  it('finds the pane showing a path, relative or absolute', () => {
    expect(paneFor([film.pane, notes.pane], '/work/repo/motion/film/index.html')?.surfaceId).toBe('files:1')
  })

  it('takes the pane on screen for no path, else the first pane with a file', () => {
    expect(paneFor([film.pane, notes.pane, tree.pane], null)?.surfaceId).toBe('files:2')
    expect(paneFor([tree.pane, film.pane], null)?.surfaceId).toBe('files:1')
    expect(paneFor([tree.pane], null)).toBeUndefined()
  })
})

describe('answerExplorer', () => {
  it('reports every pane', async () => {
    const film = control('files:1', { file: 'a.html', view: 'film' })
    expect(await answerExplorer({ operation: 'status' }, [film.pane], host()))
      .toEqual({ kind: 'status', window: HERE, activeAt: 50, panes: [{ ...PANE, file: 'a.html', view: 'film' }] })
    expect(await answerExplorer({ operation: 'status' }, [], host())).toEqual({ kind: 'status', window: HERE, activeAt: 50, panes: [] })
  })

  it('opens through the plugin opener and refuses a file without a viewer', async () => {
    const opener = host()
    expect(await answerExplorer({ operation: 'open', path: 'docs', type: 'directory' }, [], opener)).toEqual({ kind: 'done' })
    expect(await answerExplorer({ operation: 'open', path: 'deck.pptx', type: 'file' }, [], opener)).toEqual({ kind: 'not-previewable' })
    expect(opener.opened).toEqual(['directory:docs', 'file:deck.pptx'])
  })

  it('closes the named file, or every open file for no path', async () => {
    const film = control('files:1', { file: 'a.html' })
    const notes = control('files:2', { file: 'notes.md' })
    const tree = control('files:3', {})
    expect(await answerExplorer({ operation: 'close', path: 'notes.md' }, [film.pane, notes.pane], host())).toEqual({ kind: 'done' })
    expect([film.calls, notes.calls]).toEqual([[], ['close']])
    expect(await answerExplorer({ operation: 'close', path: null }, [film.pane, notes.pane, tree.pane], host())).toEqual({ kind: 'done' })
    expect([film.calls, notes.calls, tree.calls]).toEqual([['close'], ['close', 'close'], []])
    expect(await answerExplorer({ operation: 'close', path: 'gone.md' }, [film.pane], host())).toEqual({ kind: 'not-open' })
  })

  it('searches the pane on screen and brings it forward, or opens a pane to search', async () => {
    const back = control('files:1', {})
    const front = control('files:2', { onScreen: true })
    const opener = host()
    await answerExplorer({ operation: 'search', query: 'hero' }, [back.pane, front.pane], opener)
    expect([back.calls, front.calls, opener.fronts]).toEqual([[], ['search:hero'], ['files:2']])
    await answerExplorer({ operation: 'search', query: 'logo' }, [], opener)
    expect(opener.searched).toEqual(['logo'])
  })

  it('names the file whose viewer a search closed in a pane too narrow for the tree beside it', async () => {
    const narrow = control('files:1', { file: 'a.html', tree: false, onScreen: true })
    expect(await answerExplorer({ operation: 'search', query: 'hero' }, [narrow.pane], host())).toEqual({ kind: 'done', closed: 'a.html' })
  })

  it('changes the view of the pane on screen, and refuses a seek where nothing plays', async () => {
    const film = control('files:1', { file: 'a.html', onScreen: true }, true)
    const text = control('files:2', { file: 'notes.md' })
    const opener = host()
    expect(await answerExplorer({ operation: 'view', path: null, seconds: 31.4, playing: false }, [film.pane, text.pane], opener))
      .toEqual({ kind: 'done' })
    expect(film.calls).toEqual(['view:{"seconds":31.4,"playing":false}'])
    expect(opener.fronts).toEqual(['files:1'])
    expect(await answerExplorer({ operation: 'view', path: 'notes.md', seconds: 2 }, [film.pane, text.pane], opener)).toEqual({ kind: 'no-player' })
    expect(await answerExplorer({ operation: 'view', path: 'gone.md', tree: true }, [film.pane], opener)).toEqual({ kind: 'not-open' })
  })
})

describe('latestStatus', () => {
  const here = { kind: 'status', window: HERE, activeAt: 50, panes: [PANE] } as const
  const there = { kind: 'status', window: THERE, activeAt: 80, panes: [] } as const

  it('keeps the status of the window the reader used last', () => {
    expect(latestStatus(here, there)).toBe(there)
    expect(latestStatus({ ...here, activeAt: 90 }, there)).toEqual({ ...here, activeAt: 90 })
  })

  it('keeps this window’s status when no window after it shows the session', () => {
    expect(latestStatus(here, { kind: 'no-window' })).toBe(here)
  })
})

describe('a phone app\'s window the model asks for', () => {
  it('is opened on the phone it names, and refused for a page that cannot be shown', async () => {
    const here = host()
    const window = { path: 'bite/index.html', sheet: 'install', platform: 'android' } as const
    expect(await answerExplorer({ operation: 'phone-app', ...window }, [], here)).toEqual({ kind: 'done' })
    expect(here.windows).toEqual([window])
    expect(await answerExplorer({ operation: 'phone-app', ...window, path: 'bite.zip' }, [], here)).toEqual({ kind: 'not-previewable' })
  })
})

describe('paneStatus', () => {
  const state = { file: 'motion/film/index.html', expanded: new Set(['motion']), query: '', tree: false, onScreen: true }

  it('reads the viewer’s view and the playhead of a video', () => {
    const root = document.createElement('div')
    root.innerHTML = '<div data-file-view="video"><video></video></div>'
    const video = root.querySelector('video') as HTMLVideoElement
    vi.spyOn(video, 'currentTime', 'get').mockReturnValue(12.5)
    vi.spyOn(video, 'duration', 'get').mockReturnValue(40)
    vi.spyOn(video, 'paused', 'get').mockReturnValue(true)
    expect(paneStatus({ ...state, file: 'clip.mp4' }, root)).toEqual({
      file: 'clip.mp4',
      view: 'video',
      playback: { seconds: 12.5, duration: 40, playing: false },
      tree: false,
      query: '',
      expanded: ['motion'],
      onScreen: true,
    })
  })

  it('reports an unknown duration as null, and no playback for a file that does not play', () => {
    const root = document.createElement('div')
    root.innerHTML = '<div data-file-view="audio"><audio></audio></div>'
    expect(paneStatus(state, root).playback).toEqual({ seconds: 0, duration: null, playing: false })
    root.innerHTML = '<div data-file-view="source"></div>'
    expect(paneStatus(state, root)).toMatchObject({ view: 'source', playback: null })
  })

  it('reports no view while the viewer marks none or the pane shows only the tree', () => {
    const root = document.createElement('div')
    root.innerHTML = '<div></div>'
    expect(paneStatus(state, root).view).toBeNull()
    root.innerHTML = '<div data-file-view="page"></div>'
    expect(paneStatus({ ...state, file: null }, root).view).toBeNull()
  })
})
