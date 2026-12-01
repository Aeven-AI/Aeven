/**
 * Model-facing tools over the Recorder's saved recordings: `recording_list`, `recording_read`, and
 * `recording_rename`. They register for an agent only while `ctx.recordings` is composed and the
 * session's account has at least one saved recording, so a Host without the Recorder and an account
 * that never recorded carry no extra tool schemas.
 * @module @aeven/tool-recordings
 */

import type { Context } from '@deepseek-ai/cordis'
import type { PreStepDecision } from '@aeven/agent'
import type {} from '@aeven/recordings'
import { ownerOf, recordingTools } from './tools.ts'

export { formatRecording } from './tools.ts'

/** Cordis plugin name used by loader diagnostics. */
export const name = 'tool-recordings'

/**
 * Services required by the recording tools. `recordings` is read through `ctx.get` at each step and is never
 * injected: every injected service is required, so injecting it would keep the tools from mounting in a
 * composition without the Recorder, such as the hosted app.
 */
export const inject = ['tools']

/**
 * Register the recording tools while the session's account has saved recordings.
 * @param ctx - plugin context; per-session when mounted from an agent preset.
 */
export function apply(ctx: Context): void {
  let unregister: (() => void) | undefined
  ctx.on('agent/pre-step', async ({ agent }, next): Promise<PreStepDecision> => {
    const recordings = ctx.get('recordings')
    const available = recordings !== undefined && await recordings.has(ownerOf(recordings, agent))
    if (available && unregister === undefined) {
      const disposers = recordingTools(recordings).map(tool => ctx.tools.register(tool))
      unregister = () => { for (const dispose of disposers) dispose() }
    } else if (!available && unregister !== undefined) {
      unregister()
      unregister = undefined
    }
    return next()
  })
}
