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
import type {} from '@aeven/client-ui-renderer/client'
import type {} from '@aeven/client-ui-conversation/client'
import type {} from '@aeven/api-session-controller/client'
import type {} from '@aeven/api-remotes/client'
import type { Artifact } from '@aeven/host-artifacts/types'
import { ArtifactsPage, resetQuickSearch, type ArtifactsPageInjected, type Pill } from './ArtifactsPage.tsx'
import { ArtifactsRow, type ArtifactsRowInjected } from './ArtifactsRow.tsx'
import { withSession } from './groups.ts'
import { readKept, shortKey, writeKeptSoon } from './kept.ts'
import { artifactFragment, artifactHref, conversationPath, linkedArtifact, type ArtifactLink } from './links.ts'
import { en, es, zh, type ArtifactsKey } from './locales.ts'
import { attachmentUrl, EXPORTED_AS_PDF, pictureSources } from './pictures.ts'

declare module '@aeven/client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Artifacts row and page copy. */
    artifacts: ArtifactsKey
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

/**
 * Call the Host under the page's own credential, the way attachment uploads do.
 * @param input - Host route URL.
 * @param signal - aborts the request.
 * @returns the Host's response.
 */
function hostFetch(input: URL, signal: AbortSignal): Promise<Response> {
  const transport = (window as Window & {
    __AVN_TRANSPORT__?: { fetch(input: URL, init: RequestInit): Promise<Response> }
  }).__AVN_TRANSPORT__
  return transport === undefined ? globalThis.fetch(input, { signal }) : transport.fetch(input, { signal })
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

/** Films already fetched this page visit, by artifact id. */
const films = new Map<string, Promise<string | undefined>>()

/**
 * A Motion film's document, from the first source that serves it: the film its call stored, which never changes
 * and so stays in the browser's cache, then the folder's current files bundled by this Host, then the composition
 * the Host rebuilds from the conversation's log.
 * @param artifact - a `motion` artifact.
 * @param signal - aborts the fetch.
 * @returns the film's HTML, or undefined when no source serves it.
 */
async function fetchFilm(artifact: Artifact, signal: AbortSignal): Promise<string | undefined> {
  const sources: URL[] = []
  if (artifact.attachmentId !== undefined) sources.push(new URL(attachmentUrl(artifact, artifact.attachmentId)))
  // A folder not on this device has no live bundle; the log's rebuild stands in.
  if (artifact.missing !== true) {
    const preview = new URL('api/motion/preview', document.baseURI)
    preview.searchParams.set('dir', artifact.path.slice(0, artifact.path.lastIndexOf('/')))
    sources.push(preview)
  }
  if (artifact.callId !== undefined) {
    const replay = new URL('api/motion/replay', document.baseURI)
    replay.searchParams.set('sessionId', artifact.sessionId)
    replay.searchParams.set('callId', artifact.callId)
    sources.push(replay)
  }
  for (const source of sources) {
    const response = await hostFetch(source, signal)
    // The preview route answers 204 on a Host that serves no folders.
    if (response.status === 200) return await response.text()
  }
  return undefined
}

/** Services that own the Remote, navigation, and slot composition. */
export const inject = ['slots', 'locale', 'uiWorkspace', 'sessions', 'remote', 'remote.artifacts']

/**
 * Register the Artifacts page at its start address and the sidebar row that opens it.
 * @param ctx - browser composition context.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { en, zh, es }), 'ui-artifacts: dictionaries')
  const t = ctx.locale.bind(NS)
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
  // The artifact a card or an artifact link opened. Its fragment joins the conversation's address once a Files pill
  // shows the file and leaves it once no pill does, such as after the reader closes the file, opens another in its
  // place, or moves to another conversation; so a reload, or the address copied meanwhile, opens the file again.
  let linked: { readonly link: ArtifactLink; opening: boolean; shown: boolean } | undefined
  let files: Context['sidebarFiles'] | undefined
  const writeFragment = (fragment: string): void => {
    if (typeof location === 'undefined' || location.hash === fragment) return
    history.replaceState(history.state, '', `${location.pathname}${location.search}${fragment}`)
  }
  const forget = (): void => {
    const current = linked
    linked = undefined
    if (current !== undefined && typeof location !== 'undefined' && location.hash === artifactFragment(current.link)) {
      writeFragment('')
    }
  }
  const openLinked = (): void => {
    const current = linked
    if (current === undefined || !current.opening || files === undefined) return
    current.opening = false
    const { sessionId, path, attachmentId } = current.link
    const copy = attachmentId === undefined ? undefined : attachmentUrl({ sessionId }, attachmentId)
    // A file the sidebar has no viewer for leaves no fragment behind.
    void files.open(sessionId, path, copy).then((shown) => { if (!shown && linked === current) forget() })
  }
  const follow = (link: ArtifactLink): void => {
    linked = { link: { sessionId: link.sessionId, path: link.path, attachmentId: link.attachmentId }, opening: true, shown: false }
    openLinked()
  }
  const track = (): void => {
    const current = linked
    if (current === undefined || files === undefined) return
    if (files.shows(current.link.sessionId, current.link.path)) {
      current.shown = true
      if (typeof location !== 'undefined' && location.pathname === conversationPath(current.link.sessionId)) {
        writeFragment(artifactFragment(current.link))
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
    open: (artifact) => {
      ctx.sessions.open(artifact.sessionId)
      follow(artifact)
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
    loadMotion: (artifact) => {
      const cached = films.get(artifact.id)
      if (cached !== undefined) return cached
      // One fetch serves every card showing this film, so no single card's departure may cancel it.
      const pending = fetchFilm(artifact, new AbortController().signal)
      films.set(artifact.id, pending)
      // A failed or aborted fetch is tried again the next time the card loads.
      pending.then((html) => { if (html === undefined) films.delete(artifact.id) }, () => { films.delete(artifact.id) })
      return pending
    },
  }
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
