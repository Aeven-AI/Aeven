/**
 * Artifacts: the sidebar row under Bots and the `/created` start page, a grid of cards for the finished
 * files Æven created across the account's conversations, read from the `artifacts` Host Remote.
 * @module @aeven/client-ui-artifacts/client
 */
import type { Context } from '@deepseek-ai/cordis'
import type { UiWorkspace } from '@aeven/client-ui-workspace/client'
import type {} from '@aeven/client-locale/client'
import type {} from '@aeven/client-ui-sidebar/client'
import type {} from '@aeven/client-ui-sidebar-files/client'
import type {} from '@aeven/client-ui-message-share/client'
import type {} from '@aeven/client-ui-renderer/client'
import type {} from '@aeven/client-ui-conversation/client'
import type {} from '@aeven/api-session-controller/client'
import type {} from '@aeven/api-remotes/client'
import type { Artifact, ArtifactCursor } from '@aeven/host-artifacts/types'
import type { ClientRemote } from '@aeven/api-remotes/client'
import type {} from '@aeven/api-workspace-files/remote'
import { resolveWorkspacePath } from '@aeven/util-workspace-path'
import { hostFetch, videoPlayerLabels } from '@aeven/client-ui-primitives'
import { ArtifactsPage, resetQuickSearch, shareRequest, type ArtifactsPageInjected, type Pill } from './ArtifactsPage.tsx'
import { ArtifactsRow, type ArtifactsRowInjected } from './ArtifactsRow.tsx'
import { withSession } from './groups.ts'
import { readKept, shortKey, writeKeptSoon } from './kept.ts'
import { artifactFragment, artifactHref, conversationPath, linkedArtifact, opensNowhere, type ArtifactLink, withKnownCopy } from './links.ts'
import { en, es, zh, type ArtifactsKey } from './locales.ts'
import { attachmentUrl, EXPORTED_AS_PDF, originalSource, pictureSources } from './pictures.ts'

declare module '@aeven/client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Artifacts row and page copy. */
    artifacts: ArtifactsKey
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Open files by their artifact address, as a Created card does. */
    artifactLinks: {
      /**
       * Open a file of a conversation in its Files sidebar, and keep the file in the conversation's address while a
       * Files pill shows it, so a reload or a copied address opens it again.
       * @param link - the conversation, the file's path, its stored copy when it has one, and `view: 'source'` to open an
       * app's page as its code.
       */
      open(link: ArtifactLink): void
    }
  }
}

/** Dictionary namespace owned by this plugin. */
const NS = 'artifacts'

/** Start address of the Artifacts page. */
export const ARTIFACTS_PATH = '/created'

/** Each pill's own address under the page's, so a filtered view can be linked and reloaded. */
export const KIND_PATHS: Readonly<Record<Pill | 'all', string>> = {
  all: ARTIFACTS_PATH,
  app: `${ARTIFACTS_PATH}/apps`,
  image: `${ARTIFACTS_PATH}/images`,
  video: `${ARTIFACTS_PATH}/videos`,
  slides: `${ARTIFACTS_PATH}/slides`,
  resume: `${ARTIFACTS_PATH}/resumes`,
  document: `${ARTIFACTS_PATH}/documents`,
}

/** Card pictures already handed to the service worker during this page visit. */
const warmed = new Set<string>()

/**
 * Hand the page's service worker, where Aeven Web registered one, the card pictures it has not been handed yet, so
 * it fetches them in the background and a card scrolled into view paints from its cache.
 * @param urls - card picture addresses.
 */
function warmPictures(urls: readonly string[]): void {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return
  const fresh = urls.filter(url => !warmed.has(url))
  if (fresh.length === 0) return
  for (const url of fresh) warmed.add(url)
  void navigator.serviceWorker.getRegistration().then((registration) => {
    registration?.active?.postMessage({ type: 'aeven-file-cache/warm', urls: fresh })
  }, () => {
    // A browser that refuses service workers keeps nothing ahead; cards load as they are viewed.
  })
}

/** Films whose video the Host was already asked for during this page visit, by artifact id. */
const askedFilms = new Set<string>()

/** Services that own the Remote, navigation, and slot composition. */
export const inject = ['slots', 'locale', 'uiWorkspace', 'sessions', 'remote', 'remote.artifacts']

/**
 * Register the Artifacts page at its start address and the sidebar row that opens it.
 * @param ctx - browser composition context.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { en, zh, es }), 'ui-artifacts: dictionaries')
  const t = ctx.locale.bind(NS)
  // The lightbox speaks as the conversation's does, and a document renders as the Files pane renders it.
  const conversation = ctx.locale.bind('conversation')
  const filesCopy = ctx.locale.bind('sidebarFiles')
  const workspace = ctx.get('uiWorkspace') as UiWorkspace
  for (const path of Object.values(KIND_PATHS)) {
    ctx.effect(() => workspace.registerStartAddress(path, {
      composerPlaceholder: () => t('composerPlaceholder'),
      // What the reader asks for here is a chat of its own, never work in the project folder that happened to be open.
      builtInWorkspace: true,
    }), `ui-artifacts: ${path} start address`)
  }

  // What this account's last visit left in the browser: the list and how pictures settled.
  const store = readKept()

  /** The listed artifacts by Session and path, rebuilt when the list changes. */
  let listed: { readonly of: readonly Artifact[] | undefined; readonly byPath: Map<string, Artifact> } = {
    of: undefined, byPath: new Map(),
  }
  /** The PDF the same Session exported beside an Office or iWork file, whose first page is that file's picture. */
  const pdfBeside = (artifact: Artifact): Artifact | undefined => {
    if (!EXPORTED_AS_PDF.test(artifact.path)) return undefined
    if (listed.of !== kept) {
      listed = { of: kept, byPath: new Map((kept ?? []).map(item => [`${item.sessionId}\0${item.path}`, item])) }
    }
    return listed.byPath.get(`${artifact.sessionId}\0${artifact.path.replace(EXPORTED_AS_PDF, '.pdf')}`)
  }

  const previewUrls = (artifact: Artifact): readonly string[] => {
    const files = ctx.get('sidebarFiles')
    return pictureSources(artifact, {
      pdfBeside,
      fileUrl: files === undefined ? undefined : (sessionId, path) => files.fileUrl(sessionId, path),
    })
  }
  // The last complete list, kept across reloads and kept current by the Host's change notices.
  let kept: readonly Artifact[] | undefined = store.items
  const keep = (items: readonly Artifact[]): void => {
    kept = items
    store.items = items
    writeKeptSoon(store)
    warmPictures(items.flatMap(item => previewUrls(item).filter(url => new URL(url).pathname.endsWith('/api/artifact-preview'))))
  }
  const watchers = new Set<(sessionId: Artifact['sessionId'], items: readonly Artifact[]) => void>()
  ctx.remote.$on('artifacts/change', (sessionId, items) => {
    if (kept !== undefined) keep(withSession(kept, sessionId, items))
    for (const watcher of watchers) watcher(sessionId, items)
  })
  const dropKept = (): void => {
    kept = undefined
    store.items = undefined
  }
  // A changed reach lists other files. A connection that came back does not: the page reads the Host again behind the
  // kept list each time it opens, so the list stays, and an app that starts or returns from the background shows it at once.
  ctx.remote.$on('api-session/reach', dropKept)
  // The artifact a card, an artifact link, or an `artifactLinks.open` call opened. Its fragment joins the conversation's address
  // once a Files pill shows the file and leaves it once no pill does, such as after the reader closes the file, opens another in its
  // place, or moves to another conversation; so a reload, or the address copied meanwhile, opens the file again.
  let linked: { readonly link: ArtifactLink; opening: boolean; shown: boolean; readonly published?: boolean | undefined } | undefined
  let files: Context['sidebarFiles'] | undefined
  const writeFragment = (fragment: string): void => {
    if (typeof location === 'undefined' || location.hash === fragment) return
    history.replaceState(history.state, '', `${location.pathname}${location.search}${fragment}`)
  }
  const forget = (): void => {
    const current = linked
    linked = undefined
    if (current !== undefined && typeof location !== 'undefined'
      && linkedArtifact(location.pathname, location.hash)?.path === current.link.path) {
      writeFragment('')
    }
  }
  const openLinked = (): void => {
    const current = linked
    if (current === undefined || !current.opening || files === undefined) return
    current.opening = false
    const { sessionId, path } = current.link
    // An address written before the file had a stored copy names none; the kept list knows the copy stored since.
    const { attachmentId } = withKnownCopy(current.link, kept)
    const copy = attachmentId === undefined ? undefined : attachmentUrl({ sessionId }, attachmentId)
    // A file the sidebar has no viewer for, and one the missing-file dialog reported, leaves no fragment behind. An
    // app's page the address names as code opens as its code.
    const opening = current.link.view === 'source' ? files.source(sessionId, path) : files.open(sessionId, path, copy)
    void opening.then((opened) => { if (opened !== 'shown' && linked === current) forget() })
  }
  // A linked page's preview site is asked for at once, while the conversation and its Files pane still load.
  let sitePages: Context['sitePages'] | undefined
  const prepareLinked = (): void => {
    if (linked?.opening === true) sitePages?.prepare(linked.link.sessionId, linked.link.path, linked.published)
  }
  const follow = (link: ArtifactLink, published?: boolean): void => {
    const target = { sessionId: link.sessionId, path: link.path, attachmentId: link.attachmentId, view: link.view }
    linked = { link: target, opening: true, shown: false, published }
    prepareLinked()
    openLinked()
  }
  ctx.provide('artifactLinks', { open: follow })
  ctx.inject(['sitePages'], (scoped) => {
    sitePages = scoped.sitePages
    prepareLinked()
    scoped.effect(() => () => { if (sitePages === scoped.sitePages) sitePages = undefined }, 'ui-artifacts: site pages')
  })
  const track = (): void => {
    const current = linked
    if (current === undefined || files === undefined) return
    const view = files.view(current.link.sessionId, current.link.path)
    if (view !== undefined) {
      current.shown = true
      // The address says how the page shows, so a reload opens it the same way.
      const shown = { ...current.link, view: view === 'source' ? 'source' as const : undefined }
      if (typeof location !== 'undefined' && location.pathname === conversationPath(current.link.sessionId)) {
        writeFragment(artifactFragment(shown))
      }
    } else if (current.shown) {
      forget()
    }
  }
  ctx.inject(['sidebarFiles'], (scoped) => {
    // Files is provided again after a reconnect; a link opens its file once.
    files = scoped.sidebarFiles
    scoped.effect(() => scoped.sidebarFiles.subscribe(track), 'ui-artifacts: shown artifact address')
    openLinked()
    track()
    scoped.effect(() => () => { if (files === scoped.sidebarFiles) files = undefined }, 'ui-artifacts: files opener')
  })
  // An artifact link opened on its own, such as in a new tab or by a reload, or entered while its conversation is
  // already on screen, which changes only the fragment: the conversation loads from the address, and the file it
  // names opens in the right sidebar once the Files pane is there.
  if (typeof location !== 'undefined') {
    const takeLink = (): void => {
      const found = linkedArtifact(location.pathname, location.hash)
      if (found !== undefined) follow(found)
    }
    takeLink()
    ctx.effect(() => {
      addEventListener('hashchange', takeLink)
      return () => { removeEventListener('hashchange', takeLink) }
    }, 'ui-artifacts: artifact links')
  }

  // Whether the Host opens files on its desktop, as the desktop app's own Host does; asked once, and a Host that
  // does not, such as Æven Cloud, opens a file in a new browser tab instead.
  let opensPaths = false
  // `ctx.get` reads the optional Remote; `ctx.remote.session` would demand it as a declared injection.
  const sessionRemote = (): ClientRemote['session'] | undefined => ctx.get('remote.session') as ClientRemote['session'] | undefined
  void sessionRemote()?.canOpenWorkspacePath().then((result) => { opensPaths = result.ok && result.value }, () => {
    // A Host that could not be asked opens files in a new browser tab.
  })
  /** The workspace root the Host resolves a Session's relative paths against, when its list row names none. */
  const workspaceRootOf = async (sessionId: Artifact['sessionId']): Promise<string | undefined> => {
    // `ctx.get` reads the optional Remote; `ctx.remote.workspaceFiles` would demand it as a declared injection.
    const workspaceFiles = ctx.get('remote.workspaceFiles') as ClientRemote['workspaceFiles'] | undefined
    if (workspaceFiles === undefined) return undefined
    const listed = await workspaceFiles.list(sessionId, '', new AbortController().signal)
    return listed.ok ? listed.value.root : undefined
  }
  /** The absolute path the Host's desktop opens an artifact's file at. */
  const desktopPathOf = async (artifact: Artifact): Promise<string> =>
    resolveWorkspacePath(
      ctx.sessions.list.getSnapshot().byId[artifact.sessionId]?.cwd ?? await workspaceRootOf(artifact.sessionId), artifact.path,
    )
  /**
   * Open a file on this device in its own application, as the Files pane's Open does. An app with no page file, such
   * as a phone app, is on this device only as its folder, so its preview site opens instead.
   */
  const openOnDesktop = async (artifact: Artifact): Promise<void> => {
    const remote = sessionRemote()
    if (remote === undefined) return
    const result = await remote.openWorkspacePath({ path: await desktopPathOf(artifact) })
    if (result.ok) return
    if (result.error.code === 'session/path-missing') {
      if (artifact.kind === 'page' && await sitePages?.view(artifact.sessionId, artifact.path) === true) return
      files?.showMissing(artifact.path)
    } else console.warn(`ui-artifacts: the Host refused to open ${artifact.path}: ${result.error.message}`)
  }
  /**
   * Open a page's preview site in its default browser on this device, as the Files pane's Open does, so the site
   * admits the reader there; a page whose default application is no browser opens as a file in that application.
   */
  const viewOnDesktop = async (artifact: Artifact, pages: NonNullable<typeof sitePages>): Promise<void> => {
    const remote = sessionRemote()
    if (remote === undefined) return
    const applications = await remote.workspacePathApplications({ path: await desktopPathOf(artifact) }, new AbortController().signal)
    const preferred = applications.ok ? applications.value.find(application => application.default) : undefined
    if (preferred !== undefined && await pages.openIn(artifact.sessionId, artifact.path, preferred.id)) return
    await openOnDesktop(artifact)
  }

  const page: Omit<ArtifactsPageInjected, 'kind'> = {
    showKind: (kind) => { workspace.openStartAddress(KIND_PATHS[kind]) },
    list: async (cursor) => {
      const result = await ctx.remote.artifacts.list(cursor === undefined ? {} : { cursor })
      return result.ok ? result.value : null
    },
    search: async (query, signal) => {
      const result = await ctx.remote.artifacts.search({ query }, signal)
      return result.ok ? result.value : null
    },
    hrefOf: artifactHref,
    originalUrl: (artifact) => {
      const files = ctx.get('sidebarFiles')
      return originalSource(artifact, {
        fileUrl: files === undefined ? undefined : (sessionId, path) => files.fileUrl(sessionId, path),
      })
    },
    openFile: (artifact) => {
      if (artifact.kind === 'page') {
        const site = artifact.publishedUrl
        if (site !== undefined) return () => { window.open(site, '_blank', 'noopener,noreferrer') }
        // An app not published shows its preview site, as the Files pane's own button does.
        const pages = sitePages
        if (pages === undefined) return undefined
        if (opensPaths) return artifact.missing === true ? undefined : () => { void viewOnDesktop(artifact, pages) }
        return () => { void pages.view(artifact.sessionId, artifact.path) }
      }
      if (opensPaths) {
        // A desktop opens only a file it holds; a stored copy alone has nowhere to open there.
        return artifact.missing === true || artifact.stored === true ? undefined : () => { void openOnDesktop(artifact) }
      }
      const url = page.originalUrl(artifact)
      return url === undefined ? undefined : () => { window.open(url, '_blank', 'noopener,noreferrer') }
    },
    readText: async (url) => {
      const response = await hostFetch(new URL(url, document.baseURI))
      return response.ok ? response.text() : null
    },
    shareLinks: () => ctx.get('shareLinks'),
    lightboxLabels: () => ({
      dialog: conversation('image.preview'),
      close: conversation('image.closePreview'),
      previous: conversation('image.previous'),
      next: conversation('image.next'),
      download: conversation('image.download'),
      previousVideo: conversation('video.previous'),
      nextVideo: conversation('video.next'),
      downloadVideo: conversation('video.download'),
      dialogVideo: conversation('video.preview'),
      closeVideo: conversation('video.closePreview'),
      infoVideo: conversation('video.info'),
      infoTypeVideo: conversation('video.infoType'),
      info: conversation('image.info'),
      infoType: conversation('image.infoType'),
      infoSize: conversation('image.infoSize'),
      infoName: conversation('image.infoName'),
      unknown: conversation('image.infoUnknown'),
      megabytes: value => conversation('image.megabytes', { value }),
      video: videoPlayerLabels(key => conversation(key)),
    }),
    markdownLabels: () => ({
      code: { copyLabel: filesCopy('code.copy'), copiedLabel: filesCopy('code.copied') },
      footnotes: filesCopy('markdown.footnotes'),
      imageUnavailable: filesCopy('markdown.imageUnavailable'),
    }),
    open: (artifact) => {
      // A file that opens nowhere here gets the missing-file dialog on this page, instead of its conversation.
      if (opensNowhere(artifact) && files !== undefined) {
        files.showMissing(artifact.path)
        return
      }
      if (ctx.sessions.list.getSnapshot().phase === 'pending') {
        location.assign(artifactHref(artifact))
        return
      }
      ctx.sessions.open(artifact.sessionId)
      follow(artifact, artifact.published)
    },
    previewUrls,
    lastList: {
      read: () => kept,
      keep,
      watch: (watcher) => {
        watchers.add(watcher)
        return () => { watchers.delete(watcher) }
      },
    },
    pictures: {
      read: key => store.pictures.get(shortKey(key)),
      keep: (key, outcome) => {
        const short = shortKey(key)
        const known = store.pictures.get(short)
        if (known !== undefined && known[0] === outcome[0] && known[1] === outcome[1]) return
        store.pictures.set(short, outcome)
        writeKeptSoon(store)
      },
    },
    prepareFilm: (artifact) => {
      if (artifact.callId === undefined || askedFilms.has(artifact.id)) return
      askedFilms.add(artifact.id)
      void hostFetch(new URL('api/motion/film-video', document.baseURI), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId: artifact.sessionId, callId: artifact.callId }),
      }).catch(() => {
        // A Host that could not be reached is asked again the next time the card is shown.
        askedFilms.delete(artifact.id)
      })
    },
  }
  // The link manager shows a shared file as its card here does. A browser that holds no list yet reads it.
  const everyArtifact = async (): Promise<readonly Artifact[]> => {
    if (kept !== undefined) return kept
    const items: Artifact[] = []
    let cursor: ArtifactCursor | undefined
    do {
      const result = await page.list(cursor)
      if (result === null) break
      items.push(...result.items)
      cursor = result.nextCursor ?? undefined
    } while (cursor !== undefined)
    return items
  }
  ctx.inject(['shareLinks'], (scoped: Context) => {
    scoped.effect(() => scoped.shareLinks.registerPictures(async sessionIds => (await everyArtifact())
      .filter(artifact => sessionIds.has(artifact.sessionId))
      .map(artifact => ({ file: shareRequest(artifact), urls: previewUrls(artifact) }))), 'ui-artifacts: shared file thumbnails')
  })
  // The sidebar row always leads to the plain page: it clears a search, even when the page is already open.
  const row: ArtifactsRowInjected = {
    href: ARTIFACTS_PATH,
    open: () => {
      resetQuickSearch()
      workspace.openStartAddress(ARTIFACTS_PATH)
    },
  }
  // Directly under Bots (order 0) and above Inspiration (order 2).
  ctx.slots.inject('sidebar.nav', () => ctx.slots.register(
    { name: 'sidebar.nav', id: 'artifacts', order: 1, locale: NS, inject: () => row }, ArtifactsRow,
  ))
  // Each pill's address shows the same page with that pill chosen.
  ctx.slots.inject('conversation.start', function* () {
    for (const [kind, key] of Object.entries(KIND_PATHS) as [Pill | 'all', string][]) {
      const injected: ArtifactsPageInjected = { ...page, kind }
      yield ctx.slots.register({ name: 'conversation.start', key, locale: NS, inject: () => injected }, ArtifactsPage)
    }
  })
}
