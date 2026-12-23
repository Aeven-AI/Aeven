/**
 * `<iframe>`: what it holds is a web page, so a web view draws it. The web view holds a document of the app's own origin
 * with the frame inside, so the page has a real parent window, its own origin, its sandbox and the browser's checks on
 * messages; the messages between the page and the client pass through that document with the origin the browser states.
 */

import { useLayoutEffect, useMemo, useRef, type ReactNode } from 'react'
import { Platform, View } from 'react-native'
import { File as DiskFile } from 'expo-file-system'
import { WebView } from 'react-native-webview'
import { base64, NativeBlob } from './blob'
import { DomEvent, window } from './document'
import { absolute, drive, tell, type MediaProps } from './media'

/** The preview site of an app: `packages/host/app-preview`. */
const PREVIEW_SITE = /^https:\/\/[\w-]+\.aeven\.app(?=\/|$)/u
/**
 * The address the document around a frame counts as being at. A preview site has no service worker on iOS and keeps its
 * reader's credential in a cookie, which WebKit gives a frame only in a document of the same site.
 */
const holderOf = (source: string | undefined): string => `${(Platform.OS === 'ios' ? PREVIEW_SITE.exec(source ?? '')?.[0] : undefined) ?? window.location.origin}/`

/** What the frame shows: an address, or a document's own text. */
type Page = { readonly src: string } | { readonly srcdoc: string }

/** Where the app keeps files of its own, which a page of a web origin may not read: their text is handed over. */
const pageAt = (address: string): Page => address.startsWith('file:') ? { srcdoc: new DiskFile(address).textSync() } : { src: absolute(address) }
/** A value as script text; a page must not end the script element that carries it. */
const literal = (value: unknown): string => JSON.stringify(value).replaceAll('<', '\\u003c').replaceAll('\u2028', '\\u2028').replaceAll('\u2029', '\\u2029')
const attribute = (value: string): string => value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;')

/** The document around the frame. */
const HOLDER = `
const frame = document.querySelector('iframe');
const say = (message) => { window.ReactNativeWebView.postMessage(JSON.stringify(message)); };
window.show = (page) => { if ('srcdoc' in page) { frame.removeAttribute('src'); frame.srcdoc = page.srcdoc; } else { frame.removeAttribute('srcdoc'); frame.src = page.src; } };
window.pass = (data, origin, blobs) => {
  for (const [name, blob] of Object.entries(blobs)) data[name] = new Blob([Uint8Array.from(atob(blob.data), (letter) => letter.charCodeAt(0))], { type: blob.type });
  frame.contentWindow.postMessage(data, origin);
};
window.fit = (scale) => { document.documentElement.style.setProperty('--scale', scale); };
window.look = (style) => { frame.style.cssText = style; };
addEventListener('message', (event) => { if (event.source === frame.contentWindow) say({ kind: 'message', data: event.data, origin: event.origin }); });
frame.addEventListener('load', () => { say({ kind: 'load' }); });
`

/** The frame's own look, which the page inside reads: its colour scheme and what shows before it paints. */
function lookOf(css: Readonly<Record<string, string>>): string {
  return ['color-scheme', 'background-color'].flatMap(name => css[name] === undefined ? [] : [`${name}:${css[name]}`]).join(';')
}

/**
 * How much smaller than its layout the frame is drawn. Android's web view takes its place on the screen from where it is
 * drawn and its height from its layout, so in a phone drawn smaller it counts its foot as below the screen and lets a
 * finger drag the whole page up by that much. There the web view is as large as it is drawn, and the page is made
 * smaller inside it.
 */
function drawnScale(vars: Readonly<Record<string, string>>): number {
  const scale = Platform.OS === 'android' ? Number(vars['--phone-scale'] ?? 1) : 1
  return scale > 0 ? scale : 1
}

/** A page inside the page. */
export function Frame({ element, style, box, props, shared }: MediaProps): ReactNode {
  const html = typeof props['srcDoc'] === 'string' ? props['srcDoc'] : undefined
  const source = typeof props['src'] === 'string' && props['src'] !== '' ? props['src'] : undefined
  const view = useRef<WebView<object>>(null)
  const ready = useRef(false)
  const waiting = useRef<string[]>([])
  const look = lookOf(style.css)
  const scale = drawnScale(style.vars)
  const run = useMemo(() => (script: string): void => {
    if (ready.current && view.current !== null) view.current.injectJavaScript(`${script};true;`)
    else waiting.current.push(script)
  }, [])
  // One window for as long as the frame is mounted: listeners compare a message's source with it.
  const page = useMemo(() => ({
    postMessage: (data: unknown, origin = '*') => {
      const blobs = typeof data === 'object' && data !== null ? Object.entries(data).filter((entry): entry is [string, NativeBlob] => entry[1] instanceof NativeBlob) : []
      if (blobs.length === 0) { run(`pass(${literal(data)},${literal(origin)},{})`); return }
      const plain = Object.fromEntries(Object.entries(data as object).filter(entry => !(entry[1] instanceof NativeBlob)))
      void Promise.all(blobs.map(async ([name, blob]) => [name, { data: base64(await blob.bytes()), type: blob.type }] as const))
        .then((read) => { run(`pass(${literal(plain)},${literal(origin)},${literal(Object.fromEntries(read))})`) })
    },
    focus: () => { view.current?.requestFocus() },
  }), [run])
  const shown = useRef<string | undefined>(undefined)
  useLayoutEffect(() => {
    drive(element, {
      contentWindow: { value: page },
      src: { get: () => shown.current ?? '', set: (next: string) => { shown.current = next; run(`show(${literal(pageAt(next))})`) } },
    })
  }, [element, page, run])
  // The first page is written into the document; a later one replaces it there.
  const first = useMemo(() => {
    const at: Page = html !== undefined ? { srcdoc: html } : source !== undefined ? pageAt(source) : { srcdoc: '' }
    const named = ['sandbox', 'allow', 'referrerPolicy', 'title'].flatMap(name => typeof props[name] === 'string' ? [` ${name.toLowerCase()}="${attribute(props[name])}"`] : []).join('')
    return `<!doctype html><html style="--scale:${scale}"><meta name="viewport" content="width=device-width,initial-scale=1"><style>html,body{margin:0;height:100%;overflow:hidden;background:transparent}iframe{display:block;width:calc(100%/var(--scale));height:calc(100%/var(--scale));border:0;transform:scale(var(--scale));transform-origin:0 0}</style><iframe${named}${props['allowFullScreen'] === true ? ' allowfullscreen' : ''} style="${attribute(look)}"></iframe><script>${HOLDER}show(${literal(at)})</script>`
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the document is written once; what changes later is sent to it
  }, [])
  const given = html ?? source
  const written = useRef(given)
  useLayoutEffect(() => {
    if (written.current === given || given === undefined) return
    written.current = given
    shown.current = source
    run(`show(${literal(html !== undefined ? { srcdoc: html } : pageAt(given))})`)
  }, [given, html, source, run])
  const worn = useRef(look)
  useLayoutEffect(() => {
    if (worn.current === look) return
    worn.current = look
    run(`look(${literal(look)})`)
  }, [look, run])
  const fitted = useRef(scale)
  useLayoutEffect(() => {
    if (fitted.current === scale) return
    fitted.current = scale
    run(`fit(${scale})`)
  }, [scale, run])
  shown.current ??= source
  // eslint-disable-next-line react-hooks/exhaustive-deps -- as the document, which it belongs to
  const holder = useMemo(() => ({ html: first, baseUrl: holderOf(source) }), [first])

  if (given === undefined) return <View {...shared} style={box} />
  return (
    <View {...shared} style={[{ width: 300, height: 150 }, box, { overflow: 'hidden' }]}>
      <WebView<object>
        // A GPU layer of its own: the page fades and slides with what holds it, and a blur can show it a second time.
        androidLayerType="hardware"
        ref={view}
        source={holder}
        originWhitelist={['*']}
        style={[{ backgroundColor: 'transparent' }, scale === 1 ? { flex: 1 } : { flex: 0, width: `${100 * scale}%`, height: `${100 * scale}%`, transformOrigin: '0 0', transform: [{ scale: 1 / scale }] }]}
        allowsInlineMediaPlayback mediaPlaybackRequiresUserAction={false} allowsFullscreenVideo sharedCookiesEnabled thirdPartyCookiesEnabled setSupportMultipleWindows={false} nestedScrollEnabled
        onShouldStartLoadWithRequest={(request) => {
          // Only the frame inside goes places; a page that opens a window asks for the system's browser.
          if (request.isTopFrame === false || request.url === holder.baseUrl || request.url.startsWith('about:') || request.url.startsWith('data:')) return true
          window.openLink?.(request.url)
          return false
        }}
        onLoadEnd={() => {
          ready.current = true
          // A document loaded again states the first scale.
          for (const script of [`fit(${fitted.current})`, ...waiting.current.splice(0)]) view.current?.injectJavaScript(`${script};true;`)
        }}
        // The system ends a web view's process when it needs the memory; the page is loaded again.
        onRenderProcessGone={() => { ready.current = false; view.current?.reload() }}
        onContentProcessDidTerminate={() => { ready.current = false; view.current?.reload() }}
        onMessage={(event) => {
          const message = JSON.parse(event.nativeEvent.data) as { kind: 'load' } | { kind: 'message'; data: unknown; origin: string }
          if (message.kind === 'load') tell(element, 'load')
          else window.dispatchEvent(new DomEvent('message', { data: message.data, origin: message.origin, source: page }))
        }}
        onError={() => { tell(element, 'error') }}
      />
    </View>
  )
}
