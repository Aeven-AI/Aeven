/**
 * The one home of this application's forwarded-Host-event allowlist. Both
 * compiler faces list this file, so the Host forwarding loop and the consumer
 * `ctx.remote.$on` key face read one declaration instead of two copies that
 * could drift; `./types.ts` derives the type projection from it and stays
 * type-only.
 */

import type {} from '@aeven/api-session-controller/remote-events'
import type {} from '@aeven/host-app-preview/types'
import type {} from '@aeven/host-artifacts/types'
import type {} from '@aeven/skill'
import type {} from '@aeven/sync'
import type {} from '@aeven/api-terminal-controller/types'
import type {} from '@aeven/api-workspace-files/types'
import type {} from '@aeven/tool-desktop-handoff/types'
import type { TypertForwardableEventEntry } from '@aeven/typert-protocol'

/**
 * Host events this application forwards without renaming. The explicit mode is
 * both the Host dispatch strategy and the legal key set of `ctx.remote.$on`.
 */
export const API_REMOTE_FORWARDED_EVENTS = [
  { event: 'agent-preset/selected', mode: 'emit' },
  { event: 'app-preview/published', mode: 'emit' },
  { event: 'artifacts/change', mode: 'emit' },
  { event: 'approval/request', mode: 'waterfall' },
  { event: 'browser/automation', mode: 'waterfall' },
  { event: 'api-session/activity', mode: 'emit' },
  { event: 'api-session/added', mode: 'emit' },
  { event: 'api-session/error', mode: 'emit' },
  { event: 'api-session/input-failed', mode: 'emit' },
  { event: 'api-session/reach', mode: 'emit' },
  { event: 'api-session/removed', mode: 'emit' },
  { event: 'api-session/status', mode: 'emit' },
  { event: 'commands/change', mode: 'emit' },
  { event: 'credentials/reference-updated', mode: 'emit' },
  { event: 'desktop-handoff/offer', mode: 'waterfall' },
  { event: 'cordis/request-run', mode: 'emit' },
  { event: 'cordis/request-run-resolved', mode: 'emit' },
  { event: 'cordis/dynamic-package', mode: 'emit' },
  { event: 'cordis/dynamic-retract', mode: 'emit' },
  { event: 'cordis/inspect-query', mode: 'emit' },
  { event: 'cordis/inspect-query-resolved', mode: 'emit' },
  { event: 'llm/adapters-updated', mode: 'emit' },
  { event: 'location/request', mode: 'waterfall' },
  { event: 'settings/document-updated', mode: 'emit' },
  { event: 'skills/change', mode: 'emit' },
  { event: 'sync/devices', mode: 'emit' },
  { event: 'sync/changed', mode: 'emit' },
  { event: 'sync/status', mode: 'emit' },
  { event: 'terminal/present', mode: 'waterfall' },
  { event: 'terminal/show', mode: 'waterfall' },
  { event: 'user-questions/request', mode: 'waterfall' },
  { event: 'workspace-files/explorer', mode: 'waterfall' },
] as const satisfies readonly TypertForwardableEventEntry[]
