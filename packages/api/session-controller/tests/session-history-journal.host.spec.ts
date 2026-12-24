/** Raw Session journal transport and message-aligned pagination coverage. */

import { describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry from '@aeven/agent'
import SessionStore, { SessionSeq, SessionLogOffset } from '@aeven/session'
import { decodeStorageRecord, type ChunkRow } from '@aeven/session/chunk-rows'
import { ToolCallId, createMessage, createToolResultMessage, createUserMessage } from '@aeven/llm'
import type { Session, SessionEvent, SessionId } from '@aeven/session'
import { SessionHistoryController } from '@aeven/api-session-controller/src/history.ts'
import type {
  ChunkRowEvent,
  SessionFollowFrame,
  SessionPage,
  SessionWireEvent,
} from '@aeven/api-session-controller/types'
import { createSessionTestRemote, installSessionReadTestServices, testSessionPersistence } from './test-remote.ts'

/** Append a production-shaped human prompt to the session surface. */
function appendUserText(session: Session, text: string): SessionEvent {
  return session.append('user/message', createUserMessage({
    content: [{ type: 'text', text }], source: { kind: 'user' },
  }), { surfaceOp: 'append' })
}

/** Append a production-shaped assistant message to the session surface. */
function appendAssistantText(session: Session, text: string, step: number): SessionEvent {
  return session.append('assistant/message', {
    turn: 1,
    step,
    message: createMessage({
      role: 'assistant',
      content: [{ type: 'text', text }],
      source: { kind: 'model', provider: 'p', model: 'm' },
    }),
  }, { surfaceOp: 'append' })
}

/**
 * Append a plugin-owned log-only event. The host proxy is projection-only, so it
 * declares no compaction vocabulary; the cast writes the real event shape without
 * depending on the owning package.
 */
function appendExtension(session: Session, type: string, data: unknown): SessionEvent {
  return (session.append as unknown as (type: string, data: unknown) => SessionEvent)(type, data)
}

async function harness(): Promise<{ ctx: Context }> {
  const ctx = new Context()
  await ctx.plugin(SessionStore)
  await ctx.plugin(AgentRegistry)
  installSessionReadTestServices(ctx)
  return { ctx }
}

/** Drain one Session follow until `count` event frames arrive. */
async function collect(
  iterable: AsyncIterable<SessionFollowFrame>,
  count: number,
  abort: AbortController,
): Promise<SessionFollowFrame[]> {
  const frames: SessionFollowFrame[] = []
  for await (const frame of iterable) {
    frames.push(frame)
    if (frames.filter(candidate => candidate.type === 'event').length >= count) abort.abort()
  }
  return frames
}

/** Open follow and wait until its cursor is fixed before appending fixtures. */
async function openFollow(
  history: SessionHistoryController,
  sessionId: SessionId,
  signal: AbortSignal,
): Promise<AsyncIterable<SessionFollowFrame>> {
  const iterator = history.follow({
    address: { kind: 'session', sessionId },
  }, signal)[Symbol.asyncIterator]()
  await expect(iterator.next()).resolves.toMatchObject({
    done: false,
    value: { type: 'snapshot' },
  })
  return { [Symbol.asyncIterator]: () => iterator }
}

/** Expand packed page records for assertions over the logical journal. */
function pageEvents(page: SessionPage): SessionWireEvent[] {
  return page.records.flatMap(record => record.type === 'event'
    ? [record.event]
    : decodeStorageRecord(chunkRow(record.event)).map(event => event as unknown as SessionWireEvent))
}

function chunkRow(event: ChunkRowEvent): ChunkRow {
  switch (event.type) {
    case 'chunkrow/text-chunks':
      return { type: 'text-chunks', seq0: SessionSeq(event.seq), time0: event.time, data: event.data }
    case 'chunkrow/reasoning-chunks':
      return { type: 'reasoning-chunks', seq0: SessionSeq(event.seq), time0: event.time, data: event.data }
    case 'chunkrow/tool-call-chunks':
      return { type: 'tool-call-chunks', seq0: SessionSeq(event.seq), time0: event.time, data: event.data }
  }
}

describe('Session history raw journal', () => {
  it('follows durable replica imports without publishing a local session', async () => {
    const { ctx } = await harness()
    const source = ctx.sessions.create()
    source.append('turn/start', { turn: 1 })
    appendUserText(source, 'from the first device')
    const events = source.snapshotEvents()
    const id = 'remote-replica' as SessionId
    const header = { ...source.header, id, replica: true as const }
    ctx.provide('sessionPersistence', testSessionPersistence(ctx, {
      list: () => Promise.resolve([header]),
      inspect: () => Promise.resolve({ meta: header, inheritedEventCount: SessionLogOffset(0), events }),
    }) as never)
    const history = new SessionHistoryController(ctx, (observation) => { observation[Symbol.dispose]() })
    const abort = new AbortController()
    const iterator = history.follow({ address: { kind: 'session', sessionId: id } }, abort.signal)[Symbol.asyncIterator]()
    try {
      expect((await iterator.next()).value).toMatchObject({ type: 'snapshot', header: { replica: true } })
      const next = iterator.next()
      const event = { type: 'turn/end', seq: SessionSeq(2), time: 3, data: { turn: 1, reason: { kind: 'completed' } } } as const
      ctx.emit('session-persistence/append', header, [event])
      expect((await next).value).toMatchObject({ type: 'event', event })
      expect(ctx.sessions.get(id)).toBeUndefined()
    } finally {
      abort.abort()
      await iterator.return?.()
      await ctx.fiber.dispose()
    }
  })

  it('answers a plain opening read with the window a follow generation would open on', async () => {
    const { ctx } = await harness()
    const source = ctx.sessions.create()
    source.append('turn/start', { turn: 1 })
    appendUserText(source, 'first page by plain request')
    const history = new SessionHistoryController(ctx, (observation) => { observation[Symbol.dispose]() })
    const address = { kind: 'session' as const, sessionId: source.id }
    const abort = new AbortController()
    const iterator = history.follow({ address }, abort.signal)[Symbol.asyncIterator]()
    try {
      const opening = await history.opening({ address }, abort.signal)
      const followed = (await iterator.next()).value as SessionFollowFrame

      expect(followed).toEqual({ type: 'snapshot', ...opening })
      expect(opening.records.length).toBeGreaterThan(0)
    } finally {
      abort.abort()
      await iterator.return?.()
      await ctx.fiber.dispose()
    }
  })

  it('stops a follower taken out of the Session\'s shared project before the next event it would read', async () => {
    const { ctx } = await harness()
    const members = new Set(['member'])
    ctx.provide('identityUsers', {
      actingUser: () => ({ id: 'member' }),
      mayReach: (_state: unknown, caller: { id: string } | undefined) => caller !== undefined && members.has(caller.id),
      historyStart: () => undefined,
    } as never)
    const session = ctx.sessions.create()
    const history = new SessionHistoryController(ctx, (observation) => { observation[Symbol.dispose]() })
    const abort = new AbortController()
    const iterator = (await openFollow(history, session.id, abort.signal))[Symbol.asyncIterator]()
    try {
      const read = iterator.next()
      appendUserText(session, 'before')
      expect((await read).value).toMatchObject({ type: 'event' })
      members.delete('member')
      const refused = iterator.next()
      appendUserText(session, 'after')
      await expect(refused).rejects.toMatchObject({ code: 'session/not-found' })
    } finally {
      abort.abort()
      await iterator.return?.()
      await ctx.fiber.dispose()
    }
  })

  it('starts a member who joined later at their join, in pages and the follow snapshot, while the chat hides earlier history', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const { ctx } = await harness()
    try {
      let joinedAt = 2_000
      ctx.provide('identityUsers', {
        actingUser: () => ({ id: 'late' }),
        mayReach: () => true,
        historyStart: () => joinedAt,
      } as never)
      vi.setSystemTime(1_000)
      const session = ctx.sessions.create(undefined, { meta: { owner: 'owner', project: 'p-1' } })
      appendUserText(session, 'before they joined')
      appendAssistantText(session, 'an answer before they joined', 1)
      vi.setSystemTime(2_000)
      const joined = appendUserText(session, 'after they joined').seq
      const history = new SessionHistoryController(ctx, (observation) => { observation[Symbol.dispose]() })
      const address = { kind: 'session' as const, sessionId: session.id }
      const signal = new AbortController().signal
      const page = () => history.page({ address, throughSeq: session.seq - 1 }, signal)
      const snapshot = async () => {
        const abort = new AbortController()
        const iterator = history.follow({ address }, abort.signal)[Symbol.asyncIterator]()
        const first = await iterator.next()
        abort.abort()
        await iterator.return?.()
        return first.value as Extract<SessionFollowFrame, { type: 'snapshot' }>
      }
      const texts = (events: readonly SessionWireEvent[]) => events.flatMap(event => event.type === 'user/message' ? [(event.data as { content: unknown[] }).content[0]] : [])

      // Shown by default: the whole chat.
      expect((await page()).hasMore).toBe(false)
      expect(pageEvents(await page()).at(0)?.seq).toBe(0)

      appendExtension(session, 'group/history', { shared: false, changedBy: { account: 'owner' } })
      const hidden = await page()
      expect(pageEvents(hidden).map(event => event.seq)).toEqual([joined, joined + 1])
      expect(hidden.hasMore).toBe(false)
      expect(texts(pageEvents(hidden))).toEqual([{ type: 'text', text: 'after they joined' }])
      expect(hidden.hiddenThrough).toBe(joined - 1)
      // Paging below the join reads nothing.
      const below = await history.page({ address, throughSeq: session.seq - 1, beforeSeq: joined }, signal)
      expect(below).toEqual({ records: [], hasMore: false, hiddenThrough: joined - 1 })
      const forward = await history.page({ address, throughSeq: session.seq - 1, afterSeq: 0 }, signal)
      expect(pageEvents(forward).at(0)?.seq).toBe(joined)
      const opened = await snapshot()
      expect(opened.hasMore).toBe(false)
      expect(opened.records.flatMap(record => record.type === 'event' ? [record.event.seq] : [])).toEqual([joined, joined + 1])
      expect(opened.hiddenThrough).toBe(joined - 1)

      // A member who joined after the last event reads no records, and the page still ends at its cursor.
      joinedAt = 3_000
      const rejoined = await snapshot()
      expect(rejoined.records).toEqual([])
      expect(rejoined.hiddenThrough).toBe(rejoined.cursor)
      expect(await page()).toEqual({ records: [], hasMore: false, hiddenThrough: session.seq - 1 })
      joinedAt = 2_000

      appendExtension(session, 'group/history', { shared: true, changedBy: { account: 'owner' } })
      expect(pageEvents(await page()).at(0)?.seq).toBe(0)
      expect((await page()).hiddenThrough).toBeUndefined()
    } finally {
      vi.useRealTimers()
      await ctx.fiber.dispose()
    }
  })

  it('follows raw tool events and preserves result metadata without a Tools service', async () => {
    const { ctx } = await harness()
    const session = ctx.sessions.create(undefined, { meta: { cwd: '/workspace' } })
    const history = new SessionHistoryController(ctx, (observation) => { observation[Symbol.dispose]() })
    const abort = new AbortController()
    const stream = await openFollow(history, session.id, abort.signal)
    const collected = collect(stream, 2, abort)
    const call = session.append('tool/call', {
      turn: 1, step: 1, callId: ToolCallId('raw-call'), name: 'custom', arguments: '{malformed',
    })
    const result = session.append('tool/result', {
      turn: 1, step: 1,
      message: createToolResultMessage({
        callId: ToolCallId('raw-call'),
        content: [{ type: 'text', text: 'raw output' }],
        isError: false,
      }),
      meta: { nested: { count: 2 }, paths: ['a.ts', 'b.ts'] },
    }, { surfaceOp: 'append' })

    const frames = await collected
    expect(frames).toEqual([
      { type: 'event', event: call },
      { type: 'event', event: result },
    ])
    expect((frames[1] as Extract<SessionFollowFrame, { type: 'event' }>).event.data)
      .toMatchObject({ meta: { nested: { count: 2 }, paths: ['a.ts', 'b.ts'] } })
  })

  it('follows live results without rescanning Session history', async () => {
    const { ctx } = await harness()
    const session = ctx.sessions.create(undefined, { meta: { cwd: '/workspace' } })
    const history = new SessionHistoryController(ctx, (observation) => { observation[Symbol.dispose]() })
    const abort = new AbortController()
    const stream = await openFollow(history, session.id, abort.signal)
    const iterator = stream[Symbol.asyncIterator]()

    session.append('tool/call', {
      turn: 1, step: 1, callId: ToolCallId('live-fast'), name: 'term', arguments: '{"cmd":"pwd"}',
    })
    await expect(iterator.next()).resolves.toMatchObject({
      value: { type: 'event', event: { type: 'tool/call', data: { callId: 'live-fast' } } },
    })

    const events = vi.spyOn(session, 'snapshotEvents').mockImplementation(() => {
      throw new Error('live result rescanned Session history')
    })
    try {
      session.append('tool/result', {
        turn: 1, step: 1,
        message: createToolResultMessage({
          callId: ToolCallId('live-fast'),
          content: [{ type: 'text', text: 'ok' }],
          isError: false,
        }),
      }, { surfaceOp: 'append' })
      await expect(iterator.next()).resolves.toMatchObject({
        value: { type: 'event', event: { type: 'tool/result', data: { message: { source: { callId: 'live-fast' } } } } },
      })
    } finally {
      events.mockRestore()
      abort.abort()
      await iterator.next()
      await ctx.fiber.dispose()
    }
  })

  it('serves raw call and result entries without parsing tool arguments', async () => {
    const { ctx } = await harness()
    const remote = createSessionTestRemote(ctx, { defaultModelSelection: () => ({ provider: 'p', model: 'm' }), cwd: '/tmp' })
    const session = ctx.sessions.create(undefined, { meta: { cwd: '/workspace' } })
    const start = session.append('turn/start', { turn: 1 })
    const call = session.append('tool/call', {
      turn: 1, step: 1, callId: ToolCallId('history-call'), name: 'custom', arguments: '{broken',
    })
    const result = session.append('tool/result', {
      turn: 1, step: 1,
      message: createToolResultMessage({
        callId: ToolCallId('history-call'),
        content: [{ type: 'text', text: 'failed raw output' }],
        isError: true,
      }),
      meta: { persisted: true, count: 3 },
    }, { surfaceOp: 'append' })

    const response = await remote.page({
      address: { kind: 'session', sessionId: session.id },
      throughSeq: session.seq - 1,
    })
    expect(response.ok).toBe(true)
    if (!response.ok) throw new Error('unreachable')
    expect(response.value.records).toEqual([
      { type: 'event', event: start },
      { type: 'event', event: call },
      { type: 'event', event: result },
    ])
  })

  it('counts only append-origin messages toward maxMessages and keeps each compaction summary with its replacement', async () => {
    const { ctx } = await harness()
    const remote = createSessionTestRemote(ctx, { defaultModelSelection: () => ({ provider: 'p', model: 'm' }), cwd: '/tmp' })
    const session = ctx.sessions.create(undefined, { meta: { cwd: '/workspace' } })
    session.append('turn/start', { turn: 1 })
    const first = appendUserText(session, 'first prompt')
    appendAssistantText(session, 'first reply', 1)
    const third = appendUserText(session, 'second prompt')
    appendAssistantText(session, 'second reply', 2)
    const shadowed = [...session.surface.nodes]
    const shadowedStart = shadowed[0]
    const shadowedEnd = shadowed.at(-1)
    if (shadowedStart === undefined || shadowedEnd === undefined) {
      throw new Error('expected a non-empty surface')
    }
    // A compaction transaction: a log-only summary record immediately followed by the
    // replacement that shadows the range.
    const summary = appendExtension(session, 'compaction/summary', {
      summary: [{ type: 'text', text: 'summary' }],
      shadowedRange: { start: shadowed[0], end: shadowed.at(-1) },
      shadowedSeqs: shadowed,
      shadowedTokenCount: 0,
      provider: 'p',
      model: 'm',
    })
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: '<context_checkpoint>summary</context_checkpoint>' }],
      source: { kind: 'plugin', plugin: 'compact' },
    }), {
      surfaceOp: { op: 'replace', start: shadowedStart, end: shadowedEnd },
      sourceEventSeqs: [...shadowed, summary.seq],
    })

    const response = await remote.page({
      address: { kind: 'session', sessionId: session.id },
      throughSeq: session.seq - 1,
      maxMessages: 2,
    })
    if (!response.ok) throw new Error('unreachable')
    const page = pageEvents(response.value)
    // Two append-origin messages fill the page even though a replacement copy of
    // the same event type sits in the window: the copy is model-only.
    const messages = page.filter(event => event.type === 'user/message' || event.type === 'assistant/message')
    expect(messages.map(event => event.seq)).toEqual([third.seq, third.seq + 1, third.seq + 3])
    expect(page.some(event => event.seq === first.seq)).toBe(false)
    expect(response.value.hasMore).toBe(true)
    // The range stays contiguous, so the checkpoint's summary record is readable on
    // the same page as the checkpoint itself.
    const summaryIndex = page.findIndex(event => event.seq === summary.seq)
    expect(summaryIndex).toBeGreaterThan(-1)
    expect(page[summaryIndex + 1]?.seq).toBe(summary.seq + 1)
    expect(page.map(event => event.seq)).toEqual(page.map((_event, index) => third.seq + index))
  })

  it('pages forward from an exclusive lower bound, counting only append-origin messages', async () => {
    const { ctx } = await harness()
    const remote = createSessionTestRemote(ctx, { defaultModelSelection: () => ({ provider: 'p', model: 'm' }), cwd: '/tmp' })
    const session = ctx.sessions.create(undefined, { meta: { cwd: '/workspace' } })
    session.append('turn/start', { turn: 1 })
    appendUserText(session, 'first prompt')
    appendAssistantText(session, 'first reply', 1)
    const shadowed = [...session.surface.nodes]
    const shadowedStart = shadowed[0]
    const shadowedEnd = shadowed.at(-1)
    if (shadowedStart === undefined || shadowedEnd === undefined) {
      throw new Error('expected a non-empty surface')
    }
    const summary = appendExtension(session, 'compaction/summary', {
      summary: [{ type: 'text', text: 'summary' }],
      shadowedRange: { start: shadowedStart, end: shadowedEnd },
      shadowedSeqs: shadowed,
      shadowedTokenCount: 0,
      provider: 'p',
      model: 'm',
    })
    const checkpoint = session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: '<context_checkpoint>summary</context_checkpoint>' }],
      source: { kind: 'plugin', plugin: 'compact' },
    }), {
      surfaceOp: { op: 'replace', start: shadowedStart, end: shadowedEnd },
      sourceEventSeqs: [...shadowed, summary.seq],
    })
    const second = appendUserText(session, 'second prompt')
    const reply = appendAssistantText(session, 'second reply', 2)

    const response = await remote.page({
      address: { kind: 'session', sessionId: session.id },
      throughSeq: session.seq - 1,
      afterSeq: shadowedEnd,
      maxMessages: 3,
    })
    if (!response.ok) throw new Error('unreachable')
    expect(pageEvents(response.value).map(event => event.seq))
      .toEqual([summary.seq, checkpoint.seq, second.seq, reply.seq])
    // The log-only summary and the replacement copy are read but not counted, so
    // the two append-origin messages fit the budget and the page reaches the cursor.
    expect(response.value.hasMore).toBe(false)
  })

  it('cuts a forward page after its message budget and continues from where it ended', async () => {
    const { ctx } = await harness()
    const remote = createSessionTestRemote(ctx, { defaultModelSelection: () => ({ provider: 'p', model: 'm' }), cwd: '/tmp' })
    const session = ctx.sessions.create(undefined, { meta: { cwd: '/workspace' } })
    session.append('turn/start', { turn: 1 })
    const first = appendUserText(session, 'first prompt')
    const reply = appendAssistantText(session, 'first reply', 1)
    const second = appendUserText(session, 'second prompt')
    const address = { kind: 'session' as const, sessionId: session.id }

    const cut = await remote.page({
      address,
      throughSeq: session.seq - 1,
      afterSeq: first.seq - 1,
      maxMessages: 1,
    })
    if (!cut.ok) throw new Error('unreachable')
    // The page begins at the event after the bound and ends after the message it
    // counted, so the reply that follows stays for the next read.
    expect(pageEvents(cut.value).map(event => event.seq)).toEqual([first.seq])
    expect(cut.value.hasMore).toBe(true)

    const continued = await remote.page({
      address,
      throughSeq: session.seq - 1,
      afterSeq: first.seq,
      maxMessages: 1,
    })
    if (!continued.ok) throw new Error('unreachable')
    expect(pageEvents(continued.value).map(event => event.seq)).toEqual([reply.seq])
    expect(continued.value.hasMore).toBe(true)

    const rest = await remote.page({
      address,
      throughSeq: session.seq - 1,
      afterSeq: second.seq - 1,
      maxMessages: 1,
    })
    if (!rest.ok) throw new Error('unreachable')
    expect(pageEvents(rest.value).map(event => event.seq)).toEqual([second.seq])
    expect(rest.value.hasMore).toBe(false)
  })

  it('reads an empty forward page when the window already ends at the cursor', async () => {
    const { ctx } = await harness()
    const remote = createSessionTestRemote(ctx, { defaultModelSelection: () => ({ provider: 'p', model: 'm' }), cwd: '/tmp' })
    const session = ctx.sessions.create(undefined, { meta: { cwd: '/workspace' } })
    session.append('turn/start', { turn: 1 })
    appendUserText(session, 'first prompt')
    const reply = appendAssistantText(session, 'first reply', 1)

    const response = await remote.page({
      address: { kind: 'session', sessionId: session.id },
      throughSeq: session.seq - 1,
      afterSeq: reply.seq,
    })
    if (!response.ok) throw new Error('unreachable')
    expect(response.value.records).toEqual([])
    expect(response.value.hasMore).toBe(false)
  })

  it('paginates a message with many provenance sources without variadic argument expansion', async () => {
    const { ctx } = await harness()
    const remote = createSessionTestRemote(ctx, { defaultModelSelection: () => ({ provider: 'p', model: 'm' }), cwd: '/tmp' })
    const session = ctx.sessions.create(undefined, { meta: { cwd: '/workspace' } })
    session.append('turn/start', { turn: 1 })
    const sources = Array.from({ length: 128 }, () => session.append('assistant/chunk', {
      turn: 1,
      step: 1,
      chunk: { type: 'text-delta', index: 0, text: 'x' },
    }).seq)
    const message = session.append('assistant/message', {
      turn: 1,
      step: 1,
      message: createMessage({
        role: 'assistant',
        content: [{ type: 'text', text: 'x'.repeat(sources.length) }],
        source: { kind: 'model', provider: 'p', model: 'm' },
      }),
    }, { surfaceOp: 'append', sourceEventSeqs: sources })

    const scalarMin = Math.min
    const min = vi.spyOn(Math, 'min').mockImplementation((...values) => {
      if (values.length > 2) throw new RangeError('variadic minimum rejected by regression harness')
      return scalarMin(...values)
    })
    try {
      const response = await remote.page({
        address: { kind: 'session', sessionId: session.id },
        throughSeq: message.seq,
        maxMessages: 1,
      })
      if (!response.ok) throw new Error('unreachable')
      expect(pageEvents(response.value).map(event => event.seq)).toEqual([...sources, message.seq])
      expect(response.value.records.filter(record => record.type === 'chunks')).toHaveLength(1)
      expect(response.value.hasMore).toBe(true)
    } finally {
      min.mockRestore()
    }
  })

  it('encodes reasoning and tool-call runs as aligned chunk events', async () => {
    const { ctx } = await harness()
    const remote = createSessionTestRemote(ctx, { defaultModelSelection: () => ({ provider: 'p', model: 'm' }), cwd: '/tmp' })
    const session = ctx.sessions.create(undefined, { meta: { cwd: '/workspace' } })
    const reasoning = [0, 1, 2].map(index => session.append('assistant/chunk', {
      turn: 1,
      step: 1,
      chunk: { type: 'reasoning-delta', index: 0, text: `r${String(index)}` },
    }))
    const callId = ToolCallId('packed-call')
    const toolCall = [0, 1, 2].map(index => session.append('assistant/chunk', {
      turn: 1,
      step: 1,
      chunk: { type: 'tool-call-delta', index: 1, id: callId, argumentsDelta: `a${String(index)}` },
    }))

    const response = await remote.page({
      address: { kind: 'session', sessionId: session.id },
      throughSeq: session.seq - 1,
    })
    if (!response.ok) throw new Error('unreachable')
    expect(response.value.records).toEqual([
      {
        type: 'chunks',
        event: {
          type: 'chunkrow/reasoning-chunks',
          seq: reasoning[0]?.seq,
          time: reasoning[0]?.time,
          data: {
            turn: 1,
            step: 1,
            index: 0,
            dt: reasoning.slice(1).map((event, index) => event.time - (reasoning[index]?.time ?? 0)),
            texts: ['r0', 'r1', 'r2'],
          },
        },
      },
      {
        type: 'chunks',
        event: {
          type: 'chunkrow/tool-call-chunks',
          seq: toolCall[0]?.seq,
          time: toolCall[0]?.time,
          data: {
            turn: 1,
            step: 1,
            index: 1,
            id: callId,
            dt: toolCall.slice(1).map((event, index) => event.time - (toolCall[index]?.time ?? 0)),
            args: ['a0', 'a1', 'a2'],
          },
        },
      },
    ])
    await ctx.fiber.dispose()
  })

  it('follows a result after turn/end without reading the addressed Session log', async () => {
    const { ctx } = await harness()
    const session = ctx.sessions.create(undefined, { meta: { cwd: '/workspace' } })
    const history = new SessionHistoryController(ctx, (observation) => { observation[Symbol.dispose]() })
    const abort = new AbortController()
    const stream = await openFollow(history, session.id, abort.signal)
    const iterator = stream[Symbol.asyncIterator]()

    session.append('turn/start', { turn: 1 })
    await expect(iterator.next()).resolves.toMatchObject({
      value: { type: 'event', event: { type: 'turn/start' } },
    })
    session.append('tool/call', { turn: 1, step: 1, callId: ToolCallId('c-late'), name: 'term', arguments: '{"cmd":"tail"}' })
    await expect(iterator.next()).resolves.toMatchObject({
      value: { type: 'event', event: { type: 'tool/call' } },
    })
    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    await expect(iterator.next()).resolves.toMatchObject({
      value: { type: 'event', event: { type: 'turn/end' } },
    })
    const events = vi.spyOn(session, 'snapshotEvents').mockImplementation(() => {
      throw new Error('live result rescanned Session history')
    })
    try {
      const result = session.append('tool/result', {
        turn: 1, step: 1,
        message: createToolResultMessage({
          callId: ToolCallId('c-late'),
          content: [{ type: 'text', text: 'ok' }],
          isError: false,
        }),
      }, { surfaceOp: 'append' })
      await expect(iterator.next()).resolves.toEqual({
        done: false,
        value: { type: 'event', event: result },
      })
    } finally {
      events.mockRestore()
      abort.abort()
      await iterator.next()
      await ctx.fiber.dispose()
    }
  })
})
