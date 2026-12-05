/**
 * ModelDirectoryResolver (`ctx.modelDirectories`): the root owner of per-session
 * {@link ModelDirectory} instances. Both selection entries (the /model popup
 * and the composer model seat) resolve their session's directory through
 * this service, which is what makes the dual entry one shared state.
 *
 * Per-session storage follows the client service pattern (InputTriggerService /
 * CommandUiRuntime): a lazy service-internal map whose entry is deleted by the
 * owning scope's disposer. The host `avn-scope` ScopedLayers registry does
 * does not belong here: it derives scope from the host carrier mechanism
 * (object-keyed), while client scopes tag contexts with branded SessionId
 * strings, and it models global+shadow named registries — this is a
 * per-session singleton with no global layer to merge.
 */
import { Service } from '@deepseek-ai/cordis'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@aeven/api-session-controller/client'
import type { ModelProviderGroup, ModelSelection } from '@aeven/api-session-controller/types'
import type { SessionId } from '@aeven/session/types'
import { createSnapshotStore, type SnapshotStore } from '@aeven/client-store'
import { ModelCatalogDirectory } from './catalog.ts'
import { ModelDirectory } from './directory.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    modelDirectories: ModelDirectoryResolver
  }
}

/** A switch away from a model no adapter here serves, as the notice names it. */
export interface ModelSwitchNotice {
  /** Display name of the model the session had, or its id when no loaded group lists it. */
  readonly from: string
  /** Display name of the model the session now uses. */
  readonly to: string
}

/** Live mutable state in one holder (service methods run behind the caller-ctx tracker). */
interface LiveState {
  /** Per-session directories; entries are deleted by their scope disposer. */
  readonly directories: Map<SessionId, ModelDirectory>
  /**
   * Switches to the fallback, keyed `<session id>\0<provider>\0<model>` of the model switched away from, so each
   * unavailable selection is switched once per page; a failed switch leaves the composer blocked.
   */
  readonly switches: Map<string, 'pending' | 'done' | 'failed'>
}

/**
 * The name a loaded group gives a model.
 * @param groups - the loaded provider groups.
 * @param selection - the model to name.
 * @returns its display name, or its id when no group lists it.
 */
function modelName(groups: readonly ModelProviderGroup[], selection: ModelSelection): string {
  const group = groups.find(item => item.id === selection.provider)
  return group?.models.find(model => model.id === selection.model)?.name ?? selection.model
}

/** The `ctx.modelDirectories` session model-selection service. */
export class ModelDirectoryResolver extends Service {
  static inject = ['sessions', 'remote', 'remote.session']

  private readonly live: LiveState = { directories: new Map(), switches: new Map() }

  /** The latest switch away from an unavailable model, until the reader dismisses its notice. */
  readonly notice: SnapshotStore<ModelSwitchNotice | null> = createSnapshotStore<ModelSwitchNotice | null>(null)
  private readonly catalog: ModelCatalogDirectory

  /** Localized composer-block copy; this plugin owns the string it raises. */
  private readonly blockReason: () => string

  /**
   * @param ctx - owning root context (the service registers itself as `models`).
   * @param config - the bound translator for this plugin's own dictionary.
   */
  constructor(ctx: Context, config: { blockReason: () => string }) {
    super(ctx, 'modelDirectories')
    this.blockReason = config.blockReason
    this.catalog = new ModelCatalogDirectory(ctx)
    void this.catalog.load().catch(() => { /* selectors expose the shared error */ })
    ctx.on('connection/reset', () => {
      this.catalog.resetGeneration()
      for (const directory of this.live.directories.values()) directory.resetConnected()
    })
    ctx.remote.$on('llm/adapters-updated', () => { this.catalog.refresh() })
    ctx.remote.$on('settings/document-updated', () => { this.catalog.refresh() })
    ctx.remote.$on('credentials/reference-updated', () => { this.catalog.refresh() })
  }

  /**
   * Resolve the per-session shared directory (lazy; the scope disposer
   * removes and disposes it). Unknown sessions fail loud.
   * @param sessionId - the owning session.
   * @returns the resident directory both entries share.
   */
  directoryFor(sessionId: SessionId): ModelDirectory {
    const { live } = this
    const existing = live.directories.get(sessionId)
    if (existing !== undefined) return existing
    const sessions = this.ctx.sessions
    const actx = sessions.scope(sessionId)
    if (actx === undefined) throw new Error(`ui-model-selection: session "${String(sessionId)}" resolved no scope`)
    const binding = sessions.binding(sessionId)
    if (binding === undefined) throw new Error(`ui-model-selection: session "${String(sessionId)}" resolved no binding`)
    const directory = new ModelDirectory(
      this.ctx.remote.session,
      sessionId,
      () => sessions.subagentAddress(sessionId) === undefined,
      this.catalog,
      binding.session.projections.faceOf('modelSelection'),
    )
    live.directories.set(sessionId, directory)
    // The composer cannot read this plugin (the dependency runs one way), so
    // the block is pushed: the Host says whether an adapter serves the
    // session's route, and only a definite `false` makes the input inert.
    // `null` — before the first load, or after one failed — must not, or a
    // slow or unreachable Host would lock a working composer. A session whose
    // model no adapter here serves switches to the Host's default instead,
    // when an adapter serves that one; only a failed switch blocks.
    const conversation = this.ctx.get('conversation')
    if (conversation !== undefined) {
      const publish = (): void => {
        const state = directory.store.getSnapshot()
        const switching = state.routable === false && state.current !== null && state.fallback !== null
          && sessions.subagentAddress(sessionId) === undefined
          && this.switchAway(sessionId, directory, state.current, state.fallback, state.groups) !== 'failed'
        conversation.blocks.set(sessionId, state.routable === false && !switching
          ? { reason: this.blockReason() }
          : undefined)
      }
      publish()
      actx.effect(() => {
        const stop = directory.store.subscribe(publish)
        return () => {
          stop()
          conversation.blocks.set(sessionId, undefined)
        }
      }, 'ui-model-selection: composer block')
    }
    actx.effect(() => () => {
      directory.dispose()
      live.directories.delete(sessionId)
    }, 'ui-model-selection: session directory')
    return directory
  }

  /**
   * Switch a session from a model no adapter here serves to the fallback, once per unavailable selection, and raise
   * the notice when the switch lands.
   * @param sessionId - the session.
   * @param directory - its directory.
   * @param current - the unavailable selection.
   * @param fallback - the selection to switch to.
   * @param groups - the loaded groups, for the notice's names.
   * @returns the switch's state for this selection.
   */
  private switchAway(
    sessionId: SessionId,
    directory: ModelDirectory,
    current: ModelSelection,
    fallback: ModelSelection,
    groups: readonly ModelProviderGroup[],
  ): 'pending' | 'done' | 'failed' {
    const key = `${String(sessionId)}\0${current.provider}\0${current.model}`
    const known = this.live.switches.get(key)
    if (known !== undefined) return known
    this.live.switches.set(key, 'pending')
    const notice: ModelSwitchNotice = { from: modelName(groups, current), to: modelName(groups, fallback) }
    void directory.select(fallback).then(() => {
      this.live.switches.set(key, 'done')
      this.notice.set(notice)
    }, () => {
      // A refused switch leaves the session on its unavailable model, so the composer shows the block.
      this.live.switches.set(key, 'failed')
      const conversation = this.ctx.get('conversation')
      if (conversation !== undefined && directory.store.getSnapshot().routable === false) {
        conversation.blocks.set(sessionId, { reason: this.blockReason() })
      }
    })
    return 'pending'
  }
}
