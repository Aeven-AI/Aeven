/**
 * Human-facing `/megacook` command: arm a goal and turn the conversation's
 * reasoning effort, permission preset, and goal round cap to the composition's
 * highest settings in one step.
 * @module @aeven/command-goal/megacook
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type {} from '@aeven/api-session-controller'
import type { CommandInvocation, CommandResult } from '@aeven/commands'
import { GoalError } from '@aeven/goal'
import type { GoalView } from '@aeven/goal'
import { ReasoningEffortId } from '@aeven/llm'
import type {} from '@aeven/permission-presets'
import { submitObjectiveAttachments } from './attachments.ts'

export const name = 'command-megacook'
export const inject = ['commands', 'goals', 'llm']

/** Settings `/megacook` turns to; every field is set by the composition row. */
export interface Config {
  /** Text appended to the objective on its own paragraph, naming how the model works the goal. */
  directive: string
  /** Effort ids in order of preference; the first one the current model offers is selected. */
  reasoningEfforts: string[]
  /** Permission preset the conversation switches to; must name a composed preset. */
  permissionPreset: string
  /** Lowest round cap the goal runs with; a goal already allowed more keeps its cap. */
  maxGoalRounds: number
}

/** Schemastery configuration for `/megacook`. */
export const Config: z<Config> = z.object({
  directive: z.string().required(),
  reasoningEfforts: z.array(z.string()).required(),
  permissionPreset: z.string().required(),
  maxGoalRounds: z.number().step(1).min(1).max(Number.MAX_SAFE_INTEGER).required(),
})

const USAGE = 'Usage: /megacook <goal>'

/** Validate the composition row at load. */
function resolveConfig(config: Config): Config {
  if (config.directive.trim().length === 0) throw new TypeError('megacook: directive must not be empty')
  if (config.reasoningEfforts.length === 0 || config.reasoningEfforts.some(id => id.trim() !== id || id === '')) {
    throw new TypeError('megacook: reasoningEfforts must list at least one non-empty, trimmed effort id')
  }
  if (!Number.isSafeInteger(config.maxGoalRounds) || config.maxGoalRounds < 1) {
    throw new TypeError('megacook: maxGoalRounds must be a positive safe integer')
  }
  return config
}

/** The objective with the directive as its last paragraph, added once. */
function withDirective(objective: string, directive: string): string {
  return objective.endsWith(directive) ? objective : `${objective}\n\n${directive}`
}

/**
 * Select the first preferred effort the current model offers.
 * @returns the effort's display name, or the reason the effort stays as it is.
 */
async function raiseEffort(ctx: Context, invocation: CommandInvocation, preferred: readonly string[]): Promise<string> {
  const controller = ctx.get('sessionController')
  if (controller === undefined) return 'effort unchanged'
  const current = controller.modelSelectionOf(invocation.agent)
  const info = await ctx.llm.resolveModelInfo(current.provider, current.model, invocation.signal)
  const efforts = info.reasoning?.efforts ?? []
  if (efforts.length === 0) return `effort unchanged (${info.name} has no effort levels)`
  const effort = preferred.flatMap(id => efforts.filter(offered => offered.id === id))[0]
  if (effort === undefined) return `effort unchanged (${info.name} offers none of ${preferred.join(', ')})`
  await controller.selectReasoningEffort(invocation.agent, ReasoningEffortId(effort.id))
  return `effort ${effort.name}`
}

/**
 * Switch to the configured permission preset.
 * @returns the preset's display name, or why it stays as it is.
 */
function raisePermission(ctx: Context, invocation: CommandInvocation, preset: string): string {
  const presets = ctx.get('permissionPresets')
  if (presets === undefined) return 'permission unchanged'
  presets.select(invocation.agent, preset)
  return presets.optionOf(preset).name
}

/** Create the goal, or update and restart the unfinished one. */
function armGoal(
  ctx: Context,
  invocation: CommandInvocation,
  current: GoalView | undefined,
  objective: string,
  maxGoalRounds: number,
): GoalView {
  const agent = invocation.agent
  if (current === undefined || current.phase === 'complete') {
    return ctx.goals.create(agent, { objective, maxGoalRounds })
  }
  const edited = ctx.goals.edit(agent, { id: current.id, revision: current.revision }, {
    objective,
    maxGoalRounds: Math.max(current.maxGoalRounds, maxGoalRounds),
  })
  if (edited.phase === 'active' && edited.activation === 'armed') return edited
  return ctx.goals.resume(agent, { id: edited.id, revision: edited.revision })
}

/** Execute one `/megacook` invocation. */
async function executeMegacook(ctx: Context, config: Config, invocation: CommandInvocation): Promise<CommandResult> {
  const input = invocation.rawInput.trim()
  const current = ctx.goals.get(invocation.agent)
  const open = current !== undefined && current.phase !== 'complete' ? current : undefined
  if (input.length === 0 && open === undefined) return { kind: 'error', text: USAGE }
  const objective = withDirective(input.length > 0 ? input : open?.objective ?? '', config.directive)
  try {
    // The settings change before the goal is armed, so its first round already runs with them.
    const effort = await raiseEffort(ctx, invocation, config.reasoningEfforts)
    const permission = raisePermission(ctx, invocation, config.permissionPreset)
    const goal = armGoal(ctx, invocation, current, objective, config.maxGoalRounds)
    submitObjectiveAttachments(invocation)
    return {
      kind: 'success',
      text: `Megacook on · goal armed · ${effort} · ${permission} · rounds ${goal.roundsStarted}/${goal.maxGoalRounds}`,
    }
  } catch (error: unknown) {
    if (error instanceof GoalError) {
      return { kind: 'error', text: 'The goal could not be armed in its current state. Run /goal to see it.' }
    }
    throw error
  }
}

/**
 * Register `/megacook` for every composed command adapter. The configured
 * permission preset is checked as soon as the preset service is composed.
 * @param ctx - plugin context carrying commands, goals, and the model service.
 * @param config - the settings `/megacook` turns to.
 */
export function apply(ctx: Context, config: Config): void {
  const resolved = resolveConfig(config)
  ctx.inject(['permissionPresets'], (presetCtx) => {
    presetCtx.permissionPresets.resolve(resolved.permissionPreset)
  })
  ctx.commands.register({
    name: 'megacook',
    description: 'work on a goal with the highest reasoning effort, full access, and a team of agents',
    input: { hint: '<goal>', images: true },
    handler: invocation => executeMegacook(ctx, resolved, invocation),
  })
}
