/**
 * The sidebar browser's native half. The client holds a placeholder element where the right sidebar shows a browser;
 * this module draws one native web view inside each placeholder, loads and steers it on the client's request, runs the page's function bodies in it (the agent's actions, `@aeven/client-ui-sidebar-browser`
 * `mobile-cdp.ts`), and reports its loads back as `aeven:browser` window events.
 *
 * A browsed page is not trusted: it gets none of the shell's bridge, and what it posts reaches the Æven page only as
 * the data of an answer or a console line.
 */

import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactElement, type ReactNode } from 'react'
import { Dimensions, Linking, PixelRatio, Platform, StyleSheet, Text, View, type HostInstance } from 'react-native'
import * as Clipboard from 'expo-clipboard'
import { captureRef } from 'react-native-view-shot'
import { WebView, type WebViewMessageEvent, type WebViewNavigation } from 'react-native-webview'
import { clearCookiesExcept } from '../modules/cookies'
import { APP_ORIGIN } from './config'
import { document, window, type DomElement } from './dom/document'

/** A rectangle of the Æven page's viewport, in CSS pixels, which are the screen's points. */
interface Frame {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

/** A message the Æven page sends about its browsers (`mobile-shell.ts` there). */
export type BrowserMessage =
  | { readonly op: 'reset' }
  | { readonly op: 'open'; readonly guest: number; readonly url: string }
  | { readonly op: 'close'; readonly guest: number }
  | { readonly op: 'frame'; readonly guest: number; readonly frame: Frame | null }
  | { readonly op: 'load'; readonly guest: number; readonly url: string }
  | { readonly op: 'back' | 'forward' | 'reload' | 'stop'; readonly guest: number }
  | { readonly op: 'zoom'; readonly guest: number; readonly factor: number }
  | { readonly op: 'clear-cache' | 'clear-cookies'; readonly guest: number }
  | { readonly op: 'eval'; readonly guest: number; readonly id: string; readonly body: string }
  | { readonly op: 'screenshot' | 'capture'; readonly guest: number; readonly id: string }
  | { readonly op: 'fetch'; readonly id: string; readonly url: string }

/** Addresses a browser loads: web pages and the blank page it starts on. */
const LOADABLE = /^(https?:\/\/|about:blank$)/iu
/** Schemes a browsed page loads in place; documents it makes rather than places it goes. */
const INLINE = /^(https?|about|data|blob):/iu
/** Most of a fetched completion response the page receives, in characters. */
const FETCH_LIMIT = 1_000_000

/**
 * Read a number field that must be a finite count of CSS pixels.
 * @param value - the field.
 * @returns the number, or undefined.
 */
function pixels(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/**
 * Read one browser message of the Æven page.
 * @param message - the parsed message, whose `type` is `browser`.
 * @returns the message, or undefined for one this protocol does not define.
 */
export function parseBrowserMessage(message: Record<string, unknown>): BrowserMessage | undefined {
  const { op, guest, id, url } = message
  if (op === 'reset') return { op }
  if (op === 'fetch') return typeof id === 'string' && typeof url === 'string' && url.startsWith('https://') ? { op, id, url } : undefined
  if (typeof guest !== 'number' || !Number.isInteger(guest)) return undefined
  switch (op) {
    case 'open':
    case 'load':
      return typeof url === 'string' && LOADABLE.test(url) ? { op, guest, url } : undefined
    case 'close':
    case 'back':
    case 'forward':
    case 'reload':
    case 'stop':
      return { op, guest }
    case 'frame': {
      if (message.frame === null) return { op, guest, frame: null }
      const frame = message.frame as Record<string, unknown> | undefined
      const x = pixels(frame?.x), y = pixels(frame?.y), width = pixels(frame?.width), height = pixels(frame?.height)
      return x === undefined || y === undefined || width === undefined || height === undefined ? undefined : { op, guest, frame: { x, y, width, height } }
    }
    case 'zoom':
      return typeof message.factor === 'number' && message.factor > 0 ? { op, guest, factor: message.factor } : undefined
    case 'clear-cache':
    case 'clear-cookies':
      return { op, guest }
    case 'eval':
      return typeof id === 'string' && typeof message.body === 'string' ? { op, guest, id, body: message.body } : undefined
    case 'screenshot':
    case 'capture':
      return typeof id === 'string' ? { op, guest, id } : undefined
    default:
      return undefined
  }
}

/**
 * Script a browsed page runs before its own: its console lines, and the same-document navigations and title changes
 * the web view does not report, go to the shell.
 */
const PAGE_HOOKS = `(function () {
  if (window.__avnHooks) return;
  Object.defineProperty(window, '__avnHooks', { value: true });
  var stringify = JSON.stringify;
  function send(message) { try { if (window.ReactNativeWebView) window.ReactNativeWebView.postMessage(stringify(message)); } catch (error) { /* the bridge is gone with the page */ } }
  ['log', 'info', 'warn', 'error', 'debug'].forEach(function (level) {
    var original = console[level];
    console[level] = function () {
      try {
        var text = Array.prototype.map.call(arguments, function (arg) { if (typeof arg === 'string') return arg; try { return stringify(arg); } catch (error) { return String(arg); } }).join(' ');
        send({ avn: 'console', level: level === 'warn' ? 'warning' : level, text: text.slice(0, 2000) });
      } catch (error) { /* a value that cannot be printed is skipped */ }
      return original.apply(this, arguments);
    };
  });
  window.addEventListener('error', function (event) { send({ avn: 'console', level: 'exception', text: String(event.message) }); });
  function report() { send({ avn: 'nav', url: location.href, title: document.title }); }
  ['pushState', 'replaceState'].forEach(function (name) {
    var original = history[name];
    history[name] = function () { var result = original.apply(this, arguments); setTimeout(report, 0); return result; };
  });
  window.addEventListener('popstate', report);
  window.addEventListener('hashchange', report);
  function ready() {
    if (window === window.top) {
      // The colour a browser draws behind this page: dark for one that follows a dark phone, as a text file does. Such
      // a page writes in white and leaves the background to the browser.
      var probe = document.createElement('div');
      probe.style.backgroundColor = 'Canvas';
      document.documentElement.appendChild(probe);
      var canvas = getComputedStyle(probe).backgroundColor;
      probe.remove();
      send({ avn: 'ready', canvas: canvas });
    }
    var title = document.querySelector('title');
    if (title) new MutationObserver(report).observe(title, { childList: true, characterData: true, subtree: true });
  }
  // Android can hand this script to a small page after it has loaded.
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', ready);
  else ready();
})(); true;`

/** An opaque colour as a page's computed style gives it. */
const CANVAS = /^rgb\(\d+, \d+, \d+\)$/

const zoomScript = (factor: number): string => `document.documentElement.style.zoom = ${String(factor)}; true;`

/**
 * The script that runs one function body of the Æven page in a browsed page and posts its awaited value back.
 * @param nonce - the guest's answer key, which a browsed page's own posts lack.
 * @param id - the request the answer settles.
 * @param body - statements ending in a return.
 * @returns the script to inject.
 */
function evalScript(nonce: string, id: string, body: string): string {
  return `(function () {
  function post(message) { message.k = ${JSON.stringify(nonce)}; message.id = ${JSON.stringify(id)}; window.ReactNativeWebView.postMessage(JSON.stringify(message)); }
  function failed(error) { post({ ok: false, e: String(error && error.message ? error.message : error) }); }
  try {
    Promise.resolve((function () {
${body}
    })()).then(function (value) {
      var json;
      try { json = JSON.stringify(value === undefined ? null : value); } catch (error) { json = 'null'; }
      post({ ok: true, v: json });
    }, failed);
  } catch (error) { failed(error); }
})(); true;`
}

/** What the Æven page hears about one guest's page. */
type PageState = { url: string; title: string; loading: boolean; canGoBack: boolean; canGoForward: boolean }

/**
 * The navigation fields of a web view event.
 * @param state - the event's native payload.
 * @returns the state the page receives.
 */
function pageState(state: WebViewNavigation | { url: string; title: string; loading: boolean; canGoBack: boolean; canGoForward: boolean }): PageState {
  return { url: state.url, title: state.title, loading: state.loading, canGoBack: state.canGoBack, canGoForward: state.canGoForward }
}

/** One native browser the page has open. */
interface Guest {
  readonly id: number
  /** The address the web view is told to load. */
  readonly source: string
  /**
   * Flips with each load the page asks for, so asking again for the address already set still loads it: the web
   * view loads a source only when it differs from the last one, and `method` is the one field that changes nothing.
   */
  readonly again: boolean
  /** The key its answers carry. */
  readonly nonce: string
  /** The background a browser draws behind the page, when it is not the placeholder's white. */
  readonly canvas?: string
  /** Whether the page has a web view: from when its pane is first seen or the page is asked something, until it closes. */
  readonly live: boolean
}

/** The open browsers with how to draw them, read by the placeholders that hold them. */
let drawn: ReadonlyMap<number, { readonly guest: Guest; readonly seen: () => void; readonly draw: (guest: Guest) => ReactElement | null }> = new Map()
const drawnListeners = new Set<() => void>()
const subscribeDrawn = (listener: () => void): (() => void) => { drawnListeners.add(listener); return () => { drawnListeners.delete(listener) } }
/** The placeholder element of each mounted browser. */
const placeholders = new Map<number, DomElement>()

/** The native web view of one placeholder element. */
export function PlacedBrowser({ element }: { readonly element: DomElement }): ReactNode {
  const id = (element['getWebContentsId'] as () => number).call(element)
  const entry = useSyncExternalStore(subscribeDrawn, () => drawn.get(id))
  useLayoutEffect(() => {
    placeholders.set(id, element)
    return () => { placeholders.delete(id) }
  }, [element, id])
  const live = entry?.guest.live
  const seen = entry?.seen
  useEffect(() => {
    if (live !== false) return
    const Observer = window['IntersectionObserver'] as new (report: (entries: Array<{ isIntersecting: boolean }>) => void, options: { rootMargin: string }) => { observe(target: DomElement): void; disconnect(): void }
    // A page starts once the pane that brought it has come to rest. A closed sidebar's pane touches the screen's edge.
    const observer = new Observer((entries) => { if (entries.at(-1)?.isIntersecting === true) (window['requestIdleCallback'] as (run: () => void) => void)(() => { seen?.() }) }, { rootMargin: '0px -1px' })
    observer.observe(element)
    return () => { observer.disconnect() }
  }, [element, live, seen])
  return entry?.draw(entry.guest)
}

/** The operations the shell calls. */
export interface BrowserLayer {
  /** Apply one browser message of the Æven page. */
  handle(message: BrowserMessage): void
  /**
   * Step back in the browser on screen, as Android's back button does.
   * @returns true when a browser took the step.
   */
  back(): boolean
}

/**
 * The native browsers the Æven page has open.
 * @param answer - dispatches one `aeven:browser` event in the Æven page.
 * @returns the operations; {@link PlacedBrowser} draws the web views.
 */
export function useBrowserLayer(answer: (detail: object) => void): BrowserLayer {
  const [guests, setGuests] = useState<readonly Guest[]>([])
  // The handlers read the latest list here, so the screen's message handler can hold them once.
  const latest = useRef(guests)
  latest.current = guests
  const views = useRef(new Map<number, WebView<object>>())
  const shots = useRef(new Map<number, HostInstance>())
  /** The browsers' zoom, which each new document starts without. */
  const zooms = useRef(new Map<number, number>())
  /** The browsers' latest history state, which the back button reads. */
  const history = useRef(new Map<number, { canGoBack: boolean; url: string }>())
  /** Function bodies the page waits on, by request id, with the guest they run in and the document they went to. */
  const pending = useRef(new Map<string, { readonly guest: number; readonly document: number }>())
  /** The address each browser last began to load. */
  const begun = useRef(new Map<number, string>())
  /**
   * The address that failed in a browser, until its next load. On Android that is its own error page, announced as one
   * more load of the same address, which never ends. iOS goes back to the address before, or to none.
   */
  const failures = useRef(new Map<number, string>())
  /**
   * Each browser's document count and its load in progress. A body that arrives during a load waits for it to end,
   * since a script sent into a document being replaced never answers.
   */
  const loads = useRef(new Map<number, { document: number; held: Array<{ readonly id: string; readonly run: () => void }> | undefined }>())

  const fail = useCallback((id: string, error: string) => { answer({ event: 'result', id, ok: false, error }) }, [answer])

  /** Answer every body a guest still owes with an error, as it closes. */
  const abandon = useCallback((guest: number) => {
    for (const [id, owner] of pending.current) {
      if (owner.guest !== guest) continue
      pending.current.delete(id)
      fail(id, 'the browser closed before answering')
    }
    for (const held of loads.current.get(guest)?.held ?? []) fail(held.id, 'the browser closed before answering')
    loads.current.delete(guest)
  }, [fail])

  /** Run one body in a browser's current document. */
  const inject = useCallback((guest: number, id: string, body: string) => {
    const view = views.current.get(guest)
    const entry = latest.current.find(candidate => candidate.id === guest)
    if (view === undefined || entry === undefined) {
      fail(id, 'the browser has closed')
      return
    }
    pending.current.set(id, { guest, document: loads.current.get(guest)?.document ?? 0 })
    view.injectJavaScript(evalScript(entry.nonce, id, body))
  }, [fail])

  /** A browser starts loading a new document. */
  const loadStarted = useCallback((guest: number) => {
    const entry = loads.current.get(guest) ?? { document: 0, held: undefined }
    loads.current.set(guest, { document: entry.document + 1, held: entry.held ?? [] })
  }, [])

  /** A browser's load ends: the bodies sent into the document it replaced cannot answer, and the held ones run. */
  const loadEnded = useCallback((guest: number) => {
    const entry = loads.current.get(guest)
    if (entry === undefined) return
    for (const [id, owner] of pending.current) {
      if (owner.guest !== guest || owner.document >= entry.document) continue
      pending.current.delete(id)
      // Chrome DevTools Protocol's text for a script whose document went away, which the engine's waits poll past.
      fail(id, 'Execution context was destroyed.')
    }
    const held = entry.held ?? []
    entry.held = undefined
    for (const request of held) request.run()
  }, [fail])

  /** Give a page its web view. A page restored in a closed sidebar has none, since loading it would hold up the start. */
  const enliven = useCallback((id: number) => {
    if (latest.current.find(guest => guest.id === id)?.live !== false) return
    setGuests(current => current.map(guest => guest.id === id ? { ...guest, live: true } : guest))
  }, [])

  /** Run a request in a browser's page now, or once the page it has to wait for has loaded. */
  const ask = useCallback((guest: number, id: string, run: () => void, duringLoad: boolean) => {
    if (latest.current.find(candidate => candidate.id === guest)?.live === false && loads.current.get(guest) === undefined) loads.current.set(guest, { document: 0, held: [] })
    const held = loads.current.get(guest)?.held
    if (held === undefined || (duringLoad && views.current.has(guest))) run()
    else held.push({ id, run })
    enliven(guest)
  }, [enliven])

  const shoot = useCallback(async (guest: number): Promise<string> => {
    const view = shots.current.get(guest)
    const entry = latest.current.find(candidate => candidate.id === guest)
    if (view === undefined || entry === undefined) throw new Error('the browser has closed')
    const size = placeholders.get(guest)?.getBoundingClientRect() ?? Dimensions.get('window')
    // CSS pixels, so a point the agent reads off the picture is a point it can click; the capture size is in device
    // pixels' points, so it is divided by the pixel ratio.
    const ratio = PixelRatio.get()
    return await captureRef(view, { format: 'jpg', quality: 0.8, result: 'base64', width: size.width / ratio, height: size.height / ratio })
  }, [])

  const handle = useCallback((message: BrowserMessage): void => {
    switch (message.op) {
      case 'reset':
        for (const guest of latest.current) abandon(guest.id)
        history.current.clear()
        setGuests([])
        return
      case 'open': {
        const nonce = Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2)
        setGuests(current => [...current.filter(guest => guest.id !== message.guest), {
          id: message.guest, source: message.url, again: false, nonce, live: false,
        }])
        return
      }
      case 'close':
        abandon(message.guest)
        history.current.delete(message.guest)
        zooms.current.delete(message.guest)
        setGuests(current => current.filter(guest => guest.id !== message.guest))
        return
      case 'frame': // The view sits inside its placeholder and moves with it.
        return
      case 'load':
        // The iPhone's web view ignores a source that names the address it shows; that visit is a reload.
        if (Platform.OS === 'ios' && failures.current.get(message.guest) === undefined && history.current.get(message.guest)?.url === message.url) {
          views.current.get(message.guest)?.reload()
          return
        }
        // Through the source, so a page that ignores script still loads the address.
        setGuests(current => current.map(guest => guest.id !== message.guest ? guest : { ...guest, source: message.url, again: !guest.again }))
        return
      case 'back':
        views.current.get(message.guest)?.goBack()
        return
      case 'forward':
        views.current.get(message.guest)?.goForward()
        return
      case 'reload': {
        // The web view would reload the page before the one that failed.
        const failed = failures.current.get(message.guest)
        if (failed === undefined) views.current.get(message.guest)?.reload()
        else setGuests(current => current.map(guest => guest.id !== message.guest ? guest : { ...guest, source: failed, again: !guest.again }))
        return
      }
      case 'stop':
        views.current.get(message.guest)?.stopLoading()
        return
      case 'zoom':
        zooms.current.set(message.guest, message.factor)
        views.current.get(message.guest)?.injectJavaScript(zoomScript(message.factor))
        return
      case 'clear-cache':
        views.current.get(message.guest)?.clearCache?.(true)
        return
      case 'clear-cookies': {
        // The app's own sign-in lives in the same store: the cookies of Æven's addresses stay.
        const apiUrl = (window['__AVN_AEVEN__'] as { apiUrl?: string } | undefined)?.apiUrl
        void clearCookiesExcept([`${APP_ORIGIN}/`, ...apiUrl === undefined ? [] : [apiUrl]]).catch((error: unknown) => { console.warn('[browser] clear cookies', error) })
        return
      }
      case 'eval':
        ask(message.guest, message.id, () => { inject(message.guest, message.id, message.body) }, false)
        return
      case 'screenshot':
        ask(message.guest, message.id, () => {
          shoot(message.guest).then((data) => { answer({ event: 'result', id: message.id, ok: true, value: data }) }, (error: unknown) => {
            fail(message.id, `the page could not be captured: ${String(error)}`)
          })
        }, true)
        return
      case 'capture':
        shoot(message.guest).then(async (data) => {
          await Clipboard.setImageAsync(data)
          answer({ event: 'result', id: message.id, ok: true, value: null })
        }).catch((error: unknown) => { fail(message.id, `the page could not be copied: ${String(error)}`) })
        return
      case 'fetch': {
        const controller = new AbortController()
        const timer = setTimeout(() => { controller.abort() }, 30_000)
        fetch(message.url, { signal: controller.signal }).then(async (response) => {
          const reader = response.body?.getReader()
          if (reader === undefined) {
            const text = await response.text()
            answer({ event: 'result', id: message.id, ok: true, value: text.slice(0, FETCH_LIMIT) })
            return
          }
          const decoder = new TextDecoder()
          let out = ''
          try {
            for (;;) {
              const { done, value } = await reader.read()
              if (done) break
              out += decoder.decode(value, { stream: true })
              if (out.length >= FETCH_LIMIT) {
                await reader.cancel()
                break
              }
            }
            out += decoder.decode()
          } finally {
            reader.releaseLock()
          }
          answer({ event: 'result', id: message.id, ok: true, value: out.slice(0, FETCH_LIMIT) })
        }).catch((error: unknown) => { fail(message.id, String(error)) }).finally(() => { clearTimeout(timer) })
        return
      }
      default: {
        const unknown: never = message
        throw new Error(`unknown browser message ${JSON.stringify(unknown)}`)
      }
    }
  }, [abandon, answer, ask, fail, inject, shoot])

  const back = useCallback((): boolean => {
    for (const [id, entry] of history.current) {
      const rect = placeholders.get(id)?.getBoundingClientRect()
      if (!entry.canGoBack || rect === undefined || rect.width === 0 || rect.left >= Dimensions.get('window').width) continue
      views.current.get(id)?.goBack()
      return true
    }
    return false
  }, [])

  const receive = useCallback((guest: Guest, event: WebViewMessageEvent): void => {
    let value: unknown
    try {
      value = JSON.parse(event.nativeEvent.data)
    } catch {
      // The browsed page posted something of its own; it is not an answer.
      return
    }
    if (typeof value !== 'object' || value === null) return
    const message = value as Record<string, unknown>
    if (message.k === guest.nonce && typeof message.id === 'string' && pending.current.get(message.id)?.guest === guest.id) {
      pending.current.delete(message.id)
      if (message.ok === true && typeof message.v === 'string') {
        try {
          answer({ event: 'result', id: message.id, ok: true, value: JSON.parse(message.v) as unknown })
        } catch {
          fail(message.id, 'the page script returned malformed JSON')
        }
      } else fail(message.id, typeof message.e === 'string' ? message.e : 'the page script failed')
      return
    }
    if (message.avn === 'console' && typeof message.level === 'string' && typeof message.text === 'string') {
      answer({ guest: guest.id, event: 'console', level: message.level, text: message.text.slice(0, 2000) })
    } else if (message.avn === 'ready') {
      const canvas = typeof message.canvas === 'string' && CANVAS.test(message.canvas) && message.canvas !== 'rgb(255, 255, 255)' ? message.canvas : undefined
      if (canvas !== guest.canvas) setGuests(current => current.map(entry => entry.id === guest.id ? { ...entry, canvas } : entry))
      const zoom = zooms.current.get(guest.id)
      if (zoom !== undefined) views.current.get(guest.id)?.injectJavaScript(zoomScript(zoom))
      answer({ guest: guest.id, event: 'dom-ready' })
    } else if (message.avn === 'nav' && typeof message.url === 'string' && typeof message.title === 'string') {
      answer({ guest: guest.id, event: 'in-page', url: message.url, title: message.title })
    }
  }, [answer, fail])

  /** The address a failed load leaves in the pane: the one that did not open. */
  const unopened = (guest: number): { readonly url?: string } => {
    const url = failures.current.get(guest)
    return url === undefined ? {} : { url }
  }

  const draw = (guest: Guest): ReactElement | null => !guest.live ? null : (
        <View
          collapsable={false}
          ref={(view) => { if (view === null) shots.current.delete(guest.id); else shots.current.set(guest.id, view) }}
          style={styles.fill}
        >
          <WebView<object>
            // A GPU layer of its own: the page fades and slides with its pane, and a popup's blur can show it a second time.
            androidLayerType="hardware"
            ref={(view) => { if (view === null) views.current.delete(guest.id); else views.current.set(guest.id, view) }}
            // iOS loads a host-less address as a file URL, which throws for about:blank; an empty document with
            // the default about:blank base is the same page on both platforms.
            source={guest.source === 'about:blank'
              ? { html: '' }
              : guest.again ? { uri: guest.source, method: 'GET' } : { uri: guest.source }}
            style={guest.canvas === undefined ? styles.page : [styles.page, { backgroundColor: guest.canvas }]}
            originWhitelist={['http://*', 'https://*', 'about:*', 'data:*', 'blob:*']}
            injectedJavaScriptBeforeContentLoaded={PAGE_HOOKS}
            onMessage={(event) => { receive(guest, event) }}
            onLoadStart={(event) => {
              const failed = failures.current.get(guest.id)
              failures.current.delete(guest.id)
              if (Platform.OS === 'android' && failed === event.nativeEvent.url) return
              begun.current.set(guest.id, event.nativeEvent.url)
              loadStarted(guest.id)
              answer({ guest: guest.id, event: 'load-start', ...pageState(event.nativeEvent) })
            }}
            onLoadEnd={(event) => {
              loadEnded(guest.id)
              answer({ guest: guest.id, event: 'load-end', ...pageState(event.nativeEvent), ...unopened(guest.id) })
            }}
            renderError={(_domain, _code, description) => <Failure description={description} />}
            onError={(event) => {
              failures.current.set(guest.id, Platform.OS === 'android' ? event.nativeEvent.url : begun.current.get(guest.id) ?? guest.source)
              answer({ guest: guest.id, event: 'load-error', url: event.nativeEvent.url, description: event.nativeEvent.description })
            }}
            onNavigationStateChange={(state) => {
              history.current.set(guest.id, { canGoBack: state.canGoBack, url: state.url })
              answer({ guest: guest.id, event: 'state', ...pageState(state), ...unopened(guest.id) })
            }}
            onShouldStartLoadWithRequest={(request) => {
              if (INLINE.test(request.url)) return true
              // A mail, phone, or app link opens where the phone handles it.
              if (request.isTopFrame) Linking.openURL(request.url).catch(() => undefined)
              return false
            }}
            onContentProcessDidTerminate={() => { views.current.get(guest.id)?.reload() }}
            onRenderProcessGone={() => { views.current.get(guest.id)?.reload() }}
            webviewDebuggingEnabled={__DEV__}
            allowsBackForwardNavigationGestures
            allowsInlineMediaPlayback
            sharedCookiesEnabled
            domStorageEnabled
            setSupportMultipleWindows={false}
          />
        </View>
  )
  const drawing = useRef(draw)
  drawing.current = draw
  useLayoutEffect(() => {
    drawn = new Map(guests.map(guest => [guest.id, { guest, seen: () => { enliven(guest.id) }, draw: entry => drawing.current(entry) }]))
    for (const listener of [...drawnListeners]) listener()
  }, [enliven, guests])

  return { handle, back }
}

/** The system's own words for a page that did not open, in the theme's colours. */
function Failure({ description }: { readonly description: string }): ReactElement {
  const theme = (window.getComputedStyle as (element: DomElement) => CSSStyleDeclaration)(document.body)
  return (
    <View style={[styles.failure, { backgroundColor: theme.getPropertyValue('--dsw-specific-sidebar-fill') }]}>
      <Text style={{ color: theme.getPropertyValue('--dsw-alias-label-secondary'), textAlign: 'center' }}>{description}</Text>
    </View>
  )
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  // Covers the white page Android draws for the same failure.
  failure: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center', padding: 24 },
  // The placeholder behind it holds the background the client's CSS states.
  page: { flex: 1, backgroundColor: 'transparent' },
})
