/**
 * Mirror tools: one per Antigravity tool name a chat has seen. Antigravity
 * runs its tools inside `agy acp`; the mirror lets the Aeven loop log each
 * call, render its card, and wait for the result Antigravity produced.
 *
 * @module @aeven/llm-antigravity/tools
 */

import type { ToolCallKind, ToolCallView, ToolDefinition, ToolOutputDefinition, ToolRunContext } from '@aeven/tools'

/** The text and failure state Antigravity produced for one of its tool calls. */
export interface AntigravityToolOutcome {
  readonly text: string
  readonly isError: boolean
}

const TOOL_KINDS: Readonly<Record<string, ToolCallKind>> = {
  read: 'read',
  read_file: 'read',
  view_file: 'read',
  edit: 'edit',
  edit_file: 'edit',
  write: 'edit',
  write_file: 'edit',
  replace_file_content: 'edit',
  multi_replace_file_content: 'edit',
  search: 'search',
  grep: 'search',
  grep_search: 'search',
  find_by_name: 'search',
  glob: 'search',
  fetch: 'fetch',
  read_url_content: 'fetch',
  search_web: 'fetch',
  /* jscpd:ignore-start -- parallel to llm-claude-code: sibling agent-CLI providers keep symmetric tool-card presentation shapes. */
  execute: 'execute',
  run_command: 'execute',
  bash: 'execute',
}

const TEXT_OUTPUT: ToolOutputDefinition = {
  schema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
  render: (_args, value) => [{ type: 'text', text: (value as { text: string }).text }],
}

function field(args: unknown, key: string): string | undefined {
  if (typeof args !== 'object' || args === null) return undefined
  const value = (args as Record<string, unknown>)[key]
  return typeof value === 'string' && value.length > 0 ? value : undefined
}
/* jscpd:ignore-end */

/**
 * Present one Antigravity tool call as a terminal or generic card.
 * @param name - the Antigravity tool name or ACP kind.
 * @param args - the call's parsed input.
 * @returns a terminal card for shell commands and a titled generic card otherwise.
 */
export function presentAntigravityCall(name: string, args: unknown): ToolCallView {
  const command = field(args, 'command') ?? field(args, 'CommandLine')
  if ((name === 'run_command' || name === 'execute' || name === 'bash') && command !== undefined) {
    const description = field(args, 'description') ?? field(args, 'toolSummary')
    return { card: 'terminal', title: command, ...description === undefined ? {} : { description } }
  }
  const path = field(args, 'file_path') ?? field(args, 'path') ?? field(args, 'Path') ?? field(args, 'TargetFile')
  const subject = path ?? field(args, 'pattern') ?? field(args, 'Query') ?? field(args, 'url') ?? field(args, 'query')
  return {
    card: 'generic',
    title: subject === undefined ? name : `${name} ${subject}`,
    kind: TOOL_KINDS[name.toLowerCase()] ?? 'other',
    rawInput: args,
    ...path === undefined ? {} : { locations: [{ path }] },
  }
}

/**
 * Define the mirror of one Antigravity tool.
 * @param name - the tool name, registered unchanged in the chat's agent scope.
 * @param run - waits for Antigravity's result for one call.
 * @returns a tool definition whose output is the text Antigravity returned.
 */
export function mirrorTool(
  name: string,
  run: (exec: ToolRunContext) => Promise<AntigravityToolOutcome>,
): ToolDefinition {
  return {
    name,
    description: `Antigravity's ${name} tool. Only Antigravity can call it; it runs inside Antigravity CLI.`,
    /* jscpd:ignore-start -- parallel to llm-claude-code: sibling agent-CLI providers keep symmetric mirror-tool shapes. */
    parameters: { type: 'object', additionalProperties: true },
    output: TEXT_OUTPUT,
    execute: async (_args, exec) => {
      const outcome = await run(exec)
      if (outcome.isError) throw new Error(outcome.text)
      return { text: outcome.text }
    },
    presentCall: args => presentAntigravityCall(name, args),
    /* jscpd:ignore-end */
  }
}
