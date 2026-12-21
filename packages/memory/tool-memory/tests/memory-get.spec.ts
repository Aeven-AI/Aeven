/**
 * `memory_get` returns a learned procedure's full steps up to `procedureMaxChars`, since recall delivers a procedure
 * condensed and the agent reads it whole before doing that kind of task; any other memory stays within
 * `resultMaxChars`.
 */
import { describe, expect, it } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { LEARNED_PROCEDURE_PREFIX, MEMORY_TOOL } from '@aeven/memory'
import type { ToolDefinition, ToolRunContext } from '@aeven/tools'
import { apply, type Config } from '../src/index.ts'

const CONFIG: Config = {
  resultMaxChars: 1_200,
  procedureMaxChars: 24_000,
  searchTimeoutMs: 3_000,
  bulkMaxFacts: 500,
  listTextMaxChars: 300,
  listDefaultLimit: 100,
  listMaxLimit: 200,
}

/** Read one memory whose detail has `title` and `body` through `memory_get`. */
async function get(title: string, body: string): Promise<string> {
  const tools: ToolDefinition[] = []
  const ctx = {
    effect: (setup: () => unknown) => setup(),
    memory: {
      whileActive: (setup: () => () => void) => setup(),
      detail: () => Promise.resolve({ title, body, facts: {} }),
    },
    tools: {
      register: (tool: ToolDefinition) => {
        tools.push(tool)
        return () => {}
      },
    },
  } as unknown as Context
  apply(ctx, CONFIG)
  const tool = tools.find(candidate => candidate.name === MEMORY_TOOL.get)
  const agent = {
    session: { id: 'session-1', header: { owner: 'owner-1' }, requestHeader: () => undefined },
    options: {},
  }
  const result = await tool?.execute({ id: 'tr_1' }, { agent, signal: new AbortController().signal } as unknown as ToolRunContext) as { body: string }
  return result.body
}

describe('reading a memory in full', () => {
  it('returns a learned procedure\'s full steps', async () => {
    const steps = `Steps: ${'attach the video, wait for processing. '.repeat(250)}`
    expect(await get(`${LEARNED_PROCEDURE_PREFIX} linkedin-post: Post on LinkedIn.`, steps)).toBe(steps)
  })

  it('clips a learned procedure at procedureMaxChars', async () => {
    const body = await get(`${LEARNED_PROCEDURE_PREFIX} linkedin-post: Post on LinkedIn.`, 'x'.repeat(30_000))
    expect(body).toHaveLength(24_000)
  })

  it('clips any other memory at resultMaxChars', async () => {
    const body = await get('Earlier task', 'x'.repeat(5_000))
    expect(body).toHaveLength(1_200)
  })
})
