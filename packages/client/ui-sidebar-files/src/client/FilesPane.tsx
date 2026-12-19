/**
 * The right sidebar's file explorer: the session's workspace as a tree, loaded
 * one folder at a time, with a name search, and a file viewer that the tree
 * docks beside once a file is open.
 *
 * Folders carry lucide folder glyphs, closed and open, rather than chevrons;
 * files carry a glyph for their kind. Everything the explorer asks for goes
 * through the `workspaceFiles` Remote; everything it remembers is per session
 * and surface (memory.ts). While a file is open, the surface's pill carries the
 * file's name beside the Files glyph.
 *
 * Listings stay current on their own: the Host's change stream reloads each
 * visible folder a change touches, and the open file, gathered into one reload
 * per folder per burst. Where the Host cannot watch the workspace, the pane
 * revalidates when the window regains focus. A reload keeps the rows on screen
 * until its answer lands, and an answer from a superseded request is dropped.
 */
import type {
  CSSProperties, KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent,
  ReactNode, RefObject, UIEvent as ReactUIEvent,
} from 'react'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import clsx from 'clsx'
import type { ClientRemote, SessionId } from '@aeven/api-remotes/client'
// Type-only: pulls the generated `workspaceFiles` namespace into ClientRemote.
import type {} from '@aeven/api-workspace-files/remote'
import type {
  WorkspaceDirectoryEntry, WorkspaceEntryCount, WorkspaceFileChange, WorkspaceFilesAccess, WorkspaceFileText,
  WorkspaceClippedLine, WorkspaceFileVersion, WorkspaceHistoryEntry, WorkspaceSearchHit,
} from '@aeven/api-workspace-files/types'
import {
  Button, extensionOf, fileGlyph, fileKindOf, ImageLightbox, IconLucideAppWindowMac, IconLucideArrowDownToLine,
  IconLucideCheck, IconLucideCode, IconLucideFile, IconLucideFolder, IconLucideFolderOpen, IconLucideGlobe,
  IconLucideHistory, IconLucideList, IconLucideListIndentDecrease, IconLucideListIndentIncrease,
  IconLucideRefreshCw, IconLucideSearch, IconLucideShare2, IconLucideTablet, IconLucideTvMinimalPlay, IconLucideX,
  MarkdownText, Menu,
  Modal, Spinner, Tooltip,
  VideoPlayer, videoPlayerLabels, writeClipboard,
  type ImageLightboxLabels, type MarkdownLabels, type MenuEntry,
} from '@aeven/client-ui-primitives'
import type { SidebarContentPaneProps } from '@aeven/client-ui-sidebar-select/client'
import { randomUUID } from '@aeven/util-crypto'
import { resolveWorkspacePath } from '@aeven/util-workspace-path'
import type { TranslateNS } from '@aeven/client-ui-slots'
import {
  ancestorsOf, forgotten, isBelow, recall, remember, renamed, saveSourceLayout, savedSourceLayout, type ExplorerMemory,
  type SourceLayout,
} from './memory.ts'
import { middleTruncate, nameProblem } from './names.ts'
import {
  applicationItems, canPreviewFile, carriedOpensPaths, downloadWorkspaceFile, openOnDesktop, operationOf, OpenWithButton,
  revealLabel, saveCopy,
  useApplications, workspaceFileUrl,
} from './open-with.tsx'
import { openPreviewTab, previewDocument, serveFrameFiles } from './preview.ts'
import {
  GRANT_PROMPT_MS, SITE_CHANNEL, SITE_SANDBOX, forgetSitePage, knownPublished, knownSitePage, mayServeSites, notePublished,
  answeredSitePage, appFolderOf, appPagesOf,
  downloadSiteSource, openSitePage, openSiteTab, restoreSiteVersion, sitePagePath, siteRoutes, siteVersionChanges, siteVersions,
  type SiteVersion, type SiteVersionChange,
  type PublishedPage, type SitePage,
  type SiteRoutes, watchPublished,
} from './app-preview.ts'
import { PhoneFrame, usePhoneControls, type PhoneDeviceAccess } from './PhoneFrame.tsx'
import { InstallButton } from './InstallButton.tsx'
import { LaunchButton } from './LaunchButton.tsx'
import { PublishDialog } from './PublishDialog.tsx'
import { ShareDialog, useShareLinks } from './ShareDialog.tsx'
import { CodeView, type CodeViewHandle } from './CodeView.tsx'
import { splitLongLines, type SplitText } from './long-lines.ts'
import { loadedBySite, pageOf, siteOf, sitePath } from './site-path.ts'
import { desktopSourceMenu, sourceMenuRows, switchedLayout, type SourceMenuRow } from './source-menu.ts'
import { useBarPlaces } from './bar-places.ts'
import { FileFailure, type FileFailureReason } from './FileFailure.tsx'
import { createAutosave, type Autosave, type SaveOutcome, type SaveState } from './autosave.ts'
import { paneStatus, playerOf, type ExplorerPaneControl } from './explorer.ts'
import css from './FilesPane.module.css'

/** What the plugin hands every Files pane beyond the column's props. */
export interface FilesPaneProps extends SidebarContentPaneProps {
  /** Report the current file, workspace root and how an app shows to the sidebar opener. */
  readonly onFileChange?: ((path: string | null, root: string | null, shown: ShownView) => void) | undefined
  /** Workspace-relative or absolute file requested by another client surface. */
  readonly requestedFile?: { readonly path: string } | undefined
  /**
   * True while a file another client surface asked this pane's session to show is on its way to a pane: a pane
   * showing only the tree shows the file viewer's loader in its place meanwhile.
   */
  readonly opening?: boolean | undefined
  /** Workspace-relative folder requested by another client surface, which the tree expands to. */
  readonly requestedFolder?: { readonly path: string } | undefined
  /**
   * Offer this pane to reveal later folder requests in place.
   * @param reveal - expands the tree to a workspace-relative folder and focuses it.
   * @returns withdrawal of the offer.
   */
  readonly registerReveal?: ((reveal: (path: string) => void) => () => void) | undefined
  /**
   * Offer this pane to open later file requests in place while it shows no file.
   * @param open - opens a workspace-relative or absolute file in this pane.
   * @returns withdrawal of the offer.
   */
  readonly registerOpen?: ((open: (path: string) => void) => () => void) | undefined
  /**
   * Offer this pane to the model's `sidebar_files` requests while it is mounted.
   * @param control - reads and changes this pane.
   * @returns withdrawal of the offer.
   */
  readonly registerControl?: ((control: ExplorerPaneControl) => () => void) | undefined
  readonly t: TranslateNS<'sidebarFiles'>
  readonly remote: ClientRemote
  /** The machine's simulators and emulators, for a phone app's preview; absent on a Host without device support. */
  readonly devices?: PhoneDeviceAccess | undefined
  /**
   * Add a request to the conversation's composer, for the person to send.
   * @param text - the request.
   * @returns whether the composer took it.
   */
  readonly draft?: ((text: string) => boolean) | undefined
  /**
   * The stored copy another surface named for a file, which an image, video, or audio file plays from instead of
   * the workspace path, such as a file another device wrote.
   * @param path - the file as the pane opened it.
   * @returns the copy's URL, or undefined to read the workspace path.
   */
  readonly copyOf?: ((path: string) => string | undefined) | undefined
  /**
   * Tell the reader a file the pane was asked to open is neither here nor stored.
   * @param path - the file as the pane opened it.
   */
  readonly onMissing?: ((path: string) => void) | undefined
  /**
   * Consume a review asked for a file, such as from a turn's file menu.
   * @param path - the file as the pane opened it.
   * @returns whether a review was waiting for it.
   */
  readonly takeReview?: ((path: string) => boolean) | undefined
  /**
   * Consume an app's source view asked for a page, such as from its app card.
   * @param path - the page as the pane opened it.
   * @returns whether the source view was waiting for it.
   */
  readonly takeSource?: ((path: string) => boolean) | undefined
  /** Changes whenever a source view is asked for, so a pane already showing the page takes the request. */
  readonly sourceAsk?: number | undefined
  /**
   * Open a file in a new Files tab of this session.
   * @param path - the file, workspace-relative.
   */
  readonly openInNewTab?: ((path: string) => void) | undefined
}

type EntryType = WorkspaceDirectoryEntry['type']

/** One folder's listing as the tree holds it. A reload that fails keeps the previous rows and says why above them. */
type Folder =
  | { readonly status: 'loading' }
  | {
    readonly status: 'ready'
    readonly entries: readonly WorkspaceDirectoryEntry[]
    readonly truncated: boolean
    readonly failure?: string | undefined
  }
  | { readonly status: 'error'; readonly message: string }

/** One visible line of the tree. */
type Row =
  | {
    readonly kind: 'entry'
    readonly path: string
    readonly name: string
    readonly type: EntryType
    readonly depth: number
    readonly position: number
    readonly siblings: number
  }
  /** A line under a folder; `busy` notes show the loading mark with `text` as its accessible label. */
  | { readonly kind: 'note'; readonly key: string; readonly text: string; readonly depth: number; readonly busy?: true }
  | { readonly kind: 'draft'; readonly key: string; readonly folder: string; readonly type: 'file' | 'directory'; readonly depth: number }

/** A row's or the tree's right-click menu, anchored at the pointer. */
interface RowMenu {
  /** The entry, or null for the tree's empty space. */
  readonly target: { readonly path: string; readonly type: EntryType } | null
  readonly x: number
  readonly y: number
}

/** An entry name being typed: a new file or folder in a folder, or a rename. */
type Editing =
  | { readonly kind: 'create'; readonly folder: string; readonly type: 'file' | 'directory' }
  | { readonly kind: 'rename'; readonly path: string; readonly type: EntryType }

/** A delete awaiting confirmation, with what it takes along once counted. */
interface PendingDelete {
  readonly path: string
  readonly type: EntryType
  readonly count: WorkspaceEntryCount | null
}

/** The most characters of a long line the source view shows on one line; the rest follows on continuation lines. */
const LINE_PIECE_CHARS = 10_000

/** The clipped lines of a file the view shows whole. */
const NO_CLIPPED_LINES: readonly WorkspaceClippedLine[] = []

/** How long typing pauses before the editor saves, in milliseconds. */
const AUTOSAVE_DELAY_MS = 1000

/** Natural, case-insensitive name order, so `file2` precedes `file10`. */
const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

/** Directories first, then files, each by name. */
function ordered(entries: readonly WorkspaceDirectoryEntry[]): WorkspaceDirectoryEntry[] {
  return [...entries].sort((left, right) => {
    const group = Number(right.type === 'directory') - Number(left.type === 'directory')
    return group !== 0 ? group : byName.compare(left.name, right.name)
  })
}

function join(parent: string, name: string): string {
  return parent === '' ? name : `${parent}/${name}`
}

/**
 * The stamp the tree's listing of a file's folder holds for it.
 * @param folders - the tree's folder listings, by workspace-relative path.
 * @param path - the file, workspace-relative as the tree names it.
 * @returns the stamp, or undefined when its folder is not listed or the backend reports none.
 */
function listedStamp(folders: ReadonlyMap<string, Folder>, path: string): string | undefined {
  const cut = path.lastIndexOf('/')
  const folder = folders.get(cut < 0 ? '' : path.slice(0, cut))
  if (folder?.status !== 'ready') return undefined
  const name = path.slice(cut + 1)
  return folder.entries.find(entry => entry.name === name)?.stamp ?? undefined
}

/** A workspace-relative path in Host syntax, once the root is known. */
function absolutePath(root: string | null, path: string): string {
  return resolveWorkspacePath(root ?? undefined, path)
}

function basename(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1)
}

/**
 * The folder the tree shows for an open file outside the workspace.
 * @param file - the open file, workspace-relative or absolute; null with none open.
 * @param root - the workspace root, once a listing named it.
 * @param site - the folder of the page the reader opened.
 * @returns the site when it holds the file, otherwise the file's folder; empty for no file or one inside the workspace.
 */
function outsideFolder(file: string | null, root: string | null, site: string): string {
  if (file === null || root === null || !file.startsWith('/') || file.startsWith(`${root.replace(/\/+$/, '')}/`)) return ''
  return site !== '' && file.startsWith(`${site}/`) ? site : siteOf(file)
}

/**
 * A path as the workspace names it.
 * @param path - a workspace-relative or absolute path.
 * @param root - the workspace root's absolute path, or null before it is known.
 * @returns the path relative to the workspace root, or null for an absolute path outside it.
 */
function inWorkspace(path: string, root: string | null): string | null {
  if (!path.startsWith('/')) return path
  const base = root?.replace(/\/+$/, '')
  return base !== undefined && path.startsWith(`${base}/`) ? path.slice(base.length + 1) : null
}

/** Folder of a workspace-relative path; empty for an entry at the root. */
function folderOf(path: string): string {
  return ancestorsOf(path).at(-1) ?? ''
}

/** An open source-view menu: where the reader right-clicked, and the rows it shows. */
interface SourceMenuAt {
  readonly x: number
  readonly y: number
  readonly rows: readonly SourceMenuRow[]
}

/** The tree's search waits this long after the last keystroke. */
const SEARCH_DEBOUNCE_MS = 200

/** A burst of workspace changes is gathered this long into one reload per folder. */
const CHANGE_DEBOUNCE_MS = 200

/** Longest wait before the change stream is reopened after it failed. */
const MAX_REOPEN_MS = 5_000

/** Height of an entry row, its 1px gap included, and of a note row; the windowed list positions rows by them. */
const ENTRY_HEIGHT = 41
const NOTE_HEIGHT = 32

/** The list's top padding, which its first row starts under. */
const LIST_TOP = 5

/** Pixels rendered beyond each end of the visible window, so a fast scroll never shows blank rows. */
const OVERSCAN = 600

/** Characters a search hit's folder shows before shortening from the middle. */
const PARENT_MAX = 36

/** The code of a Remote call the Host never answered, as while the app restarts. */
const CARRIER_FAILED = 'gateway/carrier-failed'

/**
 * Why a file did not open, for the viewer's failure screen.
 * @param t - namespace-bound translate.
 * @param path - the file.
 * @param error - the Remote failure or the thrown value.
 * @returns the reason; a technical message without a sentence of its own goes to the console.
 */
function failureReason(t: TranslateNS<'sidebarFiles'>, path: string, error: { readonly code?: string; readonly message?: string }): FileFailureReason {
  const code = error.code ?? ''
  if (code === CARRIER_FAILED || error instanceof TypeError) return { lost: true }
  if (code.startsWith('workspace-file/')) return { line: failureLine(t, code, error.message ?? ''), lost: false }
  console.error(`ui-sidebar-files: ${path} did not open`, error)
  return { lost: false }
}

/**
 * Say why a Remote call failed, in terms of the path it concerned.
 * @param t - namespace-bound translate.
 * @param code - the Remote failure code.
 * @param message - the failure's own message.
 * @returns the line to show.
 */
function failureLine(t: TranslateNS<'sidebarFiles'>, code: string, message: string): string {
  switch (code) {
    case 'workspace-file/not-found': return t('error.notFound')
    case 'workspace-file/outside-workspace': return t('error.outsideWorkspace')
    case 'workspace-file/not-text': return t('error.notText')
    case 'workspace-file/exists': return t('error.exists')
    case 'workspace-file/read-only': return t('error.readOnly')
    case 'workspace-file/permission-denied': return t('error.permissionDenied')
    case 'workspace-file/unsupported': return t('error.unsupported')
    case 'workspace-file/invalid-name': return t('name.character')
    case CARRIER_FAILED: return t('failure.lost')
    default: return t('error.unavailable', { message })
  }
}

/** The failure line for a thrown value. */
function thrownLine(t: TranslateNS<'sidebarFiles'>, error: unknown): string {
  return t('error.unavailable', { message: error instanceof Error ? error.message : String(error) })
}

/** The Remote failure code a stream threw, when it carries one. */
function codeOf(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string' ? error.code : undefined
}

/** Whether an event comes from a text field, where the tree's keys must not act. */
function fromTextField(event: ReactKeyboardEvent): boolean {
  const target = event.target as HTMLElement
  return target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable
}

/**
 * Render one Files surface.
 * @param props - the column's pane props plus the plugin's copy and Remote.
 * @returns the explorer element tree.
 */
export function FilesPane({
  sessionId, surfaceId, visible, setTab, t, remote, requestedFile, opening, requestedFolder, registerReveal, registerOpen,
  registerControl, onFileChange, copyOf, onMissing, takeReview, takeSource, sourceAsk, openInNewTab, devices, draft,
}: FilesPaneProps): ReactNode {
  const session = sessionId as SessionId
  const [memory, setMemory] = useState<ExplorerMemory>(() => recall(sessionId, surfaceId))
  const memoryRef = useRef(memory)
  memoryRef.current = memory
  const update = useCallback((next: (current: ExplorerMemory) => ExplorerMemory) => {
    setMemory((current) => {
      const value = next(current)
      remember(sessionId, surfaceId, value)
      return value
    })
  }, [sessionId, surfaceId])

  const [root, setRoot] = useState<string | null>(null)
  const rootRef = useRef(root)
  rootRef.current = root
  const treeBaseRef = useRef('')
  // An HTML file reports the view it shows; any other file of a phone app this browser has shown is that app's code.
  const shownView: ShownView['view'] = memory.htmlView === 'source' ? 'source' : 'page'
  const shownApp = memory.openFile === null || /\.html?$/i.test(memory.openFile) ? null : phoneAppPage(sessionId, memory.openFile)
  useEffect(() => {
    onFileChange?.(memory.openFile, root, { view: shownView, app: shownApp })
  }, [memory.openFile, root, onFileChange, shownApp, shownView])

  const [folders, setFolders] = useState<ReadonlyMap<string, Folder>>(new Map())
  const foldersRef = useRef(folders)
  foldersRef.current = folders
  const [focus, setFocus] = useState<string | null>(null)
  const [rowMenu, setRowMenu] = useState<RowMenu | null>(null)
  const [canOpenNative, setCanOpenNative] = useState(() => carriedOpensPaths() === true)
  // Whether the Host has said if it can open files on a desktop, which the index page carries; without it the pane asks.
  const [nativeKnown, setNativeKnown] = useState(() => carriedOpensPaths() !== undefined)
  const [access, setAccess] = useState<WorkspaceFilesAccess | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const [fileVersion, setFileVersion] = useState(0)
  /** The pages a build of the open app writes, resolved against the workspace root: a change to one reloads it. */
  const buildsRef = useRef<ReadonlySet<string>>(new Set())
  /** The folder of the open page when its site is plain files, resolved like `buildsRef`: a change to what it loads reloads it. */
  const siteFolderRef = useRef<string | null>(null)
  const watchBuilds = useCallback((pages: readonly string[], siteFolder: string | null) => {
    buildsRef.current = new Set(pages.map(page => resolveWorkspacePath(rootRef.current ?? undefined, page)))
    siteFolderRef.current = siteFolder === null ? null : resolveWorkspacePath(rootRef.current ?? undefined, siteFolder)
  }, [])
  const [editing, setEditing] = useState<Editing | null>(null)
  const [pendingDelete, setPendingDelete] = useState<PendingDelete | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [watching, setWatching] = useState(false)

  // Each folder's newest request: an answer from an older one is dropped, and a new request aborts the old.
  const generations = useRef(new Map<string, number>())
  const controllers = useRef(new Map<string, AbortController>())
  // Folders loaded once but collapsed when a change touched them; they reload when next expanded.
  const dirty = useRef(new Set<string>())
  useEffect(() => () => {
    for (const controller of controllers.current.values()) controller.abort()
  }, [])

  /**
   * Reload folders together and publish every answer in one update. A folder with rows keeps them until its answer
   * lands; one never loaded shows a loading note meanwhile.
   */
  const reload = useCallback(async (paths: Iterable<string>): Promise<void> => {
    const unique = [...new Set(paths)]
    if (unique.length === 0) return
    for (const path of unique) dirty.current.delete(path)
    setFolders((current) => {
      if (unique.every(path => current.get(path)?.status === 'ready')) return current
      const next = new Map(current)
      for (const path of unique) if (current.get(path)?.status !== 'ready') next.set(path, { status: 'loading' })
      return next
    })
    const outcomes = await Promise.all(unique.map(async (path) => {
      controllers.current.get(path)?.abort()
      const controller = new AbortController()
      controllers.current.set(path, controller)
      const generation = (generations.current.get(path) ?? 0) + 1
      generations.current.set(path, generation)
      try {
        const result = await remote.workspaceFiles.list(session, path, controller.signal)
        return { path, generation, controller, result, error: undefined }
      } catch (error: unknown) {
        return { path, generation, controller, result: undefined, error }
      }
    }))
    const live = outcomes.filter(outcome => generations.current.get(outcome.path) === outcome.generation)
    if (live.length === 0) return
    for (const outcome of live) {
      if (controllers.current.get(outcome.path) === outcome.controller) controllers.current.delete(outcome.path)
    }
    const listedRoot = live.find(outcome => outcome.result?.ok === true)?.result
    if (listedRoot?.ok === true) setRoot(listedRoot.value.root)
    setFolders((current) => {
      const next = new Map(current)
      for (const { path, result, error } of live) {
        const failure = result === undefined
          ? thrownLine(t, error)
          : result.ok ? undefined : failureLine(t, result.error.code, result.error.message)
        if (result?.ok === true) {
          next.set(path, { status: 'ready', entries: ordered(result.value.entries), truncated: result.value.truncated })
          continue
        }
        const previous = current.get(path)
        next.set(path, previous?.status === 'ready'
          ? { ...previous, failure }
          : { status: 'error', message: failure ?? t('error.unavailable', { message: '' }) })
      }
      return next
    })
  }, [remote, session, t])

  /** The folders whose rows show: the tree's root folder and every expanded folder whose ancestors are all expanded. */
  const shownFolders = useCallback((expanded: ReadonlySet<string>): string[] => {
    const base = treeBaseRef.current
    return [base, ...[...expanded].filter(path => isBelow(path, base) && ancestorsOf(path, base).every(ancestor => expanded.has(ancestor)))]
  }, [])

  // The root, and every folder the surface remembers open, load on mount.
  useEffect(() => {
    // Folders opened in the tree of a folder outside the workspace load when that tree shows again.
    void reload(['', ...[...memory.expanded].filter(path => isBelow(path, ''))])
    // Both settle in one render, so the file bar never shows a state between "unknown" and the answer.
    void remote.session.canOpenWorkspacePath().then(result => result.ok && result.value, () => false)
      .then((can) => {
        setCanOpenNative(can)
        setNativeKnown(true)
      })
    void remote.workspaceFiles.access(session).then((result) => { if (result.ok) setAccess(result.value) }, () => undefined)
    // Mount-time restore only; later expansions load as they happen.
  }, [])

  /** Reload what shows and mark the rest stale; with `spin`, the refresh control spins until it settles. */
  const revalidate = useCallback(async (spin: boolean): Promise<void> => {
    const shown = shownFolders(memoryRef.current.expanded)
    for (const path of foldersRef.current.keys()) if (!shown.includes(path)) dirty.current.add(path)
    setFileVersion(version => version + 1)
    if (spin) setRefreshing(true)
    try {
      await reload(shown)
    } finally {
      if (spin) setRefreshing(false)
    }
  }, [reload, shownFolders])

  const refresh = useCallback(() => {
    if (refreshing) return
    setActionError(null)
    void revalidate(true)
  }, [refreshing, revalidate])

  // Changes elsewhere in the workspace (a shell command, an agent turn, another device) reach the tree through the
  // Host's change stream, gathered into one reload per visible folder per burst.
  useEffect(() => {
    const lifetime = new AbortController()
    const folderChanges = new Set<string>()
    let fileChanged = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const flush = (): void => {
      timer = undefined
      const shown = new Set(shownFolders(memoryRef.current.expanded))
      const visible: string[] = []
      for (const folder of folderChanges) {
        if (shown.has(folder)) visible.push(folder)
        else if (foldersRef.current.has(folder)) dirty.current.add(folder)
      }
      folderChanges.clear()
      if (fileChanged) setFileVersion(version => version + 1)
      fileChanged = false
      void reload(visible)
    }
    const take = (changes: readonly WorkspaceFileChange[]): void => {
      const open = memoryRef.current.openFile
      for (const change of changes) {
        folderChanges.add(folderOf(change.path))
        if (foldersRef.current.has(change.path)) folderChanges.add(change.path)
        // The open file may be named by its absolute path, as a link or the agent opens it, while changes arrive
        // relative to the workspace root, so both resolve against the root before they are compared.
        const base = rootRef.current ?? undefined
        const changed = resolveWorkspacePath(base, change.path)
        const shown = buildsRef.current.has(changed) || loadedBySite(changed, siteFolderRef.current)
        if (open !== null && (shown || changed === resolveWorkspacePath(base, open))) {
          fileChanged = true
        }
      }
      if (changes.length > 0) timer ??= setTimeout(flush, CHANGE_DEBOUNCE_MS)
    }
    const pause = (delay: number): Promise<void> => new Promise((resolve) => {
      const wait = setTimeout(resolve, delay)
      lifetime.signal.addEventListener('abort', () => { clearTimeout(wait); resolve() }, { once: true })
    })
    const stopped = (): boolean => lifetime.signal.aborted
    void (async () => {
      for (let attempt = 0; !stopped(); attempt += 1) {
        try {
          for await (const batch of remote.workspaceFiles.changes(session, lifetime.signal)) {
            // A pane opened while the Host was away, as while it restarts, read nothing until now either.
            const reconnected = attempt > 0
            setWatching(true)
            attempt = 0
            if (reconnected) {
              void revalidate(false)
              void remote.workspaceFiles.access(session).then((result) => { if (result.ok) setAccess(result.value) }, () => undefined)
            }
            take(batch.changes)
          }
        } catch (error: unknown) {
          if (stopped()) return
          if (codeOf(error) === 'workspace-file/unsupported') {
            setWatching(false)
            return
          }
        }
        setWatching(false)
        await pause(Math.min(1000 * 2 ** attempt, MAX_REOPEN_MS))
      }
    })()
    return () => {
      lifetime.abort()
      if (timer !== undefined) clearTimeout(timer)
    }
  }, [remote, session, reload, revalidate, shownFolders])

  // Without a change stream, the tree and the open file revalidate whenever the window comes back.
  useEffect(() => {
    if (watching) return undefined
    const onFocus = (): void => { void revalidate(false) }
    const onVisible = (): void => { if (document.visibilityState === 'visible') void revalidate(false) }
    window.addEventListener('focus', onFocus)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.removeEventListener('focus', onFocus)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [watching, revalidate])

  const toggle = useCallback((path: string) => {
    const opening = !memoryRef.current.expanded.has(path)
    update((current) => {
      const expanded = new Set(current.expanded)
      if (expanded.has(path)) expanded.delete(path)
      else expanded.add(path)
      return { ...current, expanded }
    })
    if (opening && (foldersRef.current.get(path)?.status !== 'ready' || dirty.current.has(path))) void reload([path])
  }, [reload, update])

  const openFile = useCallback((path: string) => {
    const before = memoryRef.current
    // A page always opens running: the source toggle holds for the file it was pressed on.
    update(current => ({ ...current, openFile: path, browse: null, htmlView: 'preview' }))
    setFocus(path)
    // The viewer opens at once; a file it cannot show then goes back to where it was and opens elsewhere.
    // A file with a stored copy is shown from that copy when its path holds nothing here.
    void canPreviewFile(remote, session, path, copyOf?.(path) !== undefined).then((preview) => {
      if (preview === 'viewer' || preview === 'served') return
      update(current => current.openFile !== path ? current : { ...current, openFile: before.openFile, browse: before.browse })
      if (preview === 'missing') {
        onMissing?.(path)
        return
      }
      // A Host without a desktop, such as hosted Web, hands the file to the reader's browser instead.
      if (canOpenNative && root !== null) void openOnDesktop(remote, absolutePath(root, path), { kind: 'default' })
      else downloadWorkspaceFile(sessionId, absolutePath(root, path))
    })
  }, [canOpenNative, copyOf, onMissing, remote, root, session, sessionId, update])

  // The site an HTML file belongs to: the folder of the page the reader opened. Another page reached from the path
  // pill or a link in the page keeps the site, so the pill keeps showing paths from the same folder.
  const [site, setSite] = useState<string>(() => siteOf(memory.openFile ?? ''))
  const navigating = useRef(false)
  useEffect(() => {
    if (memory.openFile === null) return
    if (navigating.current) navigating.current = false
    else setSite(siteOf(memory.openFile))
  }, [memory.openFile])

  // A file outside the workspace, as an app in the Aeven folder, docks a tree of its own folder: the site the reader
  // opened, or the file's folder. With no file open, or one inside the workspace, the tree shows the workspace root.
  const treeBase = useMemo(() => outsideFolder(memory.openFile, root, site), [memory.openFile, root, site])
  treeBaseRef.current = treeBase

  /** Show a path in the tree: open its folders and focus its row. */
  const reveal = useCallback((path: string, type: EntryType) => {
    const base = isBelow(path, treeBase) ? treeBase : ''
    const opened = type === 'directory' ? [...ancestorsOf(path, base), path] : ancestorsOf(path, base)
    update(current => ({ ...current, query: '', expanded: new Set([...current.expanded, ...opened]) }))
    void reload([base, ...opened].filter(folder => foldersRef.current.get(folder)?.status !== 'ready' || dirty.current.has(folder)))
    setFocus(path)
  }, [reload, treeBase, update])

  // A file opened from outside the pane, such as a row of a turn's files, shows with the tree docked beside it where
  // the pane has room, its row focused.
  const openWithTree = useCallback((path: string) => {
    openFile(path)
    update(current => ({ ...current, treeVisible: true }))
    reveal(path, 'file')
  }, [openFile, reveal, update])
  useEffect(() => {
    if (requestedFile !== undefined) openWithTree(requestedFile.path)
  }, [requestedFile, openWithTree])
  useEffect(() => registerOpen?.(openWithTree), [registerOpen, openWithTree])

  useEffect(() => {
    if (requestedFolder !== undefined) reveal(requestedFolder.path, 'directory')
  }, [requestedFolder, reveal])
  useEffect(() => registerReveal?.((path) => {
    // Revealing a folder shows the tree, so an open file preview gives way to it.
    update(current => ({ ...current, openFile: null, browse: null }))
    reveal(path, 'directory')
  }), [registerReveal, reveal, update])

  // A page that does not exist, or has no viewer, leaves the pane where it is.
  const navigate = useCallback(async (page: string): Promise<boolean> => {
    const result = await remote.workspaceFiles.read(session, page)
    if (!result.ok) return false
    navigating.current = true
    openFile(page)
    return true
  }, [openFile, remote, session])

  // The pill names the open file beside a file glyph; a dot after the name marks edits not yet on disk. A page
  // shown running names its app instead, beside a tablet glyph for a phone app and a window glyph for a web app.
  const [unsaved, setUnsaved] = useState(false)
  const [appTab, setAppTab] = useState<AppTab | null>(null)
  useEffect(() => {
    if (memory.openFile === null) setTab(undefined)
    else if (appTab !== null) {
      setTab({ title: appTab.name, icon: appTab.phone ? <IconLucideTablet /> : <IconLucideAppWindowMac /> })
    } else setTab({ title: unsaved ? `${basename(memory.openFile)} •` : basename(memory.openFile), icon: <IconLucideFile /> })
  }, [appTab, memory.openFile, setTab, unsaved])
  useEffect(() => () => { setTab(undefined) }, [setTab])

  const rows = useMemo(
    () => visibleRows(folders, treeBase, memory.expanded, memory.showIgnored, editing, t),
    [folders, treeBase, memory.expanded, memory.showIgnored, editing, t],
  )

  const search = useSearch(remote, sessionId, memory.query, treeBase)
  const searching = memory.query.trim() !== ''

  // The tree of a folder outside the workspace only reads: the explorer's writes stay inside the workspace.
  const writable = access?.writable === true && treeBase === ''
  const writeNote = treeBase !== '' ? t('write.readOnly')
    : access === null || access.writable ? undefined
      : access.reason === 'read-only' ? t('write.readOnly') : t('write.unsupported')

  const onRowMenu = (event: ReactMouseEvent, path: string, type: EntryType) => {
    event.preventDefault()
    event.stopPropagation()
    setFocus(path)
    setRowMenu({ target: { path, type }, x: event.clientX, y: event.clientY })
  }
  const onTreeMenu = (event: ReactMouseEvent) => {
    event.preventDefault()
    setRowMenu({ target: null, x: event.clientX, y: event.clientY })
  }
  const absolute = (path: string) => absolutePath(root, path)
  const menuTarget = rowMenu?.target ?? null
  const menuApplications = useApplications(
    remote, menuTarget?.type === 'file' && root !== null ? absolute(menuTarget.path) : null, canOpenNative,
  )
  const writeItem = (id: string, label: string): MenuEntry => ({
    id, label, disabled: !writable, ...writeNote === undefined ? {} : { description: writeNote },
  })
  const rowMenuItems: MenuEntry[] = rowMenu === null ? [] : menuTarget === null
    ? [
      writeItem('new-file', t('menu.newFile')),
      writeItem('new-folder', t('menu.newFolder')),
      { type: 'separator', id: 'view-separator' },
      {
        id: 'show-ignored', label: t('menu.showIgnored'),
        ...memory.showIgnored ? { icon: <IconLucideCheck /> } : {},
      },
      { id: 'refresh', label: t('refresh') },
    ]
    : [
      ...menuTarget.type === 'file' ? [{ id: 'open', label: t('menu.open') }] : [],
      ...canOpenNative && menuTarget.type === 'file'
        ? [{ id: 'open-with', label: t('menu.openWith'), disabled: root === null, submenu: applicationItems(menuApplications, t) }]
        : [],
      ...menuTarget.type === 'file' && openInNewTab !== undefined ? [{ id: 'open-new-tab', label: t('menu.openNewTab') }] : [],
      ...canOpenNative && menuTarget.type === 'directory' ? [{ id: 'reveal', label: revealLabel(t), disabled: root === null }] : [],
      ...menuTarget.type === 'file' ? [{ id: 'download', label: t('menu.download') }] : [],
      { type: 'separator', id: 'write-separator' },
      ...menuTarget.type === 'directory'
        ? [writeItem('new-file', t('menu.newFile')), writeItem('new-folder', t('menu.newFolder'))]
        : [],
      writeItem('rename', t('menu.rename')),
      ...menuTarget.type === 'file' ? [writeItem('duplicate', t('menu.duplicate'))] : [],
      { ...writeItem('delete', t('menu.delete')), danger: true },
      { type: 'separator', id: 'copy-separator' },
      { id: 'copy', label: t('menu.copyPath'), disabled: root === null },
      { id: 'copy-relative', label: t('menu.copyRelativePath') },
    ]

  /** Start typing a new entry's name in `folder`, opening the folder first. */
  const startCreate = useCallback((folder: string, type: 'file' | 'directory') => {
    if (!writable) return
    setActionError(null)
    if (folder !== '') reveal(folder, 'directory')
    update(current => ({ ...current, query: '' }))
    setEditing({ kind: 'create', folder, type })
  }, [reveal, update, writable])

  const startRename = useCallback((path: string, type: EntryType) => {
    if (!writable) return
    setActionError(null)
    setEditing({ kind: 'rename', path, type })
  }, [writable])

  const startDelete = useCallback((path: string, type: EntryType) => {
    if (!writable) return
    setActionError(null)
    setPendingDelete({ path, type, count: type === 'directory' ? null : { items: 0, capped: false } })
    if (type !== 'directory') return
    void remote.workspaceFiles.count(session, path).then((result) => {
      setPendingDelete(current => current?.path !== path ? current : {
        ...current, count: result.ok ? result.value : { items: 0, capped: true },
      })
    }, () => undefined)
  }, [remote, session, writable])

  /** The folder a new entry goes into for the focused row: the folder itself, or a file's folder. */
  const createFolderFor = (path: string | null, type: EntryType | undefined): string =>
    path === null ? '' : type === 'directory' ? path : folderOf(path)

  /** Submit a typed name; resolves to the reason it was refused, so the input keeps the text. */
  const commitName = useCallback(async (name: string): Promise<string | undefined> => {
    const current = editing
    if (current === null) return undefined
    if (current.kind === 'rename' && name === basename(current.path)) {
      setEditing(null)
      return undefined
    }
    const problem = nameProblem(name)
    if (problem !== undefined) return t(problem)
    if (current.kind === 'create') {
      const result = current.type === 'file'
        ? await remote.workspaceFiles.createFile(session, current.folder, name)
        : await remote.workspaceFiles.createFolder(session, current.folder, name)
      if (!result.ok) return failureLine(t, result.error.code, result.error.message)
      setEditing(null)
      await reload([current.folder])
      setFocus(result.value.path)
      if (current.type === 'file') openFile(result.value.path)
      return undefined
    }
    const result = await remote.workspaceFiles.rename(session, current.path, name)
    if (!result.ok) return failureLine(t, result.error.code, result.error.message)
    setEditing(null)
    const to = result.value.path
    // The renamed entry stays open, expanded and focused under its new name.
    update(state => renamed(state, current.path, to))
    setFolders((state) => {
      const next = new Map<string, Folder>()
      for (const [path, folder] of state) {
        const moved = path === current.path ? to : path.startsWith(`${current.path}/`) ? to + path.slice(current.path.length) : path
        next.set(moved, folder)
      }
      return next
    })
    setFocus(to)
    await reload([folderOf(current.path)])
    return undefined
  }, [editing, openFile, reload, remote, session, t, update])

  const confirmDelete = useCallback(async () => {
    const target = pendingDelete
    if (target === null) return
    setPendingDelete(null)
    const result = await remote.workspaceFiles.deleteEntry(session, target.path)
    if (!result.ok) {
      setActionError(failureLine(t, result.error.code, result.error.message))
      return
    }
    update(state => forgotten(state, target.path))
    if (focus === target.path) setFocus(null)
    await reload([folderOf(target.path)])
  }, [focus, pendingDelete, reload, remote, session, t, update])

  const duplicate = useCallback(async (path: string) => {
    setActionError(null)
    const result = await remote.workspaceFiles.duplicate(session, path)
    if (!result.ok) {
      setActionError(failureLine(t, result.error.code, result.error.message))
      return
    }
    await reload([folderOf(path)])
    setFocus(result.value.path)
  }, [reload, remote, session, t])

  const onRowMenuSelect = (id: string) => {
    const menu = rowMenu
    setRowMenu(null)
    if (menu === null) return
    const target = menu.target
    if (id === 'new-file' || id === 'new-folder') {
      startCreate(createFolderFor(target?.path ?? null, target?.type), id === 'new-file' ? 'file' : 'directory')
      return
    }
    if (id === 'show-ignored') { update(current => ({ ...current, showIgnored: !current.showIgnored })); return }
    if (id === 'refresh') { refresh(); return }
    if (target === null) return
    const operation = operationOf(id)
    // A page the Host may serve on a preview site opens at its preview address in a browser.
    const site = /\.html?$/i.test(target.path) && mayServeSites() ? { sessionId, path: target.path } : undefined
    if (operation !== null) void openOnDesktop(remote, absolute(target.path), operation, site)
    else if (id === 'open') openFile(target.path)
    else if (id === 'open-new-tab') openInNewTab?.(target.path)
    else if (id === 'download') downloadWorkspaceFile(sessionId, absolute(target.path))
    else if (id === 'rename') startRename(target.path, target.type)
    else if (id === 'duplicate') void duplicate(target.path)
    else if (id === 'delete') startDelete(target.path, target.type)
    else if (id === 'copy') void writeClipboard(absolute(target.path))
    else if (id === 'copy-relative') void writeClipboard(target.path)
  }

  const activate = (path: string, type: EntryType) => {
    if (type === 'directory') toggle(path)
    else if (type === 'file') openFile(path)
  }

  const rowsRef = useRef<HTMLDivElement | null>(null)
  const entries = useMemo(
    () => searching
      ? search.hits.map(hit => ({ path: hit.path, type: hit.type as EntryType }))
      : rows.flatMap(row => row.kind === 'entry' ? [{ path: row.path, type: row.type }] : []),
    [rows, search.hits, searching],
  )
  // Roving focus: exactly one row is in the tab order, the focused one or else the first.
  const tabStop = entries.some(entry => entry.path === focus) ? focus : entries[0]?.path ?? null
  const keyboardFocus = useRef(false)

  /** Move focus to a row by keyboard: scroll it into the window, then move the DOM focus once it renders. */
  const focusRow = (path: string) => {
    keyboardFocus.current = true
    setFocus(path)
    const list = rowsRef.current
    if (list === null || searching) return
    const index = rows.findIndex(row => row.kind === 'entry' && row.path === path)
    if (index >= 0) scrollRowIntoView(list, rowOffsets(rows), index)
  }
  useLayoutEffect(() => {
    if (!keyboardFocus.current || focus === null) return
    keyboardFocus.current = false
    const element = rowsRef.current?.querySelector<HTMLElement>(`[data-path="${CSS.escape(focus)}"]`)
    element?.focus({ preventScroll: !searching })
    if (searching) element?.scrollIntoView({ block: 'nearest' })
  })

  const onTreeKey = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (fromTextField(event)) return
    const index = entries.findIndex(entry => entry.path === focus)
    const current = entries[index]
    const command = event.metaKey || event.ctrlKey
    if (command && (event.key === 'n' || event.key === 'N')) {
      event.preventDefault()
      startCreate(createFolderFor(current?.path ?? null, current?.type), event.shiftKey ? 'directory' : 'file')
      return
    }
    if (entries.length === 0) return
    const move = (to: number) => {
      const next = entries[Math.max(0, Math.min(entries.length - 1, to))]
      if (next !== undefined) focusRow(next.path)
    }
    switch (event.key) {
      case 'ArrowDown': event.preventDefault(); move(index + 1); break
      case 'ArrowUp': event.preventDefault(); move(index < 0 ? 0 : index - 1); break
      case 'Home': event.preventDefault(); move(0); break
      case 'End': event.preventDefault(); move(entries.length - 1); break
      case 'ArrowRight':
        if (current?.type === 'directory' && !memory.expanded.has(current.path)) { event.preventDefault(); toggle(current.path) }
        break
      case 'ArrowLeft':
        if (current === undefined) break
        event.preventDefault()
        if (current.type === 'directory' && memory.expanded.has(current.path)) toggle(current.path)
        else {
          const parent = ancestorsOf(current.path, treeBase).at(-1)
          if (parent !== undefined) move(entries.findIndex(entry => entry.path === parent))
        }
        break
      case 'Enter':
        if (current === undefined) break
        event.preventDefault()
        if (searching && current.type === 'directory') reveal(current.path, 'directory')
        else activate(current.path, current.type)
        break
      case 'F2':
        if (current === undefined) break
        event.preventDefault()
        startRename(current.path, current.type)
        break
      case 'Delete':
      case 'Backspace':
        if (current === undefined || (event.key === 'Backspace' && !command)) break
        event.preventDefault()
        startDelete(current.path, current.type)
        break
      default:
        break
    }
  }

  // Whether the open file's pane is wide enough to dock the tree beside it.
  const splitRef = useRef<HTMLDivElement>(null)
  const [dockRoom, setDockRoom] = useState(true)
  useLayoutEffect(() => {
    const split = splitRef.current
    if (split === null) return undefined
    const measure = () => { setDockRoom(split.clientWidth >= DOCK_FLOOR + FILE_FLOOR) }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(split)
    return () => { observer.disconnect() }
  }, [memory.openFile === null])
  // An HTML file shown as its page takes the whole pane: the tree stays hidden until its source shows again.
  const pagePreview = memory.htmlView === 'preview' && /\.html?$/i.test(memory.openFile ?? '')
  const treeDocked = memory.treeVisible && dockRoom && !pagePreview

  // The model's requests read the pane as it is when they arrive, so the control reads through refs.
  const paneRef = useRef<HTMLDivElement>(null)
  const live = useRef({ root, dockRoom, treeDocked, visible, pagePreview })
  live.current = { root, dockRoom, treeDocked, visible, pagePreview }
  useEffect(() => registerControl?.({
    sessionId,
    surfaceId,
    root: () => live.current.root,
    status: () => {
      const current = memoryRef.current
      return paneStatus({
        file: current.openFile,
        expanded: current.expanded,
        query: current.query,
        tree: current.openFile === null || live.current.treeDocked,
        onScreen: live.current.visible,
      }, paneRef.current)
    },
    closeFile: () => { update(current => ({ ...current, openFile: null })) },
    // A search shows the tree: docked beside the open file where the pane has room, otherwise in its place.
    search: (query) => {
      const file = memoryRef.current.openFile
      const replaces = file !== null && (!live.current.dockRoom || live.current.pagePreview)
      update(current => current.openFile === null
        ? { ...current, query }
        : replaces ? { ...current, query, openFile: null } : { ...current, query, treeVisible: true })
      return replaces ? file : null
    },
    view: (change) => {
      const player = playerOf(paneRef.current)
      if ((change.seconds !== undefined || change.playing !== undefined) && player === null) return false
      if (change.html !== undefined || change.tree !== undefined) {
        update(current => ({
          ...current,
          ...change.html === undefined ? {} : { htmlView: change.html === 'page' ? 'preview' as const : 'source' as const },
          ...change.tree === undefined ? {} : { treeVisible: change.tree },
        }))
      }
      if (player !== null) {
        if (change.seconds !== undefined) {
          player.currentTime = Number.isFinite(player.duration) ? Math.min(change.seconds, player.duration) : change.seconds
        }
        if (change.playing === false) player.pause()
        if (change.playing === true) {
          void Promise.resolve(player.play()).catch(() => {
            // A refused play leaves the clip paused, which the next status reports; no caller awaits it.
          })
        }
      }
      return true
    },
  }), [registerControl, sessionId, surfaceId, update])
  const dockRef = useRef<HTMLDivElement>(null)

  const offsets = useMemo(() => rowOffsets(rows), [rows])
  const offsetsRef = useRef(offsets)
  offsetsRef.current = offsets
  const viewportRef = useRef({ top: 0, height: 800 })
  const windowed = windowOf(
    offsets,
    viewportRef.current.top - LIST_TOP - OVERSCAN,
    viewportRef.current.top + viewportRef.current.height + OVERSCAN,
  )
  const lastWindowedRef = useRef(windowed)
  lastWindowedRef.current = windowed
  const [, setListWindow] = useState(windowed)
  const syncViewport = useCallback((top: number, height: number) => {
    viewportRef.current = { top, height }
    const next = windowOf(offsetsRef.current, top - LIST_TOP - OVERSCAN, top + height + OVERSCAN)
    const rendered = lastWindowedRef.current
    if (rendered.start === next.start && rendered.end === next.end) return
    setListWindow(next)
  }, [])
  useLayoutEffect(() => {
    const list = rowsRef.current
    if (list === null) return undefined
    const measure = () => { syncViewport(list.scrollTop, list.clientHeight) }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(list)
    return () => { observer.disconnect() }
  }, [memory.openFile === null, treeDocked, syncViewport])
  const onListScroll = (event: ReactUIEvent<HTMLDivElement>) => {
    const list = event.currentTarget
    syncViewport(list.scrollTop, list.clientHeight)
  }

  const renderEntry = (row: Extract<Row, { kind: 'entry' }>): ReactNode => {
    const expanded = memory.expanded.has(row.path)
    const renaming = editing?.kind === 'rename' && editing.path === row.path
    return (
      <div
        key={row.path}
        role="treeitem"
        aria-level={row.depth + 1}
        aria-setsize={row.siblings}
        aria-posinset={row.position}
        aria-expanded={row.type === 'directory' ? expanded : undefined}
        aria-selected={row.path === memory.openFile || row.path === memory.browse?.folder}
        tabIndex={row.path === tabStop ? 0 : -1}
        data-path={row.path}
        className={css.row}
        data-focused={row.path === focus || undefined}
        data-selected={row.path === memory.openFile || row.path === memory.browse?.folder || undefined}
        data-kind={row.type}
        style={{ paddingLeft: rowIndent(row.depth) }}
        title={row.path}
        onClick={() => { if (!renaming) { setFocus(row.path); activate(row.path, row.type) } }}
        onContextMenu={(event) => { onRowMenu(event, row.path, row.type) }}
      >
        <span className={css.glyph} data-folder={row.type === 'directory' || undefined}>
          {row.type === 'directory' ? expanded ? <IconLucideFolderOpen /> : <IconLucideFolder /> : fileGlyph(row.name)}
        </span>
        {renaming
          ? <NameInput initial={row.name} label={row.type === 'directory' ? t('name.folder') : t('name.file')}
            onCommit={commitName} onCancel={() => { setEditing(null) }} />
          : <span className={css.name}>{row.name}</span>}
      </div>
    )
  }

  const renderRow = (row: Row): ReactNode => {
    switch (row.kind) {
      case 'note':
        return row.busy === true
          ? <BusyNote key={row.key} label={row.text} style={{ paddingLeft: noteIndent(row.depth) }} />
          : (
            <div key={row.key} className={css.note} style={{ paddingLeft: noteIndent(row.depth) }}>
              {row.text}
            </div>
          )
      case 'draft':
        return (
          <div key={row.key} className={css.row} data-draft="" style={{ paddingLeft: rowIndent(row.depth) }}>
            <span className={css.glyph} data-folder={row.type === 'directory' || undefined}>
              {row.type === 'directory' ? <IconLucideFolder /> : fileGlyph('')}
            </span>
            <NameInput initial="" label={row.type === 'directory' ? t('name.folder') : t('name.file')}
              onCommit={commitName} onCancel={() => { setEditing(null) }} />
          </div>
        )
      case 'entry':
        return renderEntry(row)
      default: {
        const unknown: never = row
        throw new Error(`unknown row ${String(unknown)}`)
      }
    }
  }

  // The docked tree opens on the open file: its folders expand, its row is focused, and the row scrolls into view
  // once its folder has loaded. Opening another file while the tree shows does the same.
  const followRow = useRef<{ readonly path: string; readonly scroll: RowScroll } | null>(null)
  useEffect(() => {
    const file = memory.openFile
    if (!treeDocked || file === null || root === null) return
    const base = root.replace(/\/+$/, '')
    const relative = file.startsWith(`${base}/`) ? file.slice(base.length + 1) : isBelow(file, treeBase) ? file : null
    if (relative === null) return
    followRow.current = { path: relative, scroll: 'nearest' }
    reveal(relative, 'file')
  }, [memory.openFile, reveal, root, treeBase, treeDocked])
  useLayoutEffect(() => {
    const target = followRow.current
    const list = rowsRef.current
    if (target === null || list === null) return
    // The workspace root has no row of its own: the list glides to its start.
    if (target.path === '') {
      followRow.current = null
      glideTo(list, 0)
      return
    }
    const index = rows.findIndex(row => row.kind === 'entry' && row.path === target.path)
    if (index < 0) return
    followRow.current = null
    scrollRowIntoView(list, offsets, index, target.scroll)
    // A kept path moves the tree out of the dock into the pane, a new list element that scrolls to the folder too.
  }, [offsets, rows, memory.browse])

  // A folder pressed in an open file's path: the tree takes the pane, open on that folder, and the file's path stays
  // above it, so the file and the folders between are a press away.
  const browseFolder = useCallback((folder: string, trail: string) => {
    update(current => ({ ...current, openFile: null, browse: { folder, trail } }))
    followRow.current = { path: folder, scroll: 'top' }
    reveal(folder, 'directory')
  }, [reveal, update])
  const rootName = root === null ? '' : basename(root.replace(/\/+$/, ''))

  const tree = (
    <div className={css.tree}>
      <div className={css.toolbar}>
        <label className={css.search}>
          <span className={css.searchGlyph}><IconLucideSearch /></span>
          <input
            className={css.searchInput}
            type="search"
            value={memory.query}
            placeholder={t('search.placeholder')}
            aria-label={t('search.placeholder')}
            spellCheck={false}
            onChange={(event) => { const query = event.target.value; update(current => ({ ...current, query })) }}
            onKeyDown={(event) => {
              if (event.key === 'Escape') { update(current => ({ ...current, query: '' })); event.currentTarget.blur() }
              if (event.key === 'ArrowDown') {
                event.preventDefault()
                const first = search.hits[0]
                if (first !== undefined) focusRow(first.path)
              }
            }}
          />
          {memory.query !== '' && (
            <Tooltip label={t('search.clear')} side="bottom" anchor="icon">
              <button type="button" className={css.iconButton} aria-label={t('search.clear')} onClick={() => { update(current => ({ ...current, query: '' })) }}>
                <IconLucideX />
              </button>
            </Tooltip>
          )}
        </label>
        {/* Docked beside an open file, the tree leaves refreshing to the file's options menu. */}
        {!treeDocked && (
          <Tooltip label={refreshing ? t('refreshing') : t('refresh')} side="bottom" anchor="icon">
            <button
              type="button"
              className={clsx(css.iconButton, css.lightButton)}
              aria-label={refreshing ? t('refreshing') : t('refresh')}
              aria-busy={refreshing || undefined}
              onClick={refresh}
            >
              {refreshing ? <Spinner className={css.spinner} /> : <IconLucideRefreshCw />}
            </button>
          </Tooltip>
        )}
      </div>
      {actionError !== null && <div className={clsx(css.note, css.actionError)} role="alert">{actionError}</div>}
      <div className={css.scrollFrame}>
        <div
          ref={rowsRef}
          className={css.rows}
          role="tree"
          aria-label={t('tree.label')}
          tabIndex={entries.length === 0 ? 0 : -1}
          onKeyDown={onTreeKey}
          onScroll={onListScroll}
          onContextMenu={onTreeMenu}
        >
          {searching
            ? <SearchRows search={search} focus={focus} tabStop={tabStop} openFile={memory.openFile} t={t} onOpen={(hit) => {
              if (hit.type === 'directory') reveal(hit.path, 'directory')
              else { openFile(hit.path); reveal(hit.path, 'file') }
            }} onFocus={setFocus} onMenu={onRowMenu} />
            : (
              <>
                {windowed.start > 0 && <div aria-hidden style={{ height: offsets[windowed.start] }} />}
                {rows.slice(windowed.start, windowed.end).map(renderRow)}
                {windowed.end < rows.length && (
                  <div aria-hidden style={{ height: (offsets[rows.length] ?? 0) - (offsets[windowed.end] ?? 0) }} />
                )}
              </>
            )}
        </div>
      </div>
    </div>
  )

  return (
    <div ref={paneRef} className={css.root} data-sidebar-right-files="">
      {memory.openFile === null
        ? opening === true ? <FilePending label={t('loading')} /> : (
          <>
            {memory.browse !== null && (
              <div className={css.fileBar}>
                <Crumbs
                  rootName={rootName}
                  path={memory.browse.trail}
                  current={memory.browse.folder}
                  onFolder={(folder) => { if (memory.browse !== null) browseFolder(folder, memory.browse.trail) }}
                  onFile={() => { if (memory.browse !== null) openFile(memory.browse.trail) }}
                />
              </div>
            )}
            {tree}
          </>
        )
        : (
          <div ref={splitRef} className={css.split} style={SPLIT_FLOORS} data-docked={treeDocked || undefined}>
            {treeDocked && (
              <>
                <div
                  ref={dockRef}
                  className={css.dock}
                  style={memory.dockWidth === null ? undefined : { '--dock-width': `${String(memory.dockWidth)}px` } as CSSProperties}
                >
                  {tree}
                </div>
                <DockHandle
                  dockRef={dockRef}
                  label={t('tree.resize')}
                  onResize={(dockWidth) => { update(current => ({ ...current, dockWidth })) }}
                />
              </>
            )}
            <FileView
              key={memory.openFile}
              path={memory.openFile}
              version={fileVersion}
              stamp={listedStamp(folders, memory.openFile)}
              copy={copyOf?.(memory.openFile)}
              root={root}
              canOpenNative={canOpenNative}
              nativeKnown={nativeKnown}
              treeVisible={memory.treeVisible}
              canDock={dockRoom}
              htmlView={memory.htmlView}
              remote={remote}
              devices={devices}
              draft={draft}
              sessionId={sessionId}
              t={t}
              // A file outside the workspace has no tree of its own folders to keep its path above; its folders
              // open in the docked tree.
              onReveal={(folder) => {
                const trail = memory.openFile === null ? null : inWorkspace(memory.openFile, root)
                if (trail === null || folder.startsWith('/')) reveal(folder, 'directory')
                else browseFolder(folder, trail)
              }}
              onToggleTree={() => { update(current => ({ ...current, treeVisible: !current.treeVisible })) }}
              onHtmlView={(htmlView) => { update(current => ({ ...current, htmlView })) }}
              onRefresh={() => { setFileVersion(version => version + 1) }}
              onClose={() => { update(current => ({ ...current, openFile: null })) }}
              onUnsaved={setUnsaved}
              site={site}
              onNavigate={navigate}
              onBuilds={watchBuilds}
              onAppCode={openWithTree}
              onAppPreview={openFile}
              onAppTab={setAppTab}
              takeReview={takeReview}
              takeSource={takeSource}
              sourceAsk={sourceAsk ?? 0}
            />
          </div>
        )}
      {rowMenu !== null && (
        <Menu
          open
          onClose={() => { setRowMenu(null) }}
          items={rowMenuItems}
          onSelect={onRowMenuSelect}
          portal
          getAnchorRect={() => new DOMRect(rowMenu.x, rowMenu.y, 0, 0)}
          anchor={<span />}
        />
      )}
      {pendingDelete !== null && (
        <DeleteDialog
          target={pendingDelete}
          trash={access?.trash === true}
          t={t}
          onCancel={() => { setPendingDelete(null) }}
          onConfirm={() => { void confirmDelete() }}
        />
      )}
    </div>
  )
}

/** The docked tree's narrowest width in px, dragged or default. */
const DOCK_FLOOR = 180

/**
 * The open file's narrowest width in px beside the docked tree: its bar's every action plus a short path. A pane
 * narrower than this and {@link DOCK_FLOOR} together gives the file the whole pane, and closing it returns to the tree.
 */
const FILE_FLOOR = 340

/** Hands both floors to `.split` and `.dock` in FilesPane.module.css, which bound the dock's width with them. */
const SPLIT_FLOORS = { '--dock-floor': `${String(DOCK_FLOOR)}px`, '--file-floor': `${String(FILE_FLOOR)}px` } as CSSProperties

/** How far one arrow key press moves the docked tree's edge, in px. */
const DOCK_KEY_STEP = 16

/**
 * The drag strip on the docked tree's right edge. A drag writes the dock's width straight to its style on each move and
 * reports the width once, on release; Right and Left arrow keys widen and narrow it by {@link DOCK_KEY_STEP}. Widths stay
 * between {@link DOCK_FLOOR} and the room that leaves the file {@link FILE_FLOOR}.
 */
function DockHandle({ dockRef, label, onResize }: {
  dockRef: RefObject<HTMLDivElement | null>
  label: string
  /** Receives the settled width in px. */
  onResize: (width: number) => void
}): ReactNode {
  const drag = useRef<{ origin: number; start: number } | null>(null)
  const [dragging, setDragging] = useState(false)

  const clamped = (dock: HTMLDivElement, width: number): number => {
    const room = (dock.parentElement?.clientWidth ?? 0) - FILE_FLOOR
    return Math.round(Math.max(DOCK_FLOOR, Math.min(width, room)))
  }
  const settle = (): void => {
    const dock = dockRef.current
    drag.current = null
    setDragging(false)
    if (dock !== null) onResize(clamped(dock, dock.getBoundingClientRect().width))
  }

  return (
    <div
      className={css.dockHandle}
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      tabIndex={0}
      data-dragging={dragging || undefined}
      onPointerDown={(event: ReactPointerEvent<HTMLDivElement>) => {
        const dock = dockRef.current
        if (dock === null || event.button !== 0) return
        event.preventDefault()
        event.currentTarget.setPointerCapture(event.pointerId)
        drag.current = { origin: event.clientX, start: dock.getBoundingClientRect().width }
        setDragging(true)
      }}
      onPointerMove={(event: ReactPointerEvent<HTMLDivElement>) => {
        const dock = dockRef.current
        if (drag.current === null || dock === null) return
        const width = clamped(dock, drag.current.start + (event.clientX - drag.current.origin))
        dock.style.setProperty('--dock-width', `${String(width)}px`)
      }}
      onPointerUp={(event: ReactPointerEvent<HTMLDivElement>) => {
        if (drag.current === null) return
        event.currentTarget.releasePointerCapture(event.pointerId)
        settle()
      }}
      onLostPointerCapture={() => { if (drag.current !== null) settle() }}
      onKeyDown={(event: ReactKeyboardEvent<HTMLDivElement>) => {
        const dock = dockRef.current
        const step = event.key === 'ArrowRight' ? DOCK_KEY_STEP : event.key === 'ArrowLeft' ? -DOCK_KEY_STEP : 0
        if (dock === null || step === 0) return
        event.preventDefault()
        onResize(clamped(dock, dock.getBoundingClientRect().width + step))
      }}
    />
  )
}

/**
 * Work in flight on a note's line: the shared loading mark, announced as `label`.
 * @param props.label - what is loading, read to assistive technology.
 * @param props.className - extra class for the line's inset.
 * @param props.style - inline style, such as a tree note's indent.
 * @returns the note element.
 */
function BusyNote({ label, className, style }: {
  label: string
  className?: string | undefined
  style?: CSSProperties | undefined
}): ReactNode {
  return (
    <div className={clsx(css.note, css.busyNote, className)} style={style} role="status" aria-label={label}>
      <Spinner />
    </div>
  )
}

/**
 * The file viewer's frame before the file reaches the pane: an empty file bar over the viewer's loader, so the
 * spinner stands where the viewer's own loader takes over.
 * @param props.label - the loading status read to assistive technology.
 * @returns the placeholder viewer.
 */
function FilePending({ label }: { label: string }): ReactNode {
  return (
    <div className={css.file}>
      <div className={css.fileBar} />
      <div className={css.previewStage}>
        <div className={css.previewLoader} role="status" aria-label={label}>
          <Spinner />
        </div>
      </div>
    </div>
  )
}

/**
 * Follow which ends of a sideways strip have more to scroll to.
 * @param strip - the scrolling element, once mounted.
 * @returns the classes that fade those ends.
 */
function useStripFades(strip: HTMLElement | null): string {
  const [fadeLeft, setFadeLeft] = useState(false)
  const [fadeRight, setFadeRight] = useState(false)
  const measure = useCallback(() => {
    if (strip === null) return
    setFadeLeft(strip.scrollLeft > 1)
    setFadeRight(strip.scrollLeft + strip.clientWidth < strip.scrollWidth - 1)
  }, [strip])

  useEffect(() => {
    if (strip === null) return undefined
    const observer = new ResizeObserver(measure)
    observer.observe(strip)
    strip.addEventListener('scroll', measure, { passive: true })
    measure()
    return () => {
      observer.disconnect()
      strip.removeEventListener('scroll', measure)
    }
  }, [strip, measure])

  return clsx(fadeLeft && css.fadeLeft, fadeRight && css.fadeRight)
}

/**
 * A file's path as crumbs: the workspace's name, each folder, then the file. The crumb on show, the file or one of its
 * folders, is plain text; the others are buttons, and those past the folder on show are dimmed. A path wider than the
 * bar scrolls sideways, fading at an end with a crumb beyond it, and follows the crumb on show into view until the
 * reader scrolls it.
 * @param props.rootName - the workspace folder's name, or empty to start at the path's first segment.
 * @param props.path - the file's path: workspace-relative, or absolute for a file outside the workspace.
 * @param props.current - the folder on show, `''` for the workspace root, or null while the file is on show.
 * @param props.onFolder - opens a folder of the path, `''` for the workspace root; absolute for an absolute path.
 * @param props.onFile - opens the file; without it the file's crumb is plain text.
 * @returns the path's navigation strip.
 */
function Crumbs({ rootName, path, current, onFolder, onFile }: {
  rootName: string
  path: string
  current: string | null
  onFolder: (folder: string) => void
  onFile?: (() => void) | undefined
}): ReactNode {
  const segments = path.split('/')
  const crumbs = [
    ...rootName === '' ? [] : [{ at: '', label: rootName }],
    ...segments.map((segment, index) => ({ at: segments.slice(0, index + 1).join('/'), label: segment }))
      // An absolute path starts with an empty segment, the filesystem root, which draws no crumb.
      .filter(crumb => crumb.label !== ''),
  ]
  const currentIndex = current === null ? crumbs.length - 1 : crumbs.findIndex(crumb => crumb.at === current)
  const stripRef = useRef<HTMLElement | null>(null)
  const [strip, setStrip] = useState<HTMLElement | null>(null)
  const fades = useStripFades(strip)

  // The column widens after it mounts and the typeface settles later still, so the deepest crumb, then the one on
  // show, are followed into view until the reader scrolls the path.
  useEffect(() => {
    const node = stripRef.current
    if (node === null) return undefined
    const reveal = () => {
      node.lastElementChild?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
      node.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    }
    reveal()
    const observer = new ResizeObserver(reveal)
    observer.observe(node)
    const release = () => { observer.disconnect() }
    node.addEventListener('pointerdown', release)
    node.addEventListener('wheel', release, { passive: true })
    return () => {
      observer.disconnect()
      node.removeEventListener('pointerdown', release)
      node.removeEventListener('wheel', release)
    }
  }, [path, current])

  return (
    <nav
      className={clsx(css.crumbs, fades)}
      ref={(node) => { stripRef.current = node; setStrip(node) }}
      aria-label={path}
    >
      {crumbs.map((crumb, index) => {
        const file = index === crumbs.length - 1
        const open = file ? onFile : () => { onFolder(crumb.at) }
        return (
          <span key={crumb.at === '' ? '\u0000' : crumb.at} className={css.crumbItem}>
            {index === currentIndex || open === undefined
              ? (
                <span className={css.crumbCurrent} aria-current={index === currentIndex ? 'page' : undefined}>
                  {crumb.label}
                </span>
              )
              : (
                <button type="button" className={clsx(css.crumb, index > currentIndex && css.crumbPast)} onClick={open}>
                  {crumb.label}
                </button>
              )}
            {!file && <span className={css.crumbSep} aria-hidden>›</span>}
          </span>
        )
      })}
    </nav>
  )
}

/** Left padding of an entry row at `depth`. Depth 0 starts on the toolbar's left edge. */
function rowIndent(depth: number): string {
  return `${String(depth * 16)}px`
}

/** Left padding of a note at `depth`, on its row's glyph column. */
function noteIndent(depth: number): string {
  return `${String(depth * 16)}px`
}

/** Each row's top within the list, and the list's total height as the last element. */
function rowOffsets(rows: readonly Row[]): number[] {
  const offsets = [0]
  let top = 0
  for (const row of rows) {
    top += row.kind === 'note' ? NOTE_HEIGHT : ENTRY_HEIGHT
    offsets.push(top)
  }
  return offsets
}

/** The rows overlapping `[from, to)`, as a slice of the list. */
function windowOf(offsets: readonly number[], from: number, to: number): { start: number; end: number } {
  const count = offsets.length - 1
  const first = (target: number): number => {
    let low = 0
    let high = count
    while (low < high) {
      const middle = (low + high) >> 1
      if ((offsets[middle + 1] ?? 0) <= target) low = middle + 1
      else high = middle
    }
    return low
  }
  const start = first(from)
  let end = first(to) + 1
  if (end > count) end = count
  return { start, end: Math.max(start, end) }
}

/**
 * Glide the list to a scroll position. A position further than the list's height away is jumped to within that height
 * first, so the glide stays short.
 * @param list - the tree's scrolling list.
 * @param target - the scroll position to end at; the browser stops at the list's scroll range.
 */
function glideTo(list: HTMLElement, target: number): void {
  const span = list.clientHeight
  if (Math.abs(target - list.scrollTop) > span) list.scrollTop = target + (target > list.scrollTop ? -span : span)
  list.scrollTo({ top: target, behavior: 'smooth' })
}

/**
 * How a row is scrolled to: `nearest` jumps the least distance that shows it; `top` glides it, over at most the list's
 * height, as far up the list as the list scrolls.
 */
type RowScroll = 'nearest' | 'top'

/**
 * Scroll the list so row `index` shows clear of both fades.
 * @param list - the tree's scrolling list.
 * @param offsets - each row's top offset in the list, from `rowOffsets`.
 * @param index - the row to show.
 * @param scroll - where the row ends up, and whether the list glides there.
 */
function scrollRowIntoView(list: HTMLElement, offsets: readonly number[], index: number, scroll: RowScroll = 'nearest'): void {
  const top = LIST_TOP + (offsets[index] ?? 0)
  const bottom = LIST_TOP + (offsets[index + 1] ?? 0)
  if (scroll === 'top') glideTo(list, top - LIST_TOP)
  else if (top < list.scrollTop + LIST_TOP) list.scrollTop = top - LIST_TOP
  else if (bottom > list.scrollTop + list.clientHeight - 40) list.scrollTop = bottom - list.clientHeight + 40
}

/** Flatten the loaded folders into the rows the tree shows, a new entry's name field first in its folder. */
function visibleRows(
  folders: ReadonlyMap<string, Folder>,
  base: string,
  expanded: ReadonlySet<string>,
  showIgnored: boolean,
  editing: Editing | null,
  t: TranslateNS<'sidebarFiles'>,
): Row[] {
  const rows: Row[] = []
  const walk = (path: string, depth: number) => {
    const folder = folders.get(path)
    if (folder === undefined || folder.status === 'loading') {
      rows.push({ kind: 'note', key: `${path}\u0000loading`, text: t('loading'), depth, busy: true })
      return
    }
    if (folder.status === 'error') {
      rows.push({ kind: 'note', key: `${path}\u0000error`, text: folder.message, depth })
      return
    }
    if (folder.failure !== undefined) rows.push({ kind: 'note', key: `${path}\u0000failure`, text: folder.failure, depth })
    if (editing?.kind === 'create' && editing.folder === path) {
      rows.push({ kind: 'draft', key: `${path}\u0000draft`, folder: path, type: editing.type, depth })
    }
    const shown = showIgnored ? folder.entries : folder.entries.filter(entry => !entry.ignored)
    if (shown.length === 0 && editing?.kind !== 'create') rows.push({ kind: 'note', key: `${path}\u0000empty`, text: t('tree.empty'), depth })
    shown.forEach((entry, index) => {
      const child = join(path, entry.name)
      rows.push({ kind: 'entry', path: child, name: entry.name, type: entry.type, depth, position: index + 1, siblings: shown.length })
      if (entry.type === 'directory' && expanded.has(child)) walk(child, depth + 1)
    })
    if (folder.truncated) rows.push({ kind: 'note', key: `${path}\u0000truncated`, text: t('tree.truncated'), depth })
  }
  walk(base, 0)
  return rows
}

/**
 * The name field of a new or renamed entry. Enter submits, Escape cancels, and leaving the field submits a changed
 * name; a refused name stays in the field with the reason under it.
 */
function NameInput({ initial, label, onCommit, onCancel }: {
  initial: string
  label: string
  onCommit: (name: string) => Promise<string | undefined>
  onCancel: () => void
}) {
  const [value, setValue] = useState(initial)
  const [problem, setProblem] = useState<string | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  const ref = useRef<HTMLInputElement | null>(null)
  useLayoutEffect(() => {
    const input = ref.current
    if (input === null) return
    input.focus()
    // A rename selects the name without its extension, so typing replaces only the stem.
    const dot = initial.lastIndexOf('.')
    input.setSelectionRange(0, dot > 0 ? dot : initial.length)
  }, [initial])
  const submit = async () => {
    if (busy) return
    setBusy(true)
    const reason = await onCommit(value)
    setBusy(false)
    setProblem(reason)
    if (reason !== undefined) ref.current?.focus()
  }
  return (
    <span className={css.nameField}>
      <input
        ref={ref}
        className={css.nameInput}
        value={value}
        aria-label={label}
        aria-invalid={problem !== undefined || undefined}
        spellCheck={false}
        disabled={busy}
        onChange={(event) => { setValue(event.target.value); setProblem(undefined) }}
        onClick={(event) => { event.stopPropagation() }}
        onKeyDown={(event) => {
          event.stopPropagation()
          if (event.key === 'Enter') { event.preventDefault(); void submit() }
          if (event.key === 'Escape') { event.preventDefault(); onCancel() }
        }}
        onBlur={() => {
          if (busy || problem !== undefined) return
          if (value === initial || value.trim() === '') onCancel()
          else void submit()
        }}
      />
      {problem !== undefined && <span className={css.nameProblem} role="alert">{problem}</span>}
    </span>
  )
}

/** The confirmation of a delete, naming whether it goes to the trash and what it takes along. */
function DeleteDialog({ target, trash, t, onCancel, onConfirm }: {
  target: PendingDelete
  trash: boolean
  t: TranslateNS<'sidebarFiles'>
  onCancel: () => void
  onConfirm: () => void
}) {
  const name = basename(target.path)
  const count = target.count
  const items = count === null ? '' : `${count.items.toLocaleString()}${count.capped ? '+' : ''}`
  const folder = target.type === 'directory' && count !== null && count.items > 0
  const body = count === null
    ? t('delete.counting')
    : trash
      ? folder ? t('delete.trashFolder', { name, count: items }) : t('delete.trashFile', { name })
      : folder ? t('delete.permanentFolder', { name, count: items }) : t('delete.permanentFile', { name })
  return (
    <Modal
      open
      onClose={onCancel}
      closeLabel={t('delete.close')}
      title={t('delete.title', { name })}
      description={body}
      footer={(
        <>
          <Button variant="outline" onClick={onCancel}>{t('delete.cancel')}</Button>
          <Button variant="primary" disabled={count === null} onClick={onConfirm}>
            {trash ? t('delete.confirmTrash') : t('delete.confirm')}
          </Button>
        </>
      )}
    />
  )
}

/**
 * The decision a save needs from the reader: the file changed or was removed elsewhere while edits were unsaved, or
 * the save itself failed.
 * @param props - the save state needing the decision, the file's name, the translator, and the choices.
 * @returns the dialog.
 */
function SaveDialog({ state, name, t, onDismiss, onUseTheirs, onKeepMine, onRetry, onDiscard }: {
  state: Extract<SaveState, { kind: 'conflict' } | { kind: 'failed' }>
  name: string
  t: TranslateNS<'sidebarFiles'>
  onDismiss: () => void
  onUseTheirs: () => void
  onKeepMine: () => void
  onRetry: () => void
  onDiscard: () => void
}) {
  const content = state.kind === 'failed'
    ? {
      title: t('edit.failedTitle', { name }),
      description: t('edit.failedBody', { message: state.message }),
      secondary: { label: t('edit.close'), run: onDismiss },
      primary: { label: t('edit.retry'), run: onRetry },
    }
    : state.version === null
      ? {
        title: t('edit.removedTitle', { name }),
        description: t('edit.removedBody'),
        secondary: { label: t('edit.discard'), run: onDiscard },
        primary: { label: t('edit.keepEditing'), run: onDismiss },
      }
      : {
        title: t('edit.conflictTitle', { name }),
        description: t('edit.conflictBody'),
        secondary: { label: t('edit.useTheirs'), run: onUseTheirs },
        primary: { label: t('edit.keepMine'), run: onKeepMine },
      }
  return (
    <Modal
      open
      onClose={onDismiss}
      closeLabel={t('edit.close')}
      title={content.title}
      description={content.description}
      footer={(
        <>
          <Button variant="outline" onClick={content.secondary.run}>{content.secondary.label}</Button>
          <Button variant="primary" onClick={content.primary.run}>{content.primary.label}</Button>
        </>
      )}
    />
  )
}

/**
 * The name of a kept version in an Earlier versions list: who changed it next, and when.
 * @param entry - the version's time and the author of the change after it.
 * @param t - the pane's translations.
 * @returns the label.
 */
function versionLabel(entry: { readonly at: number; readonly by: 'agent' | 'editor' }, t: TranslateNS<'sidebarFiles'>): string {
  const when = new Date(entry.at)
  const time = when.toDateString() === new Date().toDateString()
    ? when.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : when.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })
  return t(entry.by === 'agent' ? 'history.beforeAgent' : 'history.beforeYou', { time })
}

/** The versions an Earlier versions dialog lists, while they load and once they are known. */
type VersionList<E> =
  | { readonly status: 'loading' }
  | { readonly status: 'ready'; readonly entries: readonly E[] }
  | { readonly status: 'unavailable' }

/**
 * Load the versions an Earlier versions dialog lists, once per `key`, and choose the one `pick` names first.
 * @param key - what the list is of; a change loads it again.
 * @param load - reads the versions, or undefined where the Host keeps none.
 * @param pick - the version chosen first.
 * @returns the list, the chosen version, and the choice.
 */
function useVersions<E extends { readonly version: string }>(
  key: string, load: (signal: AbortSignal) => Promise<readonly E[] | undefined>, pick: (entries: readonly E[]) => E | undefined,
) {
  const [list, setList] = useState<VersionList<E>>({ status: 'loading' })
  const [chosen, setChosen] = useState<E['version'] | null>(null)
  // The latest functions, read when the list loads rather than fixed when the dialog opened.
  const loader = useRef({ load, pick })
  loader.current = { load, pick }
  useEffect(() => {
    const controller = new AbortController()
    void loader.current.load(controller.signal).then((entries) => {
      if (controller.signal.aborted) return
      if (entries === undefined) {
        setList({ status: 'unavailable' })
        return
      }
      setList({ status: 'ready', entries })
      const first = loader.current.pick(entries)
      if (first !== undefined) setChosen(first.version)
    }, () => { if (!controller.signal.aborted) setList({ status: 'unavailable' }) })
    return () => { controller.abort() }
  }, [key])
  return { list, chosen, setChosen }
}

/**
 * The frame of an Earlier versions dialog: the versions on the left, the chosen one's preview on the right, and
 * Close and Restore.
 * @param props - the list, the choice, whether Restore shows and is enabled, and the preview.
 * @returns the dialog.
 */
function VersionsModal<E extends { readonly version: string; readonly at: number; readonly by: 'agent' | 'editor' }>({
  name, list, chosen, restorable, restoreDisabled, previewClassName, t, onChoose, onRestore, onClose, children,
}: {
  name: string
  list: VersionList<E>
  chosen: E['version'] | null
  restorable: boolean
  restoreDisabled: boolean
  previewClassName?: string | undefined
  t: TranslateNS<'sidebarFiles'>
  onChoose: (version: E['version']) => void
  onRestore: () => void
  onClose: () => void
  children: ReactNode
}) {
  const canRestore = restorable && list.status === 'ready' && list.entries.length > 0
  return (
    <Modal
      open
      onClose={onClose}
      closeLabel={t('edit.close')}
      title={t('history.title', { name })}
      width="min(760px, calc(100vw - 48px))"
      footer={(
        <>
          {/* Close is the primary choice when it is the only one, as when no version is kept or the file is read-only. */}
          <Button variant={canRestore ? 'outline' : 'primary'} onClick={onClose}>{t('edit.close')}</Button>
          {canRestore && <Button variant="primary" disabled={restoreDisabled} onClick={onRestore}>{t('history.restore')}</Button>}
        </>
      )}
    >
      {list.status !== 'ready' || list.entries.length === 0
        ? <div className={css.historyEmpty}>{list.status === 'loading' ? t('history.loading') : list.status === 'unavailable' ? t('history.unavailable') : t('history.none')}</div>
        : (
          <div className={css.historyBody}>
            <ul className={css.historyList} aria-label={t('history.open')}>
              {list.entries.map(entry => (
                <li key={entry.version}>
                  <button
                    type="button"
                    className={css.historyRow}
                    aria-pressed={entry.version === chosen}
                    onClick={() => { onChoose(entry.version) }}
                  >
                    {versionLabel(entry, t)}
                  </button>
                </li>
              ))}
            </ul>
            <div className={clsx(css.historyPreview, previewClassName)}>{children}</div>
          </div>
        )}
    </Modal>
  )
}

/**
 * The earlier versions the Host kept of one file: a list of versions, the changes since the chosen one in a read-only
 * preview marked as the source view marks outside changes, and Restore, which puts that version back as an edit.
 * @param props - the file, its text now, which version to choose first, whether it can be written, and the choices.
 * @returns the dialog.
 */
function HistoryDialog({ sessionId, path, name, current, prefer, writable, remote, markLabels, t, onClose, onRestore }: {
  sessionId: string
  path: string
  name: string
  current: string
  prefer: 'latest' | 'agent'
  writable: boolean
  remote: ClientRemote
  markLabels: { readonly keep: string; readonly revert: string }
  t: TranslateNS<'sidebarFiles'>
  onClose: () => void
  onRestore: (text: string) => void
}) {
  const { list, chosen, setChosen } = useVersions<WorkspaceHistoryEntry>(
    `${sessionId}\0${path}\0${prefer}`,
    async (signal) => {
      const result = await remote.workspaceFiles.fileHistory(sessionId as SessionId, path, signal)
      return result.ok && result.value.available ? result.value.entries : undefined
    },
    entries => prefer === 'agent' ? entries.find(entry => entry.by === 'agent') ?? entries[0] : entries[0],
  )
  const [version, setVersion] = useState<{ readonly id: WorkspaceFileVersion; readonly text: string } | null>(null)
  useEffect(() => {
    if (chosen === null) return undefined
    const controller = new AbortController()
    void remote.workspaceFiles.historyVersion(sessionId as SessionId, path, chosen, controller.signal).then((result) => {
      if (!controller.signal.aborted && result.ok) setVersion({ id: chosen, text: result.value.text })
    }, () => undefined)
    return () => { controller.abort() }
  }, [chosen, path, remote, sessionId])
  const shown = version !== null && version.id === chosen ? version : null
  return (
    <VersionsModal
      name={name} list={list} chosen={chosen} restorable={writable} restoreDisabled={shown === null} t={t}
      onChoose={setChosen} onClose={onClose} onRestore={() => { if (shown !== null) onRestore(shown.text) }}
    >
      {shown === null
        ? <BusyNote label={t('history.loading')} />
        : shown.text === current
          ? <div className={css.historyEmpty}>{t('history.same')}</div>
          : (
            <CodeView
              text={current} loads={0} baseline={shown.text} name={name} visible label={name} editable={false}
              markLabels={markLabels} clipped={NO_CLIPPED_LINES} reviewable={false} showLineNumbers wrapLines
            />
          )}
    </VersionsModal>
  )
}

/**
 * The earlier versions the Host kept of an app's folder: a list of versions, the text files the chosen one holds
 * otherwise than the folder now, each in a read-only preview marked as the source view marks outside changes, and
 * Restore, which puts the whole folder back as that version holds it.
 * @param props - the app's page, its name, and the choices.
 * @returns the dialog.
 */
function AppVersionsDialog({ sessionId, path, name, markLabels, t, onClose, onRestored }: {
  sessionId: string
  path: string
  name: string
  markLabels: { readonly keep: string; readonly revert: string }
  t: TranslateNS<'sidebarFiles'>
  onClose: () => void
  onRestored: () => void
}) {
  const { list, chosen, setChosen } = useVersions<SiteVersion>(
    `${sessionId}\0${path}`, signal => siteVersions(sessionId, path, signal), entries => entries[0],
  )
  const [changes, setChanges] = useState<{ readonly id: string; readonly files: readonly SiteVersionChange[] } | null>(null)
  const [restoring, setRestoring] = useState(false)
  useEffect(() => {
    if (chosen === null) return undefined
    const controller = new AbortController()
    void siteVersionChanges(sessionId, path, chosen, controller.signal).then((files) => {
      if (!controller.signal.aborted && files !== undefined) setChanges({ id: chosen, files })
    }, () => undefined)
    return () => { controller.abort() }
  }, [chosen, path, sessionId])
  const shown = changes !== null && changes.id === chosen ? changes : null
  const restore = (): void => {
    if (chosen === null) return
    setRestoring(true)
    void restoreSiteVersion(sessionId, path, chosen).then((restored) => {
      setRestoring(false)
      if (restored) onRestored()
      else console.error(`ui-sidebar-files: the Host refused to restore ${path}`)
    }, (error: unknown) => {
      setRestoring(false)
      console.error('ui-sidebar-files: restoring the version failed', error)
    })
  }
  return (
    <VersionsModal
      name={name} list={list} chosen={chosen} restorable restoreDisabled={chosen === null || restoring}
      previewClassName={css.versionFiles} t={t} onChoose={setChosen} onClose={onClose} onRestore={restore}
    >
      {shown === null
        ? <BusyNote label={t('history.loading')} />
        : shown.files.map(file => (
          <section key={file.place} className={css.versionFile}>
            <div className={css.versionPlace}>{file.place}</div>
            <CodeView
              text={file.now ?? ''} loads={0} baseline={file.before ?? ''} name={file.place} visible label={file.place}
              editable={false} markLabels={markLabels} clipped={NO_CLIPPED_LINES} reviewable={false} showLineNumbers wrapLines
            />
          </section>
        ))}
    </VersionsModal>
  )
}

/** A debounced name search over the tree's root folder: the workspace, or a folder outside it. */
function useSearch(remote: ClientRemote, sessionId: string, query: string, folder: string) {
  const [state, setState] = useState<{ query: string; hits: readonly WorkspaceSearchHit[]; truncated: boolean; pending: boolean }>(
    { query: '', hits: [], truncated: false, pending: false },
  )
  useEffect(() => {
    const needle = query.trim()
    if (needle === '') {
      setState({ query: '', hits: [], truncated: false, pending: false })
      return undefined
    }
    setState(current => ({ ...current, pending: true }))
    const controller = new AbortController()
    const timer = setTimeout(() => {
      void remote.workspaceFiles.search(sessionId as SessionId, needle, folder, controller.signal).then((result) => {
        if (controller.signal.aborted) return
        setState(result.ok
          ? { query: needle, hits: result.value.hits, truncated: result.value.truncated, pending: false }
          : { query: needle, hits: [], truncated: false, pending: false })
      }, () => undefined)
    }, SEARCH_DEBOUNCE_MS)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [folder, query, remote, sessionId])
  return state
}

/** Search results: one row per hit, its folder dimmed after its name and shortened from the middle. */
function SearchRows({ search, focus, tabStop, openFile, t, onOpen, onFocus, onMenu }: {
  search: ReturnType<typeof useSearch>
  focus: string | null
  tabStop: string | null
  openFile: string | null
  t: TranslateNS<'sidebarFiles'>
  onOpen: (hit: WorkspaceSearchHit) => void
  onFocus: (path: string) => void
  onMenu: (event: ReactMouseEvent, path: string, type: EntryType) => void
}) {
  if (search.pending && search.hits.length === 0) return <BusyNote label={t('loading')} />
  if (search.hits.length === 0) return <div className={css.note}>{t('search.empty')}</div>
  return (
    <>
      {search.hits.map((hit, index) => {
        const name = basename(hit.path)
        const parent = hit.path.slice(0, Math.max(0, hit.path.length - name.length - 1))
        return (
          <div
            key={hit.path}
            role="treeitem"
            aria-level={1}
            aria-setsize={search.hits.length}
            aria-posinset={index + 1}
            aria-selected={hit.path === openFile}
            tabIndex={hit.path === tabStop ? 0 : -1}
            data-path={hit.path}
            className={css.row}
            data-focused={hit.path === focus || undefined}
            data-selected={hit.path === openFile || undefined}
            data-kind={hit.type}
            style={{ paddingLeft: rowIndent(0) }}
            title={hit.path}
            onClick={() => { onFocus(hit.path); onOpen(hit) }}
            onContextMenu={(event) => { onMenu(event, hit.path, hit.type) }}
          >
            <span className={css.glyph} data-folder={hit.type === 'directory' || undefined}>
              {hit.type === 'directory' ? <IconLucideFolder /> : fileGlyph(name)}
            </span>
            <span className={css.name}>{name}</span>
            {parent !== '' && <span className={css.parent}>{middleTruncate(parent, PARENT_MAX)}</span>}
          </div>
        )
      })}
      {search.truncated && <div className={css.note}>{t('search.more')}</div>}
    </>
  )
}

/** The root page of a HyperFrames composition, which a Motion film starts from. */
const COMPOSITION_ROOT = /data-composition-id\s*=\s*["']main["']/u

/**
 * Whether an HTML file is a Motion composition's root page.
 * @param html - the file's text.
 * @returns true when the page declares the composition root.
 */
function isCompositionRoot(html: string): boolean {
  return COMPOSITION_ROOT.test(html)
}

/**
 * The film a composition folder rendered, where `show_motion` and `render_motion` write it.
 * @param folder - absolute composition folder.
 * @returns the absolute path of `renders/<folder name>.mp4`.
 */
function filmOfFolder(folder: string): string {
  return `${folder}/renders/${basename(folder)}.mp4`
}

/**
 * The folder holding a file.
 * @param path - absolute file path.
 * @returns the path without its last segment.
 */
function folderOfPath(path: string): string {
  return path.slice(0, Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')))
}

/** How a pane shows its file, as it reports it to the sidebar opener. */
export interface ShownView {
  /** How an HTML file shows: running as its page, or as its source. */
  readonly view: 'page' | 'source'
  /** The page of the phone app whose code the open file is, or null. */
  readonly app: string | null
}

/** The app a pane's pill names while its page shows running. */
interface AppTab {
  /** The app's name. */
  readonly name: string
  /** Whether it is a phone app rather than a web app. */
  readonly phone: boolean
}

/** A name with its first letter in upper case. */
function capitalised(name: string): string {
  return name.charAt(0).toUpperCase() + name.slice(1)
}

/**
 * Where a phone app's main file may be, relative to its folder, in the order its code view looks: the Expo Router
 * home screen, inside a tab group or not, then the app's root file.
 */
const PHONE_MAIN_FILES = [
  'src/app/index.tsx', 'src/app/(tabs)/index.tsx', 'app/index.tsx', 'app/(tabs)/index.tsx', 'App.tsx',
  'src/app/_layout.tsx', 'app/_layout.tsx',
] as const

/**
 * The page of the phone app a file belongs to, when this browser has shown that app: the nearest folder above the
 * file whose page the Host served as a phone app.
 * @param sessionId - the conversation whose sites are looked up.
 * @param path - the file's path.
 * @returns the app's page path, or null for a file of no known phone app.
 */
function phoneAppPage(sessionId: string, path: string): string | null {
  for (let folder = folderOfPath(path); folder !== ''; folder = folderOfPath(folder)) {
    const page = appPagesOf(folder).find(candidate => knownSitePage(sessionId, candidate)?.phone !== undefined)
    if (page !== undefined) return page
  }
  return appPagesOf('').find(candidate => candidate !== path && knownSitePage(sessionId, candidate)?.phone !== undefined) ?? null
}

/**
 * The open image file, with a rounded well and the loading mark in its place until the browser has the image.
 * @param props - the image URL, undefined while the workspace root it resolves against is unknown, its alternative
 * text, and the loading mark's accessible label.
 * @returns the placeholder while the image loads, then the image.
 */
function PaneImage({ src, alt, loadingLabel }: { src: string | undefined; alt: string; loadingLabel: string }) {
  const [loaded, setLoaded] = useState(false)
  return (
    <>
      {!loaded && <span className={css.imageLoading} role="status" aria-label={loadingLabel}><Spinner /></span>}
      {/* A failed load ends the wait too, so the browser's broken-image mark replaces the spinner. */}
      {src !== undefined && <img
        // An image the browser already holds is complete when it mounts, before the first paint: no placeholder frame.
        ref={(image) => { if (image?.complete === true && image.naturalWidth > 0) setLoaded(true) }}
        className={clsx(css.image, !loaded && css.imagePending)}
        src={src}
        alt={alt}
        onLoad={() => { setLoaded(true) }}
        onError={() => { setLoaded(true) }}
      />}
    </>
  )
}

/** The open file: its breadcrumbs and actions, and its content by kind. */
function FileView({
  path, version, stamp, copy, root, canOpenNative, nativeKnown, treeVisible, canDock, htmlView, remote, devices, draft, sessionId, t,
  onReveal, onToggleTree, onHtmlView, onRefresh, onClose, onUnsaved, takeReview, takeSource, sourceAsk, site, onNavigate,
  onBuilds, onAppCode, onAppPreview, onAppTab,
}: {
  path: string
  /** Bumped whenever the file may have changed, which reloads it in place. */
  version: number
  /** The file's stamp from its folder's listing, when listed; media load from the stamped URL the browser keeps. */
  stamp: string | undefined
  /**
   * A stored copy of the file: the media kinds play from it instead of the workspace path, and a text file or page
   * whose path no longer holds a file is read from it.
   */
  copy: string | undefined
  root: string | null
  canOpenNative: boolean
  nativeKnown: boolean
  treeVisible: boolean
  /** Whether the pane has room to dock the tree; without it the tree toggle is withheld. */
  canDock: boolean
  htmlView: 'preview' | 'source'
  remote: ClientRemote
  /** See {@link FilesPaneProps.devices}. */
  devices: PhoneDeviceAccess | undefined
  /** See {@link FilesPaneProps.draft}. */
  draft: FilesPaneProps['draft']
  sessionId: string
  t: TranslateNS<'sidebarFiles'>
  onReveal: (path: string) => void
  onToggleTree: () => void
  onHtmlView: (view: 'preview' | 'source') => void
  onRefresh: () => void
  onClose: () => void
  /** Whether edits of the file are not yet on disk, reported whenever that changes. */
  onUnsaved: (unsaved: boolean) => void
  /** Consume a review asked for this file; see {@link FilesPaneProps.takeReview}. */
  takeReview: ((path: string) => boolean) | undefined
  /** Consume a source view asked for this page; see {@link FilesPaneProps.takeSource}. */
  takeSource: ((path: string) => boolean) | undefined
  /** See {@link FilesPaneProps.sourceAsk}. */
  sourceAsk: number
  /** The folder of the site an HTML file belongs to, which its path pill shows paths from. */
  site: string
  /**
   * Open another page of the site in this pane, keeping the site.
   * @param path - the page's path.
   * @returns whether the page exists and opened.
   */
  onNavigate: (path: string) => Promise<boolean>
  /**
   * Name the pages whose change reloads this file: the pages a build of the app it opens writes.
   * @param pages - their paths; empty for none.
   */
  onBuilds: (pages: readonly string[], siteFolder: string | null) => void
  /**
   * Show a phone app's code: open its main file with the folder tree beside it, as a web page's source shows.
   * @param path - the main file's path.
   */
  onAppCode: (path: string) => void
  /**
   * Show a phone app running again, from one of its files.
   * @param page - the app's page path, `<folder>/index.html`.
   */
  onAppPreview: (page: string) => void
  /**
   * Name the app the view shows running, for the pane's pill.
   * @param app - the app, or null while no page shows running.
   */
  onAppTab: (app: AppTab | null) => void
}) {
  const name = basename(path)
  const kind = fileKindOf(name)
  const extension = extensionOf(name)
  // Images, video, and audio play from the file's bytes; every other kind previews its text.
  const media = kind === 'image' || kind === 'video' || kind === 'audio'
  // The path whose image the lightbox shows; opening another file closes it.
  const [enlarged, setEnlarged] = useState<string | null>(null)
  // Whether the file is on this device, and where: the workspace service finds a file another device recorded at its
  // place here, such as one synced from the cloud workspace. A file that is not here, such as a generated picture that
  // exists only as its stored copy, downloads from that copy and offers nothing to show in the file manager.
  const [onDevice, setOnDevice] = useState<boolean | undefined>(undefined)
  const [devicePath, setDevicePath] = useState<string | undefined>(undefined)
  useEffect(() => {
    // The answer depends on whether the Host opens files on a desktop, so the check waits for that. The view is keyed
    // by path, so a re-check after a write keeps the last answer until the new one lands.
    if (!nativeKnown) return undefined
    const controller = new AbortController()
    void remote.workspaceFiles.read(sessionId as SessionId, path, controller.signal).then((result) => {
      if (controller.signal.aborted) return
      if (result.ok) {
        setOnDevice(true)
        setDevicePath(result.value.absolutePath)
        return
      }
      // A binary file answers that it is not text, so it is here.
      const here = result.error.code === 'workspace-file/not-text'
      const attachmentId = copy === undefined ? null : new URL(copy, document.baseURI).searchParams.get('id')
      if (here || !canOpenNative || attachmentId === null) {
        setOnDevice(here)
        return
      }
      // On a desktop, a file that exists only as its stored copy, such as a generated picture, is saved into the
      // conversation's folder, so it opens, shows in the file manager and downloads like any file of the workspace.
      void remote.workspaceFiles.saveCopy(sessionId as SessionId, attachmentId, name, controller.signal).then((saved) => {
        if (controller.signal.aborted) return
        if (!saved.ok) {
          setOnDevice(false)
          return
        }
        setDevicePath(absolutePath(root, saved.value.path))
        setOnDevice(true)
      }, () => { if (!controller.signal.aborted) setOnDevice(false) })
    }, () => undefined)
    return () => { controller.abort() }
  }, [canOpenNative, copy, name, nativeKnown, path, remote, root, sessionId, version])
  const isHtml = extension === 'html' || extension === 'htm'
  // A file the editor opens whole carries its version and whether a save may change it; a larger file shows as its
  // first page and is read-only.
  const [content, setContent] = useState<
    | { status: 'loading' }
    | {
      status: 'ready'
      file: WorkspaceFileText
      doc?: {
        readonly version: WorkspaceFileVersion
        readonly writable: boolean
        readonly clipped: readonly WorkspaceClippedLine[]
      }
    }
    | { status: 'error'; reason: FileFailureReason }
  >({ status: 'loading' })
  // A Motion composition's root page previews as the film its folder rendered, `renders/<folder>.mp4`; a folder
  // that holds no film yet shows the page's source.
  const isFilm = isHtml && content.status === 'ready' && isCompositionRoot(content.file.text)
  const [filmMissing, setFilmMissing] = useState(false)
  // The page on the conversation's preview site, where the Host serves one: `pending` until the Host has answered,
  // null when it serves none for this file or the browser cannot run it, and the inlined page shows instead.
  const [sitePage, setSitePage] = useState<SitePage | 'pending' | null>('pending')
  // The site the frame shows: the Host's answer, and until it arrives the site this browser last framed the page
  // from, so a page opened again loads without waiting for the Host.
  const knownSite = useMemo(() => isHtml ? knownSitePage(sessionId, path) ?? null : null, [isHtml, path, sessionId])
  const liveSite = sitePage === 'pending' ? isFilm ? null : knownSite : sitePage
  // A film's page has no site, so one kept from before its file became a composition is dropped.
  useEffect(() => { if (isFilm) forgetSitePage(sessionId, path) }, [isFilm, path, sessionId])
  // A page a site serves whose file this Host cannot read has no source to show beside it: an app with no page file
  // of its own, such as a TanStack Start project, and a page served from the copy another device kept of its folder.
  const sourceless = isHtml && content.status === 'error' && liveSite !== null
  const showPreview = isHtml && (htmlView === 'preview' || sourceless) && !(isFilm && filmMissing)
  const showFilm = showPreview && isFilm && root !== null
  // A phone app has no page file: its code is its folder's files, and the switch opens its main file, the first of
  // the home screen's usual places the folder holds. One whose folder is not on this device has no code to show.
  const phoneFolder = isHtml && liveSite?.phone !== undefined ? appFolderOf(folderOfPath(path)) : null
  // Undefined until the folder has been looked through.
  const [foundMain, setPhoneMain] = useState<string | null | undefined>(undefined)
  const phoneMain = phoneFolder === null ? null : foundMain
  useEffect(() => {
    if (phoneFolder === null) return undefined
    const controller = new AbortController()
    void (async () => {
      for (const place of PHONE_MAIN_FILES) {
        const candidate = phoneFolder === '' ? place : `${phoneFolder}/${place}`
        const result = await remote.workspaceFiles.read(sessionId as SessionId, candidate, controller.signal)
        if (controller.signal.aborted) return
        if (result.ok) {
          setPhoneMain(candidate)
          return
        }
      }
      setPhoneMain(null)
    })().catch(() => undefined)
    return () => { controller.abort() }
  }, [phoneFolder, remote, sessionId])
  // The app's name is its folder's, capitalised as its app card shows it: a phone app's folder, a web page's site. An app
  // at the workspace root takes its site's name, and a page outside any site its file's name.
  const appName = !showPreview || isFilm ? null
    : capitalised(basename(phoneFolder ?? appFolderOf(site)) || (liveSite?.name ?? name.replace(/\.html?$/i, '')))
  const phoneApp = phoneFolder !== null
  useEffect(() => {
    onAppTab(appName === null ? null : { name: appName, phone: phoneApp })
    return () => { onAppTab(null) }
  }, [appName, onAppTab, phoneApp])
  // A source view asked for the page, as from its app card, waits until the view knows whether the page is a phone
  // app: a phone app opens its main file, and any other page shows its source.
  const [sourceAsked, setSourceAsked] = useState(false)
  useEffect(() => {
    if (takeSource?.(path) === true) setSourceAsked(true)
  }, [path, sourceAsk, takeSource])
  // A page set to its source before the Host had said what it is comes here too. An app with no source to show returns
  // to running, so the tree and the app's own controls never stand around one another.
  useEffect(() => {
    if (!isHtml || !(sourceAsked || htmlView === 'source')) return
    if (phoneFolder !== null) {
      if (phoneMain === undefined) return
      setSourceAsked(false)
      if (phoneMain === null) onHtmlView('preview')
      else onAppCode(phoneMain)
      return
    }
    if (sourceless) {
      setSourceAsked(false)
      onHtmlView('preview')
      return
    }
    if (!sourceAsked || (sitePage === 'pending' && liveSite === null)) return
    setSourceAsked(false)
    onHtmlView('source')
  }, [htmlView, isHtml, liveSite, onAppCode, onHtmlView, phoneFolder, phoneMain, sitePage, sourceAsked, sourceless])
  // A file of a phone app this browser has shown switches back to the app running, as a page's source does.
  const phonePage = useMemo(() => isHtml ? null : phoneAppPage(sessionId, path), [isHtml, path, sessionId])
  // The rendered page is built the first time it is shown and then kept, hidden while the source shows, so switching
  // between the two views never builds it again; a new file or a reload builds it afresh.
  const [pageWanted, setPageWanted] = useState(showPreview)
  useEffect(() => { if (showPreview) setPageWanted(true) }, [showPreview])
  // How the file is shown, which the model's explorer status reads from the pane; a page not yet loaded marks none.
  const view = media
    ? kind
    : showPreview
      ? content.status === 'loading' ? undefined : showFilm ? 'film' : 'page'
      : kind === 'markdown' ? 'markdown' : isHtml ? 'source' : 'text'
  // A reload keeps the text on screen until the new one arrives, so the reader keeps their place.
  useEffect(() => {
    if (media) return undefined
    const controller = new AbortController()
    // Read through a call: a check before an await does not hold after it.
    const stopped = (): boolean => controller.signal.aborted
    void remote.workspaceFiles.open(sessionId as SessionId, path, controller.signal).then(async (opened) => {
      if (stopped()) return
      if (opened.ok) {
        const { absolutePath: whole, text, version, writable, clipped, complete } = opened.value
        // A view with shortened lines is not the whole file, so the rendered page reads the file's bytes instead.
        setContent({
          status: 'ready',
          file: { absolutePath: whole, bytes: null, text, eof: complete && clipped.length === 0 },
          doc: { version, writable, clipped },
        })
        return
      }
      // A file the editor does not open whole, larger than its cap or not text, shows as its read-only first page.
      const result = await remote.workspaceFiles.read(sessionId as SessionId, path, controller.signal)
      if (stopped()) return
      if (result.ok) {
        setContent({ status: 'ready', file: result.value })
        return
      }
      // A file this device cannot read, gone or in a folder only another device has, is read from its stored copy.
      if (copy !== undefined) {
        const response = await fetch(copy, { signal: controller.signal, credentials: 'same-origin' })
        if (response.ok) {
          const text = await response.text()
          if (!stopped()) {
            setContent({ status: 'ready', file: { absolutePath: absolutePath(root, path), bytes: text.length, text, eof: true } })
          }
          return
        }
      }
      if (!stopped()) setContent({ status: 'error', reason: failureReason(t, path, result.error) })
    }).catch((error: unknown) => {
      if (!stopped()) setContent({ status: 'error', reason: failureReason(t, path, error as Error) })
    })
    return () => { controller.abort() }
  }, [copy, media, path, remote, root, sessionId, t, version])

  const [page, setPage] = useState<{ readonly html: string; readonly token: string } | null>(null)
  // The frame loads the built page from a `blob:` address rather than `srcdoc`: the browser parses it as a page load,
  // so a page of any size renders, where a very large `srcdoc` string draws nothing. The sandbox is the same either way.
  const [pageUrl, setPageUrl] = useState<string | null>(null)
  useEffect(() => {
    if (page === null) {
      setPageUrl(null)
      return undefined
    }
    const url = URL.createObjectURL(new Blob([page.html], { type: 'text/html' }))
    setPageUrl(url)
    return () => { URL.revokeObjectURL(url) }
  }, [page])
  // The text view's refusal (a file past its byte cap) says nothing about the rendered page, which reads the whole
  // document; it shows only once building the page has failed too.
  const [pageFailed, setPageFailed] = useState(false)
  // The spinner covers the frame until the frame's document has loaded, then fades.
  const [pageLoaded, setPageLoaded] = useState(false)
  const readAsset = useCallback(async (asset: string, signal: AbortSignal): Promise<Blob | undefined> => {
    const response = await fetch(workspaceFileUrl(sessionId, absolutePath(root, asset)), { signal, credentials: 'same-origin' })
    return response.ok ? response.blob() : undefined
  }, [root, sessionId])
  // The address the site's frame shows, as its page reports it; an app's routes change it without a new document.
  const [route, setRoute] = useState<string | null>(null)
  // What everyone can read of the site, while its owner has published it, and what the Publish button is doing.
  const [published, setPublished] = useState<PublishedPage | null>(null)
  const [publishOpen, setPublishOpen] = useState(false)
  const [shareOpen, setShareOpen] = useState(false)
  const shareLinks = useShareLinks()
  // The Host's answer for this page and when it was asked for, until the frame's first request for a grant takes the
  // one that came with it.
  const siteAnswer = useRef<{ readonly at: number; readonly answer: Promise<SitePage | null | undefined> } | null>(null)
  useEffect(() => {
    // The source view asks too, so the Publish button shows beside either view of a page.
    if (!isHtml || isFilm) return undefined
    const controller = new AbortController()
    setSitePage('pending')
    const asked = { at: Date.now(), answer: answeredSitePage(sessionId, path, controller.signal, () => {
      // The plain view shows while a failed request is repeated; a site found meanwhile stays.
      setSitePage(current => current === 'pending' ? null : current)
    }) }
    siteAnswer.current = asked
    void asked.answer.then((opened) => {
      if (controller.signal.aborted) return
      setSitePage(opened ?? null)
      setPublished(opened?.published ?? null)
      if (opened !== undefined && opened !== null) notePublished(sessionId, path, opened.published !== undefined)
    })
    return () => {
      controller.abort()
      if (siteAnswer.current === asked) siteAnswer.current = null
    }
  }, [isFilm, isHtml, path, sessionId])
  const takePublished = useCallback((copy: PublishedPage | null) => {
    setPublished(copy)
    notePublished(sessionId, path, copy !== null)
  }, [path, sessionId])
  // Another device of the account may have published, updated, renamed or unpublished the site since the Host last
  // answered, so the Host is asked again when the window comes back and when the Publish dialog opens.
  const askedAgain = useRef<AbortController | null>(null)
  /** Set once this browser cannot run the page's site, whose plain view then stays. */
  const unsupported = useRef(false)
  const askAgain = useCallback(() => {
    if (!isHtml || isFilm || sitePage === 'pending' || unsupported.current) return
    askedAgain.current?.abort()
    const controller = new AbortController()
    askedAgain.current = controller
    void openSitePage(sessionId, path, controller.signal).then((opened) => {
      if (controller.signal.aborted || opened === undefined || opened === null) return
      // The same site keeps its page object, so the frame is not loaded again for an answer that changes no address.
      setSitePage(current => current !== null && current !== 'pending' && current.origin === opened.origin && current.name === opened.name
        && (current.builds === undefined) === (opened.builds === undefined)
        ? current
        : opened)
      takePublished(opened.published ?? null)
    })
  }, [isFilm, isHtml, path, sessionId, sitePage, takePublished])
  useEffect(() => () => { askedAgain.current?.abort() }, [path, sessionId])
  // The Host reports a publish, rename or unpublish on any device as it learns of it; a report that arrives while the
  // page's first answer is on its way is followed up once that answer, which may be older, is here.
  const [reported, setReported] = useState(0)
  const followed = useRef(0)
  useEffect(() => watchPublished((changed) => {
    if (changed === undefined || changed === sessionId) setReported(count => count + 1)
  }), [sessionId])
  useEffect(() => {
    if (sitePage === 'pending' || followed.current === reported) return
    followed.current = reported
    askAgain()
  }, [askAgain, reported, sitePage])
  // A page whose file or folder had yet to arrive when it opened is asked for again as the file changes.
  const askedVersion = useRef(version)
  useEffect(() => {
    if (askedVersion.current === version) return
    askedVersion.current = version
    if (sitePage === null) askAgain()
  }, [askAgain, sitePage, version])
  useEffect(() => {
    const onFocus = (): void => { askAgain() }
    const onVisible = (): void => { if (document.visibilityState === 'visible') askAgain() }
    window.addEventListener('focus', onFocus)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.removeEventListener('focus', onFocus)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [askAgain])
  // Until the Host answers for this page, the label follows its registry as the page carried it and later answers.
  const shownPublished = sitePage === 'pending' ? knownPublished(sessionId, path) : published !== null
  useEffect(() => {
    if (!pageWanted || isFilm || sitePage !== null || content.status === 'loading') return undefined
    const controller = new AbortController()
    const token = randomUUID()
    setPageLoaded(false)
    // The text view reads one capped page of the file, and refuses a file past its byte cap; the rendered page reads
    // the whole document.
    const text = content.status === 'ready' ? content.file.text : undefined
    const whole = content.status === 'ready' && content.file.eof
      ? Promise.resolve(content.file.text)
      : readAsset(path, controller.signal).then(blob => blob?.text() ?? text)
    void whole.then(async (html) => {
      if (html === undefined) throw new Error('page unavailable')
      return previewDocument(html, path, readAsset, controller.signal, token)
    }).then((built) => {
      if (controller.signal.aborted) return
      setPageFailed(false)
      setPage({ html: built, token })
    }, () => {
      if (controller.signal.aborted) return
      // The failure screen stays while a retry runs, so the pane never blinks between the two.
      setPageFailed(text === undefined)
      if (text !== undefined) setPage({ html: text, token })
    })
    return () => { controller.abort() }
  }, [content, path, readAsset, pageWanted, isFilm, sitePage])

  // The rendered page's scripts load workspace files through the app while the frame shows it. A layout effect
  // listens before the frame's document can run its first script.
  const [frame, setFrame] = useState<HTMLIFrameElement | null>(null)
  useLayoutEffect(() => {
    if (frame === null || page === null) return undefined
    const controller = new AbortController()
    serveFrameFiles(frame, path, readAsset, page.token, controller.signal, (target) => { void onNavigate(target) })
    return () => { controller.abort() }
  }, [frame, onNavigate, page, path, readAsset])

  // The preview site's frame asks for the reader's grant, reports the page it loaded and the links pressed in it,
  // and says when this browser cannot run it. Only the site's own origin, from this frame, is answered.
  // The site's actions show with the rest of the row, before the Host has answered for this page.
  const siteActions = isHtml && !isFilm && (sitePage === 'pending' ? mayServeSites() : sitePage !== null)
  // Any file on this device shares as a public link where the message share plugin runs, and any page the Host serves,
  // which may have no file here: a phone app's is its build. A file that exists only as its stored copy has nothing
  // here to read.
  const shareable = shareLinks !== undefined && !isFilm
    && (onDevice !== false || liveSite !== null || (sitePage === 'pending' && siteActions))
  // An app with no page file opens elsewhere as its built page, and the file manager shows its folder.
  const held = onDevice === false ? liveSite?.held : undefined
  // No answer of the Host moves the bar's controls: each keeps its place while the file stays open.
  const kept = useBarPlaces(`${sessionId}\u0000${path}`, {
    view: isHtml ? !sourceless || phoneMain !== null : phonePage !== null,
    openWith: !nativeKnown || (canOpenNative && (onDevice !== false || held !== undefined)),
    // A Host without a desktop, such as hosted Web, opens a page in a tab of the reader's browser instead.
    browser: nativeKnown && !canOpenNative && isHtml && !isFilm,
    share: shareable,
    // A phone app's code puts the app on a phone too, as its preview does.
    publish: siteActions || phonePage !== null,
  }, nativeKnown && onDevice !== undefined && (media || content.status !== 'loading')
    && (!isHtml || isFilm || sitePage !== 'pending') && (!sourceless || phoneMain !== undefined))
  // A file that did not open keeps only the controls that still do something; no empty places wait for the others.
  const failure = !media && content.status === 'error' && liveSite === null && (!isHtml || pageFailed || !showPreview) ? content.reason : null
  const places = failure === null ? kept : {
    view: 'none', browser: 'none', publish: 'none',
    openWith: !failure.lost && onDevice === true ? kept.openWith : 'none',
    share: !failure.lost && onDevice === true ? kept.share : 'none',
  } as const
  const failureScreen = failure === null ? null : <FileFailure reason={failure} name={name} t={t} onRetry={onRefresh} />
  const shareButton = places.share === 'none' ? null : places.share === 'held' ? <span className={css.heldPlace} aria-hidden /> : (
    <Tooltip label={t('share.tooltip')} side="top" anchor="icon">
      <button type="button" className={clsx(css.iconButton, css.lightButton, css.shareButton)} aria-label={t('share.tooltip')} onClick={() => { setShareOpen(true) }}>
        <IconLucideShare2 />
      </button>
    </Tooltip>
  )
  useLayoutEffect(() => {
    if (frame === null || liveSite === null) return undefined
    const controller = new AbortController()
    window.addEventListener('message', (event: MessageEvent<unknown>) => {
      if (event.origin !== liveSite.origin || event.source !== frame.contentWindow) return
      const data = event.data as Record<string, unknown> | null
      if (data === null || typeof data !== 'object') return
      const kind = data[SITE_CHANNEL]
      if (kind === 'ready' || kind === 'route') {
        if (kind === 'ready') setPageLoaded(true)
        if (typeof data.path === 'string') setRoute(data.path)
      } else if (kind === 'unsupported') {
        unsupported.current = true
        setSitePage(null)
      } else if (kind === 'navigate' && typeof data.path === 'string') {
        const target = sitePagePath(data.path)
        // The site's root is the page's folder, so a page of the site lies inside that folder.
        const folder = path.slice(0, Math.max(path.lastIndexOf('/'), 0))
        if (target !== undefined) void onNavigate(folder === '' ? target : `${folder}/${target}`)
      } else if (kind === 'grant') {
        // The grant that came with the address answers a first request made promptly; a later one, such as from a
        // page whose credential lapsed while it showed, and every request after the first fetch their own.
        const held = siteAnswer.current
        siteAnswer.current = null
        const gone = new AbortController()
        const answer = held !== null && Date.now() - held.at < GRANT_PROMPT_MS
          ? held.answer
          : answeredSitePage(sessionId, path, gone.signal, () => { if (!frame.isConnected) gone.abort() })
        // The frame is answered for as long as it is on the page. The Host's answer also changes the site this effect
        // listens for, so the effect may have ended by now; a reply held back for that would leave the frame's entry
        // document waiting for good. The reply names the origin it is for, and a frame showing another one drops it.
        void answer.then((opened) => {
          if (!frame.isConnected) return
          frame.contentWindow?.postMessage(
            opened === undefined || opened === null ? { [SITE_CHANNEL]: 'refused' } : { [SITE_CHANNEL]: 'grant', grant: opened.grant },
            opened?.origin ?? liveSite.origin,
          )
        })
      }
    }, { signal: controller.signal })
    return () => { controller.abort() }
  }, [frame, liveSite, onNavigate, path, sessionId])
  // A served app's page is its last build, so a new build loads it again like a change to the file; a plain page loads
  // again when a file its folder serves changes. An app on its dev server reloads itself.
  useEffect(() => {
    const folder = path.slice(0, path.lastIndexOf('/') + 1)
    onBuilds(liveSite?.builds?.map(page => `${folder}${page}`) ?? [], liveSite !== null && !liveSite.app ? folder : null)
    return () => { onBuilds([], null) }
  }, [liveSite, onBuilds, path])
  // Once the packages of an app another device made are installed, its dev server takes over from its last build, at
  // the same address.
  const servedBuild = useRef<string | null>(null)
  useEffect(() => {
    if (liveSite === null || sitePage === 'pending') return
    const before = servedBuild.current
    servedBuild.current = liveSite.builds === undefined ? null : liveSite.origin
    if (before !== liveSite.origin || liveSite.builds !== undefined || frame === null) return
    frame.src = route === null ? liveSite.url : new URL(route, liveSite.origin).href
  }, [frame, liveSite, route, sitePage])

  // A change to the file loads the site's page again; the first render already shows the current file.
  const shownVersion = useRef(version)
  useEffect(() => {
    if (shownVersion.current === version) return
    shownVersion.current = version
    if (frame === null || liveSite === null) return
    // An app reloads the route it shows; a page reloads its address.
    frame.src = liveSite.app && route !== null ? new URL(route, liveSite.origin).href : liveSite.url
  }, [frame, liveSite, route, version])

  const lightboxLabels = useMemo<ImageLightboxLabels>(() => ({
    dialog: t('image.preview'),
    close: t('image.closePreview'),
    previous: t('image.previous'),
    next: t('image.next'),
    download: t('image.download'),
    info: t('image.info'),
    infoType: t('image.infoType'),
    infoSize: t('image.infoSize'),
    infoName: t('image.infoName'),
    unknown: t('image.infoUnknown'),
    megabytes: value => t('image.megabytes', { value }),
  }), [t])

  const labels = useMemo<MarkdownLabels>(() => ({
    code: { copyLabel: t('code.copy'), copiedLabel: t('code.copied') },
    footnotes: t('markdown.footnotes'),
    imageUnavailable: t('markdown.imageUnavailable'),
  }), [t])

  // A text file's source shows in the code view, which keeps its own place while the rendered page is on screen.
  const showCode = !media && content.status === 'ready' && kind !== 'markdown'

  // The text the editor shows: the file as first opened, then each version from disk the autosaver lets through.
  const [shown, setShown] = useState<{ readonly text: string; readonly loads: number } | null>(null)
  const show = useCallback((text: string) => { setShown(current => ({ text, loads: (current?.loads ?? 0) + 1 })) }, [])
  const [saveState, setSaveState] = useState<SaveState>({ kind: 'saved' })
  // Closing the save dialog leaves the decision for later; the next ⌘S, or a new conflict, asks again.
  const [saveDialogDismissed, setSaveDialogDismissed] = useState(false)
  useEffect(() => { setSaveDialogDismissed(false) }, [saveState])
  const editor = useRef<CodeViewHandle | null>(null)
  const autosave = useRef<Autosave | null>(null)
  // Wrapping and line numbers, switched from the source view's right-click menu beside the edit actions, and kept for
  // the next file opened. Inside the desktop shell the menu is native and the shell runs the edit actions; in a browser
  // the pane draws the same rows and runs them on the editor.
  const [layout, setLayout] = useState<SourceLayout>(savedSourceLayout)
  const [sourceMenu, setSourceMenu] = useState<SourceMenuAt | null>(null)
  const chooseSourceRow = useCallback((id: string | null) => {
    setSourceMenu(null)
    if (id === null) return
    const row = sourceMenu?.rows.find(entry => entry.type === 'row' && entry.id === id)
    if (row?.type === 'row' && row.role !== undefined) {
      editor.current?.edit(row.role)
      return
    }
    setLayout((current) => {
      const next = switchedLayout(current, id)
      saveSourceLayout(next)
      return next
    })
  }, [sourceMenu])
  const openSourceMenu = useCallback((event: ReactMouseEvent<HTMLDivElement>) => {
    const handle = editor.current
    if (handle === null) return
    event.preventDefault()
    const rows = sourceMenuRows(layout, handle.editState(), t)
    const native = desktopSourceMenu()
    if (native === undefined) {
      setSourceMenu({ x: event.clientX, y: event.clientY, rows })
      return
    }
    // The shell runs a chosen edit action itself and answers null; an option comes back by its id.
    void native.show(rows).then((id) => {
      if (id === null) return
      setLayout((current) => {
        const next = switchedLayout(current, id)
        saveSourceLayout(next)
        return next
      })
    }, () => undefined)
  }, [layout, t])
  const doc = content.status === 'ready' ? content.doc : undefined
  const markLabels = useMemo(() => ({ keep: t('change.keep'), revert: t('change.revert') }), [t])

  // A file that opened with shortened lines then loads whole, its long lines split into pieces the view can draw, so
  // the source view shows every character of it.
  const [whole, setWhole] = useState<SplitText | null>(null)
  const shortened = (doc?.clipped.length ?? 0) > 0
  useEffect(() => {
    setWhole(null)
    if (!shortened) return undefined
    const controller = new AbortController()
    void fetch(workspaceFileUrl(sessionId, absolutePath(root, path)), { signal: controller.signal, credentials: 'same-origin' })
      .then(response => response.ok ? response.text() : undefined)
      .then((text) => {
        if (text !== undefined && !controller.signal.aborted) setWhole(splitLongLines(text, LINE_PIECE_CHARS))
      }, () => undefined)
    return () => { controller.abort() }
  }, [path, root, sessionId, shortened, version])

  // Earlier versions: the History button opens a dialog listing them, with the changes since the chosen one and
  // Restore. A review asked for this file opens it on the version kept before the agent's latest change.
  const [historyDialog, setHistoryDialog] = useState<{ readonly prefer: 'latest' | 'agent' } | null>(null)
  const [versionsOpen, setVersionsOpen] = useState(false)
  // Close, Reload, the tree toggle, Download and Earlier versions sit, in that order, in one menu under the bar's
  // options button.
  const [optionsOpen, setOptionsOpen] = useState(false)
  const reviewed = useRef(false)
  useEffect(() => {
    if (doc === undefined || reviewed.current || takeReview?.(path) !== true) return
    reviewed.current = true
    setHistoryDialog({ prefer: 'agent' })
  }, [doc, path, takeReview])
  const loadedText = content.status === 'ready' ? content.file.text : null
  useEffect(() => {
    if (doc === undefined || loadedText === null) return
    const saver = autosave.current
    if (saver === null) {
      autosave.current = createAutosave({
        base: doc.version,
        delayMs: AUTOSAVE_DELAY_MS,
        read: () => editor.current?.text() ?? loadedText,
        save: async (text, base): Promise<SaveOutcome> => {
          const saved = await remote.workspaceFiles.write(sessionId as SessionId, path, text, base, new AbortController().signal)
          if (saved.ok) return { kind: 'saved', version: saved.value.version }
          if (saved.error.code === 'workspace-file/conflict') return { kind: 'conflict', version: saved.error.details.version }
          return { kind: 'failed', message: failureLine(t, saved.error.code, saved.error.message) }
        },
        onState: setSaveState,
      })
      show(loadedText)
      return
    }
    if (saver.external(doc.version) === 'replace') show(loadedText)
  }, [doc, loadedText, path, remote, sessionId, show, t])
  // Closing or leaving the file saves what is unsaved, then stops the timer.
  useEffect(() => () => {
    const saver = autosave.current
    autosave.current = null
    if (saver === null) return
    void saver.flush().finally(() => { saver.dispose() })
  }, [])
  useEffect(() => { onUnsaved(saveState.kind !== 'saved') }, [onUnsaved, saveState])
  useEffect(() => () => { onUnsaved(false) }, [onUnsaved])

  const rootName = root === null ? '' : basename(root.replace(/\/+$/, ''))
  // A file inside the workspace reads from the workspace's name, however it was opened; one outside reads its own path.
  const crumbPath = inWorkspace(path, root)
  const absolute = absolutePath(root, path)
  // A file opened before its folder was listed keeps the plain URL, so its bytes load once; a listed file follows its
  // stamp, which changes with its bytes.
  const [stampedAtOpen] = useState(stamp !== undefined)
  const mediaSrc = copy ?? workspaceFileUrl(sessionId, absolute, false, stampedAtOpen ? stamp : undefined)
  // A stored copy plays without the workspace root; a workspace path waits for the root it resolves against.
  const mediaReady = copy !== undefined || root !== null
  // The file manager and other applications open the file where it is on this device.
  const nativePath = devicePath ?? absolute

  // An HTML file's three views: the running page, the source with the folder tree beside it, and the source alone.
  const viewLabel = phonePage === null && (showPreview || sourceless) ? t('file.source') : t('file.preview')
  // Both words lie on one another, so the button is as wide as the longer one and a publish moves nothing beside it.
  const phone = liveSite?.phone !== undefined
  // A phone app is installed, not visited, so its buttons put it on a phone and in the stores; Share links to its web
  // version. Its code and its preview have the same ones, for the one app.
  const installed = phone ? path : phonePage
  const installedName = capitalised(basename(appFolderOf(folderOfPath(installed ?? ''))) || (liveSite?.name ?? basename(root ?? '')))
  const publishLabel = installed !== null ? t('install.install') : (
    <span className={css.publishWords}>
      <span aria-hidden={shownPublished || undefined}>{t('publish.publish')}</span>
      <span aria-hidden={!shownPublished || undefined}>{t('publish.published')}</span>
    </span>
  )
  // The site's own index page reads "Homepage", and its address `/` shows under the pointer and while typing.
  const app = liveSite?.app === true
  const home = app ? (route ?? '/') === '/' : sitePath(site, path) === '/index.html'
  const shownPath = home ? '/' : app ? route ?? '/' : sitePath(site, path)
  const [typed, setTyped] = useState(shownPath)
  // The site's addresses, read when the pill opens; what is typed there narrows them.
  const [routesOpen, setRoutesOpen] = useState(false)
  const [routes, setRoutes] = useState<SiteRoutes | null>(null)
  useEffect(() => {
    if (!routesOpen || liveSite === null) return undefined
    const controller = new AbortController()
    void siteRoutes(sessionId, path, controller.signal).then((found) => { if (found !== undefined) setRoutes(found) })
    return () => { controller.abort() }
  }, [liveSite, path, routesOpen, sessionId])
  const query = typed === shownPath ? '' : typed.trim().toLowerCase()
  const routeItems = (routes?.routes ?? []).filter(address => address.toLowerCase().includes(query))
    .map(address => ({ id: address, label: address }))
  /** Open an address of the site: an app's route in the frame, a page's file in the pane. */
  const openAddress = (typedAddress: string): void => {
    setRoutesOpen(false)
    if (app) {
      const address = `/${typedAddress.trim().replace(/^\/+/, '')}`
      if (frame === null || address === shownPath) { setTyped(shownPath); return }
      frame.src = new URL(address, liveSite.origin).href
      setRoute(address)
      return
    }
    const page = pageOf(site, typedAddress)
    if (page === undefined || page === path) setTyped(shownPath)
    else void onNavigate(page).then((opened) => { if (!opened) setTyped(shownPath) })
  }
  // Each reload turns the pill's refresh icon once more, a full turn eased out.
  const [reloads, setReloads] = useState(0)
  // A phone app's controls stand in the address pill; the phone draws what they set.
  const phoneControls = usePhoneControls({ devices: liveSite?.phone?.devices === true ? devices : undefined, sessionId, path, t })
  const [phoneTools, setPhoneTools] = useState<HTMLElement | null>(null)
  const phoneToolsFades = useStripFades(phoneTools)
  const reloadButton = (
    <Tooltip label={t('view.reloadPage')} side="top" anchor="icon">
      <button
        type="button"
        className={css.siteReload}
        aria-label={t('view.reloadPage')}
        onClick={() => { setReloads(count => count + 1); onRefresh() }}
      >
        <span className={css.siteReloadTurn} style={{ transform: `rotate(${reloads * 360}deg)` }}>
          <IconLucideRefreshCw />
        </span>
      </button>
    </Tooltip>
  )
  useEffect(() => { setTyped(shownPath) }, [shownPath])
  // The options menu, drawn as a list glyph, sits after Share on every file.
  const optionsMenu = (
    <Menu
      open={optionsOpen}
      portal
      align="end"
      onClose={() => { setOptionsOpen(false) }}
      items={[
        { id: 'close', label: t('file.close'), icon: <IconLucideX /> },
        // A page reloads from its path pill's refresh button instead.
        ...media || isHtml ? [] : [{ id: 'reload', label: t('file.refresh'), icon: <IconLucideRefreshCw /> }],
        ...canDock && !showPreview ? [{
          id: 'tree',
          label: treeVisible ? t('tree.hide') : t('tree.show'),
          icon: treeVisible ? <IconLucideListIndentDecrease /> : <IconLucideListIndentIncrease />,
        }] : [],
        // An app's page stands for the whole app, so its menu saves the app's source rather than the one file.
        app
          ? { id: 'source', label: t('file.downloadSource'), icon: <IconLucideArrowDownToLine /> }
          : {
            id: 'download',
            label: t('file.downloadFile'),
            icon: <IconLucideArrowDownToLine />,
            ...(onDevice === false ? copy === undefined : root === null) ? { disabled: true } : {},
          },
        // An app's page lists the earlier versions of the whole app, which a turn's commands change without the file tools.
        ...app
          ? [{ id: 'versions', label: t('history.open'), icon: <IconLucideHistory /> }]
          : showCode && doc !== undefined ? [{ id: 'history', label: t('history.open'), icon: <IconLucideHistory /> }] : [],
      ]}
      onSelect={(id) => {
        setOptionsOpen(false)
        if (id === 'close') onClose()
        else if (id === 'reload') onRefresh()
        else if (id === 'tree') onToggleTree()
        else if (id === 'history') setHistoryDialog({ prefer: 'latest' })
        else if (id === 'versions') setVersionsOpen(true)
        else if (id === 'download') {
          if (onDevice === false && copy !== undefined) saveCopy(copy, name)
          else downloadWorkspaceFile(sessionId, nativePath)
        } else if (id === 'source') {
          void downloadSiteSource(sessionId, path).then((saved) => {
            if (!saved) console.error(`ui-sidebar-files: the Host refused the source of ${path}`)
          }, (error: unknown) => { console.error('ui-sidebar-files: downloading the source failed', error) })
        }
      }}
      anchor={(
        // The open menu replaces the bubble, which would otherwise cover its first item.
        <Tooltip label={t('file.options')} side="top" anchor="icon" disabled={optionsOpen}>
          <button
            type="button"
            className={clsx(css.iconButton, css.lightButton)}
            aria-label={t('file.options')}
            aria-haspopup="menu"
            aria-expanded={optionsOpen}
            onClick={() => { setOptionsOpen(open => !open) }}
          >
            <IconLucideList />
          </button>
        </Tooltip>
      )}
    />
  )
  return (
    <div className={css.file} data-file-view={view}>
      <div className={css.fileBar} data-phone-app={places.publish === 'shown' && installed !== null ? '' : undefined}>
        {isHtml ? (
          <>
            <Menu
              open={routesOpen && routeItems.length > 0}
              portal
              items={routeItems}
              selectedId={shownPath}
              onSelect={openAddress}
              onClose={() => { setRoutesOpen(false); setTyped(shownPath) }}
              {...css.siteRoutes === undefined ? {} : { className: css.siteRoutes }}
              anchor={(
                <form
                  className={css.sitePath}
                  data-home={home || undefined}
                  onSubmit={(event) => {
                    event.preventDefault()
                    openAddress(typed)
                  }}
                >
                  {!phone && reloadButton}
                  {/* A phone app has no addresses to type: its controls take the pill, and scroll in a narrow pane. */}
                  {phone && (
                    <span ref={setPhoneTools} className={clsx(css.sitePhoneTools, phoneToolsFades)}>
                      {reloadButton}
                      {phoneControls.tools}
                    </span>
                  )}
                  {!phone && home && <span className={css.siteHome} aria-hidden>{t('view.homepage')}</span>}
                  {!phone && <input
                    className={css.sitePathInput}
                    value={typed}
                    aria-label={t('view.path')}
                    spellCheck={false}
                    onFocus={(event) => { event.currentTarget.select(); if (liveSite !== null) setRoutesOpen(true) }}
                    onClick={() => { if (liveSite !== null) setRoutesOpen(true) }}
                    onChange={(event) => { setTyped(event.target.value) }}
                    // While the address list is open, a press on one of its rows takes the focus; the list resets the text.
                    onBlur={() => { if (!routesOpen) setTyped(shownPath) }}
                    onKeyDown={(event) => {
                      if (event.key === 'Escape') { setRoutesOpen(false); setTyped(shownPath); event.currentTarget.blur() }
                    }}
                  />}
                </form>
              )}
            />
          </>
        ) : (
          <Crumbs
            rootName={crumbPath === null ? '' : rootName}
            path={crumbPath ?? path}
            current={null}
            onFolder={onReveal}
          />
        )}
        {/* Shows the view a press switches to: the rendered page from the source, the source from the page. */}
        {places.view === 'shown' && (
          <Tooltip label={viewLabel} side="top" anchor="icon">
            <button
              type="button"
              className={clsx(css.iconButton, css.lightButton)}
              aria-label={viewLabel}
              onClick={() => {
                if (phonePage !== null) onAppPreview(phonePage)
                else if (!sourceless) onHtmlView(showPreview ? 'source' : 'preview')
                else if (typeof phoneMain === 'string') onAppCode(phoneMain)
              }}
            >
              {viewLabel === t('file.source') ? <IconLucideCode /> : <IconLucideTvMinimalPlay />}
            </button>
          </Tooltip>
        )}
        {places.view === 'held' && <span className={css.heldPlace} aria-hidden />}
        {/* One split button from the first render: it waits with its spinner until the Host has said where the file opens. */}
        {places.openWith === 'shown' && (
          <OpenWithButton
            path={held === undefined ? nativePath : held.page ?? held.folder}
            remote={remote}
            t={t}
            ready={nativeKnown && (onDevice === true || held !== undefined)}
            {...held === undefined ? {} : { folder: held.folder }}
            {...liveSite === null ? {} : { site: { sessionId, path } }}
          />
        )}
        {/* With the browser's own control known, Open with was never this file's, and its place goes to that control. */}
        {places.openWith === 'held' && places.browser === 'none' && <span className={css.heldOpenWith} aria-hidden />}
        {places.browser === 'shown' && (
          <Tooltip label={t('file.openInBrowser')} side="top" anchor="icon">
            <button
              type="button"
              className={clsx(css.iconButton, css.openInBrowser)}
              aria-label={t('file.openInBrowser')}
              disabled={page === null && liveSite === null}
              onClick={() => {
                if (liveSite !== null) void openSiteTab(sessionId, path)
                else if (page !== null) openPreviewTab(page.html, path, page.token, name, readAsset)
              }}
            >
              <IconLucideGlobe />
            </button>
          </Tooltip>
        )}
        {places.browser === 'held' && <span className={css.heldPlace} aria-hidden />}
        {/* Where the Host serves the file's folder as a site of its own, its owner can invite people to it. */}
        {shareOpen && <ShareDialog sessionId={sessionId} path={path} onClose={() => { setShareOpen(false) }} />}
        {versionsOpen && (
          <AppVersionsDialog
            sessionId={sessionId}
            path={path}
            name={path.split('/').slice(0, -1).pop() ?? name}
            markLabels={markLabels}
            t={t}
            onClose={() => { setVersionsOpen(false) }}
            onRestored={() => {
              setVersionsOpen(false)
              setReloads(count => count + 1)
              onRefresh()
            }}
          />
        )}
        {liveSite !== null && publishOpen && (
          <PublishDialog
            site={liveSite}
            published={published}
            sessionId={sessionId}
            path={path}
            t={t}
            onSite={setSitePage}
            onPublished={takePublished}
            onClose={() => { setPublishOpen(false) }}
          />
        )}
        {/* Every file's bar ends the same way, so switching between a page and its code moves nothing. */}
        {shareButton}
        {optionsMenu}
        {places.publish === 'shown' && installed !== null && (
          <>
            <LaunchButton key={`launch:${installed}`} sessionId={sessionId} path={installed} name={installedName} draft={draft} t={t} />
            <InstallButton key={`install:${installed}`} sessionId={sessionId} path={installed} name={installedName} t={t} />
          </>
        )}
        {places.publish === 'shown' && installed === null && (
          <Tooltip label={t('publish.tooltip')} side="top" anchor="icon">
            <Button variant="primary" size="sm" className={css.publish} onClick={() => { setPublishOpen(true); askAgain() }}>
              {publishLabel}
            </Button>
          </Tooltip>
        )}
        {places.publish === 'held' && (
          <Button variant="primary" size="sm" className={clsx(css.publish, css.heldControl)} aria-hidden disabled>{publishLabel}</Button>
        )}
      </div>
      {showFilm && (
        <div className={css.scrollFrame}>
          <div className={css.fileBody}>
            <div className={css.videoFrame}>
              <VideoPlayer
                src={workspaceFileUrl(sessionId, filmOfFolder(folderOfPath(absolute)))}
                label={name}
                saveName={basename(filmOfFolder(folderOfPath(absolute)))}
                labels={videoPlayerLabels(t)}
                onError={() => { setFilmMissing(true) }}
              />
            </div>
          </div>
        </div>
      )}
      {pageWanted && !isFilm && (
        failureScreen !== null
          ? <div className={css.previewStage} hidden={!showPreview}>{failureScreen}</div>
          : (
            <div className={css.previewStage} hidden={!showPreview}>
              {liveSite?.phone !== undefined && (
                <PhoneFrame
                  site={liveSite}
                  title={name}
                  frame={frame}
                  setFrame={setFrame}
                  loaded={pageLoaded}
                  controls={phoneControls}
                />
              )}
              {liveSite !== null && liveSite.phone === undefined && (
                // The site's page says when it is ready; its first load may be the site's entry document.
                <iframe
                  ref={setFrame}
                  className={css.preview}
                  sandbox={SITE_SANDBOX}
                  src={liveSite.url}
                  title={name}
                />
              )}
              {liveSite === null && pageUrl !== null && (
                <iframe
                  ref={setFrame}
                  className={css.preview}
                  sandbox="allow-scripts"
                  src={pageUrl}
                  title={name}
                  onLoad={() => { setPageLoaded(true) }}
                />
              )}
              <div
                className={css.previewLoader}
                data-loaded={pageLoaded || undefined}
                role="status"
                aria-label={t('file.rendering')}
                aria-hidden={pageLoaded || undefined}
              >
                <Spinner />
              </div>
            </div>
          )
      )}
      <div className={css.scrollFrame} hidden={showPreview}>
        {(media ? !mediaReady && kind !== 'image' : content.status === 'loading') && (
          <div className={css.previewLoader} role="status" aria-label={t('loading')}>
            <Spinner />
          </div>
        )}
        {!showPreview && failureScreen}
        {showCode && (
          <>
            {saveState.kind !== 'saved' && saveState.kind !== 'dirty' && saveState.kind !== 'saving' && !saveDialogDismissed && (
              <SaveDialog
                state={saveState}
                name={name}
                t={t}
                onDismiss={() => { setSaveDialogDismissed(true) }}
                onUseTheirs={() => {
                  if (doc === undefined || loadedText === null) return
                  autosave.current?.reloaded(doc.version)
                  show(loadedText)
                }}
                onKeepMine={() => { void autosave.current?.keepMine() }}
                onRetry={() => { void autosave.current?.flush() }}
                onDiscard={onClose}
              />
            )}
            {historyDialog !== null && (
              <HistoryDialog
                sessionId={sessionId}
                path={path}
                name={name}
                current={editor.current?.text() ?? content.file.text}
                prefer={historyDialog.prefer}
                writable={doc?.writable === true}
                remote={remote}
                markLabels={markLabels}
                t={t}
                onClose={() => { setHistoryDialog(null) }}
                onRestore={(text) => {
                  editor.current?.replace(text)
                  setHistoryDialog(null)
                }}
              />
            )}
            <CodeView
              key={whole === null ? 'view' : 'whole'}
              numberOf={whole?.numberOf}
              baseline={null}
              text={whole?.text ?? shown?.text ?? content.file.text}
              loads={shown?.loads ?? 0}
              name={name}
              visible={!showPreview}
              label={name}
              editable={doc?.writable === true}
              markLabels={markLabels}
              showLineNumbers={layout.showLineNumbers}
              wrapLines={layout.wrapLines}
              onContextMenu={openSourceMenu}
              clipped={whole === null ? doc?.clipped ?? NO_CLIPPED_LINES : NO_CLIPPED_LINES}
              onEdited={() => { autosave.current?.edited() }}
              onSaveNow={() => {
                setSaveDialogDismissed(false)
                void autosave.current?.flush()
              }}
              onReady={(handle) => { editor.current = handle }}
            />
            {sourceMenu !== null && (
              <Menu
                open
                onClose={() => { setSourceMenu(null) }}
                items={sourceMenu.rows.map((row, index): MenuEntry => row.type === 'separator'
                  ? { type: 'separator', id: `separator-${String(index)}` }
                  : { id: row.id, label: row.label, ...row.enabled === false ? { disabled: true } : {} })}
                selectedIds={sourceMenu.rows.flatMap(row => row.type === 'row' && row.checked === true ? [row.id] : [])}
                onSelect={chooseSourceRow}
                portal
                getAnchorRect={() => new DOMRect(sourceMenu.x, sourceMenu.y, 0, 0)}
                anchor={<span />}
              />
            )}
          </>
        )}
        <div className={clsx(css.fileBody, kind === 'markdown' && css.fileBodyProse, kind === 'image' && css.fileBodyImage)} hidden={showCode}>
          {kind === 'image' && (
            <button
              type="button"
              className={css.imageOpen}
              aria-label={t('image.preview')}
              disabled={!mediaReady}
              onClick={() => { setEnlarged(path) }}
            >
              <PaneImage key={mediaSrc} src={mediaReady ? mediaSrc : undefined} alt={name} loadingLabel={t('loading')} />
            </button>
          )}
          {kind === 'image' && mediaReady && enlarged === path && (
            <ImageLightbox
              images={[{ src: mediaSrc, alt: name, name }]}
              index={0}
              labels={lightboxLabels}
              onClose={() => { setEnlarged(null) }}
            />
          )}
          {kind === 'video' && mediaReady && (
            <div className={css.videoFrame}>
              <VideoPlayer src={mediaSrc} label={name} saveName={name} labels={videoPlayerLabels(t)} />
            </div>
          )}
          {kind === 'audio' && mediaReady && (
            <audio className={css.audio} src={mediaSrc} controls preload="metadata" aria-label={name} />
          )}
          {!media && content.status === 'ready' && kind === 'markdown' && (
            <>
              <MarkdownText text={content.file.text} labels={labels} animation={false} />
              {!content.file.eof && <div className={css.note}>{t('file.truncated')}</div>}
            </>
          )}
        </div>
      </div>
    </div>
  )
}
