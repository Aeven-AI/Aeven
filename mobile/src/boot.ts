/**
 * Boots the web client's plugin graph natively: the page values its Host serves, storage, the sign-in gate, then every
 * plugin of the roster on one Cordis context, as `packages/client/web/src/boot.ts` does in a browser.
 */

import AsyncStorage from '@react-native-async-storage/async-storage'
import { Appearance, AppState } from 'react-native'
import { Context } from '@deepseek-ai/cordis'
import * as auth from '@aeven/client-ui-auth-aeven'
import { DEFAULT_MOBILE_FONT_SIZE, secondaryFontSize, THEME_PREFERENCE_ATTRIBUTE } from '../../packages/client/ui-theme/src/theme-settings'
import '../../packages/client/ui-theme/src/client/styles'
import '../../packages/client/web/src/base.css'
import '../../apps/web/src/preloader.css'
import { APP_ORIGIN } from './config'
import { document, DomElement, window } from './dom/document'
import './dom/inspect'
import { trace } from './trace'
import { invalidateStyles, updateEnv } from './dom/env'
import { forgetKept, keptValues, started } from './native/kept'
import { recordingKeep } from './native/recording-keep'
import { installShell } from './native/shell'
import { ROSTER } from './roster'
import { setAppearance, type Preference } from '../modules/app-appearance'
import { levelSignIn } from '../modules/motion'

const PAGE_KEY = 'aeven.page'
const PLACE_KEY = 'aeven.place'
const THEME_KEY = 'aeven.theme'
const STORAGE_PREFIX = 'web:'

/** What covers the screen: the preloader, or nothing once a screen or the application owns it. */
export type Cover = 'shown' | 'hidden'
let cover: Cover = 'shown'
let failure: string | undefined
let painted = false
let signingIn = false
const listeners = new Set<() => void>()
export const bootState = {
  read: (): Cover => cover,
  failure: (): string | undefined => failure,
  /** Whether the kept mode is on the document, so the first frame draws in it. */
  painted: (): boolean => painted,
  /** Whether a sign-in screen owns the page, which is light in either mode. */
  signingIn: (): boolean => signingIn,
  subscribe: (listener: () => void): (() => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
}
function setCover(next: Cover): void { cover = next; for (const listener of [...listeners]) listener() }

/** The theme facts the first frame needs before the settings arrive. */
interface KeptTheme { readonly preference: Preference; readonly fontSize: number; readonly secondaryFontSize: number }
const DEFAULT_THEME: KeptTheme = { preference: 'system', fontSize: DEFAULT_MOBILE_FONT_SIZE, secondaryFontSize: secondaryFontSize(DEFAULT_MOBILE_FONT_SIZE) }

/** Paint the document in the kept mode and text size, as the served page's theme script does. */
async function paintTheme(): Promise<void> {
  const kept = await AsyncStorage.getItem(THEME_KEY)
  const theme = kept === null ? DEFAULT_THEME : JSON.parse(kept) as KeptTheme
  setAppearance(theme.preference)
  const dark = theme.preference === 'dark' || (theme.preference === 'system' && Appearance.getColorScheme() === 'dark')
  updateEnv({ dark: Appearance.getColorScheme() === 'dark', rem: theme.fontSize })
  document.documentElement.style.fontSize = `${theme.fontSize}px`
  document.body.toggleAttribute('data-ds-dark-theme', dark)
  document.body.setAttribute(THEME_PREFERENCE_ATTRIBUTE, theme.preference)
  document.body.style.setProperty('--avn-content-font-size', `${theme.fontSize}px`)
  document.body.style.setProperty('--avn-content-font-size-secondary', `${theme.secondaryFontSize}px`)
  invalidateStyles()
  painted = true
  setCover(cover)
}

/** Keep the chosen mode for the phone's own surfaces and the next start. */
function followTheme(ctx: Context): void {
  let last = ''
  ;(ctx as unknown as { on(event: string, listener: (theme: KeptTheme) => void): void }).on('theme/change', ({ preference, fontSize, secondaryFontSize: secondary }) => {
    const next = JSON.stringify({ preference, fontSize, secondaryFontSize: secondary })
    if (next === last) return
    last = next
    setAppearance(preference)
    void AsyncStorage.setItem(THEME_KEY, next)
  })
}

/** Read the `globalThis["NAME"] = JSON` assignments of the served page. */
function pageValues(html: string): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const match of html.matchAll(/<script>globalThis\["(__AVN_[A-Z_]+__)"\] = ([\s\S]*?)<\/script>/gu)) {
    const [, name = '', text = ''] = match
    if (name === '__AVN_BOOT__') continue
    try { out[name] = JSON.parse(text) } catch { /* A value written as code rather than JSON has no native reader. */ }
  }
  return out
}

/** The served page's values, from the last start when the network is slow or away. */
async function loadPage(): Promise<Record<string, unknown>> {
  const kept = await AsyncStorage.getItem(PAGE_KEY)
  const fresh = fetch(`${APP_ORIGIN}/`, { headers: { accept: 'text/html' } }).then(async (response) => {
    if (!response.ok) throw new Error(`The server answered ${String(response.status)}`)
    const values = pageValues(await response.text())
    await AsyncStorage.setItem(PAGE_KEY, JSON.stringify(values))
    return values
  })
  if (kept === null) return await fresh
  fresh.catch(() => { /* Offline: the kept values stand until a start that reaches the server. */ })
  return JSON.parse(kept) as Record<string, unknown>
}

/**
 * The address the app was left at, as a reload of the web page keeps it. It is good for one start: a page that ends the
 * app leaves none, so the next start opens a chat.
 */
async function takePlace(): Promise<string> {
  AppState.addEventListener('change', (state) => {
    const { pathname, search, hash } = window.location
    if (state === 'background') void AsyncStorage.setItem(PLACE_KEY, pathname + search + hash)
    // Back in the app the reader goes on elsewhere: an app that then ends at once would start at a page they had closed.
    else if (state === 'active') void AsyncStorage.removeItem(PLACE_KEY)
  })
  const place = await AsyncStorage.getItem(PLACE_KEY)
  await AsyncStorage.removeItem(PLACE_KEY)
  return place ?? '/'
}

/** Fill the synchronous storage and keep it written through. */
async function loadStorage(): Promise<void> {
  const keys = (await AsyncStorage.getAllKeys()).filter(key => key.startsWith(STORAGE_PREFIX))
  const entries = Object.entries(await AsyncStorage.getMany(keys))
  window.localStorage.hydrate(entries.map(([key, value]) => [key.slice(STORAGE_PREFIX.length), value] as const))
  window.localStorage.write = (key, value) => {
    void (value === null ? AsyncStorage.removeItem(STORAGE_PREFIX + key) : AsyncStorage.setItem(STORAGE_PREFIX + key, value))
  }
}

/** The application's mount point, styled as the page's `#root`. */
export const container = new DomElement('div')
container.setAttribute('id', 'root')

async function signIn(): Promise<void> {
  for (;;) {
    const result = await auth.restoreSession()
    if (result.state === 'disabled') return
    const asks = result.state === 'authenticated' && !auth.aiConsentGiven(result.userId)
    if (result.state === 'authenticated' && !asks) { auth.installAuthenticatedTransport(); return }
    const native = container as never
    const { pathname, search } = window.location
    const screen = result.state === 'authenticated' ? auth.mountAiConsentScreen(native, result.userId)
      : result.state === 'pendingDeletion' ? auth.mountRestoreScreen(native, result.purgeAt)
      : result.state === 'unnamed' ? auth.mountNameScreen(native, pathname + search)
        : (auth.requireSignIn(pathname + search), auth.mountAuthScreen(native, window.location.pathname, { show: () => { setCover('shown') }, hide: () => { setCover('hidden') } }))
    if (screen === undefined) throw new Error('No sign-in screen owns the page')
    signingIn = true
    container.setAttribute('data-sign-in', '')
    setCover('hidden')
    await screen.authenticated
    signingIn = false
    container.removeAttribute('data-sign-in')
    setCover('shown')
    screen.unmount()
  }
}

interface PluginFiber { readonly state: number; readonly name?: string; readonly inject: object; readonly inertia?: Promise<unknown> }
function fibersOf(ctx: Context): PluginFiber[] {
  return [...ctx.registry.values()].flatMap(runtime => [...runtime.fibers as unknown as Iterable<PluginFiber>])
}

/** Wait until no plugin is starting; one that starts frees services others wait for, so the check repeats. */
async function settled(ctx: Context): Promise<void> {
  for (let quiet = 0; quiet < 2;) {
    const busy = fibersOf(ctx).flatMap(fiber => fiber.inertia === undefined ? [] : [fiber.inertia])
    quiet = busy.length === 0 ? quiet + 1 : 0
    await Promise.allSettled(busy)
    await new Promise<void>((resolve) => { setTimeout(resolve, 0) })
  }
}

/** Name the plugins still waiting for a service, which would otherwise be a silent blank. */
function reportPending(ctx: Context): void {
  let waiting = 0
  setTimeout(() => {
    for (const fiber of fibersOf(ctx)) {
      const missing = Object.keys(fiber.inject).filter(name => (ctx as unknown as { get(name: string): unknown }).get(name) === undefined)
      if (missing.length === 0 && fiber.state === 3) {
        const { _error: error } = fiber as unknown as { _error?: unknown }
        console.error('[boot] failed:', Object.keys(fiber.inject).join(','), error instanceof Error ? error.stack : String(error))
      }
      if (missing.length > 0 && waiting++ < 6) trace('[boot] waiting:', fiber.name ?? '?', 'for', missing.join(', '))
    }
    trace('[boot] checked')
  }, 4000)
}

/** Run the client until its session ends, then again from the sign-in screen. */
async function runOnce(): Promise<void> {
  const ended = new Promise<void>((resolve) => {
    const stop = auth.onSessionEnded(() => { stop(); resolve() })
    // A sign-out here ends no session by itself: its caller loads the page again, which is this.
    window.reload = () => { stop(); resolve() }
  })
  await signIn()
  const reader = auth.publishedReader()
  if (reader !== undefined) {
    Object.assign(window['__AVN_TRANSPORT__'] as object, { kept: keptValues(reader.userId) })
    window['avnRecordingKeep'] = recordingKeep(reader.userId)
    window['avnAiConsent'] = { withdraw: () => { auth.withdrawAiConsent(reader.userId); window.reload?.() } }
  }
  const ctx = new Context()
  trace('[boot] session')
  followTheme(ctx)
  // The roster's modules differ in what they are configured with, and none is given anything.
  const host = ctx as unknown as { plugin(plugin: unknown): PromiseLike<unknown> }
  await Promise.all(ROSTER.map(([name, plugin]) => host.plugin(plugin).then(() => {}, (error: unknown) => {
    console.error(`[boot] ${name}:`, error instanceof Error ? error.stack : error)
  })))
  if (__DEV__) reportPending(ctx)
  trace('[boot] plugins')
  // The first render needs every layout entry registered, so it waits for the whole graph as the web's loader does.
  await settled(ctx)
  trace('[boot] settled')
  await new Promise<void>((resolve) => {
    ctx.inject(['uiRenderer'], (scope) => {
      scope.effect(() => (scope as unknown as { uiRenderer: { mount(container: unknown): () => void } }).uiRenderer.mount(container), 'native boot: application mount')
      resolve()
    })
  })
  trace('[boot] mounted')
  const workspace = (ctx as unknown as { get(name: string): { whenInitialDataReady?: () => Promise<void> } | undefined }).get('uiWorkspace')
  await workspace?.whenInitialDataReady?.()
  // The conversation takes its place at its end in the frames after the one that mounts it.
  for (let frame = 0; frame < 4; frame++) await new Promise<void>((resolve) => { requestAnimationFrame(() => { resolve() }) })
  setCover('hidden')
  trace('[boot] ready')
  setTimeout(started, 3000)
  await ended
  forgetKept()
  setCover('shown')
  await ctx.fiber.dispose()
}

/** Start the client; a failure is shown on the cover. */
export async function boot(): Promise<void> {
  try {
    container.parentElement = document.body
    trace('[boot] start')
    // None of these reads needs another's answer. The first frame waits for the theme alone, which `paintTheme` reports itself.
    const values = Promise.all([loadPage(), loadStorage()])
    values.catch(() => { /* Reported where the values are awaited below. */ })
    const [path] = await Promise.all([takePlace(), paintTheme()])
    const place = `${APP_ORIGIN}${path}`
    window.location.move(new URL(place))
    window.history.replaceState(null, '', place)
    // A path is relative to the page in the web client; native fetch needs the whole address.
    window['fetch'] = async (input: unknown, init?: RequestInit) => {
      const address = typeof input === 'string' || input instanceof URL ? new URL(input, `${APP_ORIGIN}/`).href : input
      const send = (): Promise<Response> => fetch(address as never, init)
      if (typeof address !== 'string' || !address.endsWith('/refresh-token')) return await send()
      // A renewal spends its token, and a web page in the app may have made the last one.
      const host = new URL(address).hostname
      await levelSignIn(host)
      const response = await send()
      await levelSignIn(host)
      return response
    }
    window.left = auth.pageIsLeaving
    installShell()
    trace('[boot] painted')
    const [page] = await values
    for (const [name, value] of Object.entries(page)) window[name] = value
    // The sign-in screens are the app's own first page: their mark leads to sign-in, not to the website the served page names.
    delete (window['__AVN_AEVEN__'] as { brandUrl?: string } | undefined)?.brandUrl
    trace('[boot] page', Object.keys(page).join(' '))
    for (;;) await runOnce()
  } catch (error) {
    console.error('[boot]', error instanceof Error ? error.stack : error)
    failure = error instanceof Error ? error.message : String(error)
    setCover('shown')
  }
}
