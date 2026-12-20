// This app's Æven cloud database, and signing in to the app with an Æven account.
//
// `db` is a supabase-js client for the app's own PostgreSQL database. Before anyone signs in, its requests run as the
// `anon` role; after `signIn()`, as `authenticated`, and policies read the person's id with `auth.uid()`, their email
// with `auth.email()`, and their row in `auth.users` (id, email, name). Every table starts with row-level security
// on and no policy, so a table is closed to pages until a policy opens it.
//
// People sign in on the app's own screen with `sendSignInLink(email)`, which mails them a link back to this page, or
// with `signIn()`, which goes to Æven's sign-in page. `onTableChange()` tells a screen when a table it shows changed.
// `sendRowMail()` mails the new rows of tables with row mail turned on, and `confirmFromLink()` confirms a row from
// such a mail's link.
//
// The three values come from the app's .env file, which the app_database tool's "enable" answers.
import { createClient } from '@supabase/supabase-js'

const DB_URL = import.meta.env.VITE_AEVEN_DB_URL as string
const DB_KEY = import.meta.env.VITE_AEVEN_DB_KEY as string
const SIGN_IN_URL = import.meta.env.VITE_AEVEN_SIGN_IN_URL as string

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

const SESSION_KEY = `aeven-db:${DB_KEY}:session`
const PENDING_KEY = `aeven-db:${DB_KEY}:pending`
// A mailed link opens in a new tab, so what it needs waits in localStorage rather than sessionStorage, by state, for
// the last few links asked for.
const LINK_KEY = `aeven-db:${DB_KEY}:links`
const listeners = new Set<(user: AevenUser | null) => void>()
let refreshing: Promise<StoredSession | null> | undefined

function readSession(): StoredSession | null {
  try {
    return JSON.parse(localStorage.getItem(SESSION_KEY) ?? 'null') as StoredSession | null
  } catch {
    return null
  }
}

function writeSession(session: StoredSession | null): void {
  if (session === null) localStorage.removeItem(SESSION_KEY)
  else localStorage.setItem(SESSION_KEY, JSON.stringify(session))
  for (const listener of listeners) listener(session?.user ?? null)
}

/** Ask the token route for a session; answers the route's error code when it refuses. */
async function exchangeTokens(body: Record<string, string>): Promise<StoredSession | { readonly error: string }> {
  const response = await fetch(`${DB_URL}/auth/v1/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(body),
  })
  const answer = (await response.json().catch(() => ({}))) as Partial<TokenAnswer> & { error?: string }
  if (!response.ok || answer.access_token === undefined) return { error: answer.error ?? 'unavailable' }
  return {
    accessToken: answer.access_token,
    refreshToken: answer.refresh_token as string,
    expiresAt: Date.now() + (answer.expires_in as number) * 1000,
    user: answer.user as AevenUser,
  }
}

async function requestTokens(body: Record<string, string>): Promise<StoredSession | null> {
  const answer = await exchangeTokens(body)
  return 'error' in answer ? null : answer
}

/** A PKCE verifier, its S256 challenge, and a state value. */
async function pkce(): Promise<{ verifier: string; challenge: string; state: string }> {
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)))
  const challenge = base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))))
  return { verifier, challenge, state: base64url(crypto.getRandomValues(new Uint8Array(16))) }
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

/** How a sign-in starts. */
export interface SignInOptions {
  /** The way in the app's own button names; Æven's sign-in page offers every way without it. */
  readonly with?: 'google' | 'x' | 'apple'
}

/**
 * Send the person to sign in, with Google, X or Apple or on Æven's page; they come back to this page signed in, after
 * `finishSignIn()` runs.
 */
export async function signIn(options: SignInOptions = {}): Promise<void> {
  const { verifier, challenge, state } = await pkce()
  const redirectUri = `${location.origin}${location.pathname}`
  sessionStorage.setItem(PENDING_KEY, JSON.stringify({ verifier, state, redirectUri, back: location.href }))
  const query = new URLSearchParams({
    response_type: 'code',
    client_id: DB_KEY,
    redirect_uri: redirectUri,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state,
    ...(options.with === undefined ? {} : { provider: options.with }),
  })
  location.assign(`${SIGN_IN_URL}?${query.toString()}`)
}

/** Why the last sign-in link did not sign the person in, for the app to say so on its own screen. */
export type SignInLinkProblem =
  /** The link was opened in another browser or device than the one that asked for it. */
  | 'other-browser'
  /** The link was used already or is older than 15 minutes. */
  | 'expired'

let linkProblem: SignInLinkProblem | null = null

/**
 * Mail the person a sign-in link that brings them back to this page, signed in. Build the sign-in screen in the app's
 * own design around it: an email field, then a "check your email" message. Anyone without an Æven account gets one.
 * @param email - the address the person typed.
 * @throws an Error whose message says what went wrong, such as an address that is not valid or too many links.
 */
export async function sendSignInLink(email: string): Promise<void> {
  const { verifier, challenge, state } = await pkce()
  const redirectUri = `${location.origin}${location.pathname}`
  const response = await fetch(`${DB_URL}/auth/v1/magic-link`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email,
      redirect_uri: redirectUri,
      code_challenge: challenge,
      code_challenge_method: 'S256',
      state,
      locale: navigator.language,
    }),
  })
  if (!response.ok) {
    const answer = (await response.json().catch(() => ({}))) as { error_description?: string }
    throw new Error(answer.error_description ?? 'The sign-in link could not be sent')
  }
  const links = Object.entries(pendingLinks()).slice(-4)
  localStorage.setItem(LINK_KEY, JSON.stringify(Object.fromEntries([...links, [state, { verifier, redirectUri }]])))
}

/** The links this browser asked for and has not used, by state. */
function pendingLinks(): Record<string, { verifier: string; redirectUri: string }> {
  try {
    return (JSON.parse(localStorage.getItem(LINK_KEY) ?? 'null') ?? {}) as Record<string, { verifier: string; redirectUri: string }>
  } catch {
    return {}
  }
}

/** Why the last sign-in link did not sign the person in, or null. Read it after `finishSignIn()`. */
export function signInLinkProblem(): SignInLinkProblem | null {
  return linkProblem
}

/** Finish a sign-in link this page was opened from. */
async function finishLink(query: URLSearchParams, token: string): Promise<AevenUser | null> {
  const state = query.get('state')
  const links = pendingLinks()
  const pending = state === null ? undefined : links[state]
  query.delete('magic')
  query.delete('state')
  const rest = query.toString()
  history.replaceState(history.state, '', `${location.pathname}${rest === '' ? '' : `?${rest}`}${location.hash}`)
  // This browser did not ask for the link, so it lacks the verifier the link is exchanged with.
  if (pending === undefined || state === null) {
    linkProblem = 'other-browser'
    return currentUser()
  }
  const answer = await exchangeTokens({
    grant_type: 'magic_link',
    token,
    code_verifier: pending.verifier,
    redirect_uri: pending.redirectUri,
  }).catch(() => ({ error: 'unavailable' }))
  // The server spends a link on its first use, right or wrong.
  delete links[state]
  localStorage.setItem(LINK_KEY, JSON.stringify(links))
  if ('error' in answer) {
    // An account with an authenticator enters its code on Æven's sign-in page.
    if (answer.error === 'mfa_required') {
      await signIn()
      return null
    }
    linkProblem = 'expired'
    return currentUser()
  }
  writeSession(answer)
  return currentUser()
}

/**
 * Finish a sign-in when this page was opened from a sign-in link or is where Æven returned the person to. Call it
 * once when the app starts; then `signInLinkProblem()` says why a link did not sign the person in.
 * @returns the signed-in person, or null when nobody is signed in.
 */
export async function finishSignIn(): Promise<AevenUser | null> {
  const query = new URLSearchParams(location.search)
  const magic = query.get('magic')
  if (magic !== null) return await finishLink(query, magic)
  const state = query.get('state')
  const pending = JSON.parse(sessionStorage.getItem(PENDING_KEY) ?? 'null') as
    | { verifier: string; state: string; redirectUri: string; back: string }
    | null
  if (state === null || pending === null || pending.state !== state) return currentUser()
  sessionStorage.removeItem(PENDING_KEY)
  const code = query.get('code')
  if (code !== null) {
    const session = await requestTokens({
      grant_type: 'authorization_code',
      code,
      code_verifier: pending.verifier,
      redirect_uri: pending.redirectUri,
    }).catch(() => null)
    if (session !== null) writeSession(session)
  }
  history.replaceState(history.state, '', pending.back)
  return currentUser()
}

/** Sign the person out of this app. */
export async function signOut(): Promise<void> {
  const session = readSession()
  writeSession(null)
  if (session === null) return
  await fetch(`${DB_URL}/auth/v1/logout`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ refresh_token: session.refreshToken }),
  }).catch(() => undefined)
}


/** The longer side a picture is sent at, in pixels; a model reads no more detail from a larger one. */
const PICTURE_SIZE = 1280

/** A picture drawn at most `PICTURE_SIZE` large, as a JPEG data URL. */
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

/** A chosen file, or a picture's address, as the model takes it. */
async function pictureData(picture: Blob | string): Promise<string> {
  return await scaled(typeof picture === 'string' ? await (await fetch(picture)).blob() : picture)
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
  /** Up to 4 pictures: chosen files, or addresses this page may read. */
  readonly images?: readonly (Blob | string)[]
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

/**
 * Hear when tables change, from any page or person, so a screen such as a booking calendar reads them again. A table
 * reports changes once its live updates are on: run `select aeven.enable_live('bookings');` with `app_database`.
 * A change names only the table: read the rows again with `db`, which applies the table's policies.
 * @param tables - the tables the screen shows.
 * @param listener - called for each change.
 * @returns a function that stops listening; call it when the screen closes.
 */
export function onTableChange(tables: readonly string[], listener: (change: TableChange) => void): () => void {
  const source = new EventSource(`${DB_URL}/live/v1?tables=${encodeURIComponent(tables.join(','))}`)
  let connected = false
  source.addEventListener('ready', () => {
    if (connected) for (const table of tables) listener({ table, op: 'resync' })
    connected = true
  })
  source.addEventListener('change', (event) => {
    listener(JSON.parse((event as MessageEvent<string>).data) as TableChange)
  })
  return () => { source.close() }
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
    ...init,
    headers: { ...init.headers, Authorization: `Bearer ${token}` },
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
  const response = await mailRequest('send', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...mail, sendAt: mail.sendAt?.toISOString() }),
  })
  return (await response.json()) as { id: string; sendAt: string }
}

/** Cancel a mail this person scheduled with `sendMail` that has not been sent yet. */
export async function cancelMail(id: string): Promise<void> {
  await mailRequest(id, { method: 'DELETE' })
}

/**
 * Have Æven send the mails of the rows just saved in tables with row mail turned on (`aeven.enable_mail`): to the
 * address each row holds and to the app's owner. Call it after the insert, signed in or not. A failed call leaves the
 * mails for the next one, so the page need not wait for it or show it.
 */
export async function sendRowMail(): Promise<void> {
  await fetch(`${DB_URL}/mail/v1/notify`, { method: 'POST' }).catch(() => undefined)
}

/**
 * Have Æven mail its confirmation link to the studio address the page just set through the app's own owner-checked
 * function. Only an address the app's database holds and that is not confirmed yet gets mail, at most once an hour.
 */
export async function sendStudioEmailConfirmation(): Promise<void> {
  await fetch(`${DB_URL}/mail/v1/studio/send`, { method: 'POST' }).catch(() => undefined)
}

/** What `confirmFromLink()` found. `'unavailable'` keeps the link in the address, so a reload tries again. */
export type RowConfirmation =
  | { readonly confirmed: true; readonly table: string }
  | { readonly confirmed: false; readonly problem: 'expired' | 'unavailable' }

/**
 * When this page was opened from the confirmation link of a row mail, confirm that row: Æven sets the rule's
 * `confirm_column` to the time of the first confirmation. Call it once when the confirmation page loads.
 * @returns null when the page was not opened from such a link; otherwise whether the row was confirmed, and its table.
 */
export async function confirmFromLink(): Promise<RowConfirmation | null> {
  const query = new URLSearchParams(location.search)
  const token = query.get('aeven_confirm')
  if (token === null) return null
  const response = await fetch(`${DB_URL}/mail/v1/confirm`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token }),
  }).catch(() => null)
  if (response === null || response.status >= 500) return { confirmed: false, problem: 'unavailable' }
  query.delete('aeven_confirm')
  const rest = query.toString()
  history.replaceState(history.state, '', `${location.pathname}${rest === '' ? '' : `?${rest}`}${location.hash}`)
  if (!response.ok) return { confirmed: false, problem: 'expired' }
  const answer = (await response.json()) as { table: string }
  return { confirmed: true, table: answer.table }
}
