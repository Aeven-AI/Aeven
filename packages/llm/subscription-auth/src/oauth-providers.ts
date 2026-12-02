/**
 * Native pi-ai OAuth providers and their stable Aeven route aliases.
 * @module @aeven/subscription-auth/oauth-providers
 */

import type { Api, ApiKeyAuth, Model, Provider } from '@earendil-works/pi-ai'
import { githubCopilotProvider } from '@earendil-works/pi-ai/providers/github-copilot'
import { openaiCodexProvider } from '@earendil-works/pi-ai/providers/openai-codex'
import {
  CODEX_OAUTH_AUTH_FILENAME,
  CODEX_OAUTH_MODELS_CACHE_FILENAME,
  CODEX_OAUTH_ROUTE,
  CODEX_PI_PROVIDER,
  COPILOT_OAUTH_AUTH_FILENAME,
  COPILOT_OAUTH_MODELS_CACHE_FILENAME,
  COPILOT_OAUTH_ROUTE,
  COPILOT_PI_PROVIDER,
  GROK_BUILD_ROUTE,
} from './ids.ts'

/** Slug of a provider served through pi-ai's native OAuth provider; Grok has its own session. */
export type SubscriptionProviderSlug = 'codex' | 'copilot'
/** Subscription login method. */
export type SubscriptionLoginMethod = 'browser' | 'device'

/** Oauth provider definition. */
export interface OAuthProviderDefinition {
  slug: SubscriptionProviderSlug
  route: string
  nativeProviderId: string
  displayName: string
  authFilename: string
  modelsCacheFilename: string
  loginMethods: readonly SubscriptionLoginMethod[]
  recommendedLoginMethod: SubscriptionLoginMethod
  /**
   * Answer to the free-text question the provider's sign-in asks, when it asks one. Sign-in fails on a
   * free-text question when this is undefined.
   */
  loginTextAnswer?: string
  providerFactory(): Provider
  /** The request provider serving exactly `models`, which may include ids the shipped catalog lacks. */
  requestProvider(models: readonly Model<Api>[]): Provider
}

function requestTokenAuth(name: string): ApiKeyAuth {
  return {
    name,
    resolve: ({ credential }) => {
      const token = credential?.key?.trim()
      if (token === undefined || token.length === 0) return Promise.resolve(undefined)
      return Promise.resolve({ auth: { apiKey: token }, source: 'OAuth bridge' })
    },
  }
}

function servingProvider(base: Provider, models: readonly Model<Api>[], apiKey: ApiKeyAuth): Provider {
  return {
    ...base,
    auth: { ...base.auth, apiKey },
    getModels: () => [...models],
  }
}

/** The `proxy-ep` field of a Copilot token, such as `proxy.business.githubcopilot.com`. */
const COPILOT_PROXY_ENDPOINT = /(?:^|;)proxy-ep=([^;]+)/u

/**
 * Request auth for Copilot: the token plus the API host of the plan that issued it. A Copilot token names its
 * plan's proxy host (`proxy.<plan>.githubcopilot.com`), whose API host is `api.<plan>.githubcopilot.com`; a
 * token without one keeps the catalog's individual-plan host.
 */
function copilotRequestTokenAuth(): ApiKeyAuth {
  return {
    name: 'GitHub Copilot OAuth token',
    resolve: ({ credential }) => {
      const token = credential?.key?.trim()
      if (token === undefined || token.length === 0) return Promise.resolve(undefined)
      const proxyHost = COPILOT_PROXY_ENDPOINT.exec(token)?.[1]
      const baseUrl = proxyHost === undefined ? undefined : `https://${proxyHost.replace(/^proxy\./u, 'api.')}`
      return Promise.resolve({
        auth: { apiKey: token, ...baseUrl === undefined ? {} : { baseUrl } },
        source: 'OAuth bridge',
      })
    },
  }
}

const createCodexProvider = (): Provider => openaiCodexProvider()
/**
 * GitHub's base chat model, which every Copilot plan serves without spending premium requests, including Copilot
 * Free, whose plan refuses every premium model. pi-ai's catalog omits it; its limits are the ones Copilot's
 * `/models` listing reports. `gpt-4o-mini`, the other base model, is left out: Copilot caps its prompt at 12,288
 * tokens, below a harness request's system prompt and tools.
 */
export const COPILOT_BASE_MODEL_ID = 'gpt-4.1'

/**
 * The base model as a pi-ai model, served over Chat Completions with the client headers of the catalog entries.
 * @param catalog - pi-ai's Copilot catalog.
 * @returns the model, or undefined when the catalog has no Chat Completions entry to take headers from.
 */
function copilotBaseModel(catalog: readonly Model<Api>[]): Model<Api> | undefined {
  const template = catalog.find(model => model.api === 'openai-completions')
  if (template === undefined) return undefined
  return {
    id: COPILOT_BASE_MODEL_ID,
    name: 'GPT-4.1',
    api: template.api,
    provider: template.provider,
    baseUrl: template.baseUrl,
    reasoning: false,
    input: ['text', 'image'],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 128_000,
    maxTokens: 16_384,
    ...template.headers === undefined ? {} : { headers: template.headers },
    compat: { supportsStore: false },
  } as Model<Api>
}

const createCopilotProvider = (): Provider => {
  const base = githubCopilotProvider()
  const catalog = base.getModels()
  const extra = copilotBaseModel(catalog)
  return extra === undefined ? base : { ...base, getModels: () => [...catalog, extra] }
}

/** Provider definition for codex oauth. */
export const CODEX_OAUTH_PROVIDER: OAuthProviderDefinition = {
  slug: 'codex',
  route: CODEX_OAUTH_ROUTE,
  nativeProviderId: CODEX_PI_PROVIDER,
  displayName: 'OpenAI Codex (ChatGPT Plus/Pro)',
  authFilename: CODEX_OAUTH_AUTH_FILENAME,
  modelsCacheFilename: CODEX_OAUTH_MODELS_CACHE_FILENAME,
  loginMethods: ['device', 'browser'],
  recommendedLoginMethod: 'device',
  providerFactory: createCodexProvider,
  requestProvider: models =>
    servingProvider(createCodexProvider(), models, requestTokenAuth('OpenAI Codex OAuth token')),
}

/**
 * Provider definition for GitHub Copilot oauth. pi-ai signs in through GitHub's device flow and asks for a
 * GitHub Enterprise domain first; the blank answer selects github.com, the only host offered.
 */
export const COPILOT_OAUTH_PROVIDER: OAuthProviderDefinition = {
  slug: 'copilot',
  route: COPILOT_OAUTH_ROUTE,
  nativeProviderId: COPILOT_PI_PROVIDER,
  displayName: 'GitHub Copilot',
  authFilename: COPILOT_OAUTH_AUTH_FILENAME,
  modelsCacheFilename: COPILOT_OAUTH_MODELS_CACHE_FILENAME,
  loginMethods: ['device'],
  recommendedLoginMethod: 'device',
  loginTextAnswer: '',
  providerFactory: createCopilotProvider,
  requestProvider: models => servingProvider(createCopilotProvider(), models, copilotRequestTokenAuth()),
}

/** Oauth provider definitions, in the order the Providers page shows them. */
export const OAUTH_PROVIDER_DEFINITIONS = [CODEX_OAUTH_PROVIDER, COPILOT_OAUTH_PROVIDER] as const

/**
 * Oauth provider definition.
 * @param slug - Slug value.
 * @returns The resulting oauth provider definition.
 */
export function oauthProviderDefinition(slug: string): OAuthProviderDefinition | undefined {
  return OAUTH_PROVIDER_DEFINITIONS.find(provider => provider.slug === slug)
}

/**
 * The pi-ai subscription providers a deployment offers.
 * @param options - `copilot`: whether GitHub Copilot is offered.
 * @returns the provider definitions, in the order the Providers page shows them.
 */
export function subscriptionProviderDefinitions(options: { readonly copilot: boolean }): OAuthProviderDefinition[] {
  return OAUTH_PROVIDER_DEFINITIONS.filter(definition => definition.slug !== 'copilot' || options.copilot)
}

/**
 * The LLM routes the OAuth adapter serves over a set of providers: Grok Build's and each provider's own.
 * @param definitions - the offered pi-ai subscription providers.
 * @returns the routes to register as one set.
 */
export function codingOAuthRoutes(definitions: readonly OAuthProviderDefinition[]): string[] {
  return [GROK_BUILD_ROUTE, ...definitions.map(definition => definition.route)]
}
