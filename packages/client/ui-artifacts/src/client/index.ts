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
import { artifactHref, linkedArtifact } from './links.ts'
import { en, es, zh, type ArtifactsKey } from './locales.ts'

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
 * The URL of a stored copy a Session's log cites.
 * @param artifact - an artifact whose tool result stored a copy.
 * @param attachmentId - that copy's attachment id.
 * @returns the absolute `/api/attachment-file` URL on this app's origin.
 */
function attachmentUrl(artifact: Artifact, attachmentId: string): string {
  const url = new URL('api/attachment-file', document.baseURI)
  url.searchParams.set('sessionId', artifact.sessionId)
  url.searchParams.set('id', attachmentId)
  return url.href
}

/**
 * The Host's card picture of one artifact.
 * @param artifact - the artifact, or the one whose picture stands for it.
 * @param copy - a stored copy's id, to draw a file not on this device from that copy.
 * @returns the absolute `/api/artifact-preview` URL on this app's origin.
 */
function previewUrl(artifact: Artifact, copy?: string): string {
  const url = new URL('api/artifact-preview', document.baseURI)
  url.searchParams.set('sessionId', artifact.sessionId)
  url.searchParams.set('path', artifact.path)
  if (copy !== undefined) url.searchParams.set('copy', copy)
  // A Motion film's stored copy is its whole document, which the Host draws as one page.
  if (copy !== undefined && artifact.kind === 'motion') url.searchParams.set('film', '1')
  // An address naming the picture's id never changes its answer, so the Host lets the browser keep it for good and
  // a reloaded page asks for nothing.
  if (artifact.thumb !== undefined) url.searchParams.set('id', artifact.thumb)
  return url.href
}

/** Extensions of the Office and iWork files whose card shows the PDF exported beside them. */
const EXPORTED_AS_PDF = /\.(docx|pptx|xlsx|key|pages|numbers)$/iu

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

  /**
   * Where a card's picture comes from, in the order to try them. Every kind but a video asks the Host's card
   * picture first, drawn once per file version by any device of the account; an Office or iWork file asks first
   * for the picture of the PDF exported beside it, which is the same page. A picture then falls back to its stored
   * copy, because this Host may not hold the file itself, and to the file. A video's picture is a frame of it, and
   * the card plays its stored copy or file only when no picture is drawn. A Motion film's picture is drawn from its
   * stored copy, else from its folder, and the card plays the film only when neither is drawn.
   */
  const previewUrls = (artifact: Artifact): readonly string[] => {
    if (artifact.kind === 'motion') return [previewUrl(artifact, artifact.attachmentId)]
    const files = ctx.get('sidebarFiles')
    // The stored copy stands for the file; the file itself is asked for only when no copy was kept and it is here.
    const original = artifact.attachmentId !== undefined
      ? [attachmentUrl(artifact, artifact.attachmentId)]
      : artifact.missing === true || files === undefined ? [] : [files.fileUrl(artifact.sessionId, artifact.path)]
    const originals = artifact.kind === 'image' || artifact.kind === 'video' ? original : []
    // A stored-only artifact, such as a generated picture or clip, is its copy: the Host draws from the copy.
    const fromCopy = artifact.missing === true || artifact.stored === true ? artifact.attachmentId : undefined
    if (artifact.kind === 'video') return [previewUrl(artifact, fromCopy), ...originals]
    if (artifact.stored === true) return originals
    const pdf = pdfBeside(artifact)
    const beside = pdf === undefined ? [] : [previewUrl(pdf, pdf.missing === true ? pdf.attachmentId : undefined)]
    // A file not on this device is drawn from its stored copy, or shown by the picture another device stored for it.
    return [...beside, previewUrl(artifact, artifact.missing === true ? artifact.attachmentId : undefined), ...originals]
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
      const copy = artifact.attachmentId === undefined ? undefined : attachmentUrl(artifact, artifact.attachmentId)
      void ctx.get('sidebarFiles')?.open(artifact.sessionId, artifact.path, copy)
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
  // An artifact link opened on its own, such as in a new tab, or entered while its conversation is already on screen,
  // which changes only the fragment: the conversation loads from the address, and the file it names opens in the right
  // sidebar once the Files pane is there. The fragment is cleared so a reload or a later visit to the conversation does
  // not open the file again.
  if (typeof location !== 'undefined') {
    let linked: ReturnType<typeof linkedArtifact>
    let files: Context['sidebarFiles'] | undefined
    const openLinked = (): void => {
      if (linked === undefined || files === undefined) return
      const copy = linked.attachmentId === undefined
        ? undefined
        : attachmentUrl({ sessionId: linked.sessionId } as Artifact, linked.attachmentId)
      void files.open(linked.sessionId, linked.path, copy)
      linked = undefined
    }
    const takeLink = (): void => {
      const found = linkedArtifact(location.pathname, location.hash)
      if (found === undefined) return
      history.replaceState(history.state, '', `${location.pathname}${location.search}`)
      linked = found
      openLinked()
    }
    takeLink()
    ctx.effect(() => {
      addEventListener('hashchange', takeLink)
      return () => { removeEventListener('hashchange', takeLink) }
    }, 'ui-artifacts: artifact links')
    ctx.inject(['sidebarFiles'], (scoped) => {
      // Files is provided again after a reconnect; a link opens its file once.
      files = scoped.sidebarFiles
      openLinked()
      scoped.effect(() => () => { if (files === scoped.sidebarFiles) files = undefined }, 'ui-artifacts: files opener')
    })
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
