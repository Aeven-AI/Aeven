/**
 * Side-effect coordination for default-off optional capabilities.
 *
 * This module contains no Cordis service lookup. The parent supplies structural
 * registries, which keeps live flag transitions deterministic and unit-testable.
 * @module @aeven/subscription-auth/capability-runtime
 */

import { LlmError } from '@aeven/llm'
import type { ToolDefinition } from '@aeven/tools'
import {
  type CapabilitySettings,
  DEFAULT_CAPABILITY_SETTINGS,
  normalizeCapabilitySettings,
} from './capability-settings.ts'
import { CODEX_IMAGE_EDIT_TOOL, CODEX_IMAGE_GENERATE_TOOL } from './capability-tools.ts'
import type { CodexModelCapabilities } from './codex-model-capabilities.ts'
import type { CodexSearchProvider, CodexSearchRequest, CodexSearchResult } from './codex-search.ts'
import { GROK_IMAGINE_IMAGE_TOOL, GROK_IMAGINE_VIDEO_STATUS_TOOL, GROK_IMAGINE_VIDEO_TOOL } from './grok-imagine.ts'
import { CODEX_OAUTH_FAST_ROUTE, CODING_OAUTH_ROUTES } from './ids.ts'

/** Listener notified when capability runtime changes. */
export type CapabilityRuntimeListener = (settings: CapabilitySettings) => void | Promise<void>

/** Process-local live projection shared by optional service fibers. */
export class CapabilityRuntimeState {
  private value: CapabilitySettings
  private readonly listeners = new Set<CapabilityRuntimeListener>()
  private readonly onListenerError: (error: unknown) => void

  constructor(
    initial: CapabilitySettings = DEFAULT_CAPABILITY_SETTINGS,
    onListenerError: (error: unknown) => void = () => undefined,
  ) {
    this.value = normalizeCapabilitySettings(initial)
    this.onListenerError = onListenerError
  }

  /**
   * Return the current state.
   * @returns The current.
   */
  current(): CapabilitySettings {
    return this.value
  }

  /**
   * Set.
   * @param next - Next value.
   * @returns The resulting set.
   */
  set(next: unknown): CapabilitySettings {
    const normalized = normalizeCapabilitySettings(next)
    if (sameSettings(this.value, normalized)) return this.value
    this.value = normalized
    this.refresh()
    return this.value
  }

  /** Re-run live bindings after an external dependency (for example OAuth) changed. */
  refresh(): void {
    for (const listener of [...this.listeners]) {
      try {
        const result = listener(this.value)
        if (result !== undefined) void Promise.resolve(result).catch(this.onListenerError)
      } catch (error: unknown) {
        this.onListenerError(error)
      }
    }
  }

  /**
   * Reset.
   * @returns The resulting reset.
   */
  reset(): CapabilitySettings {
    return this.set(DEFAULT_CAPABILITY_SETTINGS)
  }

  /**
   * Subscribe.
   * @param listener - Listener value.
   * @param emitCurrent - Emit current value.
   * @returns A disposer that removes the registration.
   */
  subscribe(listener: CapabilityRuntimeListener, emitCurrent = true): () => void {
    this.listeners.add(listener)
    if (emitCurrent) {
      try {
        const result = listener(this.value)
        if (result !== undefined) {
          void Promise.resolve(result).catch((error: unknown) => {
            this.listeners.delete(listener)
            this.onListenerError(error)
          })
        }
      } catch (error: unknown) {
        this.listeners.delete(listener)
        throw error
      }
    }
    return () => {
      this.listeners.delete(listener)
    }
  }
}

/** Registry used by capability search. */
export interface CapabilitySearchRegistry {
  registerSearchProvider(provider: CodexSearchProvider): () => void
}

/**
 * Dynamically expose search and clamp every request to the live result limit.
 * @param state - State value.
 * @param registry - Registry that owns the contribution.
 * @param provider - Provider used by the operation.
 * @returns A disposer that removes the registration.
 */
export function bindCapabilitySearch(
  state: CapabilityRuntimeState,
  registry: CapabilitySearchRegistry,
  provider: CodexSearchProvider,
): () => void {
  let release: (() => void) | undefined
  let disposed = false
  const gated: CodexSearchProvider = {
    id: provider.id,
    available: () => state.current().codexSearch && provider.available(),
    async search(request: CodexSearchRequest, signal?: AbortSignal): Promise<CodexSearchResult> {
      const settings = state.current()
      if (!settings.codexSearch) {
        throw new LlmError('Codex search is disabled', 'INVALID_ARGS')
      }
      const requested = request.maxResults ?? settings.searchResults
      const maxResults = Math.min(requested, settings.searchResults)
      return provider.search({ ...request, maxResults }, signal)
    },
  }
  const reconcile = (settings: CapabilitySettings): void => {
    if (disposed) return
    if (settings.codexSearch && release === undefined) {
      release = registry.registerSearchProvider(gated)
      return
    }
    if (!settings.codexSearch && release !== undefined) {
      release()
      release = undefined
    }
  }
  const unsubscribe = state.subscribe(reconcile)
  return () => {
    if (disposed) return
    disposed = true
    unsubscribe()
    release?.()
    release = undefined
  }
}

/** Registry used by capability tool. */
export interface CapabilityToolRegistry {
  register(definition: ToolDefinition): () => void
}

/**
 * Which media backends currently hold a credential they could actually spend.
 *
 * Media generation is always enabled in settings, so the credential is what
 * decides whether a tool can do anything. Advertising a tool whose backend has
 * no credential spends a model turn on a guaranteed failure, so readiness gates
 * advertisement rather than only execution.
 */
export interface MediaCredentialReadiness {
  /** An `XAI_API_KEY`, or a signed-in Grok Build session for the subscription route. */
  readonly imagine: boolean
  /** A signed-in Codex session. */
  readonly codex: boolean
}

/** Every backend ready. Used where a caller has no credential view to offer. */
const ALL_READY: MediaCredentialReadiness = { imagine: true, codex: true }

/**
 * Return whether one optional tool should currently be advertised.
 * @param name - Name value.
 * @param settings - Settings value.
 * @param readiness - Readiness value.
 * @returns Whether capability tool enabled.
 */
export function capabilityToolEnabled(
  name: string,
  settings: CapabilitySettings,
  readiness: MediaCredentialReadiness = ALL_READY,
): boolean {
  switch (name) {
    case CODEX_IMAGE_GENERATE_TOOL:
      return settings.codexImages && readiness.codex
    case CODEX_IMAGE_EDIT_TOOL:
      return settings.codexImages && settings.codexImageEdits && readiness.codex
    case GROK_IMAGINE_IMAGE_TOOL:
      return settings.grokImagineImage && readiness.imagine
    case GROK_IMAGINE_VIDEO_TOOL:
    case GROK_IMAGINE_VIDEO_STATUS_TOOL:
      return settings.grokImagineVideo && readiness.imagine
    default:
      return false
  }
}

/**
 * Dynamically advertise only enabled tools; execute-time guards remain in each definition.
 * @param state - State value.
 * @param registry - Registry that owns the contribution.
 * @param definitions - Definitions value.
 * @param readiness - Readiness value.
 * @returns A disposer that removes the registration.
 */
export function bindCapabilityTools(
  state: CapabilityRuntimeState,
  registry: CapabilityToolRegistry,
  definitions: readonly ToolDefinition[],
  /**
   * Read at every reconcile, so `CapabilityRuntimeState.refresh()` after a
   * sign-in, sign-out, or credential edit re-advertises without extra wiring.
   */
  readiness: () => MediaCredentialReadiness = () => ALL_READY,
): () => void {
  const byName = new Map(definitions.map(definition => [definition.name, definition]))
  const releases = new Map<string, () => void>()
  let disposed = false
  const reconcile = (settings: CapabilitySettings): void => {
    if (disposed) return
    const ready = readiness()
    for (const [name, definition] of byName) {
      const enabled = capabilityToolEnabled(name, settings, ready)
      const release = releases.get(name)
      if (enabled && release === undefined) {
        releases.set(name, registry.register(definition))
      } else if (!enabled && release !== undefined) {
        release()
        releases.delete(name)
      }
    }
  }
  const unsubscribe = state.subscribe(reconcile)
  return () => {
    if (disposed) return
    disposed = true
    unsubscribe()
    for (const release of releases.values()) release()
    releases.clear()
  }
}

/** Replaceable adapter registration. */
export interface ReplaceableAdapterRegistration {
  replace(routes: string[]): void
}

/** Capability timer. */
export interface CapabilityTimer {
  setInterval(callback: () => void, ms: number): unknown
  clearInterval(handle: unknown): void
}

/** Options for codex fast binding. */
export interface CodexFastBindingOptions {
  /** Routes the registration holds besides the Fast route; every coding OAuth route when omitted. */
  readonly routes?: readonly string[]
  readonly refreshIntervalMs?: number
  readonly timer?: CapabilityTimer
  readonly onError?: (error: unknown) => void
}

const DEFAULT_FAST_REFRESH_INTERVAL_MS = 60_000

/**
 * Publish the Fast route only after a fresh live catalog explicitly lists at
 * least one priority-eligible model. Disabling is synchronous; stale or failed
 * refreshes atomically withdraw the optional route.
 * @param state - State value.
 * @param capabilities - Capabilities value.
 * @param registration - Registration value.
 * @param options - Operation options.
 * @returns A disposer that removes the registration.
 */
export function bindCodexFastRoute(
  state: CapabilityRuntimeState,
  capabilities: CodexModelCapabilities,
  registration: ReplaceableAdapterRegistration,
  options: CodexFastBindingOptions = {},
): () => void {
  const timer: CapabilityTimer = options.timer ?? {
    setInterval: (callback, ms) => setInterval(callback, ms),
    clearInterval: (handle) =>{  clearInterval(handle as ReturnType<typeof setInterval>) },
  }
  const intervalMs = options.refreshIntervalMs ?? DEFAULT_FAST_REFRESH_INTERVAL_MS
  const reportError = options.onError ?? (() => undefined)
  const routes = options.routes ?? CODING_OAUTH_ROUTES
  let interval: unknown
  let generation = 0
  let disposed = false
  let fastPublished = false

  const replace = (enabled: boolean): void => {
    if (enabled === fastPublished) return
    registration.replace(enabled ? [...routes, CODEX_OAUTH_FAST_ROUTE] : [...routes])
    fastPublished = enabled
  }
  const stopTimer = (): void => {
    if (interval === undefined) return
    timer.clearInterval(interval)
    interval = undefined
  }
  const ensureTimer = (): void => {
    if (disposed || interval !== undefined || intervalMs <= 0) return
    interval = timer.setInterval(() => {
      void reconcile().catch(reportError)
    }, intervalMs)
  }
  const withdraw = (): boolean => {
    try {
      replace(false)
      return true
    } catch (error: unknown) {
      reportError(error)
      return false
    }
  }
  const reconcile = async (): Promise<void> => {
    const run = ++generation
    if (disposed || !state.current().codexFast) {
      if (withdraw()) stopTimer()
      else ensureTimer()
      return
    }
    ensureTimer()
    const cached = capabilities.getCached()
    if (cached === undefined) {
      // Logout, import, and TTL expiry withdraw the route synchronously before
      // a private catalog refresh is allowed to publish it again.
      replace(false)
    } else {
      replace(cached.some(model => capabilities.isPriorityEligible(model.id)))
    }
    try {
      const models = await capabilities.refresh()
      // oxlint-disable-next-line typescript/no-unnecessary-condition -- disposed/generation mutate across the await boundary above
      if (disposed || run !== generation || !state.current().codexFast) return
      replace(models.some(model => capabilities.isPriorityEligible(model.id)))
    } catch (error: unknown) {
      // oxlint-disable-next-line typescript/no-unnecessary-condition -- disposed/generation mutate across the await boundary above
      if (!disposed && run === generation) withdraw()
      reportError(error)
    }
  }
  const unsubscribe = state.subscribe((settings) => {
    if (!settings.codexFast) {
      generation += 1
      if (withdraw()) stopTimer()
      else ensureTimer()
      return
    }
    void reconcile().catch(reportError)
  })

  return () => {
    if (disposed) return
    disposed = true
    generation += 1
    unsubscribe()
    stopTimer()
    try {
      replace(false)
    } catch (error: unknown) {
      reportError(error)
    }
  }
}

function sameSettings(left: CapabilitySettings, right: CapabilitySettings): boolean {
  return (
    left.codexSearch === right.codexSearch &&
		left.codexImages === right.codexImages &&
		left.codexImageEdits === right.codexImageEdits &&
		left.codexImagesAnyModel === right.codexImagesAnyModel &&
		left.codexFast === right.codexFast &&
		left.grokImagineImage === right.grokImagineImage &&
		left.grokImagineVideo === right.grokImagineVideo &&
		left.searchResults === right.searchResults &&
		left.imageCount === right.imageCount &&
		left.videoArtifactTtlMs === right.videoArtifactTtlMs
  )
}
