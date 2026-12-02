/**
 * The subscription model catalog pieces a Host user's subscriptions and each account's subscriptions share: the
 * model selection the Providers page reads and writes, and the Codex and Copilot model listings the model sync refreshes.
 * @module
 */
import type { CodingOAuthModelSelection } from './auth-routes.ts'
import type { CodexModelCapabilities } from './codex-model-capabilities.ts'
import type { SubscriptionSlug } from './ids.ts'
import { COPILOT_BASE_MODEL_ID } from './oauth-providers.ts'
import type { ModelSelection } from './model-selection.ts'
import type { OAuthProviderSession } from './oauth-session.ts'
import type { GrokBuildSession } from './session.ts'
import { subscriptionModelViews } from './subscription-models.ts'

/**
 * The model selection the subscription routes serve over one set of sessions.
 * @param grok - the Grok Build session.
 * @param subscriptions - the pi-ai subscription sessions, one per provider slug.
 * @param selection - the stored model selection of the same subscriptions.
 * @returns the views and the selection write the routes call.
 */
export function subscriptionModelSelection(
  grok: GrokBuildSession,
  subscriptions: readonly OAuthProviderSession[],
  selection: ModelSelection,
): CodingOAuthModelSelection {
  const available = (slug: SubscriptionSlug): ReturnType<GrokBuildSession['availableModels']> =>
    slug === 'grok'
      ? grok.availableModels()
      : subscriptions.find(session => session.definition.slug === slug)?.availableModels() ?? []
  return {
    views: slug => subscriptionModelViews(slug, available(slug), modelId => selection.isSelected(slug, modelId)),
    setSelected: async (slug, selected) => {
      const ids = subscriptionModelViews(slug, available(slug), () => true).map(model => model.id)
      await selection.setSelected(slug, ids, selected)
    },
  }
}

/**
 * Refresh the Codex session's live models from the listing Codex reports, in its priority order.
 * @param codex - the Codex session whose live models are replaced.
 * @param capabilities - the Codex model listing reader.
 * @param signal - cancels the refresh.
 * @throws Error when the listing names no models, which the capability cache also answers for a failed read.
 */
export async function syncCodexModels(
  codex: OAuthProviderSession,
  capabilities: CodexModelCapabilities,
  signal: AbortSignal,
): Promise<void> {
  const listed = (await capabilities.refresh(signal))
    .filter(model => model.listed)
    .sort((left, right) => (left.priority ?? Number.MAX_SAFE_INTEGER) - (right.priority ?? Number.MAX_SAFE_INTEGER))
  if (listed.length === 0) throw new Error('the Codex model listing returned no models')
  await codex.setLiveModels(listed.map(model => ({
    id: model.id,
    ...(model.name === undefined ? {} : { name: model.name }),
    ...(model.imageInput === undefined ? {} : { imageInput: model.imageInput }),
  })))
}

/**
 * Refresh the Copilot session's live models: the model ids its stored credential records, which pi-ai records at
 * sign-in and on every token refresh, then GitHub's base model, which every plan serves. Ids the catalog lacks are
 * left out, because their API transport is unknown. An account without premium requests (Copilot Free) keeps only
 * the base model: Copilot refuses it every premium model, though its listing marks them enabled.
 * @param copilot - the Copilot session whose live models are replaced.
 * @param grantsPremium - reads whether the account grants premium requests; undefined keeps the recorded models.
 * @param signal - cancels the refresh.
 */
export async function syncCopilotModels(
  copilot: OAuthProviderSession,
  grantsPremium: (signal: AbortSignal) => Promise<boolean | undefined>,
  signal: AbortSignal,
): Promise<void> {
  const credential = await copilot.storedCredential()
  if (credential === undefined) return
  const recorded: unknown = credential['availableModelIds']
  const catalog = new Map(copilot.catalogModels().map(model => [model.id, model]))
  const premium = (await grantsPremium(signal)) !== false
  const ids = [
    ...premium && Array.isArray(recorded) ? recorded.filter((id): id is string => typeof id === 'string') : [],
    COPILOT_BASE_MODEL_ID,
  ]
  const listed = [...new Set(ids)].flatMap(id => catalog.get(id) ?? [])
  await copilot.setLiveModels(listed.map(model => ({ id: model.id, name: model.name })))
}
