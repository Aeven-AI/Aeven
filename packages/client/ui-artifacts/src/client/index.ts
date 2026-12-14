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
import { hostFetch } from '@aeven/client-ui-primitives'
import { ArtifactsPage, resetQuickSearch, type ArtifactsPageInjected, type Pill } from './ArtifactsPage.tsx'
import { ArtifactsRow, type ArtifactsRowInjected } from './ArtifactsRow.tsx'
import { withSession } from './groups.ts'
import { readKept, shortKey, writeKeptSoon } from './kept.ts'
import { artifactFragment, artifactHref, conversationPath, linkedArtifact, opensNowhere, type ArtifactLink, withKnownCopy } from './links.ts'
import { en, es, zh, type ArtifactsKey } from './locales.ts'
import { attachmentUrl, EXPORTED_AS_PDF, pictureSources } from './pictures.ts'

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
       * @param link - the conversation, the file's path, and its stored copy when it has one.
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
  ctx.remote.$on('api-session/reach', dropKept)
  ctx.on('connection/reset', dropKept)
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
    if (current !== undefined && typeof location !== 'undefined' && location.hash === artifactFragment(current.link)) {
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
    // A file the sidebar has no viewer for, and one the missing-file dialog reported, leaves no fragment behind.
    void files.open(sessionId, path, copy).then((opened) => { if (opened !== 'shown' && linked === current) forget() })
  }
  // A linked page's preview site is asked for at once, while the conversation and its Files pane still load.
  let sitePages: Context['sitePages'] | undefined
  const prepareLinked = (): void => {
    if (linked?.opening === true) sitePages?.prepare(linked.link.sessionId, linked.link.path, linked.published)
  }
  const follow = (link: ArtifactLink, published?: boolean): void => {
    const target = { sessionId: link.sessionId, path: link.path, attachmentId: link.attachmentId }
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
