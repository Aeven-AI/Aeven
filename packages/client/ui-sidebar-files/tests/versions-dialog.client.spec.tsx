// @vitest-environment jsdom
/**
 * The Earlier versions dialog over a stand-in Host: a file's versions by day, the changes since the chosen one and its
 * restore; an app's changed files with their counts, its restore, and the error dialog a refused restore opens.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { ClientRemote } from '@aeven/api-remotes/client'
import type { TranslateNS } from '@aeven/client-ui-slots'
import { AppVersionsDialog, HistoryDialog } from '../src/client/VersionsDialog.tsx'
import { en } from '../src/client/locales.ts'

/** The pane's dictionary, with `{name}` placeholders filled. */
const t = ((key: keyof typeof en, params?: Record<string, unknown>) =>
  en[key].replace(/\{(\w+)\}/g, (match, name: string) => (params !== undefined && name in params ? String(params[name]) : match))) as TranslateNS<'sidebarFiles'>

const NEWER = 'a'.repeat(64)
const OLDER = 'b'.repeat(64)
/** Noon, so that neither version falls on another day than its own in any time zone. */
const noon = (daysAgo: number): number => {
  const now = new Date()
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() - daysAgo, 12).getTime()
}
const ENTRIES = [
  { version: NEWER, at: noon(0), by: 'agent' },
  { version: OLDER, at: noon(1), by: 'editor' },
]

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  Object.assign(Element.prototype, { scrollIntoView: () => {} })
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('a file\'s earlier versions', () => {
  const TEXTS: Record<string, string> = { [NEWER]: 'one\ntwo\n', [OLDER]: 'one\nzero\n' }

  function mount(writable = true) {
    const onRestore = vi.fn()
    const remote = {
      workspaceFiles: {
        fileHistory: () => Promise.resolve({ ok: true, value: { available: true, entries: ENTRIES } }),
        historyVersion: (_session: string, _path: string, version: string) =>
          Promise.resolve({ ok: true, value: { text: TEXTS[version] } }),
      },
    } as unknown as ClientRemote
    render(
      <HistoryDialog
        sessionId="session-1" path="notes.txt" name="notes.txt" current={'one\ntwo\n'} prefer="latest" writable={writable}
        remote={remote} t={t} onClose={() => {}} onRestore={onRestore}
      />,
    )
    return { onRestore }
  }

  it('groups the versions by day and restores the text of the chosen one', async () => {
    const { onRestore } = mount()
    const today = await screen.findByRole('list', { name: 'Today' })
    const yesterday = screen.getByRole('list', { name: 'Yesterday' })
    expect(within(today).getByRole('button', { name: /Before Æven’s edit/ }).getAttribute('aria-pressed')).toBe('true')
    // The newest version holds the text the file has now.
    await screen.findByText(t('history.same'))

    fireEvent.click(within(yesterday).getByRole('button', { name: /Before your edit/ }))
    const changes = await screen.findByRole('region', { name: 'notes.txt' })
    expect(changes.querySelector('.cm-deletedLine')?.textContent).toBe('zero')
    expect(changes.querySelector('.cm-changedLine')?.textContent).toBe('two')
    fireEvent.click(screen.getByRole('button', { name: 'Restore this version' }))
    expect(onRestore).toHaveBeenCalledExactlyOnceWith('one\nzero\n')
  })

  it.each([
    ['refuses', () => Promise.resolve({ ok: false, error: { code: 'workspace-file/not-found', message: 'missing' } })],
    ['is gone during', () => Promise.reject(new Error('the connection closed'))],
  ])('opens the error dialog where the Host %s the read, and reads the version again once it is chosen again', async (_, failed) => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    let fails = true
    const onClose = vi.fn()
    const remote = {
      workspaceFiles: {
        fileHistory: () => Promise.resolve({ ok: true, value: { available: true, entries: ENTRIES } }),
        historyVersion: () => fails ? failed() : Promise.resolve({ ok: true, value: { text: 'one\nzero\n' } }),
      },
    } as unknown as ClientRemote
    render(
      <HistoryDialog
        sessionId="session-1" path="notes.txt" name="notes.txt" current={'one\ntwo\n'} prefer="latest" writable
        remote={remote} t={t} onClose={onClose} onRestore={() => {}}
      />,
    )
    const problem = await screen.findByText(t('publish.failed'))
    expect(problem.closest('[role="dialog"], [role="alertdialog"]')).not.toBeNull()
    expect(screen.queryByRole('status', { name: t('history.loading') })).toBeNull()
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => { expect(screen.queryByText(t('publish.failed'))).toBeNull() })
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Restore this version' })).toHaveProperty('disabled', true)
    fails = false
    fireEvent.click(screen.getByRole('button', { name: /Before Æven’s edit/ }))
    expect(await screen.findByRole('region', { name: 'notes.txt' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Restore this version' })).toHaveProperty('disabled', false)
  })

  it('offers no restore for a file that cannot be written', async () => {
    mount(false)
    await screen.findByRole('list', { name: 'Today' })
    expect(screen.queryByRole('button', { name: 'Restore this version' })).toBeNull()
  })
})

describe('an app\'s earlier versions', () => {
  /** Stand in for the Host's version routes; `restores` is whether it accepts a restore. */
  function mount(restores: boolean, files: readonly unknown[] = [
    { place: 'src/goals.ts', before: 'a\nb\nc\n', now: 'a\nB\nc\nd\n' },
    { place: 'src/new.ts', before: null, now: 'x\ny' },
    { place: 'src/gone.ts', before: 'z', now: null },
  ]) {
    const restored: unknown[] = []
    vi.stubGlobal('fetch', vi.fn((url: string | URL, init?: RequestInit) => {
      const route = String(url)
      if (route.endsWith('/versions/restore')) {
        restored.push(JSON.parse(init?.body as string))
        return Promise.resolve(new Response('{}', { status: restores ? 200 : 500 }))
      }
      return Promise.resolve(Response.json(route.endsWith('/versions/changes') ? { files } : { available: true, entries: ENTRIES }))
    }))
    const onRestored = vi.fn()
    const onClose = vi.fn()
    render(<AppVersionsDialog sessionId="session-1" path="app/index.html" name="BiteCount" t={t} onClose={onClose} onRestored={onRestored} />)
    return { restored, onRestored, onClose }
  }

  it('shows each changed file with its counts, also one added or removed since, and restores the chosen version', async () => {
    const { restored, onRestored } = mount(true)
    const changed = await screen.findByRole('region', { name: 'src/goals.ts' })
    expect(changed.querySelector('header')?.textContent).toBe('src/goals.ts+2−1')
    expect(screen.getByRole('region', { name: 'src/new.ts' }).querySelector('header')?.textContent).toBe('src/new.ts+2')
    expect(screen.getByRole('region', { name: 'src/gone.ts' }).querySelector('header')?.textContent).toBe('src/gone.ts−1')

    fireEvent.click(screen.getByRole('button', { name: /Before your edit/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Restore this version' }))
    await waitFor(() => { expect(onRestored).toHaveBeenCalledOnce() })
    expect(restored).toEqual([expect.objectContaining({ version: OLDER })])
  })

  it('says so when only pictures or other files without text changed', async () => {
    mount(true, [])
    await screen.findByText('No text has changed since this version.')
  })

  it('opens the error dialog when a version\'s changes cannot be read, and reads them again once it is chosen again', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { onClose } = mount(true)
    const host = fetch
    let fails = true
    vi.stubGlobal('fetch', vi.fn((url: string | URL, init?: RequestInit) =>
      fails && String(url).endsWith('/versions/changes') ? Promise.resolve(Response.json({ error: 'not found' }, { status: 404 })) : host(url, init)))
    await screen.findByText(t('publish.failed'))
    expect(screen.queryByRole('status', { name: t('history.loading') })).toBeNull()
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => { expect(screen.queryByText(t('publish.failed'))).toBeNull() })
    expect(onClose).not.toHaveBeenCalled()
    fails = false
    fireEvent.click(screen.getByRole('button', { name: /Before Æven’s edit/ }))
    expect(await screen.findByRole('region', { name: 'src/goals.ts' })).toBeTruthy()
  })

  it('opens the error dialog over the versions when the Host refuses the restore', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { onRestored, onClose } = mount(false)
    await screen.findByRole('region', { name: 'src/goals.ts' })
    fireEvent.click(screen.getByRole('button', { name: 'Restore this version' }))
    const problem = await screen.findByText(t('publish.failed'))
    expect(problem.closest('[role="dialog"], [role="alertdialog"]')).not.toBeNull()
    // Escape closes the error only: the versions stay to try again.
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => { expect(screen.queryByText(t('publish.failed'))).toBeNull() })
    expect(onClose).not.toHaveBeenCalled()
    expect(onRestored).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Restore this version' })).toHaveProperty('disabled', false)
  })
})
