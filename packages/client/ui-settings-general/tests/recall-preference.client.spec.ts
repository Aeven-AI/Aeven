import { describe, expect, it, vi } from 'vitest'
import type { SettingsScope } from '@aeven/client-ui-settings/client'
import type { MemoryRecallSettings } from '../src/recall-settings.ts'
import { RecallPreferencePolicy } from '../src/client/recall-preference.ts'

/** A settings scope holding one stored section, notifying its subscribers on change. */
function scope(value: MemoryRecallSettings | undefined) {
  const listeners = new Set<() => void>()
  let current = value
  const set = vi.fn((_field: keyof MemoryRecallSettings, _value: boolean) => Promise.resolve())
  const host = {
    getSnapshot: () => ({ value: current }),
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    set,
  } as unknown as SettingsScope<MemoryRecallSettings>
  const store = (next: MemoryRecallSettings) => { current = next; for (const listener of listeners) listener() }
  return { host, set, store }
}

describe('a recall preference', () => {
  it('keeps the account\'s own memory in shared projects apart from the relevance judgment', () => {
    const { host, set, store } = scope({ judge: true, sharedProjects: false })
    const judge = new RecallPreferencePolicy(host, 'judge')
    const shared = new RecallPreferencePolicy(host, 'sharedProjects')
    expect(judge.enabled.getSnapshot()).toBe(true)
    expect(shared.enabled.getSnapshot()).toBe(false)

    shared.setEnabled(true)
    expect(set).toHaveBeenCalledWith('sharedProjects', true)
    expect(set).toHaveBeenCalledTimes(1)
    store({ judge: false, sharedProjects: true })
    expect(judge.enabled.getSnapshot()).toBe(false)
    expect(shared.enabled.getSnapshot()).toBe(true)
  })

  it('stays off until the Host answers', () => {
    expect(new RecallPreferencePolicy(scope(undefined).host, 'sharedProjects').enabled.getSnapshot()).toBe(false)
  })
})
