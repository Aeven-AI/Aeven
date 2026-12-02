/**
 * GitHub Copilot plan usage: the monthly premium-request allowance GitHub reports for the signed-in account.
 *
 * The account endpoint authenticates with the GitHub OAuth token the Copilot sign-in stored, not with the
 * short-lived Copilot API token, so a read never refreshes or spends the API token.
 * @module @aeven/subscription-auth/copilot-usage
 */

import type { SyncedProvider } from './model-sync.ts'
import type { OAuthProviderSession } from './oauth-session.ts'
import { syncCopilotModels } from './subscription-catalog.ts'
import { type UsageFetch, type UsageHttpOptions, usageGetJson } from './usage-http.ts'
import { createUsageReader, usageCacheOptions, usageFromResult, type UsageReader } from './usage-reader.ts'
import { epochSecondsFromRfc3339, noSubscriptionUsage, type ProviderUsage, type UsageWindow } from './usage-view.ts'

/** Origin of the GitHub REST API on github.com, the only host the Copilot sign-in offers. */
export const COPILOT_USAGE_ORIGIN = 'https://api.github.com'

/** The account's Copilot plan and quota snapshots. */
export const COPILOT_USER_URL = `${COPILOT_USAGE_ORIGIN}/copilot_internal/user`

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function finite(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/** A quota snapshot that meters something: a positive allowance that is not unlimited. */
function meteredSnapshot(value: unknown): Record<string, unknown> | undefined {
  if (!isRecord(value) || value['unlimited'] === true) return undefined
  const entitlement = finite(value['entitlement'])
  return entitlement !== undefined && entitlement > 0 ? value : undefined
}

/**
 * Whether the account response grants premium requests: a positive or unlimited premium allowance. Copilot
 * refuses every premium model to an account without one, such as Copilot Free.
 * @param value - the `copilot_internal/user` response body.
 * @returns whether premium requests are granted, or undefined when the response reports no premium allowance.
 */
export function copilotGrantsPremium(value: unknown): boolean | undefined {
  const snapshots = isRecord(value) && isRecord(value['quota_snapshots']) ? value['quota_snapshots'] : undefined
  const premium = snapshots?.['premium_interactions']
  if (!isRecord(premium)) return undefined
  return premium['unlimited'] === true || (finite(premium['entitlement']) ?? 0) > 0
}

/**
 * Project the account response onto the usage card: one monthly window for the allowance that limits the account,
 * with the requests left as a count. That is the premium-request allowance when the plan has one, otherwise the
 * chat allowance a plan without premium requests (Copilot Free) is held to. A plan with neither metered has
 * nothing to show.
 * @param value - the `copilot_internal/user` response body.
 * @param fetchedAt - epoch milliseconds to stamp the projection with.
 * @returns the projection.
 */
export function normalizeCopilotUsage(value: unknown, fetchedAt: number): ProviderUsage {
  const root = isRecord(value) ? value : {}
  const snapshots = isRecord(root['quota_snapshots']) ? root['quota_snapshots'] : {}
  const grantsPremium = copilotGrantsPremium(root)
  const metered = grantsPremium === false
    ? meteredSnapshot(snapshots['chat'])
    : meteredSnapshot(snapshots['premium_interactions'])
  if (metered === undefined) return noSubscriptionUsage(fetchedAt)
  const percent = finite(metered['percent_remaining'])
  const remaining = finite(metered['remaining'])
  if (percent === undefined && remaining === undefined) return noSubscriptionUsage(fetchedAt)
  const resetsAt = epochSecondsFromRfc3339(root['quota_reset_date_utc']) ?? epochSecondsFromRfc3339(root['quota_reset_date'])
  const windows: UsageWindow[] = percent === undefined
    ? []
    : [{
      id: grantsPremium === false ? 'chat-requests' : 'premium-requests',
      label: 'monthly',
      remainingPercent: Math.max(0, Math.min(100, Math.floor(percent))),
      ...(resetsAt === undefined ? {} : { resetsAt }),
    }]
  return {
    entitlement: 'entitled',
    windows,
    fetchedAt,
    ...(remaining === undefined ? {} : { credits: { kind: 'count', remaining: Math.max(0, Math.floor(remaining)) } }),
  }
}

/**
 * Read whether the signed-in account grants premium requests.
 * @param session - the Copilot session.
 * @param signal - cancels the read.
 * @returns the answer, or undefined when signed out, refused, or the response reports no premium allowance.
 */
export async function readCopilotGrantsPremium(session: OAuthProviderSession, signal?: AbortSignal): Promise<boolean | undefined> {
  const result = await usageGetJson(COPILOT_USER_URL, session.catalogModels()[0]?.headers ?? {}, {
    origin: COPILOT_USAGE_ORIGIN,
    resolveToken: async () => (await session.storedCredential())?.refresh,
    invalidateToken: () => Promise.resolve(),
  }, signal)
  return result.kind === 'ok' ? copilotGrantsPremium(result.body) : undefined
}

/** Options for {@link createCopilotUsageReader}. */
export interface CopilotUsageReaderOptions {
  /** The GitHub OAuth token of the signed-in account, undefined when signed out. */
  resolveGitHubToken(): Promise<string | undefined>
  /** Request headers identifying the client, the same ones Copilot model requests carry. */
  readonly headers: Readonly<Record<string, string>>
  readonly fetchImpl?: UsageFetch
  readonly now?: () => number
  readonly ttlMs?: number
  readonly negativeTtlMs?: number
}

/**
 * Create the Copilot usage reader.
 * @param options - token source, client headers, and cache overrides.
 * @returns the reader the usage route serves for the `copilot` slug.
 */
export function createCopilotUsageReader(options: CopilotUsageReaderOptions): UsageReader {
  const http: UsageHttpOptions = {
    origin: COPILOT_USAGE_ORIGIN,
    resolveToken: () => options.resolveGitHubToken(),
    // A GitHub OAuth token from the device flow does not expire; a rejected one stays rejected until sign-in.
    invalidateToken: () => Promise.resolve(),
    ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }),
  }
  return createUsageReader({
    load: async (signal, now) => {
      const result = await usageGetJson(COPILOT_USER_URL, options.headers, http, signal)
      return usageFromResult(result, now, undefined, normalizeCopilotUsage)
    },
    ...usageCacheOptions(options),
  })
}

/**
 * The Copilot usage reader of one sign-in: the GitHub token is the stored credential's refresh token, and the
 * client headers are the ones pi-ai's Copilot catalog sends with model requests.
 * @param session - the Copilot session.
 * @returns the reader.
 */
export function createCopilotSessionUsageReader(session: OAuthProviderSession): UsageReader {
  return createCopilotUsageReader({
    resolveGitHubToken: async () => (await session.storedCredential())?.refresh,
    headers: session.catalogModels()[0]?.headers ?? {},
  })
}

/**
 * The model sync entry of one Copilot sign-in: it runs while the session is signed in and replaces the session's
 * live models, asking GitHub whether the plan grants premium requests.
 * @param session - the Copilot session.
 * @returns the entry for `startModelSync`.
 */
export function copilotModelSync(session: OAuthProviderSession): SyncedProvider {
  return {
    isSignedIn: async () => (await session.status()).authenticated,
    sync: signal => syncCopilotModels(session, readSignal => readCopilotGrantsPremium(session, readSignal), signal),
  }
}
