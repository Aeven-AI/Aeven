/**
 * The readers a set of subscription sessions shares, for a Host user's subscriptions and each account's alike: the
 * Codex credential, quota and model listing readers, and every provider's usage reader.
 * @module
 */
import { codexAuthFromSession } from './codex-http.ts'
import { createCodexModelCapabilities } from './codex-model-capabilities.ts'
import { createCodexUsageReader } from './codex-usage.ts'
import { createCodexProviderUsageReader } from './codex-usage-adapter.ts'
import { createCopilotSessionUsageReader } from './copilot-usage.ts'
import { createGrokUsageReader } from './grok-usage.ts'
import { CODEX_PI_PROVIDER, COPILOT_PI_PROVIDER } from './ids.ts'
import { type OAuthProviderSession, requireSubscription } from './oauth-session.ts'
import type { GrokBuildSession } from './session.ts'
import type { UsageReader } from './usage-reader.ts'

/** The readers of one set of sessions. */
export interface SubscriptionReaders {
  readonly codex: OAuthProviderSession
  /** The Copilot session, when the deployment offers Copilot. */
  readonly copilot: OAuthProviderSession | undefined
  readonly codexSignedIn: () => Promise<boolean>
  readonly codexAuth: ReturnType<typeof codexAuthFromSession>
  /** Codex's raw quota reader, which the Codex usage reader projects. */
  readonly codexUsage: ReturnType<typeof createCodexUsageReader>
  readonly codexModels: ReturnType<typeof createCodexModelCapabilities>
  /** Usage readers by provider slug. */
  readonly usageReaders: Readonly<Record<string, UsageReader>> & { readonly grok: UsageReader }
}

/**
 * Create the readers over one set of sessions.
 * @param grok - the Grok Build session.
 * @param subscriptions - the pi-ai subscription sessions of the same Host or account.
 * @returns the readers.
 */
export function createSubscriptionReaders(
  grok: GrokBuildSession,
  subscriptions: readonly OAuthProviderSession[],
): SubscriptionReaders {
  const codex = requireSubscription(subscriptions, CODEX_PI_PROVIDER)
  const copilot = subscriptions.find(session => session.definition.nativeProviderId === COPILOT_PI_PROVIDER)
  const codexAuth = codexAuthFromSession(codex)
  const codexUsage = createCodexUsageReader({ auth: codexAuth })
  return {
    codex,
    copilot,
    codexSignedIn: async () => (await codex.status()).authenticated,
    codexAuth,
    codexUsage,
    codexModels: createCodexModelCapabilities({ auth: codexAuth }),
    usageReaders: {
      codex: createCodexProviderUsageReader({ usage: codexUsage, resolveToken: () => codex.resolveAccessToken() }),
      ...copilot === undefined ? {} : { copilot: createCopilotSessionUsageReader(copilot) },
      grok: createGrokUsageReader({
        resolveToken: () => grok.resolveAccessToken(),
        invalidateToken: () => grok.invalidateAccessToken(),
      }),
    },
  }
}
