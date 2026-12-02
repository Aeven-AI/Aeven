/**
 * The Codex client version the model listing names. The Codex backend lists
 * only the models the named client version supports, so a fixed version hides
 * every model released after it; the current release is read from the npm
 * registry instead, with the shipped version as the fallback.
 *
 * @module @aeven/subscription-auth/codex-client-version
 */

/** Registry document of the newest published `@openai/codex` release. */
export const CODEX_LATEST_RELEASE_URL = 'https://registry.npmjs.org/@openai/codex/latest'

/** How long a looked-up release stays current; Codex releases at most a few times a week. */
const RELEASE_TTL_MS = 24 * 60 * 60 * 1000

/** How long one registry lookup may take before the fallback answers. */
const LOOKUP_TIMEOUT_MS = 5_000

const SEMVER = /^\d+\.\d+\.\d+$/u

/** Options for {@link createCodexClientVersion}. */
export interface CodexClientVersionOptions {
  /** Version named when the registry cannot be read. */
  readonly fallback: string
  readonly fetchImpl?: typeof fetch
  readonly now?: () => number
}

/**
 * Create the resolver of the Codex client version the model listing names.
 * @param options - fallback version and test seams.
 * @returns a function answering the newest Codex release, cached for a day, or the fallback.
 */
export function createCodexClientVersion(options: CodexClientVersionOptions): () => Promise<string> {
  const fetchImpl = options.fetchImpl ?? fetch
  const now = options.now ?? Date.now
  let cached: { readonly version: string; readonly at: number } | undefined
  let inFlight: Promise<string> | undefined

  const lookup = async (): Promise<string> => {
    try {
      const response = await fetchImpl(CODEX_LATEST_RELEASE_URL, {
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
      })
      if (!response.ok) return cached?.version ?? options.fallback
      const body = await response.json() as { version?: unknown }
      if (typeof body.version !== 'string' || !SEMVER.test(body.version)) return cached?.version ?? options.fallback
      cached = { version: body.version, at: now() }
      return body.version
    } catch {
      // Offline or a refused registry: the last known release, or the shipped one, still lists models.
      return cached?.version ?? options.fallback
    }
  }

  return () => {
    if (cached !== undefined && now() - cached.at < RELEASE_TTL_MS) return Promise.resolve(cached.version)
    return inFlight ??= lookup().finally(() => { inFlight = undefined })
  }
}
