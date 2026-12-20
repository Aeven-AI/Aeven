// This phone app's Æven cloud database, and signing in to the app with an Æven account.
//
// `db` is a supabase-js client for the app's own PostgreSQL database. Before anyone signs in, its requests run as the
// `anon` role; after `signIn()`, as `authenticated`, and policies read the person's id with `auth.uid()`, their email
// with `auth.email()`, and their row in `auth.users` (id, email, name). Every table starts with row-level security
// on and no policy, so a table is closed to the app until a policy opens it.
//
// People sign in with `signIn()`, which shows Æven's sign-in page over the app and closes it again. In a browser the
// page takes the app's place and comes back to it. The session is kept in the phone's keychain, or in a browser's
// localStorage. `onTableChange()` tells a screen when a table it shows changed. `sendRowMail()` mails the new rows of
// tables with row mail turned on.
//
// The three values come from the app's .env file, which the app_database tool's "enable" answers.
import { createClient } from '@supabase/supabase-js'
import { isRunningInExpoGo } from 'expo'
import Constants from 'expo-constants'
import * as Crypto from 'expo-crypto'
import { fetch as streamingFetch } from 'expo/fetch'
import * as SecureStore from 'expo-secure-store'
import * as WebBrowser from 'expo-web-browser'
import { Platform } from 'react-native'

const DB_URL = process.env.EXPO_PUBLIC_AEVEN_DB_URL as string
const DB_KEY = process.env.EXPO_PUBLIC_AEVEN_DB_KEY as string
const SIGN_IN_URL = process.env.EXPO_PUBLIC_AEVEN_SIGN_IN_URL as string

/** The signed-in person, as Æven shares them with this app. */
export interface AevenUser {
  /** The same UUID `auth.uid()` returns in a policy. */
  readonly id: string
  readonly email: string | null
  readonly name: string | null
}

interface StoredSession {
  readonly accessToken: string
  readonly refreshToken: string
  readonly expiresAt: number
  readonly user: AevenUser
}

interface TokenAnswer {
  readonly access_token: string
  readonly refresh_token: string
  readonly expires_in: number
  readonly user: AevenUser
}

/** A sign-in that left for Æven's page and has not come back. */
interface PendingSignIn {
  readonly verifier: string
  readonly state: string
  readonly redirectUri: string
}

// Keychain names allow letters, digits, `.`, `-` and `_` only.
const SESSION_KEY = `aeven-db.${DB_KEY}.session`
const PENDING_KEY = `aeven-db.${DB_KEY}.pending`
const FORM = { 'Content-Type': 'application/x-www-form-urlencoded' }
const JSON_BODY = { 'Content-Type': 'application/json' }
const listeners = new Set<(user: AevenUser | null) => void>()
let refreshing: Promise<StoredSession | null> | undefined

function readSession(): StoredSession | null {
  try {
    const kept = Platform.OS === 'web' ? localStorage.getItem(SESSION_KEY) : SecureStore.getItem(SESSION_KEY)
    return JSON.parse(kept ?? 'null') as StoredSession | null
  } catch {
    return null
  }
}

function writeSession(session: StoredSession | null): void {
  if (Platform.OS === 'web') {
    if (session === null) localStorage.removeItem(SESSION_KEY)
    else localStorage.setItem(SESSION_KEY, JSON.stringify(session))
  } else if (session === null) void SecureStore.deleteItemAsync(SESSION_KEY)
  else SecureStore.setItem(SESSION_KEY, JSON.stringify(session))
  for (const listener of listeners) listener(session?.user ?? null)
}

/** Ask the token route for a session; null when it refuses. */
async function requestTokens(body: Record<string, string>): Promise<StoredSession | null> {
  const response = await fetch(`${DB_URL}/auth/v1/token`, {
    method: 'POST', headers: FORM, body: new URLSearchParams(body).toString(),
  })
  const answer = (await response.json().catch(() => ({}))) as Partial<TokenAnswer>
  if (!response.ok || answer.access_token === undefined) return null
  return {
    accessToken: answer.access_token,
    refreshToken: answer.refresh_token as string,
    expiresAt: Date.now() + (answer.expires_in as number) * 1000,
    user: answer.user as AevenUser,
  }
}

/** The signed-in person's access token, renewed a minute before it expires; null when nobody is signed in. */
async function accessToken(): Promise<string | null> {
  const session = readSession()
  if (session === null) return null
  if (session.expiresAt - 60_000 > Date.now()) return session.accessToken
  refreshing ??= requestTokens({ grant_type: 'refresh_token', refresh_token: session.refreshToken })
    .finally(() => { refreshing = undefined })
  let renewed: StoredSession | null
  try {
    renewed = await refreshing
  } catch {
    // Offline: the session stays for the next request, and this one runs signed out.
    return null
  }
  // A refused refresh token signs the person out.
  writeSession(renewed)
  return renewed?.accessToken ?? null
}

function base64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

/** The app's database. */
export const db = createClient(DB_URL, DB_KEY, { accessToken })

/** The signed-in person, or null. */
export function currentUser(): AevenUser | null {
  return readSession()?.user ?? null
}

/**
 * Follow sign-ins and sign-outs.
 * @returns a function that stops following.
 */
export function onUserChange(listener: (user: AevenUser | null) => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** Take the code Æven sent the person back with. */
async function finish(pending: PendingSignIn, query: URLSearchParams): Promise<void> {
  const code = query.get('code')
  if (code === null || query.get('state') !== pending.state) return
  const session = await requestTokens({
    grant_type: 'authorization_code', code, code_verifier: pending.verifier, redirect_uri: pending.redirectUri,
  }).catch(() => null)
  if (session !== null) writeSession(session)
}

/** The address Æven sends the person back to: the page in a browser, else the app. */
function returnAddress(): string {
  if (Platform.OS === 'web') return `${location.origin}${location.pathname}`
  // `Linking.createURL` would answer the app's own scheme in Expo Go on Android, which Expo Go does not open.
  if (isRunningInExpoGo()) return `exp://${Constants.expoConfig?.hostUri ?? ''}/--/`
  // The app installed on a phone: Æven takes this scheme, the app's own id, for this app alone. `app.json` lists it.
  return `aeven-${DB_KEY}:///`
}

/** How a sign-in starts. */
export interface SignInOptions {
  /** The way in the app's own button names; Æven's sign-in page offers every way without it. */
  readonly with?: 'google' | 'x' | 'apple'
}

/**
 * Sign the person in, with Google, X or Apple or on Æven's page, over the app. Anyone without an Æven account gets one.
 * @returns the signed-in person, or null when they closed the page. In a browser the page replaces the app, and
 * `finishSignIn()` answers the person once they are back.
 */
export async function signIn(options: SignInOptions = {}): Promise<AevenUser | null> {
  const verifier = base64url(Crypto.getRandomValues(new Uint8Array(32)))
  const challenge = base64url(new Uint8Array(
    await Crypto.digest(Crypto.CryptoDigestAlgorithm.SHA256, new TextEncoder().encode(verifier)),
  ))
  const redirectUri = returnAddress()
  const pending: PendingSignIn = { verifier, state: base64url(Crypto.getRandomValues(new Uint8Array(16))), redirectUri }
  const query = new URLSearchParams({
    response_type: 'code',
    client_id: DB_KEY,
    redirect_uri: redirectUri,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state: pending.state,
    ...(options.with === undefined ? {} : { provider: options.with }),
  })
  const address = `${SIGN_IN_URL}?${query.toString()}`
  if (Platform.OS === 'web') {
    sessionStorage.setItem(PENDING_KEY, JSON.stringify(pending))
    // The published app draws its phone on a computer around a frame of itself; Æven's page opens in no frame.
    const page = window.name === 'aeven-phone' ? window.parent : window
    page.location.assign(address)
    return null
  }
  const answer = await WebBrowser.openAuthSessionAsync(address, redirectUri)
  if (answer.type === 'success') await finish(pending, new URLSearchParams(answer.url.split('?')[1]?.split('#')[0] ?? ''))
  return currentUser()
}

/**
 * Finish a sign-in in a browser when this page is where Æven returned the person to. Call it once when the app
 * starts, before it reads data; on a phone it answers who is signed in.
 * @returns the signed-in person, or null when nobody is signed in.
 */
export async function finishSignIn(): Promise<AevenUser | null> {
  if (Platform.OS !== 'web') return currentUser()
  const query = new URLSearchParams(location.search)
  const pending = JSON.parse(sessionStorage.getItem(PENDING_KEY) ?? 'null') as PendingSignIn | null
  if (pending === null || query.get('state') !== pending.state) return currentUser()
  sessionStorage.removeItem(PENDING_KEY)
  await finish(pending, query)
  history.replaceState(history.state, '', location.pathname)
  return currentUser()
}

/** Sign the person out of this app. */
export async function signOut(): Promise<void> {
  const session = readSession()
  writeSession(null)
  if (session === null) return
  await fetch(`${DB_URL}/auth/v1/logout`, {
    method: 'POST', headers: JSON_BODY, body: JSON.stringify({ refresh_token: session.refreshToken }),
  }).catch(() => undefined)
}

/** The longer side a picture is sent at, in pixels; a model reads no more detail from a larger one. */
const PICTURE_SIZE = 1280

/** In a browser, a picture drawn at most `PICTURE_SIZE` large, as a JPEG data URL. */
async function scaled(file: Blob): Promise<string> {
  const picture = await createImageBitmap(file)
  const scale = Math.min(1, PICTURE_SIZE / Math.max(picture.width, picture.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(picture.width * scale))
  canvas.height = Math.max(1, Math.round(picture.height * scale))
  canvas.getContext('2d')?.drawImage(picture, 0, 0, canvas.width, canvas.height)
  picture.close()
  return canvas.toDataURL('image/jpeg', 0.85)
}

/** The most a phone's own picture may be, in bytes; `expo-image-picker` stays under it with `quality: 0.3`. */
const PICTURE_BYTES = 3_500_000

/** A picture's `uri` as the model takes it. */
async function pictureData(uri: string): Promise<string> {
  const response = await fetch(uri)
  if (Platform.OS === 'web') return await scaled(await response.blob())
  const bytes = new Uint8Array(await response.arrayBuffer())
  if (bytes.length > PICTURE_BYTES) throw new Error('The picture is too large')
  let text = ''
  for (let at = 0; at < bytes.length; at += 8192) text += String.fromCharCode(...bytes.subarray(at, at + 8192))
  const type = bytes[0] === 0x89 ? 'png' : bytes[0] === 0x52 ? 'webp' : 'jpeg'
  return `data:image/${type};base64,${btoa(text)}`
}

/** Why `askAI()` or `makePicture()` gave no answer, for the app to say so in its own words. */
export type AIProblem =
  /** Nobody is signed in: call `signIn()`. */
  | 'signed-out'
  /** The app's owner, who pays, has no Æven credit left: say that it does not work right now. */
  | 'no-credit'
  /** Too many at once, or today's limit of this person or the app. */
  | 'too-many-requests'
  /** A question or picture that cannot be sent. */
  | 'invalid-request'
  /** No usable answer, or no connection: offer to try again. */
  | 'no-answer'

/** What `askAI()` and `makePicture()` throw. */
export class AIError extends Error {
  readonly problem: AIProblem
  /** Whether Æven could not be reached at all, as when a phone loses its connection for a moment. */
  readonly offline: boolean
  constructor(problem: AIProblem, message: string, offline = false) {
    super(message)
    this.name = 'AIError'
    this.problem = problem
    this.offline = offline
  }
}

const AI_PROBLEMS: readonly string[] = ['signed-out', 'no-credit', 'too-many-requests', 'invalid-request']

/** A question for Æven's model. */
export interface AIQuestion {
  readonly prompt: string
  /** What the model is told with every question, such as its task and the form of its answer. */
  readonly instructions?: string
  /** Up to 4 pictures by their `uri`, as `expo-image-picker` answers them with `quality: 0.3`. */
  readonly images?: readonly string[]
}

/** What the AI routes answer: a question's text or object, or a picture's id and state. */
interface AIAnswer {
  readonly text?: string
  readonly data?: unknown
  readonly id?: string
  readonly state?: string
  readonly picture?: string
}

/** Call an AI route as the signed-in person; without a body it reads. */
async function askRoute(path: string, body?: unknown): Promise<AIAnswer> {
  const token = await accessToken()
  if (token === null) throw new AIError('signed-out', 'Sign in to use AI')
  const response = await fetch(`${DB_URL}/ai/v1/${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }).catch(() => null)
  const answer = ((await response?.json().catch(() => null)) ?? {}) as AIAnswer & { error?: string; message?: string }
  if (response?.ok === true) return answer
  const problem = AI_PROBLEMS.includes(answer.error ?? '') ? (answer.error as AIProblem) : 'no-answer'
  throw new AIError(problem, answer.message ?? 'No answer', response === null)
}

/** Pictures as the model takes them. */
async function picturesData(images: AIQuestion['images']): Promise<string[]> {
  return await Promise.all((images ?? []).map(pictureData)).catch(() => {
    throw new AIError('invalid-request', 'The picture could not be read')
  })
}

/** Send a question; `json` asks for an object. */
async function question(asked: AIQuestion, json: boolean): Promise<AIAnswer> {
  if ((await accessToken()) === null) throw new AIError('signed-out', 'Sign in to use AI')
  return await askRoute('ask', { prompt: asked.prompt, instructions: asked.instructions, images: await picturesData(asked.images), json })
}

/** How often a picture being made is asked for, and how long before giving up. */
const PICTURE_ASK_MS = 2_000
const PICTURE_WAIT_MS = 5 * 60_000

/**
 * Make a picture from words and up to 4 pictures, such as a person's photo with another haircut. It takes about half a
 * minute and keeps the proportions of the first picture. The app's owner pays.
 * @returns the picture as a `data:image/jpeg` address an image can show. It is kept nowhere: store it to keep it.
 * @throws an `AIError` whose `problem` says what to do.
 */
export async function makePicture(asked: { readonly prompt: string; readonly images?: AIQuestion['images'] }): Promise<string> {
  if ((await accessToken()) === null) throw new AIError('signed-out', 'Sign in to use AI')
  const { id } = await askRoute('picture', { prompt: asked.prompt, images: await picturesData(asked.images) })
  const until = Date.now() + PICTURE_WAIT_MS
  let missed = 0
  while (Date.now() < until) {
    await new Promise(resolve => setTimeout(resolve, PICTURE_ASK_MS))
    try {
      const { state, picture } = await askRoute(`picture/${id ?? ''}`)
      if (state === 'done' && picture !== undefined) return picture
      missed = 0
    } catch (error) {
      // The picture is still being made while the connection is away for a moment.
      if (!(error instanceof AIError) || !error.offline || (missed += 1) >= 15) throw error
    }
  }
  throw new AIError('no-answer', 'The picture took too long')
}

/**
 * Ask Æven's model something, about pictures too. The app's owner pays; the person only signs in.
 * @returns the answer's text.
 * @throws an `AIError` whose `problem` says what to do.
 */
export async function askAI(asked: AIQuestion): Promise<string> {
  return (await question(asked, false)).text ?? ''
}

/**
 * Ask for an object, such as a meal's calories. Name every key and its type in `instructions`, and check the values
 * before using them: a model can leave one out.
 * @returns the object.
 * @throws an `AIError` whose `problem` says what to do.
 */
export async function askAIForData<T>(asked: AIQuestion): Promise<Partial<T>> {
  return ((await question(asked, true)).data ?? {}) as Partial<T>
}

/** A change to a table, as `onTableChange()` reports it; it names the table, not the rows. */
export interface TableChange {
  readonly table: string
  /** `insert`, `update`, `delete` or `truncate`; `resync` after the connection came back, when changes may be missed. */
  readonly op: string
}

/** How long to wait before connecting again after live updates stopped, in milliseconds. */
const RECONNECT_MS = 3000

/**
 * Hear when tables change, from any screen or person, so a screen such as a shared list reads them again. A table
 * reports changes once its live updates are on: run `select aeven.enable_live('bookings');` with `app_database`.
 * A change names only the table: read the rows again with `db`, which applies the table's policies.
 * @param tables - the tables the screen shows.
 * @param listener - called for each change.
 * @returns a function that stops listening; call it when the screen closes.
 */
export function onTableChange(tables: readonly string[], listener: (change: TableChange) => void): () => void {
  const stop = new AbortController()
  let connected = false
  /** One event of the stream: its name and its data, each on a line of its own. */
  const take = (event: string): void => {
    const name = /^event: ?(.*)$/m.exec(event)?.[1]
    if (name === 'ready') {
      if (connected) for (const table of tables) listener({ table, op: 'resync' })
      connected = true
    } else if (name === 'change') listener(JSON.parse(/^data: ?(.*)$/m.exec(event)?.[1] ?? '{}') as TableChange)
  }
  const follow = async (): Promise<void> => {
    const response = await streamingFetch(`${DB_URL}/live/v1?tables=${encodeURIComponent(tables.join(','))}`, {
      headers: { Accept: 'text/event-stream' }, signal: stop.signal,
    })
    const reader = response.body?.getReader()
    const decoder = new TextDecoder()
    let text = ''
    for (;;) {
      const part = await reader?.read()
      if (part === undefined || part.done) return
      text += decoder.decode(part.value, { stream: true }).replace(/\r/g, '')
      const events = text.split('\n\n')
      text = events.pop() ?? ''
      for (const event of events) take(event)
    }
  }
  void (async () => {
    while (!stop.signal.aborted) {
      // A connection that ends, such as while the phone sleeps, is opened again.
      await follow().catch(() => undefined)
      if (!stop.signal.aborted) await new Promise((resolve) => { setTimeout(resolve, RECONNECT_MS) })
    }
  })()
  return () => { stop.abort() }
}

/** A mail for `sendMail`. */
export interface AppMail {
  /** `me`: the signed-in person's own Æven address. `owner`: the app owner's, replying to the signed-in person. */
  readonly to: 'me' | 'owner'
  /** One line, at most 200 characters. */
  readonly subject: string
  /** Plain text, at most 10,000 characters; a blank line starts a new paragraph. */
  readonly text: string
  /** When to send it, at most 90 days ahead; now when left out. */
  readonly sendAt?: Date
  /** For a mail to `me`: replies go to the app owner. */
  readonly replyToOwner?: boolean
}

async function mailRequest(path: string, init: RequestInit): Promise<Response> {
  const token = await accessToken()
  if (token === null) throw new Error('Sign in to send mail')
  const response = await fetch(`${DB_URL}/mail/v1/${path}`, {
    ...init, headers: { ...JSON_BODY, Authorization: `Bearer ${token}` },
  })
  if (!response.ok) {
    const answer = (await response.json().catch(() => ({}))) as { message?: string }
    throw new Error(answer.message ?? `Mail refused (${response.status})`)
  }
  return response
}

/**
 * Send a mail from this app, now or later, while someone is signed in. It goes only to their own address or to the
 * app owner, from the app's name at no-reply@aeven.app.
 * @returns the mail's id, for `cancelMail`, and when it is sent.
 */
export async function sendMail(mail: AppMail): Promise<{ id: string; sendAt: string }> {
  const body = JSON.stringify({ ...mail, sendAt: mail.sendAt?.toISOString() })
  return (await (await mailRequest('send', { method: 'POST', body })).json()) as { id: string; sendAt: string }
}

/** Cancel a mail this person scheduled with `sendMail` that has not been sent yet. */
export async function cancelMail(id: string): Promise<void> {
  await mailRequest(id, { method: 'DELETE' })
}

/**
 * Have Æven send the mails of the rows just saved in tables with row mail turned on (`aeven.enable_mail`): to the
 * address each row holds and to the app's owner. Call it after the insert, signed in or not. A failed call leaves the
 * mails for the next one, so the screen need not wait for it or show it.
 */
export async function sendRowMail(): Promise<void> {
  await fetch(`${DB_URL}/mail/v1/notify`, { method: 'POST' }).catch(() => undefined)
}
