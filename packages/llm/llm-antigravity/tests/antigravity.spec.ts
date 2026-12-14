import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { ToolCallId, type Message, type ToolResultBlock } from '@aeven/llm'
import type { AcpClient } from '../src/acp-client.ts'
import {
  parseAntigravityModels,
  parseAntigravityUsageJson,
  parseLoginStatus,
} from '../src/account.ts'
import { BRIDGE_SERVER, BridgeHost, ToolBridge, unwrapBridgeCall } from '../src/bridge.ts'
import { joinPromptTextBlocks, promptBlocks } from '../src/runtime.ts'
import {
  compareVersions,
  parseAntigravityManifest,
  resolveAntigravityPlatform,
} from '../src/runtime-installer.ts'
import { AntigravitySession } from '../src/session.ts'
import { presentAntigravityCall } from '../src/tools.ts'

describe('runtime-installer helpers', () => {
  it('resolves supported platforms and rejects unsupported ones', () => {
    expect(resolveAntigravityPlatform('darwin', 'arm64')).toBe('darwin_arm64')
    expect(resolveAntigravityPlatform('darwin', 'x64')).toBe('darwin_amd64')
    expect(resolveAntigravityPlatform('win32', 'x64')).toBe('windows_amd64')
    expect(resolveAntigravityPlatform('win32', 'arm64')).toBeUndefined()
    expect(resolveAntigravityPlatform('freebsd', 'x64')).toBeUndefined()
  })

  it('compares dotted release versions numerically', () => {
    expect(compareVersions('1.5.30', '1.5.31')).toBeLessThan(0)
    expect(compareVersions('1.10.0', '1.5.30')).toBeGreaterThan(0)
    expect(compareVersions('1.5.30', '1.5.30')).toBe(0)
  })

  it('validates official manifest JSON and rejects malformed entries', () => {
    const sha512 = 'a'.repeat(128)
    expect(parseAntigravityManifest({
      version: '1.5.30',
      url: 'https://storage.googleapis.com/antigravity-public/cli.tar.gz',
      sha512,
    })).toEqual({
      version: '1.5.30',
      url: 'https://storage.googleapis.com/antigravity-public/cli.tar.gz',
      sha512,
    })

    expect(() => parseAntigravityManifest({ version: '1.5.30', url: 'http://insecure.example/cli', sha512 }))
      .toThrow(/HTTPS/u)
    expect(() => parseAntigravityManifest({ version: '1.5.30', url: 'https://example.com/cli', sha512: 'deadbeef' }))
      .toThrow(/SHA-512/u)
  })
})

describe('account CLI output parsers', () => {
  it('groups effort variants onto base models and strips ANSI spinner prefixes', () => {
    const stdout = [
      '\r⠋ Fetching available models...\rgemini-4-neon-high             Gemini 4 Neon (High)',
      'gemini-4-neon-xhigh            Gemini 4 Neon (XHigh)',
      'gemini-4-neon-medium           Gemini 4 Neon (Medium)',
      'gemini-4-neon-low              Gemini 4 Neon (Low)',
      'gemini-pro-orchestrator-neon   Orchestrator (Neon)',
      'claude-opus-5-5-low            Claude Opus 5.5 (Low)',
      'claude-opus-5-5-high           Claude Opus 5.5 (High)',
    ].join('\n')

    expect(parseAntigravityModels(stdout)).toEqual([
      { id: 'gemini-4-neon', name: 'Gemini 4 Neon', efforts: ['low', 'medium', 'high', 'xhigh'] },
      { id: 'gemini-pro-orchestrator-neon', name: 'Orchestrator (Neon)' },
      { id: 'claude-opus-5-5', name: 'Claude Opus 5.5', efforts: ['low', 'high'] },
    ])
  })

  it('parses structured agy usage --json into quota windows', () => {
    const json = JSON.stringify({
      status: 'SUCCESS',
      command: {
        name: 'usage',
        data: {
          groups: [
            {
              name: 'Gemini Models',
              buckets: [
                { id: 'gemini-weekly', window: 'weekly', remaining_fraction: 0.22, reset_time: '2026-12-20T11:09:31Z' },
                { id: 'gemini-5h', window: '5h', remaining_fraction: 0.70, reset_time: '2026-12-14T17:05:40Z' },
              ],
            },
          ],
        },
      },
    })

    const usage = parseAntigravityUsageJson(json, 1_700_000_000_000)
    expect(usage.fetchedAt).toBe(1_700_000_000_000)
    expect(usage.windows).toEqual([
      { label: 'Gemini Models · Weekly', usedPercent: 78, resetsAt: Math.floor(Date.parse('2026-12-20T11:09:31Z') / 1000) },
      { label: 'Gemini Models · 5-hour', usedPercent: 30, resetsAt: Math.floor(Date.parse('2026-12-14T17:05:40Z') / 1000) },
    ])
  })

  it('parses agy login --status email and auth method', () => {
    expect(parseLoginStatus('Signed in as alice@example.com (Google OAuth).')).toEqual({
      email: 'alice@example.com',
      authMethod: 'Google OAuth',
    })
  })
})

describe('AntigravitySession streaming and tools', () => {
  it('translates ACP updates into reasoning, text, tool-call chunks and resolves mirror results', async () => {
    const promptDeferred = Promise.withResolvers<{ stopReason: string }>()
    const fakeClient = {
      alive: true,
      prompt: vi.fn(() => promptDeferred.promise),
      cancel: vi.fn(),
      closeSession: vi.fn(() => Promise.resolve()),
      setConfigOption: vi.fn(() => Promise.resolve()),
      setMode: vi.fn(() => Promise.resolve()),
    } as unknown as AcpClient

    const session = new AntigravitySession(fakeClient, { sessionId: 'acp-1' }, 'gemini-4-neon', 'high', 'default')
    session.startPrompt([{ type: 'text', text: 'hello' }])

    session.handleUpdate({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Thinking…' } })
    session.handleUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Working on it.' } })
    session.handleUpdate({
      sessionUpdate: 'tool_call',
      toolCallId: 'tc-1',
      kind: 'run_command',
      rawInput: { command: 'ls -la' },
    })
    session.handleUpdate({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'tc-1',
      status: 'completed',
      rawOutput: 'README.md',
    })
    promptDeferred.resolve({ stopReason: 'end_turn' })

    const seenTools: string[] = []
    const chunks = []
    for await (const chunk of session.readStep(new AbortController().signal, (name, _callId, input) => {
      seenTools.push(name)
      return { name, args: input, bridged: false }
    })) {
      chunks.push(chunk)
    }

    expect(seenTools).toEqual(['run_command'])
    expect(chunks.some(chunk => chunk.type === 'reasoning-delta' && chunk.text === 'Thinking…')).toBe(true)
    expect(chunks.some(chunk => chunk.type === 'text-delta' && chunk.text === 'Working on it.')).toBe(true)
    expect(chunks.some(chunk => chunk.type === 'block-end' && chunk.block.type === 'tool-call' && chunk.block.name === 'run_command')).toBe(true)
    const finish = chunks.at(-1)
    expect(finish).toMatchObject({
      type: 'finish',
      reason: { kind: 'tool-calls' },
      replayState: { response: { antigravitySessionId: 'acp-1' } },
    })

    await expect(session.awaitToolResult('tc-1')).resolves.toEqual({ text: 'README.md', isError: false })

    const finalChunks = []
    for await (const chunk of session.readStep(new AbortController().signal, (name, _callId, input) => ({
      name,
      args: input,
      bridged: false,
    }))) {
      finalChunks.push(chunk)
    }
    expect(finalChunks.at(-1)).toMatchObject({
      type: 'finish',
      reason: { kind: 'stop' },
      replayState: { response: { antigravitySessionId: 'acp-1' } },
    })
  })

  it('yields a bridged tool-call step immediately without waiting for turn-end (no deadlock)', async () => {
    const promptDeferred = Promise.withResolvers<{ stopReason: string }>()
    const fakeClient = {
      alive: true,
      prompt: vi.fn(() => promptDeferred.promise),
      cancel: vi.fn(),
      closeSession: vi.fn(() => Promise.resolve()),
      setConfigOption: vi.fn(() => Promise.resolve()),
      setMode: vi.fn(() => Promise.resolve()),
    } as unknown as AcpClient

    const session = new AntigravitySession(fakeClient, { sessionId: 'acp-2' }, 'gemini-4-neon', 'high', 'default')
    session.startPrompt([{ type: 'text', text: 'send whatsapp' }])

    session.handleUpdate({
      sessionUpdate: 'tool_call',
      toolCallId: 'tc-wa',
      name: 'call_mcp_tool',
      rawInput: {
        ServerName: BRIDGE_SERVER,
        ToolName: 'mcp__whatsapp_1__send_message',
        Arguments: { to: '31639085451', text: 'hi' },
      },
    })

    const step1 = []
    for await (const chunk of session.readStep(new AbortController().signal, (name, _callId, input) => {
      const unwrapped = unwrapBridgeCall(name, input)
      expect(unwrapped).toEqual({
        name: 'mcp__whatsapp_1__send_message',
        args: { to: '31639085451', text: 'hi' },
      })
      return { name: unwrapped!.name, args: unwrapped!.args, bridged: true }
    })) {
      step1.push(chunk)
    }

    expect(session.issued('tc-wa')).toBe(false)
    expect(session.awaitingResult).toBe(true)
    expect(step1.some(chunk =>
      chunk.type === 'block-end'
      && chunk.block.type === 'tool-call'
      && chunk.block.name === 'mcp__whatsapp_1__send_message'
      && chunk.block.arguments === JSON.stringify({ to: '31639085451', text: 'hi' }))).toBe(true)
    expect(step1.at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'tool-calls' } })

    session.handleUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Sent.' } })
    promptDeferred.resolve({ stopReason: 'end_turn' })

    const step2 = []
    for await (const chunk of session.readStep(new AbortController().signal, (name, _callId, input) => ({
      name,
      args: input,
      bridged: false,
    }))) {
      step2.push(chunk)
    }
    expect(step2.some(chunk => chunk.type === 'text-delta' && chunk.text === 'Sent.')).toBe(true)
    expect(step2.at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'stop' } })
  })

  it('keeps the turn open across overlapping steering prompts without stranding stale turn-end events', async () => {
    const prompt1 = Promise.withResolvers<{ stopReason: string }>()
    const prompt2 = Promise.withResolvers<{ stopReason: string }>()
    const prompt3 = Promise.withResolvers<{ stopReason: string }>()
    const promptFn = vi.fn()
      .mockReturnValueOnce(prompt1.promise)
      .mockReturnValueOnce(prompt2.promise)
      .mockReturnValueOnce(prompt3.promise)
    const fakeClient = {
      alive: true,
      prompt: promptFn,
      cancel: vi.fn(),
      closeSession: vi.fn(() => Promise.resolve()),
      setConfigOption: vi.fn(() => Promise.resolve()),
      setMode: vi.fn(() => Promise.resolve()),
    } as unknown as AcpClient

    const session = new AntigravitySession(fakeClient, { sessionId: 'acp-steer' }, 'gemini-4-neon', 'medium', 'default')
    session.startPrompt([{ type: 'text', text: 'first prompt' }])
    session.handleUpdate({ sessionUpdate: 'tool_call', toolCallId: 'tc-1', name: 'run_command', rawInput: { command: 'echo 1' } })

    const mirror = (name: string, _id: string, input: unknown) => ({ name, args: input, bridged: false })
    const step1 = []
    for await (const chunk of session.readStep(new AbortController().signal, mirror)) {
      step1.push(chunk)
    }
    expect(step1.at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'tool-calls' } })

    // Steering message arrives while Prompt 1 is still in flight.
    session.startPrompt([{ type: 'text', text: 'use devtools chrome' }])
    prompt1.resolve({ stopReason: 'end_turn' })
    await Promise.resolve()

    // Prompt 2 is still running, so the session must remain open and emit no premature turn-end.
    expect(session.awaitingResult).toBe(true)

    session.handleUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Opened DevTools.' } })
    prompt2.resolve({ stopReason: 'end_turn' })

    const step2 = []
    for await (const chunk of session.readStep(new AbortController().signal, mirror)) {
      step2.push(chunk)
    }
    expect(step2.some(chunk => chunk.type === 'text-delta' && chunk.text === 'Opened DevTools.')).toBe(true)
    expect(step2.at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'stop' } })
    expect(session.awaitingResult).toBe(false)

    // Next turn starts cleanly without popping a stale turn-end from Prompt 1.
    session.startPrompt([{ type: 'text', text: 'next question' }])
    session.handleUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Fresh reply.' } })
    prompt3.resolve({ stopReason: 'end_turn' })

    const turn2 = []
    for await (const chunk of session.readStep(new AbortController().signal, mirror)) {
      turn2.push(chunk)
    }
    expect(turn2.some(chunk => chunk.type === 'text-delta' && chunk.text === 'Fresh reply.')).toBe(true)
    expect(turn2.at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'stop' } })
  })

  it('batches already-buffered parallel tool calls into a single step', async () => {
    const promptDeferred = Promise.withResolvers<{ stopReason: string }>()
    const fakeClient = {
      alive: true,
      prompt: vi.fn(() => promptDeferred.promise),
      cancel: vi.fn(),
      closeSession: vi.fn(() => Promise.resolve()),
      setConfigOption: vi.fn(() => Promise.resolve()),
      setMode: vi.fn(() => Promise.resolve()),
    } as unknown as AcpClient

    const session = new AntigravitySession(fakeClient, { sessionId: 'acp-par' }, 'gemini-4-neon', 'medium', 'default')
    session.startPrompt([{ type: 'text', text: 'inspect' }])
    session.handleUpdate({ sessionUpdate: 'tool_call', toolCallId: 'tc-a', name: 'read_file', rawInput: { Path: '/a' } })
    session.handleUpdate({ sessionUpdate: 'tool_call', toolCallId: 'tc-b', name: 'read_file', rawInput: { Path: '/b' } })

    const seen: string[] = []
    const chunks = []
    for await (const chunk of session.readStep(new AbortController().signal, (name, callId, input) => {
      seen.push(callId)
      return { name, args: input, bridged: false }
    })) {
      chunks.push(chunk)
    }

    expect(seen).toEqual(['tc-a', 'tc-b'])
    const toolEnds = chunks.filter(chunk => chunk.type === 'block-end' && chunk.block.type === 'tool-call')
    expect(toolEnds).toHaveLength(2)
    expect(chunks.at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'tool-calls' } })
  })

  it('presents shell commands as terminal cards and file edits as generic cards with locations', () => {
    expect(presentAntigravityCall('run_command', { command: 'pnpm test' })).toEqual({
      card: 'terminal',
      title: 'pnpm test',
    })
    expect(presentAntigravityCall('edit_file', { path: 'src/index.ts' })).toEqual({
      card: 'generic',
      title: 'edit_file src/index.ts',
      kind: 'edit',
      rawInput: { path: 'src/index.ts' },
      locations: [{ path: 'src/index.ts' }],
    })
  })
})

describe('Antigravity HTTP MCP bridge', () => {
  it('unwraps only calls targeting the aeven MCP server', () => {
    expect(unwrapBridgeCall('call_mcp_tool', {
      ServerName: BRIDGE_SERVER,
      ToolName: 'mcp__whatsapp_1__send_message',
      Arguments: { msg: 'hi' },
    })).toEqual({ name: 'mcp__whatsapp_1__send_message', args: { msg: 'hi' } })

    expect(unwrapBridgeCall('call_mcp_tool', {
      ServerName: `${BRIDGE_SERVER}_b640157f`,
      ToolName: 'skill',
      Arguments: { name: 'visual-work' },
    })).toEqual({ name: 'skill', args: { name: 'visual-work' } })

    expect(unwrapBridgeCall('', {
      ServerName: `${BRIDGE_SERVER}_b640157f`,
      ToolName: 'skill',
      Arguments: { name: 'visual-work' },
    })).toEqual({ name: 'skill', args: { name: 'visual-work' } })

    expect(unwrapBridgeCall(`mcp__${BRIDGE_SERVER}_b640157f__skill`, { name: 'cv' }))
      .toEqual({ name: 'skill', args: { name: 'cv' } })

    expect(unwrapBridgeCall('call_mcp_tool', {
      ServerName: `${BRIDGE_SERVER}_other`,
      ToolName: 'skill',
      Arguments: {},
    })).toBeUndefined()

    expect(unwrapBridgeCall('call_mcp_tool', {
      ServerName: 'chrome-devtools',
      ToolName: 'list_pages',
      Arguments: {},
    })).toBeUndefined()

    expect(unwrapBridgeCall(`mcp__${BRIDGE_SERVER}__skill`, { name: 'cv' }))
      .toEqual({ name: 'skill', args: { name: 'cv' } })

    expect(unwrapBridgeCall('run_command', { command: 'ls' })).toBeUndefined()
  })

  it('matches expect, call, and settle across all arrival orderings', async () => {
    const bridge = new ToolBridge(async block => ({
      content: block.content.filter(p => p.type === 'text').map(p => ({ type: 'text' as const, text: p.text })),
    }))
    const signal = new AbortController().signal
    const mkResult = (id: string, text: string): ToolResultBlock => ({
      type: 'tool-result',
      toolCallId: ToolCallId(id),
      content: [{ type: 'text', text }],
    })

    // Order 1: expect -> settle -> call
    bridge.expect('c1', 'skill', { name: 'cv' })
    bridge.settle('c1', mkResult('c1', 'cv-loaded'))
    await expect(bridge.call('skill', { name: 'cv' }, signal)).resolves.toEqual({
      content: [{ type: 'text', text: 'cv-loaded' }],
    })

    // Order 2: call -> expect -> settle
    const pending = bridge.call('mcp__wa__send', { to: '1' }, signal)
    bridge.expect('c2', 'mcp__wa__send', { to: '1' })
    bridge.settle('c2', mkResult('c2', 'sent'))
    await expect(pending).resolves.toEqual({
      content: [{ type: 'text', text: 'sent' }],
    })
  })

  it('serves authenticated Streamable HTTP MCP list and call requests', async () => {
    const host = new BridgeHost()
    const bridge = new ToolBridge(async block => ({
      content: block.content.filter(p => p.type === 'text').map(p => ({ type: 'text' as const, text: p.text })),
    }))
    bridge.offer([{
      name: 'mcp__whatsapp_1__send_message',
      description: 'Send a WhatsApp message',
      parameters: { type: 'object', properties: { text: { type: 'string' } } },
    }])

    const { server, unmount } = await host.mount(bridge)
    if (!('url' in server)) throw new Error('expected http server spec')
    try {
      const authHeader = server.headers[0]!.value

      // Rejects unauthenticated requests
      const unauth = await fetch(server.url, { method: 'POST', body: '{}' })
      expect(unauth.status).toBe(401)

      const headers = {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        Authorization: authHeader,
      }

      // Initialize MCP session
      const initRes = await fetch(server.url, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '1.0' } },
        }),
      })
      expect(initRes.status).toBe(200)
      const sessionId = initRes.headers.get('mcp-session-id')
      expect(sessionId).toBeTruthy()

      // List tools
      const listRes = await fetch(server.url, {
        method: 'POST',
        headers: { ...headers, 'mcp-session-id': sessionId! },
        body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
      })
      expect(listRes.status).toBe(200)
      const listed = await listRes.json() as { result: { tools: Array<{ name: string }> } }
      expect(listed.result.tools.map(t => t.name)).toEqual(['mcp__whatsapp_1__send_message'])

      // Call tool
      bridge.expect('call-99', 'mcp__whatsapp_1__send_message', { text: 'hello' })
      const callPromise = fetch(server.url, {
        method: 'POST',
        headers: { ...headers, 'mcp-session-id': sessionId! },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 3,
          method: 'tools/call',
          params: { name: 'mcp__whatsapp_1__send_message', arguments: { text: 'hello' } },
        }),
      })
      bridge.settle('call-99', {
        type: 'tool-result',
        toolCallId: ToolCallId('call-99'),
        content: [{ type: 'text', text: 'delivered' }],
      })
      const callRes = await callPromise
      expect(callRes.status).toBe(200)
      const called = await callRes.json() as { result: { content: Array<{ text: string }> } }
      expect(called.result.content).toEqual([{ type: 'text', text: 'delivered' }])
    } finally {
      unmount()
      bridge.close(new Error('done'))
      await host.dispose()
    }
  })

  it('serves MCP initialize, tools/list, and tools/call over a Unix socket via the stdio relay', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'avn-agy-uds-'))
    const socketPath = join(dir, 'bridge.sock')
    const relayScript = resolve(import.meta.dirname, '../../../sandbox/sandbox-jail/host/aeven-mcp-relay.mjs')
    const host = new BridgeHost()
    const bridge = new ToolBridge(async block => ({
      content: block.content.filter(p => p.type === 'text').map(p => ({ type: 'text' as const, text: p.text })),
    }))
    bridge.offer([{
      name: 'mcp__whatsapp_1__send_message',
      description: 'Send a WhatsApp message',
      parameters: { type: 'object', properties: { text: { type: 'string' } } },
    }])

    const { server, unmount } = await host.mountUnixSocket(bridge, socketPath, relayScript, process.execPath)
    if ('url' in server) throw new Error('expected stdio server spec')

    const env: Record<string, string> = { ...process.env as Record<string, string> }
    for (const entry of server.env) env[entry.name] = entry.value
    const child = spawn(server.command, [...server.args], { stdio: ['pipe', 'pipe', 'pipe'], env })
    const lines: string[] = []
    let buffer = ''
    const waiters: Array<(line: string) => void> = []
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      buffer += chunk
      let nl = buffer.indexOf('\n')
      while (nl >= 0) {
        const line = buffer.slice(0, nl).trim()
        buffer = buffer.slice(nl + 1)
        if (line.length > 0) {
          const w = waiters.shift()
          if (w !== undefined) w(line)
          else lines.push(line)
        }
        nl = buffer.indexOf('\n')
      }
    })
    const nextLine = (): Promise<string> => {
      const ready = lines.shift()
      if (ready !== undefined) return Promise.resolve(ready)
      return new Promise<string>((resolveLine) => { waiters.push(resolveLine) })
    }

    try {
      child.stdin.write(`${JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '1.0' } },
      })}\n`)
      const initMsg = JSON.parse(await nextLine()) as { id: number; result: { serverInfo: { name: string } } }
      expect(initMsg.id).toBe(1)
      expect(initMsg.result.serverInfo.name).toBe(BRIDGE_SERVER)

      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} })}\n`)
      const listMsg = JSON.parse(await nextLine()) as { result: { tools: Array<{ name: string }> } }
      expect(listMsg.result.tools.map(t => t.name)).toEqual(['mcp__whatsapp_1__send_message'])

      bridge.expect('uds-1', 'mcp__whatsapp_1__send_message', { text: 'jailed-hi' })
      child.stdin.write(`${JSON.stringify({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'mcp__whatsapp_1__send_message', arguments: { text: 'jailed-hi' } },
      })}\n`)
      bridge.settle('uds-1', {
        type: 'tool-result',
        toolCallId: ToolCallId('uds-1'),
        content: [{ type: 'text', text: 'sent-over-uds' }],
      })
      const callMsg = JSON.parse(await nextLine()) as { result: { content: Array<{ text: string }> } }
      expect(callMsg.result.content).toEqual([{ type: 'text', text: 'sent-over-uds' }])
    } finally {
      child.kill()
      unmount()
      bridge.close(new Error('done'))
      await host.dispose()
      await rm(dir, { recursive: true, force: true })
    }
  })
})

describe('Antigravity skill forwarding', () => {
  it('forwards undelivered skill-catalog and pending skill-invocation messages with a bridge note', async () => {
    const messages = [
      { role: 'user', source: { kind: 'skill-catalog' }, content: [{ type: 'text', text: '<skills>cv, slides</skills>' }] },
      { role: 'user', source: { kind: 'skill-invocation' }, content: [{ type: 'text', text: 'Use the cv skill.' }] },
      { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'Make my CV' }] },
    ] as unknown as Message[]

    const blocks = await promptBlocks(
      messages,
      'antigravity',
      () => Promise.reject(new Error('no images')),
      new AbortController().signal,
    )
    const texts = blocks.filter(b => b.type === 'text').map(b => b.text)
    expect(texts.some(t => t.includes('`aeven` MCP server'))).toBe(true)
    expect(texts).toContain('<skills>cv, slides</skills>')
    expect(texts).toContain('Use the cv skill.')
    expect(texts).toContain('Make my CV')
  })

  it('joins adjacent text prompt blocks with blank lines while preserving images in order', () => {
    expect(joinPromptTextBlocks([
      { type: 'text', text: 'first line' },
      { type: 'text', text: 'second line' },
      { type: 'image', mimeType: 'image/png', data: 'abc' },
      { type: 'text', text: 'after image' },
      { type: 'text', text: 'final line' },
    ])).toEqual([
      { type: 'text', text: 'first line\n\nsecond line' },
      { type: 'image', mimeType: 'image/png', data: 'abc' },
      { type: 'text', text: 'after image\n\nfinal line' },
    ])
  })
})
