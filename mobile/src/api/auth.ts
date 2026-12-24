/**
 * Native authentication and deployment configuration for Æven.
 *
 * Discovers deployment endpoints (`__AVN_AEVEN__`) from the configured origin, runs OAuth sign-in in the system
 * browser via `runProviderSignIn`, supports email/password sign-in, refreshes bearer JWTs automatically, and persists
 * credentials securely in `expo-secure-store`.
 */

import * as SecureStore from 'expo-secure-store'
import { APP_ORIGIN } from '../config'
import { runProviderSignIn } from '../provider-sign-in'
import { trace } from '../trace'
import type { DeploymentConfig, UserProfile } from './types'

const TOKEN_KEY = 'aeven.auth.token'
const USER_ID_KEY = 'aeven.auth.userId'
const PROFILE_KEY = 'aeven.auth.profile'
const EXPIRY_MARGIN_MS = 120_000

/** Stored session grant returned by `/login`, `/check-oauth-token`, or `/refresh-token`. */
interface SessionGrant {
  readonly userId: string
  readonly accessToken: string
}

/** Decode JWT expiry without verifying signature (advisory renewal check only). */
function tokenExpiryMs(token: string): number | undefined {
  const parts = token.split('.')
  if (parts.length !== 3 || parts[1] === undefined) return undefined
  try {
    const padded = parts[1].replaceAll('-', '+').replaceAll('_', '/') + '='.repeat((4 - (parts[1].length % 4)) % 4)
    const parsed = JSON.parse(atob(padded)) as { exp?: unknown }
    return typeof parsed.exp === 'number' ? parsed.exp * 1000 : undefined
  } catch {
    // Malformed JWT payload; caller refreshes.
    return undefined
  }
}

function isUsableToken(token: string | null): token is string {
  if (token === null || token === '') return false
  const exp = tokenExpiryMs(token)
  return exp === undefined || exp - EXPIRY_MARGIN_MS > Date.now()
}

/** Extract `window.__AVN_AEVEN__` JSON object from the served HTML index. */
function parseInjectedConfig(html: string): DeploymentConfig {
  const marker = '__AVN_AEVEN__'
  const index = html.indexOf(marker)
  if (index === -1) return {}
  const braceStart = html.indexOf('{', index)
  if (braceStart === -1) return {}
  let depth = 0
  let inString = false
  let escaped = false
  for (let i = braceStart; i < html.length; i++) {
    const ch = html[i]
    if (inString) {
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') inString = true
    else if (ch === '{') depth++
    else if (ch === '}') {
      depth--
      if (depth === 0) {
        try {
          return JSON.parse(html.slice(braceStart, i + 1)) as DeploymentConfig
        } catch {
          // Non-JSON literal; fall back to empty config.
          return {}
        }
      }
    }
  }
  return {}
}

/** Auth state exposed to the native UI. */
export type AuthState =
  | { readonly phase: 'loading' }
  | { readonly phase: 'unauthenticated'; readonly config: DeploymentConfig; readonly error?: string }
  | { readonly phase: 'authenticated'; readonly config: DeploymentConfig; readonly userId: string; readonly profile: UserProfile | null }

/** Manages deployment discovery, sign-in, token renewal, and sign-out. */
export class AuthManager {
  private config: DeploymentConfig = {}
  private token: string | null = null
  private userId: string | null = null
  private profile: UserProfile | null = null
  private refreshing: Promise<string | null> | null = null
  private state: AuthState = { phase: 'loading' }
  private readonly listeners = new Set<() => void>()

  getSnapshot(): AuthState {
    return this.state
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  private emit(next: AuthState): void {
    this.state = next
    for (const listener of this.listeners) listener()
  }

  /** Load persisted credentials and discover deployment endpoints. */
  async boot(): Promise<void> {
    const [storedToken, storedUserId, storedProfile] = await Promise.all([
      SecureStore.getItemAsync(TOKEN_KEY).catch(() => null),
      SecureStore.getItemAsync(USER_ID_KEY).catch(() => null),
      SecureStore.getItemAsync(PROFILE_KEY).catch(() => null),
    ])
    this.token = storedToken
    this.userId = storedUserId
    if (storedProfile !== null) {
      try { this.profile = JSON.parse(storedProfile) as UserProfile } catch { this.profile = null }
    }

    // Discover deployment endpoints in parallel or immediately before auth check.
    this.config = await this.discoverConfig()

    // No Aeven authority configured (e.g. local self-hosted dev server): boot directly authenticated.
    if (this.config.apiUrl === undefined) {
      this.emit({ phase: 'authenticated', config: this.config, userId: 'local', profile: { userId: 'local', displayName: 'Local' } })
      return
    }

    // Fast path: restored usable token + cached profile boots instantly without waiting for network.
    if (this.userId !== null && isUsableToken(this.token)) {
      this.emit({ phase: 'authenticated', config: this.config, userId: this.userId, profile: this.profile })
      void this.refreshProfile()
      return
    }

    // Try refreshing via the cookie jar before asking the user to sign in.
    const refreshed = await this.refreshToken()
    if (refreshed !== null && this.userId !== null) {
      this.emit({ phase: 'authenticated', config: this.config, userId: this.userId, profile: this.profile })
      void this.refreshProfile()
      return
    }

    this.emit({ phase: 'unauthenticated', config: this.config })
  }

  /** Return a valid bearer token, refreshing if close to expiry. */
  async getBearer(): Promise<string | null> {
    if (this.config.apiUrl === undefined) return null
    if (isUsableToken(this.token)) return this.token
    return await this.refreshToken()
  }

  /** Sign in with email and password against the deployment's auth API. */
  async signInWithPassword(email: string, password: string): Promise<void> {
    const apiUrl = this.config.apiUrl
    if (apiUrl === undefined) throw new Error('Authentication API is not configured')
    const response = await fetch(`${apiUrl.replace(/\/+$/u, '')}/login`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, password }),
    })
    const body = await response.json().catch(() => ({})) as Partial<SessionGrant> & { error?: string; challenge?: string }
    if (!response.ok) throw new Error(body.error ?? `Sign in failed (${String(response.status)})`)
    if (typeof body.challenge === 'string' && typeof body.accessToken !== 'string') {
      throw new Error('Multi-factor authentication is required; please use a provider sign-in')
    }
    if (typeof body.userId !== 'string' || typeof body.accessToken !== 'string') {
      throw new Error('Unexpected response from sign-in server')
    }
    await this.adoptGrant({ userId: body.userId, accessToken: body.accessToken })
  }

  /** Sign in with Google, Apple, X, or Passkey via the system browser. */
  async signInWithProvider(providerUrl: string): Promise<boolean> {
    const apiUrl = this.config.apiUrl
    if (apiUrl === undefined) return false
    const landing = await runProviderSignIn(providerUrl)
    if (landing === undefined) return false
    const response = await fetch(`${apiUrl.replace(/\/+$/u, '')}/check-oauth-token`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(landing),
    })
    if (!response.ok) {
      trace('oauth exchange failed', String(response.status))
      return false
    }
    const body = await response.json().catch(() => ({})) as Partial<SessionGrant>
    if (typeof body.userId !== 'string' || typeof body.accessToken !== 'string') return false
    await this.adoptGrant({ userId: body.userId, accessToken: body.accessToken })
    return true
  }

  /** Sign out and clear stored credentials. */
  async signOut(): Promise<void> {
    const apiUrl = this.config.apiUrl
    if (apiUrl !== undefined) {
      await fetch(`${apiUrl.replace(/\/+$/u, '')}/logout`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      }).catch(() => undefined)
    }
    this.token = null
    this.userId = null
    this.profile = null
    await Promise.all([
      SecureStore.deleteItemAsync(TOKEN_KEY).catch(() => undefined),
      SecureStore.deleteItemAsync(USER_ID_KEY).catch(() => undefined),
      SecureStore.deleteItemAsync(PROFILE_KEY).catch(() => undefined),
    ])
    this.emit({ phase: 'unauthenticated', config: this.config })
  }

  private async discoverConfig(): Promise<DeploymentConfig> {
    try {
      const response = await fetch(`${APP_ORIGIN}/`, { headers: { accept: 'text/html' } })
      if (!response.ok) return {}
      const html = await response.text()
      return parseInjectedConfig(html)
    } catch (error) {
      trace('config discovery failed', String(error))
      return {}
    }
  }

  private async adoptGrant(grant: SessionGrant): Promise<void> {
    this.token = grant.accessToken
    this.userId = grant.userId
    await Promise.all([
      SecureStore.setItemAsync(TOKEN_KEY, grant.accessToken).catch(() => undefined),
      SecureStore.setItemAsync(USER_ID_KEY, grant.userId).catch(() => undefined),
    ])
    this.emit({ phase: 'authenticated', config: this.config, userId: grant.userId, profile: this.profile })
    void this.refreshProfile()
  }

  private async refreshToken(): Promise<string | null> {
    const apiUrl = this.config.apiUrl
    if (apiUrl === undefined) return null
    if (this.refreshing !== null) return await this.refreshing
    this.refreshing = (async () => {
      try {
        const response = await fetch(`${apiUrl.replace(/\/+$/u, '')}/refresh-token`, {
          method: 'POST',
          credentials: 'include',
          headers: { 'content-type': 'application/json' },
          body: '{}',
        })
        if (!response.ok) return null
        const grant = await response.json() as Partial<SessionGrant>
        if (typeof grant.userId !== 'string' || typeof grant.accessToken !== 'string') return null
        this.token = grant.accessToken
        this.userId = grant.userId
        await Promise.all([
          SecureStore.setItemAsync(TOKEN_KEY, grant.accessToken).catch(() => undefined),
          SecureStore.setItemAsync(USER_ID_KEY, grant.userId).catch(() => undefined),
        ])
        return grant.accessToken
      } catch {
        // Offline or unreachable; keep existing state.
        return null
      } finally {
        this.refreshing = null
      }
    })()
    return await this.refreshing
  }

  private async refreshProfile(): Promise<void> {
    const apiUrl = this.config.apiUrl
    const bearer = await this.getBearer()
    if (apiUrl === undefined || bearer === null) return
    try {
      const response = await fetch(`${apiUrl.replace(/\/+$/u, '')}/get-profile`, {
        headers: { Authorization: `Bearer ${bearer}` },
      })
      if (response.status === 401) {
        await this.signOut()
        return
      }
      if (!response.ok) return
      const profile = await response.json() as UserProfile
      this.profile = profile
      await SecureStore.setItemAsync(PROFILE_KEY, JSON.stringify(profile)).catch(() => undefined)
      if (this.userId !== null && this.state.phase === 'authenticated') {
        this.emit({ phase: 'authenticated', config: this.config, userId: this.userId, profile })
      }
    } catch {
      // Transient network error; keep cached profile.
    }
  }
}
