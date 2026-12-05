/** Shared projection of the live LLM registry into the browser model catalog. */

import type { ModelSelection as AgentModelSelection } from '@aeven/agent'
import type { Context } from '@deepseek-ai/cordis'
import type { HandoffDesktop } from '@aeven/session-handoff'
import type {
  ModelCatalog,
  ModelProviderGroup,
  ModelReasoning,
} from './types.ts'

/**
 * Order two catalog entries by the label the browser actually shows, falling
 * back to the id so entries sharing a name keep a stable order between calls.
 * `numeric` makes version-bearing names read naturally — `GLM 5.2` before
 * `GLM 5.3` before `GLM 5.10` — which a plain code-unit sort would not.
 * @param left - first entry.
 * @param right - second entry.
 * @returns negative, zero, or positive in the usual comparator sense.
 */
function byDisplayName(
  left: { id: string; name: string },
  right: { id: string; name: string },
): number {
  return left.name.localeCompare(right.name, undefined, { numeric: true, sensitivity: 'base' })
    || left.id.localeCompare(right.id, undefined, { numeric: true, sensitivity: 'base' })
}

/**
 * Read the default model selection a new conversation of `owner` starts on: the stored default while this Host
 * serves its route, otherwise the deployment's configured default.
 * @param ctx - Host context carrying the default model selection and the live LLM registry.
 * @param owner - the account the conversation belongs to, when one is known.
 * @returns the selection to start on.
 */
export function servedDefault(ctx: Context, owner?: string): AgentModelSelection {
  return ctx.agentDefaultModel.servedSelection(
    provider => ctx.llm.listProviders().some(entry => entry.id === provider),
    owner,
  )
}

/**
 * Build the browser model catalog without requiring a Session.
 * @param ctx - Host context carrying the live LLM registry.
 * @param owner - the account whose default the catalog names, when one is signed in.
 * @returns successful non-empty provider groups, the default a new conversation starts on, and isolated provider failures.
 */
export async function buildModelCatalog(ctx: Context, owner?: string): Promise<ModelCatalog> {
  await ctx.llm.prepareAccount()
  const providers = ctx.llm.listProviders()
  const catalog = await Promise.all(providers.map(async (provider) => {
    try {
      const models = await ctx.llm.listModels(provider.id)
      const entries = await Promise.all(models.map(async (model) => {
        const resolved = await ctx.llm.resolveModelInfo(provider.id, model.id)
        const reasoning: ModelReasoning | undefined = resolved.reasoning === undefined
          ? undefined
          : {
            efforts: resolved.reasoning.efforts.map(effort => ({
              id: effort.id,
              name: effort.name,
              ...(effort.description === undefined ? {} : { description: effort.description }),
            })),
            ...(resolved.reasoning.defaultEffort === undefined
              ? {}
              : { defaultEffort: resolved.reasoning.defaultEffort }),
          }
        return {
          id: model.id,
          name: model.name,
          ...(model.description === undefined ? {} : { description: model.description }),
          ...(reasoning === undefined ? {} : { reasoning }),
        }
      }))
      return {
        kind: 'group' as const,
        // Registry order is the installed catalog followed by whatever a live
        // refresh appended, which is not an order anyone can scan. The
        // selector sorts for reading; `RouteCatalog` keeps configuration
        // order for everything that dispatches.
        group: { id: provider.id, name: provider.name, models: [...entries].sort(byDisplayName) },
      }
    } catch (error) {
      return {
        kind: 'failure' as const,
        failure: {
          id: provider.id,
          name: provider.name,
          message: error instanceof Error ? error.message : String(error),
        },
      }
    }
  }))
  return {
    default: servedDefault(ctx, owner),
    routableProviders: providers.map(provider => provider.id),
    groups: catalog.flatMap(item => item.kind === 'group' ? [item.group] : [])
      .filter(group => group.models.length > 0)
      .sort(byDisplayName),
    // Failures keep provider order: this is the diagnostic channel, not the
    // list a person scans for a model.
    failures: catalog.flatMap(item => item.kind === 'failure' ? [item.failure] : []),
  }
}

/**
 * Add the routes the account's present desktops publish and this Host does not serve, one group per route from the
 * most recently seen desktop that publishes it.
 * @param catalog - this Host's own catalog.
 * @param desktops - the account's desktops, present ones first, then most recently seen.
 * @returns the catalog with each such route as a group naming its desktop, and its id among the routable providers.
 */
export function withDesktopModels(catalog: ModelCatalog, desktops: readonly HandoffDesktop[]): ModelCatalog {
  const served = new Set(catalog.routableProviders)
  const added: ModelProviderGroup[] = []
  for (const desktop of desktops) {
    if (!desktop.present) continue
    for (const group of desktop.models ?? []) {
      if (served.has(group.id)) continue
      served.add(group.id)
      added.push({
        id: group.id,
        name: desktop.name === '' ? group.name : `${group.name} · ${desktop.name}`,
        models: [...group.models].sort(byDisplayName),
        desktop: { device: desktop.device, name: desktop.name },
      })
    }
  }
  if (added.length === 0) return catalog
  return {
    ...catalog,
    routableProviders: [...catalog.routableProviders, ...added.map(group => group.id)],
    groups: [...catalog.groups, ...added].sort(byDisplayName),
  }
}
