/** The question a device tool asks while model access is off, and the tool that gives access up. */
import { describe, expect, it, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import type { ToolDefinition } from '@aeven/tools'
import type { AskUserQuestionAnswer } from '@aeven/user-questions'
import { ACCESS_QUESTION, apply } from '../src/index.ts'

/**
 * Mount the tools over a device service that records its consent.
 * @param reply - what the user answers, or undefined where nobody can be asked.
 * @param status - the device service's status.
 * @returns the consent, the recorded calls and a runner by tool name.
 */
function mount(reply: AskUserQuestionAnswer | undefined, status = 'ready') {
  const consent = { status, agentAccessEnabled: false }
  const configure = vi.fn((change: { agentAccessEnabled: boolean }) => {
    Object.assign(consent, change)
    return Promise.resolve(consent)
  })
  const list = vi.fn(() => Promise.resolve({ hosts: [], devices: [], hostStates: {} }))
  const ask = vi.fn(() => Promise.resolve(reply))
  const services: Record<string, unknown> = {
    devices: { snapshot: () => consent, configure, list, sessionsFor: () => [] },
    userQuestions: reply === undefined ? undefined : { ask },
  }
  const tools = new Map<string, ToolDefinition>()
  apply({
    get: (name: string) => services[name],
    tools: { register: (tool: ToolDefinition) => tools.set(tool.name, tool) },
  } as unknown as Context)
  const run = async (name: string): Promise<unknown> => {
    const exec = { agent: { id: 'agent' }, signal: new AbortController().signal }
    return await tools.get(name)?.execute({}, exec as unknown as Parameters<ToolDefinition['execute']>[1])
  }
  return { consent, configure, list, ask, run }
}

/** An answer to the access question. */
function answer(selected: string[], custom?: string): AskUserQuestionAnswer {
  return { answers: [{ id: ACCESS_QUESTION.id, selected, ...custom === undefined ? {} : { custom } }] }
}

describe('device access', () => {
  it('is asked once, stays allowed, and is asked again after it was given up', async () => {
    const { consent, ask, list, run } = mount(answer(['Allow']))
    await run('device_list')
    await run('device_list')
    expect(ask).toHaveBeenCalledOnce()
    expect(list).toHaveBeenCalledTimes(2)
    await run('device_revoke_access')
    expect(consent.agentAccessEnabled).toBe(false)
    await run('device_list')
    expect(ask).toHaveBeenCalledTimes(2)
  })

  it.each([
    ['a refusal', answer(['Not now'])],
    ['a typed answer, even one that reads Allow', answer([], 'Allow')],
    ['no answer', { answers: [] }],
    ['nobody to ask', undefined],
  ])('is not granted by %s', async (_case, reply) => {
    const { configure, list, run } = mount(reply)
    for (const name of ['device_list', 'device_open', 'device_screenshot', 'device_close']) {
      await expect(run(name)).rejects.toMatchObject({ code: 'DEVICE_NO_ACCESS' })
    }
    expect(configure).not.toHaveBeenCalled()
    expect(list).not.toHaveBeenCalled()
  })

  it('is not asked for while device support is off', async () => {
    const { ask, run } = mount(answer(['Allow']), 'disabled')
    await expect(run('device_list')).rejects.toMatchObject({ code: 'DEVICE_DISABLED' })
    expect(ask).not.toHaveBeenCalled()
  })
})
