/** Registers the file explorer as a right sidebar content kind. */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
// Type-only: pulls the Remote Context merge (ctx.remote) and its forwarded `workspace-files/explorer` request.
import type {} from '@aeven/api-remotes/client'
// Type-only: pulls the session client's Context merge (ctx.sessions).
import type {} from '@aeven/api-session-controller/client'
import type { SessionId } from '@aeven/api-remotes/client'
// Type-only: pulls the per-session conversation service merge (input.for).
import type {} from '@aeven/client-ui-conversation/client'
// Type-only: pulls the locale plugin's Context merge (ctx.locale).
import type {} from '@aeven/client-locale/client'
// Type-only: pulls the content registry's Context merge (ctx.sidebarContent).
import type {} from '@aeven/client-ui-sidebar-select/client'
// Type-only: pulls the renderer-owned slots service.
import type {} from '@aeven/client-ui-renderer/client'
// Type-only: the `shell.overlay` declaration and its root-scope props.
import type {} from '@aeven/client-ui-layout/client'
import { createSnapshotStore } from '@aeven/client-store'
import type { SidebarContentPaneProps } from '@aeven/client-ui-sidebar-select/client'
import { createElement, useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import { openTarget, showsPath, type FilesPill } from './open-target.ts'
import { FilesPane, type ShownView } from './FilesPane.tsx'
import { forget } from './memory.ts'
import { pointAtPath } from './point.ts'
import { answerExplorer, latestStatus, type ExplorerPaneControl } from './explorer.ts'
import type { PhoneAppWindow, WorkspaceExplorerWindowId } from '@aeven/api-workspace-files/types'
import { randomUUID } from '@aeven/util-crypto'
import { canPreviewFile, workspaceFileUrl, type FilePreview } from './open-with.tsx'
import { MissingFileDialog, type MissingFileDialogInjected } from './MissingFileDialog.tsx'
import {
  knownSitePage, notePublished, openSiteInApplication, openSiteTab, prepareSitePage, recheckPublished, startAppAhead, takePublishedSites,
} from './app-preview.ts'
import { en, es, zh, type SidebarFilesKey } from './locales.ts'
import { phoneDeviceAccess, type PhoneDeviceAccess } from './PhoneFrame.tsx'
import { setShareLinks } from './ShareDialog.tsx'

export type { FilesPaneProps } from './FilesPane.tsx'
export type { SidebarFilesKey } from './locales.ts'

/**
 * What opening a file through `ctx.sidebarFiles` did: `shown` in the Files sidebar; `external` nothing, for a
 * document or other binary file the sidebar has no viewer for, which the caller opens another way; `missing` showed
 * the dialog that tells the reader the file is neither here nor stored.
 */
export type FileOpened = 'shown' | 'external' | 'missing'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Open a workspace file in the session's Files sidebar. */
    sidebarFiles: {
      /**
       * Focus the file’s existing Files pane, or open a new pane.
       * @param sessionId - Session owning the workspace.
       * @param path - Workspace-relative or absolute file path.
       * @param copy - URL of the file's stored copy, for a file this Host may not hold: an image, video, or audio file
       * plays from it, and a text file or page whose path holds no file is read from it.
       * @returns What the open did; see {@link FileOpened}.
       */
      open(sessionId: SessionId, path: string, copy?: string): Promise<FileOpened>
      /**
       * The URL of one workspace file's bytes, served only for a Session of the signed-in account.
       * @param sessionId - Session owning the workspace.
       * @param path - Workspace-relative or absolute file path.
       * @param download - Whether the browser saves the file instead of showing it.
       * @returns The absolute URL on this app's origin.
       */
      fileUrl(sessionId: SessionId, path: string, download?: boolean): string
      /**
       * Open a file in the source view with the agent's latest changes marked against the version before them.
       * @param sessionId - Session owning the workspace.
       * @param path - Workspace-relative or absolute file path.
       * @returns What the open did; see {@link FileOpened}.
       */
      review(sessionId: SessionId, path: string): Promise<FileOpened>
      /**
       * Open an app's code: a page in its source view, and a phone app's page as its main file with the folder tree
       * beside it, as the pane's source toggle shows them.
       * @param sessionId - Session owning the workspace.
       * @param path - Workspace-relative or absolute path of the app's page.
       * @returns What the open did; see {@link FileOpened}.
       */
      source(sessionId: SessionId, path: string): Promise<FileOpened>
      /**
       * How a mounted Files pill of the session shows a page now: running, or as its code, which for a phone app is
       * any of its files.
       * @param sessionId - Session owning the workspace.
       * @param path - Workspace-relative or absolute path of the page.
       * @returns `page` or `source` while a pill shows it, undefined while none does.
       */
      view(sessionId: SessionId, path: string): 'page' | 'source' | undefined
      /**
       * Tell the reader, in a dialog, that a file is neither here nor stored, for a surface that knows so without
       * opening it, such as a card of a file another device holds.
       * @param path - Workspace-relative or absolute file path; the dialog names its last segment.
       */
      showMissing(path: string): void
      /**
       * Whether a mounted Files pill of the session shows the file now, or, for a phone app's page, the app's code.
       * @param sessionId - Session owning the workspace.
       * @param path - Workspace-relative or absolute file path.
       * @returns true while a pill shows it.
       */
      shows(sessionId: SessionId, path: string): boolean
      /**
       * Call a listener whenever a Files pill opens or closes a file or unmounts, which can change `shows`.
       * @param listener - called with no arguments, after the change.
       * @returns the disposer that stops the calls.
       */
      subscribe(listener: () => void): () => void
    }
    /** The preview sites of workspace pages, present from the plugin's start, before any Files pane can mount. */
    sitePages: {
      /**
       * Ask the Host for a page's preview site ahead of the page's viewer, such as when the address the app loaded
       * from names the page, so the answer is on its way while the conversation loads. A path that names no page,
       * and a Host that serves no sites, ask nothing.
       * @param sessionId - Session owning the workspace.
       * @param path - Workspace-relative or absolute file path.
       * @param published - Whether the caller already knows the page's site is published, so the toolbar renders Published on first paint.
       */
      prepare(sessionId: SessionId, path: string, published?: boolean): void
      /**
       * Open a page on its preview site in a new browser tab, or, in the desktop app, wherever the app opens
       * addresses. A Host that serves no site for the page opens nothing.
       * @param sessionId - Session owning the workspace.
       * @param path - Workspace-relative or absolute file path.
       * @returns whether the Host serves a site for the page.
       */
      view(sessionId: SessionId, path: string): Promise<boolean>
      /**
       * Open a page's preview address in a browser of the Host's desktop, as the Files pane's Open with does.
       * @param sessionId - Session owning the workspace.
       * @param path - Workspace-relative or absolute file path.
       * @param application - the browser, as the Host's file association query names it.
       * @returns true when the browser took the address; false when the application is not a browser, the Host opens
       * no addresses or serves no site, or the request fails.
       */
      openIn(sessionId: SessionId, path: string, application: string): Promise<boolean>
    }
  }
}

declare module '@aeven/client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Right sidebar file explorer copy. */
    sidebarFiles: SidebarFilesKey
  }
}

/** Dictionary namespace owned by this plugin. */
const NS = 'sidebarFiles'

/** Services required by the explorer plugin. */
export const inject = ['locale', 'slots']

/**
 * Registers the explorer pane for the `files` kind once the column's registry
 * and the `workspaceFiles` and `session` Remotes are present.
 * @param ctx - Client root context.
 */
export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en, es }), 'ui-sidebar-files: dictionaries')
  const t = ctx.locale.bind(NS)
  ctx.provide('sitePages', {
    prepare: (sessionId, path, published) => {
      if (published === true) notePublished(sessionId, path, true)
      prepareSitePage(sessionId, path)
    },
    view: async (sessionId, path) => await openSiteTab(sessionId, path),
    openIn: async (sessionId, path, application) => await openSiteInApplication(sessionId, path, application),
  })
  // The path of the file the missing-file dialog reports, or undefined while it is closed.
  const missing = createSnapshotStore<{ path: string | undefined }>({ path: undefined })
  const showMissing = (path: string): void => { missing.set({ path }) }
  ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay',
    id: 'missing-file',
    locale: NS,
    inject: (): MissingFileDialogInjected => ({
      hooks: { missing },
      close: () => { missing.set({ path: undefined }) },
    }),
  }, MissingFileDialog))
  // The Share dialog offers a public link where the message share plugin is mounted.
  ctx.inject(['shareLinks'], (scoped) => {
    scoped.effect(() => {
      setShareLinks(scoped.shareLinks)
      return () => { setShareLinks(undefined) }
    }, 'ui-sidebar-files: public file links')
  })
  ctx.inject(['sidebarContent', 'remote', 'remote.workspaceFiles', 'remote.session'], (scoped) => {
    const remote = scoped.remote
    remote.$on('app-preview/published', takePublishedSites)
    scoped.on('connection/reset', recheckPublished)
    // The machine's simulators and emulators, while the Host has device support.
    let devices: PhoneDeviceAccess | undefined
    scoped.inject(['remote.device'], (deviceScope) => {
      deviceScope.effect(() => {
        const { device } = deviceScope.remote
        devices = phoneDeviceAccess(() => device.list(), (sessionId) => { scoped.sidebarContent.requestOpen(sessionId, 'device') })
        return () => { devices = undefined }
      }, 'ui-sidebar-files: simulators and emulators')
    })
    // The path the next new Files pill of a session opens: a file to preview or a folder to expand to.
    const pending = new Map<string, {
      readonly path: string
      readonly type: 'file' | 'directory'
      readonly view?: FilesPill['view'] | undefined
    }>()
    const openFiles = new Map<string, FilesPill>()
    // Listeners told whenever `openFiles` changes.
    const shownListeners = new Set<() => void>()
    const notifyShown = (): void => { for (const listener of [...shownListeners]) listener() }
    // Mounted panes, which reveal a folder in place instead of opening another pill.
    const revealers = new Map<string, { sessionId: string; surfaceId: string; reveal: (path: string) => void }>()
    // Mounted panes' file openers, by pane key; a pane showing no file takes the next file of its session.
    const openers = new Map<string, (path: string) => void>()
    // Mounted panes' controls for the model's `sidebar_files` requests, by pane key.
    const controls = new Map<string, ExplorerPaneControl>()
    // A search the model asked for in a session with no Files pane, applied by the first pane of it that mounts.
    const pendingSearch = new Map<string, string>()
    // The Install or Launch window the model asked for, by session, until the pane showing the app's page opens it.
    const phoneWindows = new Map<string, PhoneAppWindow>()
    const phoneListeners = new Set<() => void>()
    const subscribePhoneWindows = (listener: () => void): (() => void) => {
      phoneListeners.add(listener)
      return () => { phoneListeners.delete(listener) }
    }
    const setPhoneWindow = (sessionId: string, window: PhoneAppWindow | undefined): void => {
      if (window === undefined) phoneWindows.delete(sessionId)
      else phoneWindows.set(sessionId, window)
      for (const listener of [...phoneListeners]) listener()
    }
    // Stored copies by session and path, named by the surface that opened the file.
    const copies = new Map<string, string>()
    // A file asked for before any Files pane of its session mounted, such as by a link opened in a new tab: which
    // pill takes it is decided once the session's saved pills have mounted and reported what they show.
    const deferred = new Map<string, { readonly path: string; readonly view: FilesPill['view'] }>()
    // The file another surface asked a session to show, from the request until a pill reports showing it or the file
    // proves to have no viewer. A pane of the session showing only the tree shows the viewer's loader meanwhile, so the loader
    // stays in the spot where the file's own loader takes over.
    const opening = new Map<string, string>()
    const openingListeners = new Set<() => void>()
    const setOpening = (sessionId: SessionId, path: string | undefined): void => {
      if (path === undefined) opening.delete(sessionId)
      else opening.set(sessionId, path)
      for (const listener of [...openingListeners]) listener()
    }
    const subscribeOpening = (listener: () => void): (() => void) => {
      openingListeners.add(listener)
      return () => { openingListeners.delete(listener) }
    }
    const placeFile = (sessionId: SessionId, path: string, view: FilesPill['view'] = 'page'): void => {
      // The pill showing the file in the asked view comes forward; a pill showing only the tree, such as one a reload
      // returned to the root, opens it in place; otherwise the file opens in a new pill, so a page shown running and
      // its source each keep their own pill. A pill that takes the file ends `opening` when it reports the file, in
      // the commit that draws the viewer, so no frame between shows the bare tree.
      const target = openTarget(openFiles, sessionId, path, key => openers.has(key), view)
      if (target !== undefined) {
        if (target.showing) {
          if (opening.get(sessionId) === path) setOpening(sessionId, undefined)
        } else {
          if (view === 'source') askSource(target.key, path)
          openers.get(target.key)?.(path)
        }
        scoped.sidebarContent.requestOpen(sessionId, 'files', false, target.surfaceId)
        return
      }
      pending.set(sessionId, { path, type: 'file', view })
      scoped.sidebarContent.requestOpen(sessionId, 'files', true)
    }
    // `report` false leaves a missing file to the caller, such as the model's `sidebar_files`, whose tool reports it.
    const openFile = async (
      sessionId: SessionId, path: string, copy?: string, report = true, view: FilesPill['view'] = 'page',
    ): Promise<FileOpened> => {
      setOpening(sessionId, path)
      // The page's site is asked for while the viewer mounts, and a page this browser has framed before opens at once.
      prepareSitePage(sessionId, path)
      let preview: FilePreview = 'external'
      try {
        preview = knownSitePage(sessionId, path) !== undefined ? 'viewer' : await canPreviewFile(remote, sessionId, path, copy !== undefined)
      } finally {
        if ((preview === 'external' || preview === 'missing') && opening.get(sessionId) === path) setOpening(sessionId, undefined)
      }
      if (preview === 'missing') {
        if (report) showMissing(path)
        return 'missing'
      }
      if (preview === 'external') return 'external'
      // A file only the route serves, from the copy the conversation stored, is read from the route.
      const shownCopy = preview === 'served' ? workspaceFileUrl(sessionId, path) : copy
      if (shownCopy !== undefined) copies.set(`${sessionId}\u0000${path}`, shownCopy)
      if ([...openFiles.values()].some(pill => pill.sessionId === sessionId)) {
        placeFile(sessionId, path, view)
        return 'shown'
      }
      // Showing the column mounts its saved pills, or a first Files pill when it has none.
      deferred.set(sessionId, { path, view })
      scoped.sidebarContent.requestOpen(sessionId, 'files', false)
      return 'shown'
    }
    // The panes of one column mount in one commit, so a microtask after the first reports runs after all of them.
    const settleDeferred = (sessionId: SessionId): void => {
      if (!deferred.has(sessionId)) return
      queueMicrotask(() => {
        const asked = deferred.get(sessionId)
        if (asked === undefined) return
        deferred.delete(sessionId)
        placeFile(sessionId, asked.path, asked.view)
      })
    }
    const openFolder = (sessionId: SessionId, path: string): void => {
      const mounted = [...revealers.values()].find(pane => pane.sessionId === sessionId)
      if (mounted !== undefined) {
        mounted.reveal(path)
        scoped.sidebarContent.requestOpen(sessionId, 'files', false, mounted.surfaceId)
        return
      }
      pending.set(sessionId, { path, type: 'directory' })
      scoped.sidebarContent.requestOpen(sessionId, 'files', true)
    }
    // The pane key of each session's shown Files pill.
    const activePills = new Map<string, string>()
    // How a pill of the session shows a page: the shown pill counts first, then a pill showing the page itself,
    // running or as its source, then one showing a phone app's code.
    const shownView = (sessionId: SessionId, path: string): 'page' | 'source' | undefined => {
      const active = openFiles.get(activePills.get(sessionId) ?? '')
      if (active !== undefined) {
        if (showsPath(active, path)) return active.view
        if (active.app !== null && showsPath({ ...active, path: active.app }, path)) return 'source'
      }
      const pills = [...openFiles.values()].filter(pill => pill.sessionId === sessionId)
      const page = pills.find(pill => showsPath(pill, path))
      if (page !== undefined) return page.view
      return pills.some(pill => pill.app !== null && showsPath({ ...pill, path: pill.app }, path)) ? 'source' : undefined
    }
    // Files a review was asked for, which the pane showing each one marks once it has loaded.
    const reviews = new Set<string>()
    const reviewFile = (sessionId: SessionId, path: string): Promise<FileOpened> => {
      reviews.add(`${sessionId}\u0000${path}`)
      return openFile(sessionId, path)
    }
    // Pages asked for in their source view, by the pane key that opens each one, which that pane switches to once it
    // knows the page.
    const sources = new Set<string>()
    // Bumped whenever a source view is asked for, so the pane opening the page in place takes it.
    let sourceAsk = 0
    const sourceListeners = new Set<() => void>()
    const subscribeSources = (listener: () => void): (() => void) => {
      sourceListeners.add(listener)
      return () => { sourceListeners.delete(listener) }
    }
    const askSource = (key: string, path: string): void => {
      sources.add(`${key}\u0000${path}`)
      sourceAsk += 1
      for (const listener of [...sourceListeners]) listener()
    }
    // A pill already showing the app's code, or the page as its source, comes forward; otherwise the source opens in
    // a pill of its own, leaving a pill that shows the page running as it is.
    const sourceFile = async (sessionId: SessionId, path: string): Promise<FileOpened> => {
      const pills = [...openFiles.values()].filter(pill => pill.sessionId === sessionId)
      const shown = pills.find(pill => (showsPath(pill, path) && pill.view === 'source')
        || (pill.app !== null && showsPath({ ...pill, path: pill.app }, path)))
      if (shown !== undefined) {
        scoped.sidebarContent.requestOpen(sessionId, 'files', false, shown.surfaceId)
        return 'shown'
      }
      return openFile(sessionId, path, undefined, true, 'source')
    }
    scoped.provide('sidebarFiles', {
      open: openFile,
      fileUrl: workspaceFileUrl,
      review: reviewFile,
      source: sourceFile,
      showMissing,
      shows: (sessionId, path) => shownView(sessionId, path) !== undefined,
      view: shownView,
      subscribe: (listener) => {
        shownListeners.add(listener)
        return () => { shownListeners.delete(listener) }
      },
    })
    // This window among the ones showing a session, and when the reader last used it: the model's requests go to the
    // window used last.
    const windowId = randomUUID() as WorkspaceExplorerWindowId
    // Loading is not use: a window every open tab reloads into, such as after a Host restart, counts only when focused.
    let activeAt = document.hasFocus() ? Date.now() : 0
    const used = (): void => { activeAt = Date.now() }
    const shownAgain = (): void => { if (document.visibilityState === 'visible') used() }
    scoped.effect(() => {
      window.addEventListener('pointerdown', used, { capture: true })
      window.addEventListener('keydown', used, { capture: true })
      window.addEventListener('focus', used)
      document.addEventListener('visibilitychange', shownAgain)
      return () => {
        window.removeEventListener('pointerdown', used, { capture: true })
        window.removeEventListener('keydown', used, { capture: true })
        window.removeEventListener('focus', used)
        document.removeEventListener('visibilitychange', shownAgain)
      }
    }, 'ui-sidebar-files: window use')
    scoped.inject(['sessions'], (shown) => {
      // A conversation's app is started as the conversation opens, and once for the one open when the app loads.
      shown.effect(() => {
        let current: SessionId | undefined
        const opened = (): void => {
          const next = shown.sessions.list.getSnapshot().current
          if (next === current) return
          current = next
          if (next !== undefined) startAppAhead(next)
        }
        opened()
        return shown.sessions.list.subscribe(opened)
      }, 'ui-sidebar-files: apps started ahead')
      // The model's `sidebar_files` reaches the windows displaying its session. A window that holds the session but
      // displays another delegates, since the session's Files pills mount only while it is displayed. Every window
      // displaying it answers `status` and the one the reader used last wins; any other action names that window, and
      // the rest delegate it.
      shown.remote.$on('workspace-files/explorer', async function (request, next) {
        const sessionId = shown.sessions.scopeOf(this)
        if (
          sessionId === undefined
          || shown.sessions.list.getSnapshot().current !== sessionId
          || (request.window !== undefined && request.window !== windowId)
        ) return await next()
        const panes = [...controls.values()].filter(pane => pane.sessionId === sessionId)
        const answer = await answerExplorer(request.action, panes, {
          window: windowId,
          activeAt: () => activeAt,
          open: async (path, type) => {
            // The agent's pointer then shows the row it opened, drawn without delaying the answer.
            if (type === 'directory') openFolder(sessionId, path)
            else if (await openFile(sessionId, path, undefined, false) !== 'shown') return false
            void pointAtPath(path)
            return true
          },
          front: (surfaceId) => { scoped.sidebarContent.requestOpen(sessionId, 'files', false, surfaceId) },
          searchNew: (query) => {
            pendingSearch.set(sessionId, query)
            openFolder(sessionId, '')
          },
          phoneApp: async (window) => {
            setPhoneWindow(sessionId, window)
            if (await openFile(sessionId, window.path, undefined, false) === 'shown') return true
            setPhoneWindow(sessionId, undefined)
            return false
          },
        })
        return answer.kind === 'status' ? latestStatus(answer, await next()) : answer
      })
    })
    const Pane = (props: SidebarContentPaneProps) => {
      const key = `${props.sessionId}\u0000${props.surfaceId}`
      const onFileChange = useCallback((path: string | null, root: string | null, shown: ShownView) => {
        const pill: FilesPill = { sessionId: props.sessionId, surfaceId: props.surfaceId, path, root, ...shown }
        openFiles.set(key, pill)
        const awaited = opening.get(props.sessionId)
        if (awaited !== undefined && showsPath(pill, awaited)) setOpening(props.sessionId as SessionId, undefined)
        settleDeferred(props.sessionId as SessionId)
        notifyShown()
      }, [key, props.sessionId, props.surfaceId])
      useEffect(() => () => {
        openFiles.delete(key)
        notifyShown()
      }, [key])
      useEffect(() => {
        if (!props.active) return
        activePills.set(props.sessionId, key)
        notifyShown()
      }, [key, props.active, props.sessionId])
      const registerReveal = useCallback((reveal: (path: string) => void) => {
        revealers.set(key, { sessionId: props.sessionId, surfaceId: props.surfaceId, reveal })
        return () => { if (revealers.get(key)?.reveal === reveal) revealers.delete(key) }
      }, [key, props.sessionId, props.surfaceId])
      const registerOpen = useCallback((open: (path: string) => void) => {
        openers.set(key, open)
        return () => { if (openers.get(key) === open) openers.delete(key) }
      }, [key])
      const registerControl = useCallback((control: ExplorerPaneControl) => {
        controls.set(key, control)
        const query = pendingSearch.get(props.sessionId)
        if (query !== undefined) {
          pendingSearch.delete(props.sessionId)
          control.search(query)
        }
        return () => { if (controls.get(key) === control) controls.delete(key) }
      }, [key, props.sessionId])
      // A request opens this pane once, so it is handed down for its first
      // commit only: a request kept in hand would reopen a file the reader
      // closed, since the pane re-renders whenever the column does and each
      // render hands the explorer a fresh request object.
      const [requested, setRequested] = useState(() => {
        const asked = pending.get(props.sessionId)
        // A new pill asked for a page's source takes that request as its own.
        if (asked?.type === 'file' && asked.view === 'source') sources.add(`${key}\u0000${asked.path}`)
        return asked
      })
      const sessionOpening = useSyncExternalStore(subscribeOpening, () => opening.has(props.sessionId))
      const asked = useSyncExternalStore(subscribeSources, () => sourceAsk)
      const phoneWindow = useSyncExternalStore(subscribePhoneWindows, () => phoneWindows.get(props.sessionId))
      useEffect(() => {
        if (requested === undefined) return
        if (pending.get(props.sessionId) === requested) pending.delete(props.sessionId)
        setRequested(undefined)
      }, [props.sessionId, requested])
      return createElement(FilesPane, {
        ...props, t, remote, devices, onFileChange, registerReveal, registerOpen, registerControl,
        draft: (text: string) => {
          const session = ctx.get('sessions')?.scope(props.sessionId as SessionId)
          return session?.get('conversation')?.input.for(session).appendText(text) ?? false
        },
        copyOf: (path: string) => copies.get(`${props.sessionId}\u0000${path}`),
        onMissing: showMissing,
        takeReview: (path: string) => reviews.delete(`${props.sessionId}\u0000${path}`),
        takeSource: (path: string) => sources.delete(`${key}\u0000${path}`),
        sourceAsk: asked,
        // Only the pill on show opens it, as two pills may show the app: one its page, one its code.
        phoneWindow: props.active ? phoneWindow : undefined,
        onPhoneWindow: () => { setPhoneWindow(props.sessionId, undefined) },
        openInNewTab: (path: string) => {
          pending.set(props.sessionId, { path, type: 'file' })
          scoped.sidebarContent.requestOpen(props.sessionId, 'files', true)
        },
        requestedFile: requested?.type === 'file' ? { path: requested.path } : undefined,
        // A new pill opens its requested file from an effect, after its first paint.
        opening: sessionOpening || requested?.type === 'file',
        requestedFolder: requested?.type === 'directory' ? { path: requested.path } : undefined,
      })
    }
    scoped.effect(() => scoped.sidebarContent.register('files', Pane), 'ui-sidebar-files: files content kind')
    // Closing the pill drops what it remembered; a pane unmounting on a session or pill switch keeps it.
    scoped.effect(() => scoped.sidebarContent.registerCloseHandler('files', (sessionId, surfaceId) => {
      forget(sessionId, surfaceId)
    }), 'ui-sidebar-files: forget closed pills')
  })
}
