// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { bindSnapshotSelector, makeTranslate } from '@aeven/client-test-runtime'
import { createSnapshotStore } from '@aeven/client-store'
import type { SettingsScope, SettingsScopeSnapshot } from '@aeven/client-ui-settings/client'
import { NextPromptPolicy, type NextPromptSettings } from '../src/client/input/next-prompt.ts'
import { NextPromptRow, type NextPromptRowProps } from '../src/client/settings/NextPromptRow.tsx'
import { en } from '../src/client/locales.ts'

afterEach(cleanup)

/** An account section whose value the test sets. */
function scope() {
  const store = createSnapshotStore({ value: undefined } as unknown as SettingsScopeSnapshot<NextPromptSettings>)
  const set = vi.fn(() => Promise.resolve())
  const host = { ...store, set } as unknown as SettingsScope<NextPromptSettings>
  const arrive = (enabled: boolean) => { store.set({ value: { enabled } } as unknown as SettingsScopeSnapshot<NextPromptSettings>) }
  return { host, set, arrive }
}

describe('suggested next message preference', () => {
  it('is on until the account says otherwise, and follows the account without writing back', () => {
    const { host, set, arrive } = scope()
    const policy = new NextPromptPolicy(host)
    expect(policy.enabled.getSnapshot()).toBe(true)
    arrive(false)
    expect(policy.enabled.getSnapshot()).toBe(false)
    expect(set).not.toHaveBeenCalled()
  })

  it('the Settings switch stores the choice for the account', () => {
    const { host, set } = scope()
    const policy = new NextPromptPolicy(host)
    const props = {
      useNextPromptEnabled: bindSnapshotSelector(policy.enabled),
      setNextPromptEnabled: (enabled: boolean) => { policy.setEnabled(enabled) },
      t: makeTranslate(en),
    } as unknown as NextPromptRowProps
    render(<NextPromptRow {...props} />)
    const toggle = screen.getByRole('switch', { name: 'Suggestions' })
    expect(toggle.getAttribute('aria-checked')).toBe('true')
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    expect(set).toHaveBeenCalledExactlyOnceWith('enabled', false)
  })
})
