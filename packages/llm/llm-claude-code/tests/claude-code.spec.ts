import { describe, expect, it } from 'vitest'
import { MessageId, ToolCallId, type Message } from '@aeven/llm'
import { claudeModel, parseResetTime, parseUsageText, structuredUsage } from '../src/account.ts'
import { AsyncQueue } from '../src/queue.ts'
import { lastClaudeSessionId, newPersonInput } from '../src/runtime.ts'
import { presentClaudeCall } from '../src/tools.ts'

const noImages = (): Promise<never> => Promise.reject(new Error('no image expected'))
const signal = new AbortController().signal

function user(text: string, kind: 'user' | 'plugin' = 'user'): Message {
  return {
    id: MessageId(`u-${text}`),
    role: 'user',
    content: [{ type: 'text', text }],
    source: kind === 'user' ? { kind: 'user' } : { kind: 'plugin', plugin: 'context' },
  }
}

/** A message `avn-tool-skill` adds; its source kinds are declared there, outside this package's program. */
function skillMessage(text: string, kind: 'skill-catalog' | 'skill-invocation' = 'skill-catalog'): Message {
  return { id: MessageId(`s-${text}`), role: 'user', content: [{ type: 'text', text }], source: { kind } as unknown as Message['source'] }
}

describe('claudeModel', () => {
  it('names each model by the version its alias resolves to', () => {
    expect(claudeModel({
      value: 'sonnet',
      resolvedModel: 'claude-sonnet-5-5',
      displayName: 'Sonnet',
      description: 'Sonnet 5.5 · Efficient for routine tasks',
    })).toEqual({ id: 'sonnet', name: 'Claude Sonnet 5.5', description: 'Efficient for routine tasks' })
  })

  it('drops a release date and marks a 1M-context alias', () => {
    expect(claudeModel({
      value: 'claude-fable-5-1[1m]',
      resolvedModel: 'claude-fable-5-1',
      displayName: 'Fable',
      description: 'Fable 5.1 · Most capable',
    }).name).toBe('Claude Fable 5.1 (1M context)')
    expect(claudeModel({
      value: 'haiku',
      resolvedModel: 'claude-haiku-4-5-20251001',
      displayName: 'Haiku',
      description: 'Haiku 4.5 · Fastest',
    }).name).toBe('Claude Haiku 4.5')
  })

  it('keeps the display name when the resolved id is unrecognised', () => {
    expect(claudeModel({ value: 'custom', displayName: 'Custom', description: 'Custom' }))
      .toEqual({ id: 'custom', name: 'Custom' })
  })
})

describe('Claude usage', () => {
  it('reads the windows and reset times of the /usage text and ignores other lines', () => {
    const windows = parseUsageText([
      'You are currently using your subscription to power your Claude Code usage',
      '',
      'Current session: 59% used · resets Dec 2 at 4:20am (Europe/Amsterdam)',
      'Current week (all models): 38% used',
      '  86% of your usage was at >150k context',
    ].join('\n'))
    expect(windows.map(window => [window.label, window.usedPercent])).toEqual([
      ['Current session', 59],
      ['Current week (all models)', 38],
    ])
    expect(windows[0]?.resets).toBe('Dec 2 at 4:20am (Europe/Amsterdam)')
    expect(windows[0]?.resetsAt).toBeTypeOf('number')
  })

  it('reads a reset time in the local time zone and rolls a past date into next year', () => {
    const now = new Date(2026, 11, 2, 1, 0)
    expect(parseResetTime('Dec 7 at 11pm', now)).toBe(Math.floor(new Date(2026, 11, 7, 23, 0).getTime() / 1000))
    expect(parseResetTime('Jan 3 at 9:30am', now)).toBe(Math.floor(new Date(2027, 0, 3, 9, 30).getTime() / 1000))
    expect(parseResetTime('soon')).toBeUndefined()
  })

  it('projects the structured reading onto whole-percent windows and credits', () => {
    const usage = structuredUsage({
      rate_limits: {
        five_hour: { utilization: 67, utilization_precise: 66.6, resets_at: '2026-12-02T03:20:00Z' },
        seven_day: { utilization: 39, resets_at: null },
        model_scoped: [{ display_name: 'Fable', utilization: 18, resets_at: '2026-12-07T22:00:00Z' }],
        spend: { used: { amount_minor: 1250, currency: 'USD', exponent: 2 }, enabled: true, can_purchase_credits: false },
      },
    }, 1_000)
    expect(usage?.windows).toEqual([
      { label: 'Current session', usedPercent: 67, resetsAt: Math.floor(Date.parse('2026-12-02T03:20:00Z') / 1000) },
      { label: 'Current week (all models)', usedPercent: 39 },
      { label: 'Current week (Fable)', usedPercent: 18, resetsAt: Math.floor(Date.parse('2026-12-07T22:00:00Z') / 1000) },
    ])
    expect(usage?.credits).toEqual({ enabled: true, used: 12.5, currency: 'USD', canPurchase: false })
    expect(usage?.fetchedAt).toBe(1_000)
  })

  it('answers nothing when the reading carries no plan limits', () => {
    expect(structuredUsage({ rate_limits: null }, 0)).toBeUndefined()
  })
})

describe('request input', () => {
  it('forwards only the messages the person wrote since the last assistant turn', async () => {
    const messages: Message[] = [
      user('earlier'),
      { id: MessageId('a1'), role: 'assistant', content: [{ type: 'text', text: 'ok' }], source: { kind: 'model', provider: 'claude-code', model: 'sonnet' } },
      user('first'),
      user('runtime snapshot', 'plugin'),
      user('second'),
    ]
    expect(await newPersonInput(messages, 'claude-code', noImages, signal)).toEqual([
      [{ type: 'text', text: 'first' }],
      [{ type: 'text', text: 'second' }],
    ])
  })

  it('forwards the skill catalog and an invoked skill with the person\'s message, each opened by the tool-name note', async () => {
    const messages: Message[] = [user('/motion a film'), skillMessage('skill body', 'skill-invocation'), skillMessage('old list'), skillMessage('list')]
    const sent = await newPersonInput(messages, 'claude-code', noImages, signal)
    expect(sent.map(content => (content as { text: string }[]).at(-1)?.text)).toEqual(['/motion a film', 'skill body', 'list'])
    expect((sent[1] as { text: string }[])[0]?.text).toContain('mcp__aeven__<name>')
    expect(sent[0]).toHaveLength(1)
  })

  it('sends the newest earlier catalog first when another route answered it or it was logged between two steps', async () => {
    const claude = (id: string, provider: string): Message => ({
      id: MessageId(id), role: 'assistant', content: [{ type: 'text', text: 'ok' }], source: { kind: 'model', provider, model: 'm' },
    })
    const takenOver: Message[] = [user('hello'), skillMessage('list'), claude('a1', 'deepseek'), user('now you')]
    expect((await newPersonInput(takenOver, 'claude-code', noImages, signal)).map(content => (content as { text: string }[]).at(-1)?.text))
      .toEqual(['list', 'now you'])
    const held: Message[] = [user('hello'), skillMessage('list'), claude('a1', 'claude-code'), user('again')]
    expect(await newPersonInput(held, 'claude-code', noImages, signal)).toEqual([[{ type: 'text', text: 'again' }]])
    const midTurn: Message[] = [user('hello'), claude('a1', 'claude-code'), skillMessage('changed'), claude('a2', 'claude-code'), user('again')]
    expect(await newPersonInput(midTurn, 'claude-code', noImages, signal)).toHaveLength(2)
  })

  it('forwards nothing after a tool result', async () => {
    const messages: Message[] = [
      user('do it'),
      {
        id: MessageId('t1'),
        role: 'user',
        content: [{ type: 'tool-result', toolCallId: ToolCallId('toolu_1'), content: [{ type: 'text', text: 'done' }] }],
        source: { kind: 'tool', callId: ToolCallId('toolu_1') },
      },
    ]
    expect(await newPersonInput(messages, 'claude-code', noImages, signal)).toEqual([])
  })

  it('finds the Claude session the chat last ran on the route', () => {
    const answer = (provider: string, claudeSessionId: string): Message => ({
      id: MessageId(`a-${claudeSessionId}`),
      role: 'assistant',
      content: [{ type: 'text', text: 'ok' }],
      source: { kind: 'model', provider, model: 'sonnet', replayState: { response: { claudeSessionId } } },
    })
    expect(lastClaudeSessionId([answer('claude-code', 'old'), answer('claude-code', 'new'), answer('other', 'x')], 'claude-code')).toBe('new')
    expect(lastClaudeSessionId([user('hi')], 'claude-code')).toBeUndefined()
  })
})

describe('presentClaudeCall', () => {
  it('shows a shell command as a terminal card and a file tool with its path', () => {
    expect(presentClaudeCall('Bash', { command: 'ls -la', description: 'List files' }))
      .toEqual({ card: 'terminal', title: 'ls -la', description: 'List files' })
    expect(presentClaudeCall('Edit', { file_path: '/repo/a.ts' })).toMatchObject({
      card: 'generic',
      title: 'Edit /repo/a.ts',
      kind: 'edit',
      locations: [{ path: '/repo/a.ts' }],
    })
  })
})

describe('AsyncQueue', () => {
  it('delivers in order, then drains before reporting its end', async () => {
    const queue = new AsyncQueue<number>()
    queue.push(1)
    const pending = queue.next()
    queue.push(2)
    queue.end()
    expect(await pending).toEqual({ value: 1, done: false })
    expect(await queue.next()).toEqual({ value: 2, done: false })
    expect(await queue.next()).toEqual({ value: undefined, done: true })
  })

  it('rejects a pending read when its signal aborts and keeps later items', async () => {
    const queue = new AsyncQueue<string>()
    const controller = new AbortController()
    const pending = queue.next(controller.signal)
    controller.abort(new Error('stop'))
    await expect(pending).rejects.toThrow('stop')
    queue.push('later')
    expect(await queue.next()).toEqual({ value: 'later', done: false })
  })
})
