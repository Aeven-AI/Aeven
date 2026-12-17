/**
 * Generic-task adaptation for background pwsh process handles — the shell-agnostic
 * twin of `avn-tool-bash`'s background adaptation.
 *
 * @module @aeven/tool-pwsh/background
 */

import type { ShellProcess } from '@aeven/shell'
import { processOutputSources, type JobOutputSource } from '@aeven/jobs'
import type { SandboxMode } from '@aeven/sandbox'
import { renderPwshProcessRead } from './render.ts'

/* jscpd:ignore-start -- deliberate twin of avn-tool-bash/background.ts (Agent Note). */

/**
 * Map a settled background process onto the generic task-outcome vocabulary:
 * `killed` stays `killed` (detail: the signal when one is known), everything
 * else is `completed` with the exit code as detail. A nonzero command exit is
 * reported, not failed, exactly like the foreground rendering. A sandbox refusal, or a
 * sandbox that failed to start the command, is the outcome's `result`, which the job's first read after settlement
 * hands the model with the output.
 * @param proc - the settled process handle.
 * @param escalationModes - escalation targets advertised by this composition; any adds the escalation hint to a refusal.
 * @returns the outcome for the `ctx.jobs` registration.
 */
export function processOutcome(
  proc: ShellProcess, escalationModes: readonly SandboxMode[] = [],
): { status: 'completed' | 'killed'; detail: string; result?: string } {
  // TODO(background-infrastructure-outcome): widen ShellProcess with an explicit
  // infrastructure-failure outcome, then map spawn failures and
  // sandbox.runnerFailed to task `failed`. The current contract aliases a spawn
  // failure with a signal-less kill and a runner failure with an ordinary
  // wrapper exit; real nonzero command exits must remain `completed`.
  if (proc.status === 'killed') {
    return { status: 'killed', detail: proc.signal !== null ? `signal: ${proc.signal}` : 'killed before exit' }
  }
  const notice = renderPwshProcessRead({ delta: '', lossy: false }, proc.sandbox, escalationModes)
  return { status: 'completed', detail: `exit code: ${proc.exitCode ?? 0}`, ...notice === '' ? {} : { result: notice } }
}
/* jscpd:ignore-end */

/**
 * Non-consuming process channels pumped by the job registry.
 * @param proc - reads the running pwsh handle, or undefined once it is gone.
 * @returns the handle's observable output channels.
 */
export function processSources(proc: () => Pick<ShellProcess, 'observed'> | undefined): JobOutputSource[] {
  return processOutputSources((channel, fromByte) => proc()?.observed?.[channel].readFrom(fromByte))
}
