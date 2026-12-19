/**
 * A slash command that hands its input to the model: each invocation queues
 * one follow-up turn whose text is the configured prompt with the typed input
 * in place of `{input}`.
 * @module @aeven/commands/prompt
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { boundContextSummary, createUserMessage } from '@aeven/llm'
import type { CommandInvocation, CommandResult } from './index.ts'

export const name = 'command-prompt'
export const inject = ['commands']

/** The command one composition row registers; every field is required. */
export interface Config {
  /** Lowercase command name without the leading slash. */
  name: string
  /** Human-readable summary used in discovery UI. */
  description: string
  /** Placeholder shown before the user types the input. */
  hint: string
  /** Model-visible text of the queued turn; `{input}` appears exactly once and is replaced by the typed input. */
  prompt: string
  /** Label of the transcript row that shows the queued turn, followed by the typed input. */
  label: string
}

/** Schemastery configuration for one prompt command. */
export const Config: z<Config> = z.object({
  name: z.string().required(),
  description: z.string().required(),
  hint: z.string().required(),
  prompt: z.string().required(),
  label: z.string().required(),
})

const INPUT = '{input}'

/** Validate the composition row at load. */
function resolveConfig(config: Config): Config {
  if (!/^[a-z][a-z0-9-]*$/u.test(config.name)) {
    throw new TypeError(`command-prompt: name "${config.name}" must be a lowercase command name without the slash`)
  }
  if (config.prompt.split(INPUT).length !== 2) {
    throw new TypeError(`command-prompt: /${config.name} prompt must contain ${INPUT} exactly once`)
  }
  if (config.label.trim().length === 0) throw new TypeError(`command-prompt: /${config.name} label must not be empty`)
  return config
}

/** Queue the prompt as the agent's next turn. */
function executePrompt(config: Config, invocation: CommandInvocation): CommandResult {
  const input = invocation.rawInput.trim()
  if (input.length === 0) return { kind: 'error', text: `Usage: /${config.name} ${config.hint}` }
  invocation.agent.followup(createUserMessage({
    content: [...invocation.attachments, { type: 'text', text: config.prompt.replace(INPUT, () => input) }],
    source: {
      kind: 'plugin',
      plugin: name,
      form: 'notice',
      summary: boundContextSummary(`${config.label}: ${input.split('\n', 1)[0] ?? ''}`),
    },
  }))
  return { kind: 'success' }
}

/**
 * Register the configured command for every composed command adapter.
 * @param ctx - plugin context carrying the command registry.
 * @param config - the command and the prompt it queues.
 */
export function apply(ctx: Context, config: Config): void {
  const resolved = resolveConfig(config)
  ctx.commands.register({
    name: resolved.name,
    description: resolved.description,
    input: { hint: resolved.hint, images: true },
    handler: invocation => executePrompt(resolved, invocation),
  })
}
