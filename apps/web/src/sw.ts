/**
 * The Aeven Web service worker: it answers requests for generated files, card pictures, stored copies and films from
 * the signed-in account's own cache (see `file-cache.ts`), answers the shell's hashed files and the plugin bundles from
 * a code cache every account shares (see `code-cache.ts`), answers the Inspiration page's example pictures from a
 * gallery cache every account shares (see `gallery-cache.ts`), and leaves every other request to the browser. The page
 * tells it which account is signed in; a file request made while it knows none is not kept, and another account's
 * file cache is deleted when the account changes or signs out.
 */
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

/** How many card pictures are fetched ahead together. */
const WARM_AT_ONCE = 3

/**
 * A message from the page, read as untrusted input: `aeven-file-cache/account` names the signed-in account's id in
 * `account`, or null when nobody is signed in, and `aeven-file-cache/warm` lists addresses to fetch ahead in `urls`,
 * such as the Created page's card pictures.
 */
interface PageMessage {
  readonly type?: unknown
  readonly account?: unknown
  readonly urls?: unknown
}

/** The parts of the service worker scope this script uses; the DOM library it is compiled with declares none. */
interface WorkerScope {
  readonly location: { readonly origin: string }
  readonly clients: { claim(): Promise<void> }
  skipWaiting(): Promise<void>
  addEventListener(type: 'install' | 'activate', listener: (event: { waitUntil(work: Promise<unknown>): void }) => void): void
  addEventListener(type: 'message', listener: (event: { data: unknown; waitUntil(work: Promise<unknown>): void }) => void): void
  addEventListener(
    type: 'fetch',
    listener: (event: { request: Request; respondWith(answer: Promise<Response>): void; waitUntil(work: Promise<unknown>): void }) => void,
  ): void
}

const scope = globalThis as unknown as WorkerScope

/** The account the page last named; undefined until read from the meta cache after a restart. */
let account: Promise<string | null> | undefined
/** The file cache of the account in use. */
let files: { readonly account: string; readonly cache: Promise<FileCache> } | undefined

function currentAccount(): Promise<string | null> {
  account ??= caches.open(META_CACHE)
    .then(meta => meta.match(ACCOUNT_KEY))
    .then(async kept => (kept === undefined ? null : await kept.text()) || null, () => null)
  return account
}

async function setAccount(next: string | null): Promise<void> {
  account = Promise.resolve(next)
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

scope.addEventListener('install', (event) => { event.waitUntil(scope.skipWaiting()) })
scope.addEventListener('activate', (event) => { event.waitUntil(scope.clients.claim()) })

scope.addEventListener('message', (event) => {
  const message = event.data as PageMessage | null
  if (message === null || typeof message !== 'object') return
  if (message.type === 'aeven-file-cache/account') {
    event.waitUntil(setAccount(typeof message.account === 'string' && message.account !== '' ? message.account : null))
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
