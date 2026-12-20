/** The conversation installs and launches a phone app as the app's own windows do: what it starts, shows and says. */
import type { Context } from '@deepseek-ai/cordis'
import type { ToolDefinition, ToolRunContext } from '@aeven/tools'
import { describe, expect, it, vi } from 'vitest'
import type { PhoneStoreState } from '../src/phone-store.ts'
import { appleApproval, registerPhoneAppTool, type PhoneAppTarget, type PhoneBuildAnswer } from '../src/phone-app-tool.ts'

const AGENT = { id: 'session-1', session: { id: 'session-1' } }

/** The tool over one app; `null` for a folder that holds none. */
function tool(app: { missing?: PhoneAppTarget['missing']; android?: PhoneBuildAnswer; apple?: PhoneStoreState; shown?: boolean } | null = {}) {
  let registered: ToolDefinition | undefined
  let gate: ((exec: unknown, next: () => Promise<unknown>) => Promise<unknown>) | undefined
  const ctx = {
    tools: { register: (definition: ToolDefinition) => { registered = definition } },
    on: (_: string, listener: typeof gate) => { gate = listener; return () => undefined },
  } as unknown as Context
  const target = {
    missing: app?.missing ?? [],
    android: vi.fn(async () => await Promise.resolve(app?.android ?? { build: { state: 'building' }, cloud: true } as const)),
    apple: vi.fn(async () => await Promise.resolve(app?.apple)),
    show: vi.fn(async () => await Promise.resolve(app?.shown ?? true)),
  }
  registerPhoneAppTool(ctx, { find: async () => await Promise.resolve(app === null ? undefined : target) })
  if (registered === undefined || gate === undefined) throw new Error('phone_app was not registered')
  const definition = registered
  const run = async (action: string, platform: string): Promise<string> => await definition.execute(
    { app: 'bite', action, platform }, { agent: AGENT, signal: new AbortController().signal } as unknown as ToolRunContext,
  ) as string
  return { run, target, gate }
}

describe('phone_app', () => {
  it('starts the Android build and opens the Install window, without waiting for the build', async () => {
    const { run, target } = tool()
    const said = await run('install', 'android')
    expect(target.android).toHaveBeenCalledExactlyOnceWith('android', true)
    expect(target.show).toHaveBeenCalledExactlyOnceWith('install', 'android')
    expect(said).toContain('never wait for it')
    expect(said).toContain('The Install window is open beside the chat.')
  })

  it('makes the file for Google Play when it launches there, and names what the store page lacks', async () => {
    const { run, target } = tool({ missing: ['description', 'screenshots'] })
    const said = await run('launch', 'android')
    expect(target.android).toHaveBeenCalledExactlyOnceWith('play', true)
    expect(target.show).toHaveBeenCalledExactlyOnceWith('launch', 'android')
    expect(said).toContain('still needs a description, two screenshots')
  })

  it('builds nothing for an app without an icon', async () => {
    const { run, target } = tool({ missing: ['icon'] })
    await expect(run('install', 'android')).rejects.toThrow('has no icon yet')
    expect(target.android).not.toHaveBeenCalled()
    expect(target.show).not.toHaveBeenCalled()
  })

  it.each([
    [{ step: 'key' }, 'Never ask for it in the chat'], [{ step: 'record', identifier: 'app.aeven.bite' }, 'bundle ID app.aeven.bite'],
    [{ step: 'no-mac' }, 'on a Mac only'], [{ step: 'failed', detail: 'No profiles.' }, 'No profiles.'],
    [{ step: 'building' }, 'goes to TestFlight'],
  ] as const)('tells what Apple needs next: %o', async (apple, words) => {
    const { run, target } = tool({ apple })
    expect(await run('install', 'ios')).toContain(words)
    expect(target.apple).toHaveBeenCalledExactlyOnceWith(true)
  })

  it('only looks when asked how it stands', async () => {
    const { run, target } = tool({ android: { build: { state: 'ready', url: 'https://x/bite.apk', qr: '<svg/>', until: 1 }, cloud: true }, apple: { step: 'start' } })
    expect(await run('status', 'android')).toContain('https://x/bite.apk')
    expect(target.android.mock.calls).toEqual([['android', false], ['play', false]])
    await run('status', 'ios')
    expect(target.apple).toHaveBeenCalledExactlyOnceWith(false)
    expect(target.show).not.toHaveBeenCalled()
  })

  it('says where to find the window when no page shows the chat, and refuses a folder without a phone app', async () => {
    expect(await tool({ shown: false }).run('install', 'android')).toContain('No window shows this chat')
    await expect(tool(null).run('install', 'android')).rejects.toThrow('holds no phone app')
  })

  it('asks the person before it sends an app to Apple, and for nothing else', async () => {
    const { gate } = tool()
    const asked = async (args: object) => await gate({ name: 'phone_app', arguments: args }, () => Promise.resolve({ kind: 'allow' }))
    expect(await asked({ app: 'bite', action: 'launch', platform: 'ios' })).toEqual({
      kind: 'ask', reason: 'Build the app "bite" for iPhone and send it to your App Store Connect.',
    })
    expect(await asked({ app: 'bite', action: 'launch', platform: 'android' })).toEqual({ kind: 'allow' })
    expect(appleApproval({ app: 'bite', action: 'status', platform: 'ios' })).toBeUndefined()
    expect(await gate({ name: 'phone_app', arguments: { platform: 'ios' } }, () => Promise.resolve({ kind: 'deny', reason: 'no' }))).toEqual({ kind: 'deny', reason: 'no' })
  })
})
