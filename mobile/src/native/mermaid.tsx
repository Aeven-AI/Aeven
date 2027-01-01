/**
 * Diagrams (the `mermaid` package). Mermaid can only lay a diagram out in a browser, so a page nobody sees does that and
 * hands the picture back as plain shapes and text (`mermaid-page.ts`), which the app draws itself. The page is there while
 * diagrams are asked for and leaves when none has been for a while.
 */

import { Asset } from 'expo-asset'
import { Directory, File, Paths } from 'expo-file-system'
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { useWindowDimensions, View } from 'react-native'
import { WebView } from 'react-native-webview'
import { PAGE, TEXT_FACE } from './mermaid-page'

interface Drawing { readonly id: string; readonly chart: string; resolve(result: { readonly svg: string }): void; reject(error: Error): void }

/** How long the page stays after its last diagram. */
const LINGER_MS = 30_000
let config: object = {}
const drawings = new Map<string, Drawing>()
const listeners = new Set<() => void>()
let asked = 0
const tell = (): void => { asked++; for (const listener of [...listeners]) listener() }

/** Put the library and the page around it where the web view may read them. */
async function prepare(): Promise<{ readonly page: string; readonly folder: string }> {
  const [library] = await Asset.loadAsync(require('../../.generated/mermaid.jslib') as number)
  const folder = new Directory(Paths.cache, 'diagrams')
  if (!folder.exists) folder.create()
  const script = new File(folder, `${library?.hash ?? 'mermaid'}.js`)
  if (!script.exists) await new File(library?.localUri ?? '').copy(script)
  // The page measures every label, so it measures in the face the app draws them in (`face` in `mermaid-page.ts`).
  const faces = await Asset.loadAsync([require('../../assets/fonts/GoogleSansFlex-Regular.ttf') as number, require('../../assets/fonts/GoogleSansFlex-Medium.ttf') as number])
  const names = ['text-400.ttf', 'text-500.ttf']
  await Promise.all(faces.map(async (face, at) => {
    const kept = new File(folder, names[at] ?? '')
    if (!kept.exists) await new File(face.localUri ?? '').copy(kept)
  }))
  const style = `<style>@font-face{font-family:"${TEXT_FACE}";src:url(${names[0]});font-weight:400}@font-face{font-family:"${TEXT_FACE}";src:url(${names[1]});font-weight:500 900}:root{--dsw-font-family:"${TEXT_FACE}",sans-serif}</style>`
  const page = new File(folder, 'page.html')
  await page.write(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width">${style}<body><script src="${script.name}"></script><script>mermaid.initialize(${JSON.stringify(config).replaceAll('<', '\\u003c')});${PAGE}</script>`)
  return { page: page.uri, folder: folder.uri }
}

/** The page that lays diagrams out, while one is wanted. */
export function DiagramPage(): ReactNode {
  const count = useSyncExternalStore((listener) => { listeners.add(listener); return () => { listeners.delete(listener) } }, () => asked)
  const { width, height } = useWindowDimensions()
  const [place, setPlace] = useState<{ readonly page: string; readonly folder: string }>()
  const view = useRef<WebView<object>>(null)
  const preparing = useRef(false)
  const ready = useRef(false)
  const sent = useRef(new Set<string>())
  const fail = (error: unknown): void => { for (const [id, drawing] of drawings) { drawings.delete(id); drawing.reject(error instanceof Error ? error : new Error(String(error))) } }
  /** The system ended the page's process. */
  const gone = (): void => { ready.current = false; sent.current.clear(); setPlace(undefined); fail('the diagram page stopped') }
  const send = (): void => {
    if (!ready.current) return
    for (const { id, chart } of drawings.values()) {
      if (sent.current.has(id)) continue
      sent.current.add(id)
      view.current?.injectJavaScript(`draw(${JSON.stringify(id)},${JSON.stringify(chart)});true;`)
    }
  }
  useEffect(() => {
    if (count === 0) return
    if (place !== undefined) send()
    // Once for all diagrams asked for meanwhile: two at a time would copy the same files.
    else if (drawings.size > 0 && !preparing.current) {
      preparing.current = true
      void prepare().then(setPlace, fail).finally(() => { preparing.current = false })
    }
    const leave = setTimeout(() => { if (drawings.size === 0) { ready.current = false; sent.current.clear(); setPlace(undefined) } }, LINGER_MS)
    return () => { clearTimeout(leave) }
  // eslint-disable-next-line react-hooks/exhaustive-deps -- runs for each diagram asked for, not for each render
  }, [count, place])
  if (place === undefined) return null
  return (
    <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{ position: 'absolute', left: -width * 2, top: 0, width, height, opacity: 0 }}>
      <WebView
        ref={view} source={{ uri: place.page }} originWhitelist={['file://*']} allowFileAccess allowingReadAccessToURL={place.folder}
        onMessage={({ nativeEvent }) => {
          const message = JSON.parse(nativeEvent.data) as { ready?: true; id?: string; svg?: string; error?: string }
          if (message.ready === true) { ready.current = true; send(); return }
          const drawing = drawings.get(message.id ?? '')
          if (drawing === undefined) return
          drawings.delete(drawing.id)
          sent.current.delete(drawing.id)
          if (message.svg === undefined) drawing.reject(new Error(message.error)); else drawing.resolve({ svg: message.svg })
        }}
        onError={({ nativeEvent }) => { fail(nativeEvent.description) }}
        onRenderProcessGone={gone}
        onContentProcessDidTerminate={gone}
      />
    </View>
  )
}

export default {
  initialize(next: object): void { config = next },
  render: (id: string, chart: string): Promise<{ readonly svg: string }> => new Promise((resolve, reject) => { drawings.set(id, { id, chart, resolve, reject }); tell() }),
}
