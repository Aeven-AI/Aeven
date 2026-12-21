/**
 * Learning into long-term memory keeps what was learned: a replaced procedure is archived as a revision that names
 * its replacement, a procedure whose stored text lost its middle is never rewritten from that text but repaired, and
 * a procedure is never stored past `procedureMaxChars`; work that would grow one past it is learned as its variant.
 * Merging follows the same rules: members are archived as revisions of the merge, and a clipped member or a merge
 * past the limit is left out.
 */
import { describe, expect, it, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import type { GenerateOptions, StreamChunk } from '@aeven/llm'
import type { LearnedProcedure, MemoryItemId, ProcedureStatus } from '@aeven/memory'
import type { SessionId } from '@aeven/session'
import type { CompletedWork } from '../src/executions.ts'
import { CapabilityLearner, type LearnerConfig } from '../src/learner.ts'

const MAX = 2_000

const CONFIG: LearnerConfig = {
  retries: 0,
  retryDelayMs: 1,
  minSteps: 1,
  timeoutMs: 5_000,
  maxOutputTokens: 4_000,
  maxInputTokens: 100_000,
  candidateTtlDays: 30,
  procedureMaxChars: MAX,
  keptRevisions: 3,
  store: 'memory',
  consolidateAbove: 0,
  maintenanceTtlMs: 180_000,
  maintenanceRenewMs: 60_000,
}

const WORK: CompletedWork = {
  sessionId: 'session-1',
  turn: 1,
  request: 'post this video on linkedin',
  answer: 'Posted the video.',
  steps: [{ name: 'browser_click', input: '{}', output: 'ok', failed: false, calledAt: 0, answeredAt: 1 }],
  startedAt: 0,
  endedAt: 2,
  endReason: 'completed',
  loaded: [],
}

function stored(id: string, name: string, content: string, status: ProcedureStatus = 'active'): LearnedProcedure {
  return {
    id: id as MemoryItemId,
    name,
    description: `How to do ${name}.`,
    summary: `${name} in short`,
    content,
    domain: 'world',
    time: 1,
    sessionId: 'old-session' as SessionId,
    status,
  }
}

function decision(name: string, content: string): string {
  return JSON.stringify({ decision: 'update', name, description: `How to do ${name}.`, domain: 'world', summary: `${name} in short`, content })
}

/** A memory service over an in-memory list of procedures, and a model that answers each call with `answer`. */
function context(procedures: LearnedProcedure[], answer: (system: string, text: string) => string) {
  const sent: GenerateOptions[] = []
  const forgotten: string[] = []
  let next = 0
  const memory = {
    procedures: () => Promise.resolve([...procedures].sort((a, b) => b.time - a.time)),
    rememberProcedure: (request: { text: string; summary: string; status: ProcedureStatus }) => {
      const [, name = '', description = '', content = ''] = /^Learned procedure ([a-z0-9-]+): ([^\n]*)\n\n([\s\S]*)$/.exec(request.text) ?? []
      const id = `new-${++next}` as MemoryItemId
      procedures.push({ ...stored(id, name, content, request.status), description, summary: request.summary, time: 10 + next })
      return Promise.resolve(id)
    },
    setProcedureStatus: (request: { id: MemoryItemId; status: ProcedureStatus; replacedBy?: MemoryItemId }) => {
      const index = procedures.findIndex(procedure => procedure.id === request.id)
      const found = procedures[index]
      if (found === undefined) return Promise.resolve(false)
      const replacedBy = request.replacedBy === undefined ? {} : { replacedBy: request.replacedBy }
      procedures[index] = { ...found, status: request.status, ...replacedBy }
      return Promise.resolve(true)
    },
    forget: (request: { id: MemoryItemId }) => {
      forgotten.push(request.id)
      procedures.splice(procedures.findIndex(procedure => procedure.id === request.id), 1)
      return Promise.resolve(true)
    },
    shipped: () => [],
    recall: () => Promise.resolve({ hits: [] }),
    turnDomain: () => Promise.resolve(undefined),
  }
  const ctx = {
    logger: () => ({ info: () => {}, warn: () => {}, debug: () => {}, error: () => {} }),
    get: (name: string) => (name === 'memory' ? memory : undefined),
    memory,
    llm: {
      stream: (options: GenerateOptions): AsyncIterable<StreamChunk> => {
        sent.push(options)
        const text = options.messages.flatMap(message => message.content.map(block => block.type === 'text' ? block.text : '')).join('')
        const reply = answer(options.system ?? '', text)
        return (async function* generate(): AsyncGenerator<StreamChunk> {
          yield { type: 'block-end', index: 0, block: { type: 'text', text: reply } }
        })()
      },
    },
  } as unknown as Context
  return { ctx, sent, forgotten }
}

/** Merge the newest procedures of `members` as one kind of task, as consolidation does. */
async function merge(ctx: Context, members: string[]): Promise<void> {
  const learner = new CapabilityLearner(ctx, CONFIG)
  const recent = { owner: 'owner-1', route: { provider: 'provider', model: 'model' }, work: WORK }
  await (learner as unknown as { mergeGroup(recent: unknown, group: unknown): Promise<void> }).mergeGroup(recent, { name: 'linkedin', members })
  learner.dispose()
}

async function learn(ctx: Context): Promise<CapabilityLearner> {
  const learner = new CapabilityLearner(ctx, CONFIG)
  learner.offer('owner-1', { provider: 'provider', model: 'model' }, WORK)
  learner.next(WORK.sessionId, { kind: 'reply', text: 'Great, thanks.' })
  await learner.settle(WORK.sessionId)
  return learner
}

describe('learning into memory', () => {
  it('archives the procedure an update replaces, naming the update, instead of forgetting it', async () => {
    const procedures = [stored('old', 'linkedin-post', 'Steps: open the composer, write, post.')]
    const { ctx, forgotten } = context(procedures, () => decision('linkedin-post', 'Steps: open the composer, write, attach media, post.'))
    ;(await learn(ctx)).dispose()
    expect(forgotten).toEqual([])
    expect(procedures.find(procedure => procedure.id === 'old')).toMatchObject({ status: 'archived', replacedBy: 'new-1' })
    expect(procedures.find(procedure => procedure.id === 'new-1')).toMatchObject({ name: 'linkedin-post', status: 'active' })
  })

  it('never rewrites a procedure from a clipped text, and repairs it from what survived', async () => {
    const clipped = 'Steps: open the composer\n\n…[truncated]…\n\nRecovery: retry the upload.'
    const procedures = [stored('old', 'linkedin-post', clipped)]
    const { ctx } = context(procedures, system => system.includes('lost the middle')
      ? decision('linkedin-post', 'Steps: open the composer. The steps after it have to be worked out next time.\nRecovery: retry the upload.')
      : decision('linkedin-post', 'Steps: rewritten from the clipped text.'))
    const learner = await learn(ctx)
    await vi.waitFor(() => { expect(procedures.find(procedure => procedure.id === 'old')?.status).toBe('archived') })
    learner.dispose()
    expect(procedures.map(procedure => procedure.content)).not.toContain('Steps: rewritten from the clipped text.')
    expect(procedures.find(procedure => procedure.id === 'old')?.replacedBy).toBe('new-1')
    expect(procedures.find(procedure => procedure.id === 'new-1')?.content).toContain('worked out next time')
  })

  it('learns the variant instead when an update would pass the size limit, leaving the procedure as it is', async () => {
    const procedures = [stored('old', 'linkedin-post', 'Steps: open the composer, write, post.')]
    const { ctx, sent } = context(procedures, (_system, text) => text.includes('<refused>')
      ? JSON.stringify({ decision: 'create', name: 'linkedin-post-video', description: 'Post a video.', domain: 'world', summary: 'video in short', content: 'Steps: attach the video, wait for processing, post.' })
      : decision('linkedin-post', `Steps: ${'every variant in detail. '.repeat(200)}`))
    ;(await learn(ctx)).dispose()
    expect(sent).toHaveLength(2)
    expect(procedures.find(procedure => procedure.id === 'old')).toMatchObject({ status: 'active', content: 'Steps: open the composer, write, post.' })
    expect(procedures.find(procedure => procedure.name === 'linkedin-post-video')).toMatchObject({ status: 'candidate' })
  })

  it('stores nothing when the procedure is still too long', async () => {
    const procedures = [stored('old', 'linkedin-post', 'Steps: open the composer, write, post.')]
    const { ctx } = context(procedures, () => decision('linkedin-post', `Steps: ${'every variant in detail. '.repeat(200)}`))
    ;(await learn(ctx)).dispose()
    expect(procedures).toHaveLength(1)
  })

  it('keeps the newest revisions of a name and forgets older ones', async () => {
    const revision = (id: string, time: number): LearnedProcedure => ({ ...stored(id, 'linkedin-post', `Steps: revision ${id}.`, 'archived'), time, replacedBy: 'later' as MemoryItemId })
    const procedures = [revision('r1', 1), revision('r2', 2), revision('r3', 3), { ...stored('old', 'linkedin-post', 'Steps: open the composer, write, post.'), time: 4 }]
    const { ctx, forgotten } = context(procedures, () => decision('linkedin-post', 'Steps: open the composer, write, attach media, post.'))
    ;(await learn(ctx)).dispose()
    expect(forgotten).toEqual(['r1'])
    expect(procedures.filter(procedure => procedure.status === 'archived').map(procedure => procedure.id)).toEqual(['r2', 'r3', 'old'])
  })
})

describe('merging procedures of one kind of task', () => {
  const merged = JSON.stringify({ decision: 'create', name: 'linkedin', description: 'Post on LinkedIn.', domain: 'world', summary: 'linkedin in short', content: 'Steps: open the composer; for a video, wait for processing; post.' })

  it('archives the members as revisions of the merge, which keeps a proven member\'s status', async () => {
    const procedures = [{ ...stored('text', 'linkedin-post', 'Steps: write, post.'), time: 2 }, { ...stored('video', 'linkedin-video', 'Steps: attach, wait, post.', 'candidate'), time: 1 }]
    const { ctx, forgotten } = context(procedures, () => merged)
    await merge(ctx, ['linkedin-post', 'linkedin-video'])
    expect(forgotten).toEqual([])
    expect(procedures.filter(procedure => procedure.id !== 'new-1').map(procedure => [procedure.id, procedure.status, procedure.replacedBy])).toEqual([['text', 'archived', 'new-1'], ['video', 'archived', 'new-1']])
    expect(procedures.find(procedure => procedure.id === 'new-1')).toMatchObject({ name: 'linkedin', status: 'active' })
  })

  it('leaves a clipped member out of the merge and in place', async () => {
    const clipped = 'Steps: attach\n\n…[truncated]…\n\nRecovery: retry.'
    const procedures = [
      { ...stored('text', 'linkedin-post', 'Steps: write, post.'), time: 3 },
      { ...stored('image', 'linkedin-image', 'Steps: attach the image, post.'), time: 2 },
      { ...stored('video', 'linkedin-video', clipped), time: 1 },
    ]
    const { ctx, sent } = context(procedures, () => merged)
    await merge(ctx, ['linkedin-post', 'linkedin-image', 'linkedin-video'])
    const text = sent[0]?.messages.flatMap(message => message.content.map(block => block.type === 'text' ? block.text : '')).join('') ?? ''
    expect(text).not.toContain('…[truncated]…')
    expect(procedures.find(procedure => procedure.id === 'video')).toMatchObject({ status: 'active', content: clipped })
    expect(procedures.find(procedure => procedure.id === 'text')?.replacedBy).toBe('new-1')
  })

  it('makes no merge that would pass the size limit', async () => {
    const procedures = [{ ...stored('text', 'linkedin-post', 'Steps: write, post.'), time: 2 }, { ...stored('video', 'linkedin-video', 'Steps: attach, wait, post.'), time: 1 }]
    const { ctx } = context(procedures, () => decision('linkedin', `Steps: ${'every variant in detail. '.repeat(200)}`))
    await merge(ctx, ['linkedin-post', 'linkedin-video'])
    expect(procedures.map(procedure => [procedure.id, procedure.status])).toEqual([['text', 'active'], ['video', 'active']])
  })
})
