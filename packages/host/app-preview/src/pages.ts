/**
 * The documents and scripts the preview origin serves itself, beside the workspace's files: the page a request
 * without a credential receives, the service worker that carries the credential, and the script every served page
 * runs first.
 * @module
 */
import { createHash } from 'node:crypto'

/** Path prefix of everything the preview origin serves that is not a workspace file. */
export const OWN_PREFIX = '/__aeven/'

/** Path of the service worker script. */
export const WORKER_PATH = `${OWN_PREFIX}sw.js`

/** Path of the script a page shown from its app's current build also runs, and of the connection that script opens. */
export const FOLLOW_PATH = `${OWN_PREFIX}follow`

/** Path of the script every served page runs first. */
export const PAGE_SCRIPT_PATH = `${OWN_PREFIX}page.js`

/**
 * Path of a site's entry address: it always answers the entry document, which lets the reader in and then loads the
 * address its `to` parameter names. The app frames it, so the owner reaches the workspace's page even where the
 * same address answers visitors with a published copy.
 */
export const ENTER_PATH = `${OWN_PREFIX}enter`

/** Start of the path a phone downloads an app's Android file from; the file's random part follows it. */
export const PHONE_APP_PREFIX = `${OWN_PREFIX}phone/`

/** Path a grant is exchanged for a credential at. */
export const GRANT_PATH = `${OWN_PREFIX}grant`

/** Request header the service worker states the credential in. */
export const CREDENTIAL_HEADER = 'x-aeven-preview'

/**
 * Request header the service worker states a grant in on the page load that follows the entry document. The answer
 * names the credential the grant bought in {@link CREDENTIAL_HEADER}, so letting a reader in costs no request of its own.
 */
export const GRANT_HEADER = 'x-aeven-preview-grant'

/** Cookie that holds the credential in a browser without service workers, such as an iPhone app's web view. */
export const CREDENTIAL_COOKIE = 'aeven-preview'

/**
 * Request header the service worker adds to a request that loads a document. A request the worker forwards no
 * longer says what it loads, and the server answers its entry document only to one that loads a document.
 */
export const NAVIGATION_HEADER = 'x-aeven-preview-navigation'

/**
 * Response header that repeats a page's entity tag for the service worker. Cloudflare removes `ETag` from every HTML
 * answer it passes on, which leaves the browser's own cache nothing to ask with.
 */
export const PAGE_TAG_HEADER = 'x-aeven-preview-tag'

/** Most pages of one site the service worker keeps; the page kept longest leaves first. */
const MAX_KEPT_PAGES = 20

/** Message field that marks a message between a preview frame and the app that frames it. */
export const CHANNEL = 'avnAppPreview'

/** How long a framed entry document waits for the app's grant before asking again, in milliseconds. */
const GRANT_ASK_MS = 2000

/** How often a framed entry document asks the app for a grant before it stops. */
const GRANT_ASKS = 10

/** Start of the address fragment that carries a grant to a site opened in a tab of its own. */
export const GRANT_FRAGMENT = '#__aeven_grant='

/** What a reader without access is told, by the browser's language. */
const NOT_SHARED = {
  en: 'This isn’t shared.',
  es: 'Esto no está compartido.',
  zh: '此内容未共享。',
}

/**
 * The document a navigation without a valid credential receives, under a `404` status. Framed by the app, it asks
 * the app for a grant; opened by the app in a tab of its own, it takes the grant from the address fragment. It
 * hands the grant to the service worker and loads the address again, without the fragment; the worker states the
 * grant on that load, whose answer brings the credential. The worker is registered while the grant is on its way, and
 * the document waits for the worker of its own version: one an earlier document registered may know no grant. In a
 * browser without service workers the document exchanges the grant itself, for a cookie. A reader who
 * opened the address directly, and a frame whose app gives no grant, is told the address is not shared. A framed
 * document asks again every `GRANT_ASK_MS` until the app answers, and waiting is no attempt. After two grants that did
 * not reach the page, or in a browser that refuses the service worker or the cookie, it tells the app the preview
 * cannot run here.
 * @param signIn - for a site its owner shared, the app address that lets an invited reader in, to which the page's
 * path is appended; a reader who opened the site directly is sent there once.
 * @returns the document's text.
 */
export function entryDocument(signIn?: string): string {
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="robots" content="noindex">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title></title>
<style>
  html, body { height: 100%; margin: 0; }
  body { display: grid; place-items: center; font: 15px/1.5 system-ui, sans-serif; color: #6b6b6b; background: #fff; }
  @media (prefers-color-scheme: dark) { body { color: #9a9a9a; background: #161616; } }
</style>
</head>
<body>
<p id="note" hidden></p>
<script>
(() => {
  const KEY = ${JSON.stringify(CHANNEL)};
  const TEXT = ${JSON.stringify(NOT_SHARED)};
  const show = () => {
    const note = document.getElementById('note');
    const language = (navigator.language || 'en').slice(0, 2).toLowerCase();
    note.textContent = TEXT[language] || TEXT.en;
    note.hidden = false;
  };
  const FRAGMENT = ${JSON.stringify(GRANT_FRAGMENT)};
  // The address to load once the reader is in: the one of this site the entry address names, else this one without its fragment.
  const named = location.pathname === ${JSON.stringify(ENTER_PATH)} ? new URLSearchParams(location.search).get('to') || '/' : null;
  const inside = (path) => {
    try {
      const url = new URL(path, location.origin);
      return url.origin === location.origin ? url.href : '/';
    } catch (error) { return '/'; }
  };
  const target = named === null ? location.href.replace(/#.*$/, '') : inside(named);
  const framed = parent !== window;
  const carried = location.hash.startsWith(FRAGMENT) ? location.hash.slice(FRAGMENT.length) : '';
  const fail = () => { show(); if (framed) parent.postMessage({ [KEY]: 'unsupported' }, '*'); };
  const SIGN_IN = ${JSON.stringify(signIn ?? '')};
  // Opened directly, a site its owner shared sends the reader to the app once, which lets an invited one in.
  if (!framed && carried === '') {
    let sent = false;
    try { sent = sessionStorage.getItem(KEY + ':sent') === '1'; sessionStorage.setItem(KEY + ':sent', '1'); } catch (error) { sent = true; }
    if (SIGN_IN === '' || sent) { show(); return; }
    location.replace(SIGN_IN + encodeURIComponent(location.pathname));
    return;
  }
  const cookie = !('serviceWorker' in navigator);
  const WORKER = ${JSON.stringify(WORKER_ADDRESS)};
  // The worker written for this document, once it runs. It is registered on the first grant asked for or carried.
  let worker = null;
  const register = () => {
    if (cookie || worker !== null) return;
    worker = (async () => {
      const registration = await navigator.serviceWorker.register(WORKER, { scope: '/' });
      const own = new URL(WORKER, location.origin).href;
      if (registration.active && registration.active.scriptURL === own) return registration.active;
      const coming = registration.installing || registration.waiting;
      if (!coming) throw new Error('no worker');
      return new Promise((resolve, reject) => {
        const settle = () => {
          if (coming.state === 'activated') resolve(coming);
          else if (coming.state === 'redundant') reject(new Error('worker refused'));
        };
        coming.addEventListener('statechange', settle);
        settle();
      });
    })();
    // A failed registration is told to the reader once a grant is here.
    worker.catch(() => {});
  };
  // Attempts with a grant in this frame since a page last loaded; a page that loads clears the count. An entry
  // document still waiting for its grant is no attempt, so an app slow to answer never uses one up.
  let tries = 0, stored = true;
  try {
    tries = Number(sessionStorage.getItem(KEY) || 0);
  } catch (error) {
    // Storage refused: the frame's name carries the count instead.
    stored = false;
    const named = /^avn-preview-(\\d)$/.exec(window.name);
    tries = named === null ? 0 : Number(named[1]);
  }
  if (tries >= 2) { fail(); return; }
  const enter = (grant) => {
    if (stored) sessionStorage.setItem(KEY, String(tries + 1)); else window.name = 'avn-preview-' + String(tries + 1);
    (async () => {
      if (cookie) {
        const answer = await fetch(${JSON.stringify(GRANT_PATH)}, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ grant, cookie }),
        });
        if (!answer.ok) throw new Error('grant refused');
        location.replace(target);
        return;
      }
      register();
      const active = await worker;
      await new Promise((resolve, reject) => {
        const channel = new MessageChannel();
        channel.port1.onmessage = resolve;
        active.postMessage({ [KEY]: 'grant', grant }, [channel.port2]);
        setTimeout(reject, 5000);
      });
      location.replace(target);
    })().catch(fail);
  };
  if (!framed) { enter(carried); return; }
  register();
  let asked = false;
  const GRANT_ASK_MS = ${String(GRANT_ASK_MS)}, GRANT_ASKS = ${String(GRANT_ASKS)};
  addEventListener('message', (event) => {
    const data = event.data;
    if (asked || event.source !== parent || data === null || typeof data !== 'object') return;
    if (data[KEY] === 'refused') { asked = true; show(); return; }
    if (data[KEY] !== 'grant' || typeof data.grant !== 'string') return;
    asked = true;
    enter(data.grant);
  });
  // The app is asked again until it answers, so a request that arrived before the app listened, or a reply it
  // dropped, does not leave the reader waiting.
  const ask = () => { if (!asked) parent.postMessage({ [KEY]: 'grant' }, '*'); };
  ask();
  let asks = 1;
  const again = setInterval(() => { if (asked || asks >= GRANT_ASKS) clearInterval(again); else { asks += 1; ask(); } }, GRANT_ASK_MS);
})();
</script>
</body>
</html>
`
}

/**
 * The service worker of a preview origin: it keeps the grant the entry document hands it and states it on the next
 * page load, whose answer names the credential the grant bought. It keeps that credential and states it on every
 * request for a workspace file of this origin, which is what lets the server answer the page and everything the page
 * loads without a cookie. A grant stated on a load the server redirected stays kept for the address the redirect
 * leads to, since a redirect's headers cannot be read here. Requests to other origins and for this origin's own
 * scripts pass untouched.
 * It keeps each page it loads and asks the server whether that version is still the page, so an unchanged page of any
 * size is not downloaded again; the server checks the credential before it answers that it is.
 * @returns the script's text.
 */
export function workerScript(): string {
  return `const KEY = ${JSON.stringify(CHANNEL)}, STORE = 'avn-app-preview', SLOT = ${JSON.stringify(`${OWN_PREFIX}credential`)};
const OWN = ${JSON.stringify(OWN_PREFIX)}, HEADER = ${JSON.stringify(CREDENTIAL_HEADER)}, NAVIGATION = ${JSON.stringify(NAVIGATION_HEADER)};
const PAGES = 'avn-app-preview-pages', TAG = ${JSON.stringify(PAGE_TAG_HEADER)}, MAX_PAGES = ${String(MAX_KEPT_PAGES)};
const GRANT = ${JSON.stringify(GRANT_HEADER)}, HELD = ${JSON.stringify(`${OWN_PREFIX}held-grant`)};
// The grant is undefined until the store was read, and null when there is none.
let credential, grant;
const stored = async () => {
  if (credential !== undefined) return credential;
  const kept = await (await caches.open(STORE)).match(SLOT);
  credential = kept === undefined ? undefined : await kept.text();
  return credential;
};
const held = async () => {
  if (grant !== undefined) return grant;
  const kept = await (await caches.open(STORE)).match(HELD);
  // A grant handed over while the store was read is the newer one.
  if (grant === undefined) grant = kept === undefined ? null : await kept.text();
  return grant;
};
// What a page load made with the grant brought. The credential is set before the page asks for anything.
const took = (answer) => {
  const issued = answer.headers.get(HEADER);
  if (issued === null && answer.type === 'opaqueredirect') return Promise.resolve();
  grant = null;
  if (issued !== null) credential = issued;
  return (async () => {
    const store = await caches.open(STORE);
    if (issued !== null) await store.put(SLOT, new Response(issued));
    await store.delete(HELD);
  })();
};
// The kept pages, or undefined in a browser that refuses the storage: the page then loads from the server.
const openPages = () => caches.open(PAGES).catch(() => undefined);
const keepPage = async (pages, key, answer) => {
  await pages.put(key, answer);
  const kept = await pages.keys();
  for (const old of kept.slice(0, Math.max(0, kept.length - MAX_PAGES))) await pages.delete(old);
};
const loadPage = async (event, headers, granted) => {
  const key = event.request.url.replace(/#.*$/, '');
  const pages = await openPages();
  const kept = pages === undefined ? undefined : await pages.match(key).catch(() => undefined);
  if (kept !== undefined) headers.set('If-None-Match', kept.headers.get(TAG));
  // The page is kept here, so the browser's own cache holds no second copy of it.
  const answer = await fetch(new Request(event.request, { headers, mode: 'same-origin', cache: 'no-store' }));
  if (granted) event.waitUntil(took(answer).catch(() => undefined));
  if (kept !== undefined && answer.status === 304) return kept;
  if (pages !== undefined && answer.status === 200 && answer.headers.has(TAG)) {
    // A page that cannot be kept, such as on a full disk, costs the reader nothing: it is already on its way.
    event.waitUntil(keepPage(pages, key, answer.clone()).catch(() => undefined));
  } else if (kept !== undefined && answer.status === 404) {
    event.waitUntil(pages.delete(key).catch(() => undefined));
  }
  return answer;
};
self.addEventListener('install', () => { self.skipWaiting(); });
self.addEventListener('activate', (event) => { event.waitUntil(self.clients.claim()); });
self.addEventListener('message', (event) => {
  const data = event.data;
  if (data === null || typeof data !== 'object' || data[KEY] !== 'grant' || typeof data.grant !== 'string') return;
  grant = data.grant;
  event.waitUntil((async () => {
    await (await caches.open(STORE)).put(HELD, new Response(data.grant));
    if (event.ports[0] !== undefined) event.ports[0].postMessage('stored');
  })());
});
self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin || url.pathname.startsWith(OWN)) return;
  event.respondWith((async () => {
    const loads = event.request.mode === 'navigate' && event.request.method === 'GET';
    const pass = loads ? await held() : null;
    const value = pass === null ? await stored() : undefined;
    if (pass === null && value === undefined) return fetch(event.request);
    const headers = new Headers(event.request.headers);
    if (pass === null) headers.set(HEADER, value);
    else headers.set(GRANT, pass);
    if (event.request.mode === 'navigate') {
      headers.set(NAVIGATION, '1');
      if (loads) return loadPage(event, headers, pass !== null);
    }
    // An image or stylesheet request is 'no-cors', which drops the header; every request here is same-origin.
    return fetch(new Request(event.request, { headers, mode: 'same-origin' }));
  })());
});
`
}

/**
 * The address the entry document registers the service worker at: the script's path with a version that changes with
 * its text, so a browser that runs an earlier worker installs this one before the document hands it a grant.
 */
export const WORKER_ADDRESS = `${WORKER_PATH}?v=${createHash('sha256').update(workerScript()).digest('base64url').slice(0, 16)}`

/** The statements that tell the frame's owner the document is parsed; they read `KEY`, the message channel. */
export const READY_PART = `  const ready =() => { parent.postMessage({ [KEY]: 'ready', path: location.pathname }, '*'); };
  if (document.readyState === 'loading') addEventListener('DOMContentLoaded', ready, { once: true });
  else ready();
`

/** The name of the frame a drawn phone's screen is, by which the page inside it and its sign-in helper know it. */
export const PHONE_FRAME = 'aeven-phone'

/**
 * The rule that keeps a phone app clear of the island and the home bar: the element react-native-safe-area-context
 * measures the safe area by gets the room as its padding.
 * @param room - the room on each edge, as a CSS padding.
 * @returns the rule.
 */
export const phoneRoom = (room: string): string => `div[style*="safe-area-inset-top"] { padding: ${room} !important; }`

/** The statements that give a phone app the room its frame says the phone takes; they read `KEY`, the message channel. */
export const PHONE_PART = `  // A phone app's frame draws an island and a home bar over the page and says how much room they take. A browser has
  // no way to set its safe-area environment values, so the element that react-native-safe-area-context measures them
  // by gets that room as its padding; it reports the change itself.
  const phone = new CSSStyleSheet();
  addEventListener('message', (event) => {
    const data = event.data;
    if (event.source !== parent || data === null || typeof data !== 'object' || data[KEY] !== 'insets') return;
    const room = ['top', 'right', 'bottom', 'left'].map((edge) => Number(data[edge]) + 'px').join(' ');
    phone.replaceSync('${phoneRoom("' + room + '")}');
    if (!document.adoptedStyleSheets.includes(phone)) document.adoptedStyleSheets = [...document.adoptedStyleSheets, phone];
  });
`

/**
 * The script every served page runs before its own. It clears the entry document's attempt count and a grant
 * fragment left in the address. In the app's frame it also hides the page's horizontal scrollbar, tells the app
 * when the page's document is parsed and when the page changes its address through the History API, and hands a
 * click on a link to another page of the site to the app, which opens that file in the pane; links elsewhere, to
 * files that are not pages, and to the page already shown, whether named by its file or by its folder's address,
 * behave as written. The page shown is the file the document loaded from, read once: a document loaded at an address
 * that names no page, such as a built app's `/prices`, is the site's `/index.html`, and an app's router changing the
 * address later does not make its own entry page another page. A phone app's page also learns from the frame how much
 * room the phone's island and home bar take.
 * @returns the script's text.
 */
export function pageScript(): string {
  return `(() => {
  const KEY = ${JSON.stringify(CHANNEL)};
  try { sessionStorage.removeItem(KEY); sessionStorage.removeItem(KEY + ':sent'); } catch (error) { /* Storage refused: the frame's name carried the count. */ }
  if (/^avn-preview-\\d$/.test(window.name)) window.name = '';
  if (location.hash.startsWith(${JSON.stringify(GRANT_FRAGMENT)})) history.replaceState(history.state, '', location.pathname + location.search);
  // The screen of a phone the page drew itself is no frame of the app's.
  if (parent === window || window.name === ${JSON.stringify(PHONE_FRAME)}) return;
  // The pane is narrower than most pages: a framed page shows no horizontal scrollbar. The zero-specificity rule
  // yields to any overflow the page sets on its body, and an adopted sheet passes a page's own style-src policy.
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(':where(body) { overflow-x: hidden; }');
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
${READY_PART}${PHONE_PART}  // An app that changes its address without loading a document says so, so the app's path pill follows it.
  const route = () => { parent.postMessage({ [KEY]: 'route', path: location.pathname }, '*'); };
  for (const name of ['pushState', 'replaceState']) {
    const original = history[name];
    history[name] = function (...args) { const result = original.apply(this, args); route(); return result; };
  }
  addEventListener('popstate', route);
  const page = (pathname) => pathname.endsWith('/') ? pathname + 'index.html' : pathname;
  const isPage = (path) => /\\.html?$/i.test(path);
  // A built app's route that names no file loads the site's index page.
  const shown = isPage(page(location.pathname)) ? page(location.pathname) : '/index.html';
  addEventListener('click', (event) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
    if (link === null || link.hasAttribute('download')) return;
    const target = link.getAttribute('target');
    if (target !== null && target !== '' && target !== '_self') return;
    let url;
    try { url = new URL(link.getAttribute('href'), document.baseURI); } catch (error) { return; }
    if (url.origin !== location.origin) return;
    const path = page(url.pathname);
    // A link to the page already shown, such as '/#prices' on a folder's index, scrolls it as written, and a client-
    // routed app's link to its entry page, such as '/#treatments' from '/prices', is the app's to follow.
    if (!isPage(path) || path === shown) return;
    event.preventDefault();
    parent.postMessage({ [KEY]: 'navigate', path }, '*');
  }, true);
})();
`
}

/**
 * Version of the page script's text, which a served page names in the script's address: an address that carries
 * it always answers the same text, so the browser keeps the script instead of asking for it on every page load.
 */
export const PAGE_SCRIPT_VERSION = createHash('sha256').update(pageScript()).digest('base64url').slice(0, 16)

/**
 * The script of a page shown from its app's current build: it holds a connection to the Host, which says when the app's
 * source changed and its dev server answers, and then loads the page again at the address it shows. A connection that
 * ends, such as with the Host, is opened again after a growing wait.
 * @returns the script's text.
 */
export function followScript(): string {
  return `(() => {
  const { search } = new URL(document.currentScript.src);
  let wait = 500;
  const follow = () => {
    const socket = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + ${JSON.stringify(FOLLOW_PATH)} + search);
    socket.onopen = () => { wait = 500; };
    socket.onmessage = () => { socket.onclose = null; location.reload(); };
    socket.onclose = () => { setTimeout(follow, wait); wait = Math.min(wait * 2, 30000); };
  };
  follow();
})();
`
}

/**
 * Add the follow script to a page of an app's current build.
 * @param html - the document as the build wrote it.
 * @param build - the build's name, which the page's connection states.
 * @returns the document with the script element.
 */
export function withFollowScript(html: string, build: string): string {
  return withScript(html, `${FOLLOW_PATH}?build=${encodeURIComponent(build)}`)
}

/**
 * Add the page script to an HTML document, ahead of the document's own scripts.
 * @param html - the document as the workspace holds it.
 * @returns the document with the script element after its `<head>` tag, else after its doctype, else first.
 */
export function withPageScript(html: string): string {
  return withScript(html, `${PAGE_SCRIPT_PATH}?v=${PAGE_SCRIPT_VERSION}`)
}

/** Add a script to an HTML document after its `<head>` tag, else after its doctype, else first. */
function withScript(html: string, address: string): string {
  const element = `<script src="${address}"></script>`
  const head = /<head(?:\s[^>]*)?>/i.exec(html)
  if (head !== null) {
    const at = head.index + head[0].length
    return html.slice(0, at) + element + html.slice(at)
  }
  const doctype = /^\s*<!doctype[^>]*>/i.exec(html)
  if (doctype !== null) return html.slice(0, doctype[0].length) + element + html.slice(doctype[0].length)
  return element + html
}
