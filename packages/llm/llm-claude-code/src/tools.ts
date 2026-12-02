/**
 * Mirror tools: one per Claude Code tool name a chat has seen. Claude Code
 * runs its tools itself; the mirror lets the Aeven loop log each call, show its
 * card, and wait for the result Claude Code produced.
 *
 * @module @aeven/llm-claude-code/tools
 */

import type { ToolCallKind, ToolCallView, ToolDefinition, ToolOutputDefinition, ToolRunContext } from '@aeven/tools'
import type { ClaudeToolOutcome } from './session.ts'

/** Card category for Claude Code's built-in tools; other names read as `other`. */
const TOOL_KINDS: Readonly<Record<string, ToolCallKind>> = {
  Read: 'read',
  NotebookRead: 'read',
  Edit: 'edit',
  MultiEdit: 'edit',
  Write: 'edit',
  NotebookEdit: 'edit',
  Glob: 'search',
  Grep: 'search',
  WebFetch: 'fetch',
  WebSearch: 'fetch',
  Bash: 'execute',
  BashOutput: 'execute',
  KillShell: 'execute',
}

/** The text Claude Code's tool returned, which is all the model reads. */
const TEXT_OUTPUT: ToolOutputDefinition = {
  schema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
  render: (_args, value) => [{ type: 'text', text: (value as { text: string }).text }],
}

function field(args: unknown, key: string): string | undefined {
  if (typeof args !== 'object' || args === null) return undefined
  const value = (args as Record<string, unknown>)[key]
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

/**
 * Present one Claude Code tool call.
 * @param name - the Claude Code tool name.
 * @param args - the call's parsed input.
 * @returns a terminal card for shell commands and a titled generic card otherwise.
 */
export function presentClaudeCall(name: string, args: unknown): ToolCallView {
  const command = field(args, 'command')
  if (name === 'Bash' && command !== undefined) {
    const description = field(args, 'description')
    return { card: 'terminal', title: command, ...description === undefined ? {} : { description } }
  }
  const path = field(args, 'file_path') ?? field(args, 'notebook_path') ?? field(args, 'path')
  const subject = path ?? field(args, 'pattern') ?? field(args, 'url') ?? field(args, 'query')
  return {
    card: 'generic',
    title: subject === undefined ? name : `${name} ${subject}`,
    kind: TOOL_KINDS[name] ?? 'other',
    rawInput: args,
    ...path === undefined ? {} : { locations: [{ path }] },
  }
}

/**
 * Define the mirror of one Claude Code tool.
 * @param name - the Claude Code tool name, registered unchanged.
 * @param run - waits for Claude Code's result for one call; rejects when no Claude Code session owns the chat.
 * @returns a tool whose result is the text Claude Code's own tool returned.
 */
export function mirrorTool(
  name: string,
  run: (exec: ToolRunContext) => Promise<ClaudeToolOutcome>,
): ToolDefinition {
  return {
    name,
    description: `Claude Code's ${name} tool. Only Claude Code can call it; it runs inside Claude Code.`,
    parameters: { type: 'object', additionalProperties: true },
    output: TEXT_OUTPUT,
    execute: async (_args, exec) => {
      const outcome = await run(exec)
      if (outcome.isError) throw new Error(outcome.text)
      return { text: outcome.text }
    },
    presentCall: args => presentClaudeCall(name, args),
  }
}
