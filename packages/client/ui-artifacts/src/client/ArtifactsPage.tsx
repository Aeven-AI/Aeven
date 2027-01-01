/**
 * The Artifacts start page, shown in place of a blank chat's Hero while the address is `/created`: kind pills
 * over a grid of cards, one per finished file Æven created, grouped by date. The cards are the Inspiration
 * page's: 4:5, the preview filling the card, the title over a dark fade, four to a row and fewer as the page
 * narrows. The list arrives a page of conversations at a time, so the first cards show while older
 * conversations are still being read. A picture or clip opens in the conversation's lightbox, paging through the
 * page's pictures, or its clips; any other card opens its popup, which opens the file or its conversation.
 */
import { memo, startTransition, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { PropsLocale, PropsRuntime } from '@aeven/client-ui-slots'
import {
  IconLucideGlobeCheck, IconLucideSearch, IconLucideShare2, IconLucideX, ImageLightbox, OutlineFileIcon, outlineFileKind, Spinner,
  useNarrowerThan, useSafetyActions,
  type ImageLightboxLabels, type LightboxImage, type MarkdownLabels,
} from '@aeven/client-ui-primitives'
import type {} from '@aeven/client-ui-conversation/client'
import type { Artifact, ArtifactCursor, ArtifactListValue, ArtifactSearchValue } from '@aeven/host-artifacts/types'
import type { MessageShareFileRequest, ShareLinks } from '@aeven/client-ui-message-share/client'
import { ArtifactDialog, type MarkdownSource } from './ArtifactDialog.tsx'
import { bySession, groupByDate, keepingSame, withSession, type ArtifactGroup } from './groups.ts'
import { sampleGround } from './ground.ts'
import type { PictureOutcome } from './kept.ts'
import { usePictureTurn } from './slots.ts'
import type {} from './locales.ts'
import css from './ArtifactsPage.module.css'

/** Content widths under which the grid drops to three cards and then two; the Inspiration page's own. */
const THREE_CARDS_BELOW_PX = 721
const TWO_CARDS_BELOW_PX = 449

/** The pills, in order. */
export const PILLS = ['app', 'image', 'video', 'slides', 'resume', 'document'] as const

/** One pill. */
export type Pill = typeof PILLS[number]

/**
 * The pills an artifact is shown under. A page is an app, and a résumé's or a deck's page is also listed with that
 * résumé or deck; a PDF or document is a résumé's or a deck's export, else a
 * document.
 * @param artifact - the artifact.
 * @returns its pills.
 */
function pillsOf(artifact: Artifact): readonly Pill[] {
  const family: Pill | undefined = artifact.family === 'resume' ? 'resume' : artifact.family === 'deck' ? 'slides' : undefined
  switch (artifact.kind) {
    case 'page':
      return family === undefined ? ['app'] : ['app', family]
    case 'image':
      return ['image']
    case 'video':
      return ['video']
    case 'slides':
      return ['slides']
    case 'document':
    case 'pdf':
      return [family ?? 'document']
    default: {
      const unknown: never = artifact.kind
      return unknown
    }
  }
}

/** What the page receives from the plugin. */
export interface ArtifactsPageInjected {
  /** The pill this address shows: `all` at `/created`, one kind at its own address such as `/created/apps`. */
  kind: Pill | 'all'
  /**
   * Show one pill by opening its own address.
   * @param kind - the pill to show.
   */
  showKind: (kind: Pill | 'all') => void
  /**
   * Read one page of artifacts.
   * @param cursor - the previous page's cursor; absent starts at the newest conversation.
   * @returns the page, or `null` when the Host could not be reached.
   */
  list: (cursor?: ArtifactCursor) => Promise<ArtifactListValue | null>
  /**
   * Search the account's artifacts by name, conversation and text.
   * @param query - what the reader typed.
   * @param signal - abandons the search when the reader types on.
   * @returns the matching ids, best first, or `null` when the Host could not be reached.
   */
  search: (query: string, signal: AbortSignal) => Promise<ArtifactSearchValue | null>
  /**
   * Open an artifact in place: its conversation, with the file in the right sidebar.
   * @param artifact - the artifact to open.
   */
  open: (artifact: Artifact) => void
  /**
   * Where the file itself is read from, for the lightbox and a popup's file action.
   * @param artifact - the artifact.
   * @returns its stored copy or its file on this Host, or undefined when neither can be read here.
   */
  originalUrl: (artifact: Artifact) => string | undefined
  /**
   * The popup's action that opens the file itself: an app's published site, or its preview site while unpublished, a
   * file on a desktop Host in its own application, and elsewhere the file in a new browser tab.
   * @param artifact - the artifact the popup shows.
   * @returns the action, or undefined when there is nothing to open.
   */
  openFile: (artifact: Artifact) => (() => void) | undefined
  /**
   * Read a Markdown document's text for its popup.
   * @param url - the document's address, from `originalUrl`.
   * @returns the text, or `null` when the Host could not serve it.
   */
  readText: (url: string) => Promise<string | null>
  /** The lightbox's copy, the conversation's own. */
  lightboxLabels: () => ImageLightboxLabels
  /**
   * The message share plugin's public links, which a popup's or lightbox's Share opens for its file.
   * @returns the service, or undefined while the plugin is not mounted, which hides Share.
   */
  shareLinks: () => ShareLinks | undefined
  /** The Markdown renderer's copy, the Files pane's own. */
  markdownLabels: () => MarkdownLabels
  /**
   * The address that opens an artifact on its own, so a card opens in a new tab like any link.
   * @param artifact - the artifact.
   * @returns the conversation's address naming the file.
   */
  hrefOf: (artifact: Artifact) => string
  /**
   * URLs a card may draw an image or video artifact from, in the order to try them.
   * @param artifact - the artifact to preview.
   * @returns the candidate URLs; empty for a kind with no picture of its own.
   */
  previewUrls: (artifact: Artifact) => readonly string[]
  /**
   * Ask the Host, once per page visit, to render the video of a film whose call stored a page; the list's change
   * notice then replaces the card with the video's.
   * @param artifact - a `pending` artifact.
   */
  prepareFilm: (artifact: Artifact) => void
  /**
   * How pictures settled on earlier visits, kept across reloads: a card whose picture loaded before starts from that
   * outcome, so it paints at once from the browser's cache with its ground colour already set, and a card that had no
   * picture starts as its paper card while its sources are asked once more.
   */
  pictures: {
    read: (key: string) => PictureOutcome | undefined
    keep: (key: string, outcome: PictureOutcome) => void
  }
  /**
   * The last complete list the page read, kept while the app stays open: a return to the page shows it at once
   * and replaces it when the fresh read completes, so the cards never empty out and load again. The Host's change
   * notices keep it current, and `watch` passes each one to the open page.
   */
  lastList: {
    read: () => readonly Artifact[] | undefined
    keep: (items: readonly Artifact[]) => void
    watch: (watcher: (sessionId: Artifact['sessionId'], items: readonly Artifact[]) => void) => () => void
  }
}

type Translate = PropsLocale<'artifacts'>['t']

/** How long the page waits after the last keystroke before it searches. */
const SEARCH_DELAY_MS = 150

/** How long the page waits before asking again while the Host is still indexing. */
const SEARCH_RETRY_MS = 2000

/** The longest the page's loader hides the cards once they are listed, however long their pictures take. */
const COVER_LIMIT_MS = 1000

/**
 * The longest the page waits for its loader's fade-in to report its end, as in a window that is not drawn, which
 * runs no transitions; the fade itself takes 260ms (`.cover` in ArtifactsPage.module.css).
 */
const FADE_LIMIT_MS = 1000

/** Cards drawn as the page opens: the rows a tall window shows, so nothing under them holds the opening up. */
const CARDS_AT_FIRST = 24

/** Cards added at a time as the reader nears the last one drawn: few, because a phone draws a batch in one go. */
const CARD_BATCH = 12

/** How many history entries keep their drawn card count and scroll offset for a return with the back button. */
const KEPT_ENTRIES = 50

/** Drawn card count and scroll offset per history entry, while the app stays open. */
const entries = new Map<string, { limit: number; top: number }>()

/**
 * The current history entry's key: the Navigation API's, which a replaced address such as a search keeps, else the
 * address itself where the browser has no Navigation API.
 * @returns a key naming the history entry.
 */
function entryKey(): string {
  const key = 'navigation' in window ? window.navigation.currentEntry?.key : undefined
  return key ?? `${location.pathname}${location.search}`
}

/**
 * The element that scrolls the page.
 * @param element - an element on the page.
 * @returns the nearest ancestor that scrolls vertically, or null.
 */
function scrollerOf(element: HTMLElement): HTMLElement | null {
  for (let node = element.parentElement; node !== null; node = node.parentElement) {
    if (/(?:auto|scroll)/u.test(getComputedStyle(node).overflowY)) return node
  }
  return null
}

/**
 * Whether a card on screen is still loading its picture.
 * @param cards - the element holding the cards, if any.
 * @returns true when a card that meets the viewport shows its own loader.
 */
function loadingInView(cards: HTMLElement | null): boolean {
  if (cards === null) return false
  for (const card of cards.querySelectorAll<HTMLElement>('[data-state="loading"]')) {
    const box = card.getBoundingClientRect()
    if (box.bottom > 0 && box.top < window.innerHeight) return true
  }
  return false
}

/**
 * The quick search, shared by every pill's address, so switching pills keeps the query and the pill filters its
 * results; it lasts while the app stays open.
 */
const quickSearch = { open: false, query: '' }

/** The hashbang field that carries the quick search's text, as in `/created#!q=alan`. */
const QUERY_FRAGMENT = 'q'

/**
 * The fields of the address's hashbang fragment.
 * @returns the fields after `#!`; empty when the fragment is not a hashbang.
 */
function hashbangFields(): URLSearchParams {
  return new URLSearchParams(location.hash.startsWith('#!') ? location.hash.slice(2) : '')
}

/**
 * The search text the address names, so a reload or a return with the back button restores the search.
 * @returns the text, or undefined when the address names none.
 */
function queryInAddress(): string | undefined {
  const fragment = hashbangFields().get(QUERY_FRAGMENT)
  return fragment === null || fragment.trim() === '' ? undefined : fragment
}

/**
 * Write the search text into the address, replacing the current history entry, so typing adds no entries and the
 * back button from an opened file returns to the same search.
 * @param query - the search text; empty removes it from the address.
 */
function writeQueryToAddress(query: string): void {
  const params = hashbangFields()
  if (query.trim() === '') params.delete(QUERY_FRAGMENT)
  else params.set(QUERY_FRAGMENT, query)
  const fragment = params.toString()
  const next = `${location.pathname}${location.search}${fragment === '' ? '' : `#!${fragment}`}`
  if (next !== `${location.pathname}${location.search}${location.hash}`) history.replaceState(history.state, '', next)
}

/** Open pages that clear their search when the reader asks for the plain page again. */
const searchResets = new Set<() => void>()

/** Clear the quick search, as the sidebar's Created row does: the plain page, every file, no search in the address. */
export function resetQuickSearch(): void {
  quickSearch.open = false
  quickSearch.query = ''
  writeQueryToAddress('')
  for (const reset of searchResets) reset()
}

/** Documents a popup shows as their own text. */
const MARKDOWN = /\.(md|markdown)$/iu

/** What a card opened: the lightbox over the page's pictures and clips, or one artifact's popup. */
type Opened =
  | { readonly kind: 'media'; readonly artifacts: readonly Artifact[]; readonly entries: readonly LightboxImage[]; readonly index: number }
  | { readonly kind: 'popup'; readonly artifact: Artifact; readonly picture: string | undefined }

/** How far the list has loaded. */
interface Loaded {
  readonly items: readonly Artifact[]
  readonly scanned: number
  readonly total: number
  readonly done: boolean
}


/**
 * Render the Artifacts page.
 * @param props - the injected list, open and preview operations, and the translator.
 * @returns the pills, the grouped grid, and the loading, empty or failed state.
 */
export function ArtifactsPage({
  kind, showKind, list, search, open, originalUrl, openFile, readText, lightboxLabels, shareLinks, markdownLabels, hrefOf, previewUrls,
  prepareFilm, lastList, pictures, t,
}:
  PropsRuntime<'conversation.start'> & ArtifactsPageInjected & PropsLocale<'artifacts'>) {
  const [loaded, setLoaded] = useState<Loaded>(() => {
    const kept = lastList.read()
    return kept === undefined ? { items: [], scanned: 0, total: 0, done: false } : { items: kept, scanned: 0, total: 0, done: true }
  })
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const root = useRef<HTMLElement>(null)
  const three = useNarrowerThan(root, THREE_CARDS_BELOW_PX)
  const two = useNarrowerThan(root, TWO_CARDS_BELOW_PX)

  useEffect(() => {
    let cancelled = false
    // Read through a call: a check before an await does not hold after it.
    const isCancelled = (): boolean => cancelled
    setFailed(false)
    // With a list already on screen, the fresh read runs behind it: each page replaces its own conversations there, so
    // new work shows with the first page, and the complete list replaces it at the end.
    const refreshing = lastList.read() !== undefined
    if (!refreshing) setLoaded({ items: [], scanned: 0, total: 0, done: false })
    // A change notice is shown at once, and laid over the read in progress, which may have read that conversation
    // before the change reached its stored log.
    const changed = new Map<Artifact['sessionId'], readonly Artifact[]>()
    const unwatch = lastList.watch((sessionId, next) => {
      changed.set(sessionId, next)
      setLoaded(value => ({ ...value, items: withSession(value.items, sessionId, next) }))
    })
    void (async () => {
      let cursor: ArtifactCursor | undefined
      let items: Artifact[] = []
      for (;;) {
        const page = await list(cursor)
        if (isCancelled()) return
        if (page === null) {
          if (!refreshing) setFailed(true)
          return
        }
        items.push(...page.items)
        if (refreshing && page.nextCursor !== null) {
          const fresh = bySession(page.items)
          setLoaded((value) => {
            const before = bySession(value.items)
            const differs = [...fresh].filter(([id, next]) => (
              !changed.has(id) && JSON.stringify(next) !== JSON.stringify(before.get(id))
            ))
            if (differs.length === 0) return value
            return { ...value, items: differs.reduce((all, [id, next]) => withSession(all, id, next), value.items) }
          })
        }
        // Older sessions may carry newly edited files, so merged pages stay ordered newest-first by artifact date.
        items.sort((a, b) => (b.edited ?? b.createdAt) - (a.edited ?? a.createdAt))
        const done = page.nextCursor === null
        if (done) {
          for (const [sessionId, next] of changed) items = withSession(items, sessionId, next)
          lastList.keep([...items])
        }
        if (!refreshing || done) {
          const read = [...items]
          const shown = done ? read : [...changed].reduce((all, [id, next]) => withSession(all, id, next), read)
          setLoaded((value) => {
            const next = keepingSame(value.items, shown)
            return next === value.items && value.done === done ? value : { items: next, scanned: page.scanned, total: page.total, done }
          })
        }
        if (done) return
        cursor = page.nextCursor
      }
    })()
    return () => {
      cancelled = true
      unwatch()
    }
  }, [list, lastList, attempt])

  // The address's search wins over the one kept in memory: a reload or a return with the back button restores it.
  const [query, setQuery] = useState(() => queryInAddress() ?? quickSearch.query)
  const [searching, setSearching] = useState(() => queryInAddress() !== undefined || quickSearch.open)
  const [found, setFound] = useState<readonly Artifact['id'][] | undefined>(undefined)
  // Whether the page opened on a search its address named, as after a reload or a return with the back button: until
  // its first answer the page shows the files whose own name or title holds the words, never every file, and asks
  // the Host without the typing pause. Typing never does; the cards stay until the answer replaces them.
  const [restoring, setRestoring] = useState(() => queryInAddress() !== undefined)
  const unpaused = useRef(restoring)
  const [busy, setBusy] = useState(false)
  const field = useRef<HTMLInputElement>(null)
  useEffect(() => {
    quickSearch.open = searching
    quickSearch.query = query
    writeQueryToAddress(query)
  }, [searching, query])
  // The app keeps the fragment when it moves to another page, so the page takes its search out of the address when
  // it goes; another pill's page writes it back as it opens, and a return with the back button finds it in the entry
  // the page left.
  useEffect(() => () => { writeQueryToAddress('') }, [])
  // The page searches once typing pauses, and again while the Host is still indexing, so newly indexed files appear.
  useEffect(() => {
    const words = query.trim()
    if (words === '') {
      setFound(undefined)
      setRestoring(false)
      setBusy(false)
      return undefined
    }
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    // A repeat while the Host is still indexing runs behind the cards, without the loader.
    const run = (repeat = false): void => {
      if (!repeat) setBusy(true)
      void search(words, controller.signal).then((value) => {
        if (controller.signal.aborted) return
        setBusy(false)
        setRestoring(false)
        if (value === null) return
        setFound(value.ids)
        if (!value.complete) timer = setTimeout(() => { run(true) }, SEARCH_RETRY_MS)
      }, () => { if (!controller.signal.aborted) setBusy(false) })
    }
    timer = setTimeout(run, unpaused.current ? 0 : SEARCH_DELAY_MS)
    unpaused.current = false
    return () => {
      controller.abort()
      if (timer !== undefined) clearTimeout(timer)
    }
  }, [query, search])
  const closeSearch = useCallback(() => {
    setSearching(false)
    setQuery('')
  }, [])
  useEffect(() => {
    searchResets.add(closeSearch)
    return () => { searchResets.delete(closeSearch) }
  }, [closeSearch])
  // A search the address named shows the matches the page can find itself until its first answer, never every file
  // for a moment.
  const pending = restoring && query.trim() !== '' && found === undefined

  const shown = useMemo(() => {
    const filtered = kind === 'all' ? loaded.items : loaded.items.filter(item => pillsOf(item).includes(kind))
    if (pending) {
      const words = query.trim().toLowerCase().split(/\s+/u)
      return filtered.filter((item) => {
        const text = `${item.title} ${item.name}`.toLowerCase()
        return words.every(word => text.includes(word))
      })
    }
    if (found === undefined) return filtered
    // A search keeps the page's own order, newest first under its date headings, showing only the matches within
    // the chosen pill.
    const matched = new Set(found)
    return filtered.filter(item => matched.has(item.id))
  }, [loaded.items, kind, found, pending, query])
  // The page draws the cards a batch at a time, the next batch once the reader is within two screens of the last card
  // drawn. A return to this history entry with the back button draws as many as it left and scrolls back to where it
  // was.
  const [entry] = useState(entryKey)
  const [back] = useState(() => entries.get(entry))
  const [limit, setLimit] = useState(() => back?.limit ?? CARDS_AT_FIRST)
  const onPage = useMemo(() => shown.slice(0, limit), [shown, limit])
  const groups = useMemo(() => groupByDate(onPage, Date.now()), [onPage])
  const [opened, setOpened] = useState<Opened | undefined>(undefined)
  // The file whose share dialog is open over the popup or lightbox.
  const [sharing, setSharing] = useState<Artifact | undefined>(undefined)
  const links = shareLinks()
  const safety = useSafetyActions()
  const shared = useSharedLinks(links, onPage, sharing === undefined)
  const close = useCallback(() => { setOpened(undefined) }, [])
  // A picture opens in the lightbox paging through every picture the page lists, and a clip through every clip, in the
  // page's order; the lightbox loads only the entry on show and its neighbours.
  const choose = useCallback((artifact: Artifact, picture: string | undefined) => {
    if (artifact.kind === 'image' || artifact.kind === 'video') {
      const media = shown.flatMap((item): { item: Artifact; entry: LightboxImage }[] => {
        if (item.kind !== artifact.kind || (item.kind !== 'image' && item.kind !== 'video')) return []
        const src = originalUrl(item)
        if (src === undefined) return []
        const poster = item.kind === 'video' ? previewUrls(item).find(isPicture) : undefined
        return [{ item, entry: { src, kind: item.kind, poster, alt: item.title, name: item.name } }]
      })
      const index = media.findIndex(({ item }) => item.id === artifact.id)
      if (index >= 0) {
        setOpened({ kind: 'media', artifacts: media.map(({ item }) => item), entries: media.map(({ entry }) => entry), index })
        return
      }
    }
    setOpened({ kind: 'popup', artifact, picture })
  }, [shown, originalUrl, previewUrls])
  // The popup's file action and text source, made once per popup so the document is read once.
  const popup = useMemo(() => {
    if (opened?.kind !== 'popup') return undefined
    const { artifact } = opened
    const url = originalUrl(artifact)
    const markdown: MarkdownSource | undefined = artifact.kind === 'document' && MARKDOWN.test(artifact.path) && url !== undefined
      ? { read: () => readText(url), labels: markdownLabels() }
      : undefined
    // A Markdown document is read in its popup, which offers only its chat.
    return { ...opened, markdown, openFile: markdown === undefined ? openFile(artifact) : undefined }
  }, [opened, originalUrl, openFile, readText, markdownLabels])
  // A shared file's link card loads with its popup, so the share dialog over it opens complete.
  const popupArtifact = popup?.artifact
  useEffect(() => {
    if (popupArtifact !== undefined) void links?.prepare(shareRequest(popupArtifact), false)
  }, [popupArtifact, links])
  const more = limit < shown.length
  const monthName = useMemo(() => new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric' }), [])
  const groupTitle = useCallback(
    (group: ArtifactGroup): string =>
      (group.fixed !== undefined ? t(`group.${group.fixed}`) : monthName.format(group.monthOf)),
    [t, monthName],
  )

  // One loader hides every card while the page opens on its address and while a search is on its way. It fades in
  // fully, its fade reporting its end, and stays until the cards are drawn and the pictures on screen have loaded, at most
  // COVER_LIMIT_MS once cards are listed; then it fades out as the cards fade in together. The page paints the loader
  // before it draws the cards.
  const [drawn, setDrawn] = useState(false)
  useEffect(() => {
    const frame = requestAnimationFrame(() => { startTransition(() => { setDrawn(true) }) })
    return () => { cancelAnimationFrame(frame) }
  }, [])
  const [covered, setCovered] = useState(true)
  const [full, setFull] = useState(false)
  const [capped, setCapped] = useState(false)
  const [, setCheck] = useState(0)
  const cardsRef = useRef<HTMLDivElement>(null)
  const sentinel = useRef<HTMLDivElement>(null)
  const restored = useRef(back === undefined)
  const noCards = !failed && (!drawn || (shown.length === 0 && (pending || !loaded.done)))
  const listed = drawn && groups.length > 0
  useLayoutEffect(() => {
    const wanted = noCards || busy
    if (!covered) {
      if (wanted) setCovered(true)
      return
    }
    const node = root.current
    if (!restored.current && listed && node !== null) {
      restored.current = true
      const scroller = scrollerOf(node)
      if (scroller !== null && back !== undefined) scroller.scrollTop = back.top
    }
    if (!full || wanted || (!capped && loadingInView(cardsRef.current))) return
    setCovered(false)
  })
  useEffect(() => {
    if (!covered) return undefined
    // Without motion the loader shows at once and no fade reports an end.
    const still = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const timer = setTimeout(() => { setFull(true) }, still ? 0 : FADE_LIMIT_MS)
    return () => {
      clearTimeout(timer)
      setFull(false)
      setCapped(false)
    }
  }, [covered])
  useEffect(() => {
    const cards = cardsRef.current
    if (!covered || capped || !listed || cards === null) return undefined
    const observer = new MutationObserver(() => { setCheck(value => value + 1) })
    observer.observe(cards, { subtree: true, attributes: true, attributeFilter: ['data-state'] })
    const timer = setTimeout(() => { setCapped(true) }, COVER_LIMIT_MS)
    return () => {
      observer.disconnect()
      clearTimeout(timer)
    }
  }, [covered, capped, listed])

  // The entry keeps the drawn count and the offset the reader scrolled to. The listener goes with the page's own
  // commit, so the offset the next page starts at is never kept for this one.
  useLayoutEffect(() => {
    const node = root.current
    const scroller = node === null ? null : scrollerOf(node)
    const keep = (): void => {
      if (!restored.current || scroller === null) return
      entries.delete(entry)
      entries.set(entry, { limit, top: scroller.scrollTop })
      for (const key of entries.keys()) {
        if (entries.size <= KEPT_ENTRIES) break
        entries.delete(key)
      }
    }
    keep()
    scroller?.addEventListener('scroll', keep, { passive: true })
    return () => { scroller?.removeEventListener('scroll', keep) }
  }, [entry, limit])
  useEffect(() => {
    const node = sentinel.current
    const scroller = root.current === null ? null : scrollerOf(root.current)
    if (!more || node === null || typeof IntersectionObserver === 'undefined') return undefined
    const observer = new IntersectionObserver((seen) => {
      if (!seen.some(item => item.isIntersecting)) return
      startTransition(() => { setLimit(value => value + CARD_BATCH) })
    }, { root: scroller, rootMargin: '0px 0px 200% 0px' })
    observer.observe(node)
    return () => { observer.disconnect() }
  }, [more, limit, listed])

  return (
    <section ref={root} className={css.root} data-cards={two ? '2' : three ? '3' : undefined} aria-label={t('title')}>
      <div className={css.content}>
        <div className={css.bar}>
          <nav className={css.tabs} aria-label={t('filters.label')}>
            <button type="button" className={css.tab} aria-pressed={kind === 'all'} onClick={() => { showKind('all') }}>
              {t('filter.all')}
            </button>
            {PILLS.map(id => (
              <button key={id} type="button" className={css.tab} aria-pressed={kind === id} onClick={() => { showKind(id) }}>
                {t(`filter.${id}`)}
              </button>
            ))}
          </nav>
          {searching
            ? (
              <label className={css.search}>
                <span className={css.searchGlyph} aria-hidden="true"><IconLucideSearch /></span>
                <input
                  ref={field}
                  className={css.searchInput}
                  type="search"
                  value={query}
                  placeholder={t('search.placeholder')}
                  aria-label={t('search.label')}
                  autoFocus
                  onChange={(event) => { setQuery(event.target.value) }}
                  onKeyDown={(event) => { if (event.key === 'Escape') closeSearch() }}
                  onBlur={() => { if (query.trim() === '') closeSearch() }}
                />
                {query !== '' && (
                  <button type="button" className={css.searchClear} aria-label={t('search.clear')} onClick={() => { setQuery(''); field.current?.focus() }}>
                    <IconLucideX />
                  </button>
                )}
              </label>
            )
            : (
              <button type="button" className={css.searchToggle} aria-label={t('search.label')} onClick={() => { setSearching(true) }}>
                <IconLucideSearch />
              </button>
            )}
        </div>
        {failed && (
          <div className={css.state}>
            <p>{t('failed')}</p>
            <button type="button" className={css.retry} onClick={() => { setAttempt(value => value + 1) }}>{t('retry')}</button>
          </div>
        )}
        <div className={css.body} data-covered={covered ? '' : undefined}>
          <div
            className={css.cover} role={covered ? 'status' : undefined} aria-label={covered ? t('loading') : undefined} aria-hidden={!covered}
            onTransitionEnd={(event) => {
              if (covered && event.target === event.currentTarget && event.propertyName === 'opacity') setFull(true)
            }}
          >
            <span><Spinner /></span>
          </div>
          {listed && (
            <div ref={cardsRef} className={css.cards}>
              {groups.map(group => (
                <section key={group.key} className={css.group} aria-label={groupTitle(group)}>
                  <h2 className={css.groupTitle}>{groupTitle(group)}</h2>
                  <div className={css.grid}>
                    {group.items.map(artifact => (
                      <ArtifactCard
                        key={artifact.id}
                        artifact={artifact}
                        t={t}
                        urls={previewUrls(artifact)}
                        prepareFilm={prepareFilm}
                        pictures={pictures}
                        href={hrefOf(artifact)}
                        sharedUrl={shared.get(fileOf(artifact))}
                        onOpen={choose}
                      />
                    ))}
                  </div>
                </section>
              ))}
            </div>
          )}
          {listed && more && <div ref={sentinel} className={css.sentinel} aria-hidden="true" />}
        </div>
        {/* Once the cards show, the scan's spinner sits under the grid. */}
        {!failed && !covered && !pending && !loaded.done && shown.length > 0 && (
          <span className={css.progress} role="status" aria-label={t('loading')}><Spinner /></span>
        )}
        {!failed && !covered && found !== undefined && shown.length === 0 && (
          <div className={css.state}><p>{t('search.empty', { query: query.trim() })}</p></div>
        )}
        {!failed && !covered && !pending && found === undefined && loaded.done && shown.length === 0 && (
          <div className={css.state}><p>{t(loaded.items.length === 0 ? 'empty' : 'emptyFilter')}</p></div>
        )}
      </div>
      {opened?.kind === 'media' && (
        <ImageLightbox
          images={opened.entries} index={opened.index} labels={lightboxLabels()} covered={sharing !== undefined} onClose={close}
          chat={{
            label: t('dialog.conversation'),
            open: (index) => {
              const artifact = opened.artifacts[index]
              if (artifact === undefined) return
              close()
              open(artifact)
            },
          }}
          share={links === undefined ? undefined : {
            label: t('dialog.share'),
            open: (index) => {
              const artifact = opened.artifacts[index]
              if (artifact !== undefined) setSharing(artifact)
            },
          }}
          report={safety === undefined ? undefined : {
            label: safety.labels.report,
            open: (index) => {
              const artifact = opened.artifacts[index]
              const entry = opened.entries[index]
              if (artifact === undefined || entry === undefined) return
              const picture = entry.kind === 'video' ? entry.poster : entry.src
              safety.report({
                kind: 'picture',
                subject: { sessionId: String(artifact.sessionId) },
                excerpt: artifact.title,
                ...picture === undefined ? {} : { pictures: [picture] },
              })
            },
          }}
        />
      )}
      {popup !== undefined && (
        <ArtifactDialog
          artifact={popup.artifact} picture={popup.picture} markdown={popup.markdown} openFile={popup.openFile} t={t}
          onShare={links === undefined ? undefined : () => { setSharing(popup.artifact) }}
          onShareNear={() => { void links?.prepare(shareRequest(popup.artifact), true) }}
          // Escape reaches the share dialog's listener and this one in one keydown; while sharing, only that one closes.
          onConversation={() => { open(popup.artifact) }} onClose={() => { if (sharing === undefined) close() }}
        />
      )}
      {/* The share dialog opens over the popup or lightbox, which stays open beneath it. */}
      {links !== undefined && sharing !== undefined && (
        <links.FileShareDialog
          sessionId={sharing.sessionId} path={sharing.path} copy={sharing.attachmentId} onClose={() => { setSharing(undefined) }}
        />
      )}
    </section>
  )
}

/** One file's key among the page's public links: its Session and path. */
function fileOf(artifact: Artifact): string {
  return `${artifact.sessionId}\n${artifact.path}`
}

/**
 * One file as the share service asks for it. A stored copy is named too, since a file shared from its copy is keyed
 * by it.
 * @param artifact - the file's artifact.
 * @returns the request.
 */
export function shareRequest({ sessionId, path, attachmentId }: Artifact): MessageShareFileRequest {
  return { sessionId, path, ...attachmentId === undefined ? {} : { copy: attachmentId } }
}

/**
 * The public links of the drawn cards, by {@link fileOf}. Each card is looked up once as it is drawn; a published
 * page is skipped, since its site shows instead. Every drawn card is looked up again once the share dialog closes,
 * which may have made or deleted links.
 * @param links - the share service, absent when no plugin provides it.
 * @param drawn - the cards on the page.
 * @param idle - false while the share dialog is open.
 * @returns each linked file's public URL.
 */
function useSharedLinks(links: ShareLinks | undefined, drawn: readonly Artifact[], idle: boolean): ReadonlyMap<string, string> {
  const [shared, setShared] = useState<ReadonlyMap<string, string>>(() => new Map())
  const checked = useRef(new Set<string>())
  const wasIdle = useRef(idle)
  useEffect(() => {
    if (links === undefined || !idle) {
      wasIdle.current = idle
      return
    }
    if (!wasIdle.current) checked.current.clear()
    wasIdle.current = true
    const files = drawn.filter(item => !(item.kind === 'page' && item.publishedUrl !== undefined) && !checked.current.has(fileOf(item)))
    if (files.length === 0) return
    for (const item of files) checked.current.add(fileOf(item))
    void links.fileLinks(files.map(shareRequest)).then((result) => {
      if (!result.ok) {
        // The next drawn batch asks again.
        for (const item of files) checked.current.delete(fileOf(item))
        return
      }
      const found = new Map(result.value.links.map(({ sessionId, path, link }) => [`${sessionId}\n${path}`, link.url]))
      setShared((current) => {
        const next = new Map(current)
        for (const item of files) {
          const url = found.get(fileOf(item))
          if (url === undefined) next.delete(fileOf(item))
          else next.set(fileOf(item), url)
        }
        return next
      })
    })
  }, [links, drawn, idle])
  return shared
}

/**
 * How each card's picture settled while the app stays open: the index of the candidate URL that loaded, or the
 * number of candidates when none did. A picture is keyed by its candidate URLs, which name the file's version. A
 * card shown again, such as on a return from a conversation, starts from that outcome, so
 * it paints at once from the browser's cache instead of queueing, showing its spinner and fading in again.
 */
const settled = new Map<string, number>()

/**
 * Whether a card source is the Host's card picture, which every kind draws as a still, rather than the file itself.
 * @param url - a candidate source.
 * @returns true for an `/api/artifact-preview` address.
 */
function isPicture(url: string | undefined): boolean {
  return url !== undefined && new URL(url, 'http://local').pathname.endsWith('/api/artifact-preview')
}

/** The ground colour each picture's card fades into, by picture URL, sampled once while the app stays open. */
const grounds = new Map<string, string>()

/**
 * One artifact card. An image or video draws itself, trying each candidate URL in turn, and a video plays
 * silently while hovered. Any other kind, and a
 * picture none of whose sources load, is a paper card with the kind and the name in ink.
 * The card is a link: a plain click opens the artifact's lightbox or popup, and a modified or middle click, or the
 * browser's own link menu, opens its address in a new tab.
 * It draws again only when what it shows changed: a batch added while the reader scrolls would otherwise draw every card
 * above it again, longer with each batch.
 * @param props - the artifact, its candidate preview URLs, the film request, its address, its public link, the translator and the
 * open handler,
 * which receives the artifact and the picture the card drew.
 * @returns the card link.
 */
const ArtifactCard = memo(function ArtifactCard({ artifact, urls, prepareFilm, pictures, href, sharedUrl, t, onOpen }: {
  artifact: Artifact
  urls: readonly string[]
  prepareFilm: ArtifactsPageInjected['prepareFilm']
  pictures: ArtifactsPageInjected['pictures']
  href: string
  sharedUrl: string | undefined
  t: Translate
  onOpen: (artifact: Artifact, picture: string | undefined) => void
}) {
  const settleKey = urls.length > 0 ? urls.join('\n') : undefined
  useEffect(() => { if (artifact.pending === true) prepareFilm(artifact) }, [artifact, prepareFilm])
  // A clip loads only near the page, so only an outcome that ended on a
  // Host picture, or on none, starts from what an earlier visit kept.
  const [before] = useState(() => {
    const outcome = settleKey === undefined ? undefined : pictures.read(settleKey)
    return outcome !== undefined && (outcome[0] >= urls.length || isPicture(urls[outcome[0]])) ? outcome : undefined
  })
  // A picture that had none on an earlier visit is asked for again once per page load, behind its paper card.
  const [recheck] = useState(() => settleKey !== undefined && !settled.has(settleKey) && before !== undefined && before[0] >= urls.length)
  const kept = recheck ? undefined : before
  const [attempt, setAttempt] = useState(() => (settleKey === undefined ? 0 : settled.get(settleKey) ?? kept?.[0] ?? 0))
  const [ready, setReady] = useState(() => {
    if (settleKey === undefined || (!settled.has(settleKey) && kept === undefined)) return false
    const start = settled.get(settleKey) ?? kept?.[0] ?? 0
    return start >= urls.length || isPicture(urls[start])
  })
  const [hovered, setHovered] = useState(false)
  const url = urls[attempt]
  // A clip plays only when its Host picture is not drawn.
  const video = artifact.kind === 'video' && url !== undefined && !isPicture(url)
  // Over its picture, a hovered clip plays itself, and leaving the card shows the picture again.
  const clip = artifact.kind === 'video' ? urls.find(source => !isPicture(source)) : undefined
  const playOver = hovered && ready && isPicture(url)
  const next = useCallback(() => {
    if (settleKey !== undefined && attempt + 1 >= urls.length) {
      settled.set(settleKey, urls.length)
      // A picture with no source that loads is kept as such, so the next visit shows its paper card at once.
      pictures.keep(settleKey, [urls.length])
    }
    setAttempt(attempt + 1)
  }, [settleKey, attempt, urls.length, pictures])
  const show = useCallback(() => {
    if (settleKey !== undefined) {
      settled.set(settleKey, attempt)
      if (isPicture(url)) {
        const colour = url === undefined ? undefined : grounds.get(url)
        pictures.keep(settleKey, colour === undefined ? [attempt] : [attempt, colour])
      }
    }
    setReady(true)
  }, [settleKey, attempt, url, pictures])
  const [ground, setGround] = useState(() => (url === undefined ? undefined : grounds.get(url) ?? before?.[1]))
  // The card takes its picture's own colour under the fade, read once per picture.
  const sample = useCallback((element: HTMLImageElement | HTMLVideoElement) => {
    if (url === undefined) return
    const known = grounds.get(url)
    if (known !== undefined) { setGround(known); return }
    sampleGround(element, (colour) => {
      grounds.set(url, colour)
      setGround(colour)
      if (settleKey !== undefined && isPicture(url)) pictures.keep(settleKey, [attempt, colour])
    })
  }, [url, settleKey, attempt, pictures])
  // A cached image can finish before React attaches its listener, so the element's own state is read on mount.
  const imageRef = useCallback((element: HTMLImageElement | null) => {
    if (element === null || !element.complete || element.naturalWidth === 0) return
    sample(element)
    show()
  }, [sample, show])
  const card = useRef<HTMLAnchorElement>(null)
  // A video waits for a turn like a picture: every card loading its clip at once would hold the page's requests.
  const picture = url !== undefined
  // A picture already shown once comes from the browser's cache and needs no turn.
  const turn = usePictureTurn(card, picture && !ready)
  // A picture whose sources all failed, and one that loaded, give their turn back.
  const { done } = turn
  useEffect(() => { if (url === undefined || ready) done() }, [url, ready, done])
  // A recheck stays a paper card until a picture arrives: no spinner, no shade.
  const pictured = url !== undefined && (ready || !recheck)
  const state = !pictured ? 'paper' : ready ? 'ready' : 'loading'
  // A published page shows its site; any other file with a public link shows that link.
  const badge = artifact.kind === 'page' && artifact.publishedUrl !== undefined
    ? { published: true, url: artifact.publishedUrl }
    : sharedUrl === undefined ? undefined : { published: false, url: sharedUrl }
  return (
    <a
      ref={card} href={href} className={css.card} data-kind={artifact.kind} data-family={artifact.family} data-state={state}
      style={ground === undefined ? undefined : { background: ground }}
      aria-label={t('open', { name: artifact.title })} title={artifact.title === artifact.name ? artifact.name : `${artifact.title} \u00b7 ${artifact.name}`}
      onClick={(event) => {
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
        event.preventDefault()
        onOpen(artifact, ready && url !== undefined ? url : undefined)
      }}
      onMouseEnter={() => { setHovered(true) }} onMouseLeave={() => { setHovered(false) }}
      onFocus={() => { setHovered(true) }} onBlur={() => { setHovered(false) }}
    >
      {url !== undefined && (video
        ? (turn.granted || ready) && (
          <video
            key={url} className={css.image} src={url} preload="metadata" muted loop playsInline aria-hidden="true"
            onLoadedData={(event) => { sample(event.currentTarget); show() }} onError={next}
            onMouseEnter={(event) => { void event.currentTarget.play().catch(() => {}) }}
            onMouseLeave={(event) => { event.currentTarget.pause() }}
          />
        )
        : (turn.granted || ready) && <img key={url} ref={imageRef} className={css.image} src={url} alt="" loading="lazy" decoding="async" onLoad={(event) => { sample(event.currentTarget); show() }} onError={next} />)}
      {playOver && clip !== undefined && (
        <video key={clip} className={css.playing} src={clip} autoPlay muted loop playsInline aria-hidden="true" />
      )}
      {badge !== undefined && (
        <button
          type="button"
          className={css.view}
          title=""
          aria-label={t('view')}
          data-badge={badge.published ? 'published' : 'shared'}
          onClick={(event) => {
            event.preventDefault()
            event.stopPropagation()
            window.open(badge.url, '_blank', 'noopener,noreferrer')
          }}
        >
          {badge.published ? <IconLucideGlobeCheck /> : <IconLucideShare2 />}
        </button>
      )}
      {pictured && <span className={css.shade} aria-hidden="true" />}
      {/* A file with no picture, such as an app that runs only on its own server, shows its kind's glyph. */}
      {state === 'paper' && <span className={css.placeholder} aria-hidden="true"><OutlineFileIcon kind={outlineFileKind(artifact.path, '')} /></span>}
      <span className={css.caption}>
        <span className={css.title}>{artifact.title}</span>
        <span className={css.kind}>{t(`kind.${artifact.kind}`)}</span>
      </span>
      {/* Kept mounted while anything loads into the card, so it fades out as the content arrives, as on Inspiration. */}
      {pictured && <span className={css.preloader} aria-hidden="true"><Spinner /></span>}
    </a>
  )
})
