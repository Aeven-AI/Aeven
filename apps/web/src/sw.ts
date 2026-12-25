/**
 * The Aeven Web service worker: it answers requests for generated files, card pictures, stored copies and films from
 * the signed-in account's own cache (see `file-cache.ts`), answers the shell's hashed files and the plugin bundles from
 * a code cache every account shares (see `code-cache.ts`), answers the Inspiration page's example pictures from a
 * gallery cache every account shares (see `gallery-cache.ts`), sends the reads a visit begins with when its page is
 * requested (see `early-reads.ts`), and leaves every other request to the browser. The page tells it which account is
 * signed in; a file request made while it knows none is not kept, and another account's file cache and early reads are
 * deleted when the account changes or signs out.
 */
import { EarlyReads, pageRequest, readKept, type KeptEarlyReads } from './early-reads.ts'
import { CodeCache, codeCacheable } from './code-cache.ts'
import { FileCache, cacheable } from './file-cache.ts'
import { GalleryCache, galleryCacheable } from './gallery-cache.ts'

/** Prefix of each account's cache name. */
const CACHE_PREFIX = 'aeven-files-v1:'

/** The cache holding the signed-in account's id across worker restarts. */
const META_CACHE = 'aeven-files-meta'
const ACCOUNT_KEY = '/__aeven-file-cache-account'

/** Most bytes kept per account, and the largest single answer kept. */
const MAX_BYTES = 2 * 1024 * 1024 * 1024
const MAX_ENTRY_BYTES = 256 * 1024 * 1024

/**
 * The cache of Aeven Web's code, and the most answers it keeps: one build's shell and plugin bundles are a few hundred
 * files, so the limit holds the current build and the one before it.
 */
const CODE_CACHE = 'aeven-code-v1'
const CODE_MAX_ENTRIES = 1500

/**
 * The cache of the Inspiration page's example pictures, the most copies it keeps, and the age after which a view also
 * fetches a picture again: the gallery ships about 800 pictures, and a release that replaces one shows within a day.
 */
const GALLERY_CACHE = 'aeven-gallery-v1'
const GALLERY_MAX_ENTRIES = 2000
const GALLERY_REFRESH_MS = 24 * 60 * 60 * 1000

/**
 * Where the reads a visit begins with are kept across worker restarts, and the oldest an answer to one may be when
 * its page takes it: a document that takes longer than this to arrive sends its own requests.
 */
const EARLY_KEY = '/__aeven-early-reads'
const EARLY_FRESH_MS = 3000

/** How many card pictures are fetched ahead together. */
const WARM_AT_ONCE = 3

/**
 * A message from the page, read as untrusted input: `aeven-file-cache/account` names the signed-in account's id in
 * `account`, or null when nobody is signed in, and `aeven-file-cache/warm` lists addresses to fetch ahead in `urls`,
 * such as the Created page's card pictures, and `aeven-early-reads/kept` hands over the reads the account's next visit
 * begins with (see `readKept`).
 */
interface PageMessage {
  readonly type?: unknown
  readonly account?: unknown
  readonly urls?: unknown
}

/** One window of this origin, as the service worker sees it. */
interface WindowClient {
  readonly url: string
  focus(): Promise<WindowClient>
  postMessage(message: unknown): void
}

/** A delivered push's notification fields, read as untrusted input from the Aeven API's payload. */
interface PushPayload {
  readonly sessionId?: unknown
  readonly invitationId?: unknown
  readonly title?: unknown
  readonly body?: unknown
}

/** The parts of the service worker scope this script uses; the DOM library it is compiled with declares none. */
interface WorkerScope {
  readonly location: { readonly origin: string }
  readonly clients: {
    claim(): Promise<void>
    matchAll(options: { type: 'window'; includeUncontrolled: boolean }): Promise<readonly WindowClient[]>
    openWindow(url: string): Promise<WindowClient | null>
  }
  readonly registration: {
    showNotification(
      title: string,
      options: { body?: string; tag?: string; renotify?: boolean; data?: unknown; icon?: string; badge?: string },
    ): Promise<void>
  }
  skipWaiting(): Promise<void>
  addEventListener(type: 'push', listener: (event: { data: { json(): unknown } | null; waitUntil(work: Promise<unknown>): void }) => void): void
  addEventListener(
    type: 'notificationclick',
    listener: (event: { notification: { data: unknown; close(): void }; waitUntil(work: Promise<unknown>): void }) => void,
  ): void
  addEventListener(type: 'install' | 'activate', listener: (event: { waitUntil(work: Promise<unknown>): void }) => void): void
  addEventListener(type: 'message', listener: (event: { data: unknown; waitUntil(work: Promise<unknown>): void }) => void): void
  addEventListener(
    type: 'fetch',
    listener: (event: {
      request: Request
      /** The window the request comes from, and for a page request the window the page loads into. */
      clientId: string
      resultingClientId: string
      respondWith(answer: Promise<Response>): void
      waitUntil(work: Promise<unknown>): void
    }) => void,
  ): void
}

const scope = globalThis as unknown as WorkerScope

/** The account the page last named; undefined until read from the meta cache after a restart. */
let account: Promise<string | null> | undefined
/** The file cache of the account in use. */
let files: { readonly account: string; readonly cache: Promise<FileCache> } | undefined

/** The reads the page last handed over; undefined until read from the meta cache after a restart. */
let keptEarly: Promise<KeptEarlyReads | null> | undefined
const early = new EarlyReads({
  origin: scope.location.origin,
  fetch: (url, init) => fetch(url, init),
  now: () => Date.now(),
  // eslint-disable-next-line no-restricted-properties -- a service worker runs only in a secure context, where the browser offers it
  randomId: () => crypto.randomUUID(),
  freshMs: EARLY_FRESH_MS,
})

function currentEarly(): Promise<KeptEarlyReads | null> {
  keptEarly ??= caches.open(META_CACHE)
    .then(meta => meta.match(EARLY_KEY))
    .then(async kept => kept === undefined ? null : readKept(await kept.json()), () => null)
  return keptEarly
}

async function setEarly(next: KeptEarlyReads | null): Promise<void> {
  keptEarly = Promise.resolve(next)
  const meta = await caches.open(META_CACHE)
  if (next === null) await meta.delete(EARLY_KEY)
  else await meta.put(EARLY_KEY, new Response(JSON.stringify(next)))
}

function currentAccount(): Promise<string | null> {
  account ??= caches.open(META_CACHE)
    .then(meta => meta.match(ACCOUNT_KEY))
    .then(async kept => (kept === undefined ? null : await kept.text()) || null, () => null)
  return account
}

async function setAccount(next: string | null): Promise<void> {
  account = Promise.resolve(next)
  // The reads carry their account's bearer, so they leave with the account.
  if ((await currentEarly())?.account !== next) await setEarly(null)
  const meta = await caches.open(META_CACHE)
  if (next === null) await meta.delete(ACCOUNT_KEY)
  else await meta.put(ACCOUNT_KEY, new Response(next))
  // One browser profile holds one account's files at a time.
  for (const name of await caches.keys()) {
    if (name.startsWith(CACHE_PREFIX) && name !== `${CACHE_PREFIX}${next ?? ''}`) await caches.delete(name)
  }
}

function cacheOf(owner: string, background: (work: Promise<unknown>) => void): Promise<FileCache> {
  if (files?.account !== owner) {
    files = {
      account: owner,
      cache: caches.open(`${CACHE_PREFIX}${owner}`).then(cache => new FileCache({
        cache: {
          match: key => cache.match(key),
          put: (key, response) => cache.put(key, response),
          delete: key => cache.delete(key),
        },
        fetch: request => fetch(request),
        now: () => Date.now(),
        maxBytes: MAX_BYTES,
        maxEntryBytes: MAX_ENTRY_BYTES,
        background,
      })),
    }
  }
  return files.cache
}

/** Message a window receives when a notification is clicked; `@aeven/client-ui-push` opens the chat or invitation it names. */
const OPEN_EVENT = 'aeven-push/open'

// Every push shows a notification: a browser may revoke a subscription whose pushes show none.
scope.addEventListener('push', (event) => {
  let payload: PushPayload = {}
  try {
    payload = event.data?.json() ?? {}
  } catch {
    // A payload that is not JSON still shows the product's name.
  }
  const sessionId = typeof payload.sessionId === 'string' ? payload.sessionId : undefined
  const invitationId = typeof payload.invitationId === 'string' ? payload.invitationId : undefined
  const tag = sessionId ?? invitationId
  event.waitUntil(scope.registration.showNotification(typeof payload.title === 'string' && payload.title !== '' ? payload.title : 'Æven', {
    ...typeof payload.body === 'string' ? { body: payload.body } : {},
    // One notification per chat or invitation: a newer one replaces it and alerts again.
    ...tag === undefined ? {} : { tag, renotify: true, data: { sessionId, invitationId } },
    icon: '/web-app-manifest-192x192.png',
    // Android's status bar draws the badge's alpha alone; without one it draws the browser's own icon.
    badge: '/notification-badge-96x96.png',
  }))
})

// A click brings a window of this origin forward and opens the chat or invitation there, or opens it in a new window.
scope.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const data = event.notification.data as { sessionId?: unknown; invitationId?: unknown } | null
  const sessionId = typeof data?.sessionId === 'string' ? data.sessionId : undefined
  const invitationId = typeof data?.invitationId === 'string' ? data.invitationId : undefined
  event.waitUntil(scope.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async (windows) => {
    const open = windows[0]
    if (open !== undefined) {
      await open.focus()
      if (sessionId !== undefined || invitationId !== undefined) open.postMessage({ type: OPEN_EVENT, sessionId, invitationId })
      return
    }
    await scope.clients.openWindow(invitationId !== undefined
      ? `/invite/${encodeURIComponent(invitationId)}?review`
      : sessionId === undefined ? '/' : `/c/${encodeURIComponent(sessionId)}`)
  }))
})

scope.addEventListener('install', (event) => { event.waitUntil(scope.skipWaiting()) })
scope.addEventListener('activate', (event) => { event.waitUntil(scope.clients.claim()) })

scope.addEventListener('message', (event) => {
  const message = event.data as PageMessage | null
  if (message === null || typeof message !== 'object') return
  if (message.type === 'aeven-file-cache/account') {
    event.waitUntil(setAccount(typeof message.account === 'string' && message.account !== '' ? message.account : null))
    return
  }
  if (message.type === 'aeven-early-reads/kept') {
    event.waitUntil(setEarly(readKept(message)))
    return
  }
  if (message.type !== 'aeven-file-cache/warm' || !Array.isArray(message.urls)) return
  const urls = (message.urls as unknown[]).filter((url): url is string => typeof url === 'string'
    && cacheable(new Request(url), scope.location.origin))
  event.waitUntil(currentAccount().then(async (owner) => {
    if (owner === null) return
    await (await cacheOf(owner, (work) => { event.waitUntil(work) })).warm(urls, WARM_AT_ONCE)
  }))
})

scope.addEventListener('fetch', (event) => {
  if (pageRequest(event.request, scope.location.origin)) {
    // The browser fetches the page itself; the reads only leave alongside it.
    event.waitUntil(early.begin(currentEarly(), event.resultingClientId, new URL(event.request.url).pathname))
    return
  }
  if (early.pending(event.clientId) && event.request.method === 'POST') {
    event.respondWith(early.answer(event.request, event.clientId)
      // A request with no early answer, or one whose answer cannot be read, goes to the Host as the page sent it.
      .then(async answer => answer ?? await fetch(event.request), async () => await fetch(event.request)))
    return
  }
  if (codeCacheable(event.request, scope.location.origin)) {
    event.respondWith(caches.open(CODE_CACHE)
      .then(async cache => await new CodeCache({
        cache,
        fetch: request => fetch(request),
        maxEntries: CODE_MAX_ENTRIES,
        background: (work) => { event.waitUntil(work) },
      }).respond(event.request))
      // A cache that cannot be opened or read must never cost the page its code.
      .catch(async () => await fetch(event.request)))
    return
  }
  if (galleryCacheable(event.request, scope.location.origin)) {
    event.respondWith(caches.open(GALLERY_CACHE)
      .then(async cache => await new GalleryCache({
        cache,
        fetch: request => fetch(request),
        now: () => Date.now(),
        refreshAfterMs: GALLERY_REFRESH_MS,
        maxEntries: GALLERY_MAX_ENTRIES,
        background: (work) => { event.waitUntil(work) },
      }).respond(event.request))
      // A cache that cannot be opened or read must never cost the page its pictures.
      .catch(async () => await fetch(event.request)))
    return
  }
  if (!cacheable(event.request, scope.location.origin)) return
  event.respondWith(currentAccount().then(async (owner) => {
    // Nobody signed in, as far as this worker knows: the Host answers, and nothing is kept.
    if (owner === null) return await fetch(event.request)
    try {
      return await (await cacheOf(owner, (work) => { event.waitUntil(work) })).respond(event.request)
    } catch {
      // A cache that cannot be read or written, such as a full disk, must never cost the reader the file.
      return await fetch(event.request)
    }
  }))
})
