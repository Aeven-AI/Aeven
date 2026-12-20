import type { Context } from '@deepseek-ai/cordis'
import type { Session } from '@aeven/session'
import type { ToolDefinition, ToolRunContext } from '@aeven/tools'
import { describe, expect, it, vi } from 'vitest'
import { type AppPublishOutcome, pollRefusal, pollsPublishedSite, publishApproval, registerAppPublishTool } from '../src/publish-tool.ts'

const SESSION = { id: 'session-1' } as unknown as Session

/** The `publish_app` tool registered with an update that answers `outcome`, and that update. */
function tool(outcome: AppPublishOutcome) {
  let registered: ToolDefinition | undefined
  const ctx = {
    tools: { register: (definition: ToolDefinition) => { registered = definition } },
    on: () => () => undefined,
  } as unknown as Context
  const update = vi.fn(async () => await Promise.resolve(outcome))
  registerAppPublishTool(ctx, { update, publishedHosts: () => [] })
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

describe('a call that waits for a published site to change', () => {
  const HOSTS = ['zenwax.aeven.app']

  it('is refused before it runs, as the ZenWax build check that polled the live site for minutes', async () => {
    let gate: ((exec: unknown, next: () => Promise<unknown>) => Promise<unknown>) | undefined
    const ctx = {
      tools: { register: () => undefined },
      on: (name: string, listener: typeof gate) => { if (name === 'tools/pre-execute') gate = listener; return () => undefined },
    } as unknown as Context
    registerAppPublishTool(ctx, { update: vi.fn(), publishedHosts: () => HOSTS })
    const command = "for i in $(seq 1 60); do live=$(curl -fsS https://zenwax.aeven.app/admin | grep -oE 'index-[^\"]+'); sleep 8; done"
    const next = vi.fn(async () => await Promise.resolve({ kind: 'allow' }))

    expect(await gate?.({ name: 'bash', arguments: { command }, agent: { session: { id: 'session-1' } } }, next))
      .toEqual({ kind: 'deny', reason: pollRefusal('zenwax.aeven.app') })
    expect(next).not.toHaveBeenCalled()
  })

  it('lets a single look at the site and a wait on another address through', () => {
    expect(pollsPublishedSite({ command: 'curl -fsS https://zenwax.aeven.app/' }, HOSTS)).toBeUndefined()
    expect(pollsPublishedSite({ command: 'until curl -fsS http://127.0.0.1:5173/; do sleep 1; done' }, HOSTS)).toBeUndefined()
    expect(pollsPublishedSite({ command: 'while true; do curl https://ZENWAX.aeven.app; sleep 5; done' }, HOSTS)).toBe('zenwax.aeven.app')
  })

  it('knows a wait however its words are written', () => {
    expect(pollsPublishedSite({ code: "setTimeout(() => fetch('https://zenwax.aeven.app/'), 5000)" }, HOSTS)).toBe('zenwax.aeven.app')
    expect(pollsPublishedSite({ code: "setInterval(() => fetch('https://zenwax.aeven.app/'), 5000)" }, HOSTS)).toBe('zenwax.aeven.app')
    expect(pollsPublishedSite({ command: 'Start-Sleep 5; iwr https://zenwax.aeven.app/' }, HOSTS)).toBe('zenwax.aeven.app')
  })
})

describe('a publish_app call', () => {
  /** The tool's pre-execute gate, registered for a conversation with no published site. */
  function gate(): (exec: unknown, next: () => Promise<unknown>) => Promise<unknown> {
    let listener: ((exec: unknown, next: () => Promise<unknown>) => Promise<unknown>) | undefined
    const ctx = {
      tools: { register: () => undefined },
      on: (name: string, registered: typeof listener) => { if (name === 'tools/pre-execute') listener = registered; return () => undefined },
    } as unknown as Context
    registerAppPublishTool(ctx, { update: vi.fn(), publishedHosts: () => [] })
    if (listener === undefined) throw new Error('publish_app registered no pre-execute gate')
    return listener
  }
  const call = { name: 'publish_app', arguments: { app: 'zenwax' }, agent: { session: { id: 'session-1' } } }

  it('asks the person before it publishes, as the ZenWax turn that published to check its change in the preview', async () => {
    const next = vi.fn(async () => await Promise.resolve({ kind: 'allow' }))

    expect(await gate()(call, next)).toEqual({
      kind: 'ask',
      reason: 'Publish the app "zenwax": everyone who opens its address sees this version.',
      visibleToOthers: true,
    })
    expect(publishApproval({ app: 'zenwax' })).toMatchObject({ kind: 'ask', visibleToOthers: true })
  })

  it('keeps an earlier refusal, and asks nothing for other tools', async () => {
    const deny = { kind: 'deny', reason: 'plan mode' }
    expect(await gate()(call, async () => await Promise.resolve(deny))).toBe(deny)
    const allow = { kind: 'allow' }
    expect(await gate()({ ...call, name: 'bash' }, async () => await Promise.resolve(allow))).toBe(allow)
  })
})
