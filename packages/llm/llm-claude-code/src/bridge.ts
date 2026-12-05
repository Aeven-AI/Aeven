/**
 * Aeven's own tools offered to one chat's Claude Code session through an
 * in-process MCP server. Claude Code calls a bridged tool as
 * `mcp__aeven__<name>`; the route streams that call to the Aeven loop under the
 * Aeven tool's own name, the loop runs it through its normal tool pipeline,
 * and the result it logs answers Claude Code's MCP call.
 *
 * @module @aeven/llm-claude-code/bridge
 */

import type { McpSdkServerConfigWithInstance } from '@anthropic-ai/claude-agent-sdk'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  type CallToolResult,
  type Tool,
} from '@modelcontextprotocol/sdk/types.js'
import type { ToolResultBlock, ToolSchema } from '@aeven/llm'

/** MCP server name of the bridge; Claude Code names its tools `mcp__aeven__<tool>`. */
export const BRIDGE_SERVER = 'aeven'

const BRIDGE_PREFIX = `mcp__${BRIDGE_SERVER}__`

/** Request `_meta` key in which Claude Code sends the tool-use id of an MCP tool call. */
const TOOL_USE_ID_META = 'claudecode/toolUseId'

/** Instructions Claude Code shows the model for the bridge server. */
const BRIDGE_INSTRUCTIONS = 'These are the Æven app\'s own tools for this chat: the in-app browser beside the conversation '
  + '(preview_*), the Files view beside it, which shows a file or runs an app from its index.html (sidebar_files), '
  + 'the to-do panel the person sees (todo_write), the chat\'s goal, questions to the person, and the rest of '
  + 'the app\'s tools; tool_search finds and loads more of them, such as the person\'s connected accounts. Keep the chat\'s '
  + 'plan with todo_write. The app runs each call with its own permission checks.'

/**
 * The Aeven tool name of a Claude Code tool name.
 * @param claudeName - the tool name in Claude Code's tool call.
 * @returns the bridged Aeven tool's name, or undefined for Claude Code's own tools.
 */
export function bridgedToolName(claudeName: string): string | undefined {
  return claudeName.startsWith(BRIDGE_PREFIX) ? claudeName.slice(BRIDGE_PREFIX.length) : undefined
}

/** Renders one logged Aeven tool result as the MCP result Claude Code receives. */
export type BridgeResultRenderer = (block: ToolResultBlock, signal: AbortSignal) => Promise<CallToolResult>

function listed(tool: ToolSchema): Tool {
  return {
    name: tool.name,
    description: tool.description,
    inputSchema: { ...tool.parameters, type: 'object' },
  }
}

function failed(text: string): CallToolResult {
  return { content: [{ type: 'text', text }], isError: true }
}

/** One chat's bridge: the offered tools, and the results of calls the Aeven loop runs. */
export class ToolBridge {
  /** The server config one Claude Code session connects to. */
  readonly server: McpSdkServerConfigWithInstance
  private tools: readonly ToolSchema[] = []
  private listing = ''
  /** Bridged calls Claude Code made whose Aeven result has not been delivered. */
  private readonly expected = new Set<string>()
  private readonly results = new Map<string, PromiseWithResolvers<ToolResultBlock>>()
  private closed: Error | undefined

  /**
   * @param render - renders a logged result as Claude Code's MCP result.
   */
  constructor(private readonly render: BridgeResultRenderer) {
    const mcp = new McpServer(
      { name: BRIDGE_SERVER, version: '1.0.0' },
      { capabilities: { tools: { listChanged: true } }, instructions: BRIDGE_INSTRUCTIONS },
    )
    mcp.server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: this.tools.map(listed) }))
    mcp.server.setRequestHandler(CallToolRequestSchema, (request, extra) =>
      this.call(request.params._meta?.[TOOL_USE_ID_META], extra.signal))
    this.server = { type: 'sdk', name: BRIDGE_SERVER, instance: mcp }
  }

  /** Names of the tools currently offered. */
  get offered(): ReadonlySet<string> {
    return new Set(this.tools.map(tool => tool.name))
  }

  /**
   * Replace the offered tools; a connected Claude Code session is told when the list changes.
   * @param tools - the Aeven tools to offer, as the chat's request carries them.
   */
  offer(tools: readonly ToolSchema[]): void {
    const listing = JSON.stringify(tools)
    if (listing === this.listing) return
    this.tools = tools
    this.listing = listing
    if (this.server.instance.isConnected()) this.server.instance.sendToolListChanged()
  }

  /**
   * Note a bridged call Claude Code made, so its Aeven result is delivered.
   * @param callId - the call's tool-use id.
   */
  expect(callId: string): void {
    this.expected.add(callId)
  }

  /**
   * Deliver the result the Aeven loop logged for a call; results of calls the bridge does not expect are ignored.
   * @param callId - the call's tool-use id.
   * @param block - the logged tool result.
   */
  settle(callId: string, block: ToolResultBlock): void {
    if (!this.expected.delete(callId)) return
    this.result(callId).resolve(block)
  }

  /**
   * Fail every waiting call; later calls fail at once.
   * @param error - why the bridge closed.
   */
  close(error: Error): void {
    this.closed = error
    this.expected.clear()
    for (const pending of this.results.values()) pending.reject(error)
    this.results.clear()
  }

  private async call(callId: unknown, signal: AbortSignal): Promise<CallToolResult> {
    if (this.closed !== undefined) return failed(this.closed.message)
    if (typeof callId !== 'string') return failed('This tool call carried no tool-use id, so the app could not run it.')
    const pending = this.result(callId)
    const aborted = Promise.withResolvers<never>()
    const onAbort = (): void => { aborted.reject(signal.reason) }
    signal.addEventListener('abort', onAbort, { once: true })
    try {
      const block = await Promise.race([pending.promise, aborted.promise])
      return await this.render(block, signal)
    } catch (error: unknown) {
      return failed(error instanceof Error ? error.message : String(error))
    } finally {
      signal.removeEventListener('abort', onAbort)
      this.results.delete(callId)
    }
  }

  private result(callId: string): PromiseWithResolvers<ToolResultBlock> {
    let pending = this.results.get(callId)
    if (pending === undefined) {
      pending = Promise.withResolvers<ToolResultBlock>()
      this.results.set(callId, pending)
    }
    return pending
  }
}
