import type { Context } from '@deepseek-ai/cordis'
import type { Session } from '@aeven/session'
import type { ToolDefinition, ToolRunContext } from '@aeven/tools'
import { describe, expect, it, vi } from 'vitest'
import { type AppPublishOutcome, registerAppPublishTool } from '../src/publish-tool.ts'

const SESSION = { id: 'session-1' } as unknown as Session

/** The `publish_app` tool registered with an update that answers `outcome`, and that update. */
function tool(outcome: AppPublishOutcome) {
  let registered: ToolDefinition | undefined
  const ctx = { tools: { register: (definition: ToolDefinition) => { registered = definition } } } as unknown as Context
  const update = vi.fn(async () => await Promise.resolve(outcome))
  registerAppPublishTool(ctx, { update })
  if (registered === undefined) throw new Error('publish_app was not registered')
  const definition = registered
  const run = async (args: unknown): Promise<unknown> =>
    await definition.execute(args, { agent: { session: SESSION }, signal: new AbortController().signal } as unknown as ToolRunContext)
  return { definition, update, run }
}

describe('publish_app', () => {
  it('updates the published app the model names and answers where visitors read it', async () => {
    const { definition, update, run } = tool({ kind: 'updated', url: 'https://zenwax.aeven.app/' })

    expect(definition.name).toBe('publish_app')
    expect(await run({ app: 'zenwax' })).toBe('The app is updated: visitors see its current version at https://zenwax.aeven.app/')
    expect(update).toHaveBeenCalledWith(SESSION, 'zenwax', expect.any(AbortSignal))
  })

  it('publishes nothing for an app the person never published, and says the first publish is theirs', async () => {
    const { run } = tool({ kind: 'not-published' })

    expect(await run({ app: 'zenwax' })).toMatch(/^The app is not published, so nothing changed\. The person publishes it the first time/)
  })

  it('fails the call with the reason a publish was refused', async () => {
    const { run } = tool({ kind: 'refused', reason: 'the project did not build' })

    await expect(run({ app: 'zenwax' })).rejects.toThrow('the app was not updated: the project did not build')
  })

  it('refuses a call without the app folder before updating anything', async () => {
    const { update, run } = tool({ kind: 'updated', url: 'https://zenwax.aeven.app/' })

    await expect(run({})).rejects.toThrow()
    expect(update).not.toHaveBeenCalled()
  })
})
