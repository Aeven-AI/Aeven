/**
 * What the web client asks of the machine it runs on: the clipboard, links, saved files, haptics, notifications, a
 * provider's sign-in and the sidebar's browser. The client already speaks a shell protocol for these
 * (`window.avnMobile` and `ReactNativeWebView.postMessage`); here the same process answers it.
 */

import { useEffect, useRef, type ReactNode } from 'react'
import { BackHandler, Linking, PixelRatio, Platform } from 'react-native'
import * as Clipboard from 'expo-clipboard'
import * as Haptics from 'expo-haptics'
import * as Notifications from 'expo-notifications'
import * as Sharing from 'expo-sharing'
import * as WebBrowser from 'expo-web-browser'
import { Directory, File as DiskFile, Paths } from 'expo-file-system'
import { parseBrowserMessage, PlacedBrowser, useBrowserLayer, type BrowserMessage } from '../browser'
import { APP_ORIGIN } from '../config'
import { PageParser, PictureLoader } from '../dom/loaders'
import { createObjectURL, NativeBlob, NativeFile, NativeFileReader, NativeFormData, revokeObjectURL } from '../dom/blob'
import { DomEvent, window } from '../dom/document'
import { natives } from '../dom/elements'
import { DiagramPage } from './mermaid'
import { putAway } from '../../modules/motion'
import { isSignInAddress, runProviderSignIn } from '../provider-sign-in'
import { closeTop, goBack } from './back'
import { NativeAudioContext } from './audio-context'
import { mediaDevices, SoundRecorder, wakeLock } from './sound-streams'
import { pickFiles } from './picking'
import { canClearCookies } from '../../modules/cookies'
import { answerPushRegister, linkedTarget, tappedTarget, type PushTarget } from '../push'

/** What this binary does for the client, by the names its features ask for. */
/** `browser-cookies` is listed only where the phone can clear the browser's cookies and keep the app's sign-in. */
const CAPABILITIES = ['provider-sign-in', 'open-external', 'push', 'haptics', 'browser', 'browser-in-place', 'browser-controls', ...canClearCookies() ? ['browser-cookies'] : []]

function emit(name: string, detail?: unknown): void { window.dispatchEvent(new DomEvent(name, { detail })) }

interface PageFacts { readonly apiUrl?: string; readonly xOAuthUrl?: string; readonly appleOAuthUrl?: string; readonly googleOAuthUrl?: string; readonly passkeyOAuthUrl?: string }
function pageFacts(): PageFacts { return (window['__AVN_AEVEN__'] as PageFacts | undefined) ?? {} }

async function signInWithProvider(url: string): Promise<void> {
  const pair = await runProviderSignIn(url)
  // The newer sign-in reports for both: the page would take an end reported now for the newer one's.
  if (pair === 'replaced') return
  if (pair === undefined) { emit('aeven:provider-sign-in-ended'); return }
  const response = await fetch(`${(pageFacts().apiUrl ?? '').replace(/\/+$/u, '')}/check-oauth-token`, {
    method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify(pair),
  }).catch(() => undefined)
  emit(response?.ok === true ? 'aeven:provider-signed-in' : 'aeven:provider-sign-in-ended')
}

/** Open an address the way a browser's new tab would: a provider's sign-in, a web page over the app, or another app. */
function openLink(url: string): void {
  const { xOAuthUrl, appleOAuthUrl, googleOAuthUrl, passkeyOAuthUrl } = pageFacts()
  const routes = [xOAuthUrl, appleOAuthUrl, googleOAuthUrl, passkeyOAuthUrl].filter(route => route !== undefined)
  if (isSignInAddress(routes, url)) { void signInWithProvider(url); return }
  if (url.startsWith('file:') || url.startsWith('content:')) { void saveFile(url, url.split('/').at(-1) ?? 'file'); return }
  // Æven's own addresses need this app's sign-in, which the system's browser does not have.
  if (new URL(url, `${APP_ORIGIN}/`).origin === APP_ORIGIN) { void saveFile(url, '').catch((error: unknown) => { console.warn('[shell] open', error) }); return }
  if (/^https?:/u.test(url)) void WebBrowser.openBrowserAsync(url).catch(() => Linking.openURL(url))
  else void Linking.openURL(url)
}

/** Save a file: the system's sheet offers the phone's folders and every app that takes it. */
async function saveFile(url: string, name: string): Promise<void> {
  const folder = new Directory(Paths.cache, 'saved')
  folder.create({ intermediates: true, idempotent: true })
  const address = new URL(url, `${APP_ORIGIN}/`)
  const at = (title: string): DiskFile => {
    const file = new DiskFile(folder, title.replaceAll(/[/\\:]/gu, '-'))
    if (file.exists) file.delete()
    return file
  }
  const last = decodeURIComponent(address.pathname.split('/').at(-1) ?? 'file')
  let file: DiskFile
  // A file of a workspace the phone keeps a copy of is saved from that copy, which needs no connection.
  const plain = new URL(address.href)
  plain.searchParams.delete('download')
  const kept = address.protocol === 'file:' || address.protocol === 'content:' ? url : typeof window.fileOnPhone === 'function' ? (window.fileOnPhone as (url: string) => string)(plain.href) : undefined
  if (kept !== undefined && kept !== plain.href) await new DiskFile(kept).copy(file = at(name || decodeURIComponent(kept.split('/').at(-1) ?? 'file')))
  else {
    const response = await (window['fetch'] as typeof fetch)(address.href, { credentials: 'include' })
    if (!response.ok) throw new Error(`The file could not be loaded (${String(response.status)})`)
    // As in a browser: the page's name for it, else the server's, else the address's.
    const served = /filename\*=UTF-8''([^;]+)/iu.exec(response.headers.get('content-disposition') ?? '')?.[1]
    file = at(name || (served === undefined ? last : decodeURIComponent(served)))
    file.create()
    await file.write(new Uint8Array(await response.arrayBuffer()))
  }
  await Sharing.shareAsync(file.uri, { dialogTitle: file.name })
}

let browser: ((message: BrowserMessage) => void) | undefined
/** Browser messages that arrive before the layer is on screen. */
const waiting: BrowserMessage[] = []

function receive(text: string): void {
  const message = JSON.parse(text) as Record<string, unknown>
  switch (message['type']) {
    case 'haptic': void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light); return
    case 'push-register': void answerPushRegister(emit); return
    case 'browser': {
      const parsed = parseBrowserMessage(message)
      if (parsed === undefined) return
      if (browser === undefined) waiting.push(parsed)
      else browser(parsed)
      return
    }
    default: // A message only a web view's page needs answered: this process is the page.
  }
}

/** Put the machine's half of the browser interface on the window. Called once, before any plugin runs. */
export function installShell(): void {
  natives.set('avn-mobile-browser', PlacedBrowser)
  Object.assign(window.navigator, {
    // Which phone this is, for the steps web shows on it; and the app is installed already.
    userAgent: Platform.OS === 'ios' ? 'AevenNative (iPhone)' : 'AevenNative (Android)',
    standalone: true,
    clipboard: {
      writeText: async (text: string) => { await Clipboard.setStringAsync(text) },
      readText: () => Clipboard.getStringAsync(),
    },
    vibrate: () => { void Haptics.selectionAsync(); return true },
    share: async (data: { url?: string; text?: string; title?: string }) => { const { Share } = await import('react-native'); await Share.share({ message: data.url ?? data.text ?? '', ...data.title === undefined ? {} : { title: data.title } }) },
    canShare: () => true,
    wakeLock,
    // The hand-off to the desktop app keeps the Recorder where these name Chromium, whose recording parts the app has.
    ...mediaDevices === undefined ? {} : { mediaDevices, userAgentData: { brands: [{ brand: 'Chromium' }], mobile: true } },
  })
  window.openLink = openLink
  window.saveFile = (url, name) => { void saveFile(url, name).catch((error: unknown) => { console.warn('[shell] save', error) }) }
  window.pickFiles = pickFiles
  window['avnMobile'] = { protocolVersion: 1, platform: Platform.OS, capabilities: CAPABILITIES }
  window['ReactNativeWebView'] = { postMessage: receive }
  window['devicePixelRatio'] = PixelRatio.get()
  Object.assign(window, { Blob: NativeBlob, File: NativeFile, FileReader: NativeFileReader, FormData: NativeFormData, AudioContext: NativeAudioContext, Image: PictureLoader, DOMParser: PageParser,
    ...mediaDevices === undefined ? {} : { MediaRecorder: SoundRecorder, AudioWorkletNode: Object } })
  Object.assign(URL, { createObjectURL, revokeObjectURL })
}

/** Open what a tapped notification names, once the client listens. */
function follow(target: PushTarget | undefined): void { if (target !== undefined) emit('aeven:push-open', target) }

/** What the last link into the app opens, until the client listens. */
let linked: PushTarget | undefined
/** The address that started the app counts once, also when the client starts again after a sign-out. */
let startRead = false

/**
 * Answers what the client asks while it is on screen: its browsers, back presses, tapped notifications and links.
 * @param props - `ready` says that the client is mounted for a signed-in reader, so it hears what a tap opens.
 */
export function ShellLayer({ ready }: { ready: boolean }): ReactNode {
  const layer = useBrowserLayer(detail => { emit('aeven:browser', detail) })
  useEffect(() => {
    browser = layer.handle
    for (const message of waiting.splice(0)) layer.handle(message)
    return () => { browser = undefined }
  }, [layer.handle])
  useEffect(() => {
    const presses = BackHandler.addEventListener('hardwareBackPress', () => closeTop() || layer.back() || goBack() || putAway())
    return () => { presses.remove() }
  }, [layer.back])
  useEffect(() => {
    if (!ready) return
    const last = Notifications.getLastNotificationResponse()
    if (last !== null) { follow(tappedTarget(last)); Notifications.clearLastNotificationResponse() }
    const taps = Notifications.addNotificationResponseReceivedListener((response) => { follow(tappedTarget(response)) })
    return () => { taps.remove() }
  }, [ready])
  const listening = useRef(ready)
  useEffect(() => {
    listening.current = ready
    if (ready) { follow(linked); linked = undefined }
  }, [ready])
  useEffect(() => {
    const open = (url: string): void => {
      const target = linkedTarget(url)
      if (target === undefined) return
      if (listening.current) follow(target)
      else linked = target
    }
    const links = Linking.addEventListener('url', ({ url }) => { open(url) })
    if (!startRead) {
      startRead = true
      void Linking.getInitialURL().then((url) => { if (url != null) open(url) })
    }
    return () => { links.remove() }
  }, [])
  return <DiagramPage />
}
