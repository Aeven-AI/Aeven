/** Servers configured with `managedProcess` start, serve, fail, and end through the subprocess capability. */
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { ToolCallId } from '@aeven/llm'
import LocalSubprocess from '@aeven/subprocess-local'
import type { SubprocessHandle } from '@aeven/subprocess'
import SystemPrompt from '@aeven/system-prompt'
import ToolRuntime from '@aeven/tools'
import * as mcp from '@aeven/mcp-client'
import { ManagedStdioTransport } from '@aeven/mcp-client/src/managed-transport.ts'

const FIXTURE = fileURLToPath(new URL('./fixture-server.ts', import.meta.url))

const contexts: Context[] = []
afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

async function host(withSubprocess: boolean): Promise<Context> {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  if (withSubprocess) await ctx.plugin(LocalSubprocess)
  return ctx
}

const config = (over: Partial<mcp.StdioConfig> = {}): mcp.StdioConfig => ({
  transport: 'stdio', managedProcess: true, serverName: 'fixture', command: process.execPath, args: [FIXTURE], env: {}, cwd: '',
  toolCallTimeoutMs: 10_000, failOnStartupError: true, reconnect: { enabled: false }, ...over,
})

describe('a managed MCP server', () => {
  it('starts through the subprocess provider, serves its tools, and ends with the plugin', async () => {
    const ctx = await host(true)
    const spawn = vi.spyOn(ctx.subprocess, 'spawn')
    const fiber = ctx.plugin(mcp, config())
    await fiber
    expect(spawn).toHaveBeenCalledTimes(1)
    const handle = spawn.mock.results[0]?.value as SubprocessHandle

    const result = await ctx.tools.execute({
      callId: ToolCallId('call-1'), name: 'mcp__fixture__add', arguments: { a: 2, b: 3 }, signal: new AbortController().signal,
    })
    expect(JSON.stringify(result)).toContain('5')

    await fiber.dispose()
    expect(await handle.waitForExit(AbortSignal.timeout(1_000))).toBe(true)
  }, 20_000)

  it('fails its activation at once when the program does not exist', async () => {
    const ctx = await host(true)
    const from = Date.now()
    const fiber = ctx.plugin(mcp, config({ command: '/nonexistent/mcp-server', args: [] }))
    await expect(fiber).rejects.toThrow('initial connection')
    expect(Date.now() - from).toBeLessThan(4_000)
  }, 20_000)

  it('names the missing provider instead of starting the server another way', async () => {
    const ctx = await host(false)
    const fiber = ctx.plugin(mcp, config())
    const failure = await fiber.then(() => undefined, (error: unknown) => error as Error)
    expect(String((failure?.cause as Error | undefined)?.message)).toContain('managedProcess needs a subprocess provider')
  }, 20_000)
})

describe('ManagedStdioTransport', () => {
  it('ends a server that ignores its closed input, together with the programs it started', async () => {
    const ctx = await host(true)
    let pids = ''
    // The server keeps running after its input ends and has a child of its own.
    const script = 'const { spawn } = require("node:child_process"); const c = spawn("/bin/sleep", ["100"]); console.error(c.pid + " up"); setInterval(() => {}, 1000)'
    const transport = new ManagedStdioTransport(ctx.subprocess, { argv: [process.execPath, '-e', script], cwd: '/', env: {} }, (stderr) => {
      stderr.on('data', (chunk: Buffer) => { pids += chunk.toString() })
    })
    const closed = vi.fn()
    transport.onclose = closed
    await transport.start()
    await vi.waitFor(() => { expect(pids).toContain('up') }, { timeout: 5_000 })
    await transport.close()
    await vi.waitFor(() => { expect(closed).toHaveBeenCalledTimes(1) })
    expect(() => process.kill(Number.parseInt(pids, 10), 0)).toThrow('ESRCH')
    await expect(transport.send({ jsonrpc: '2.0', method: 'late' })).rejects.toThrow('Not connected')
  }, 20_000)

  it('keeps reading after a line that is not a message', async () => {
    const ctx = await host(true)
    const script = 'console.log("starting"); console.log(JSON.stringify({ jsonrpc: "2.0", method: "ready" })); process.stdin.resume()'
    const transport = new ManagedStdioTransport(ctx.subprocess, { argv: [process.execPath, '-e', script], cwd: '/', env: {} }, () => {})
    const errors: Error[] = []
    const messages: unknown[] = []
    transport.onerror = (error) => { errors.push(error) }
    transport.onmessage = (message) => { messages.push(message) }
    await transport.start()
    await vi.waitFor(() => { expect(messages).toHaveLength(1) }, { timeout: 5_000 })
    expect(errors).toHaveLength(1)
    await transport.close()
  }, 20_000)
})
