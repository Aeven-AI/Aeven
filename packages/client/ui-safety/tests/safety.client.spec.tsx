// @vitest-environment jsdom
/** Report and block as the iPhone and iPad app offers them, and their absence everywhere else. */
import { useSyncExternalStore, type ReactNode } from 'react'
import { Context } from '@deepseek-ai/cordis'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { apply as applyLocale, inject as localeInject } from '@aeven/client-locale/client'
import { PersonSafetyMenu, useSafetyActions } from '@aeven/client-ui-primitives'
import { stubSettingsScope } from '@aeven/client-test-runtime'
import { SlotRegistry } from '@aeven/client-ui-renderer/client'
import type { ObservableSnapshot } from '@aeven/client-store'
import { BlockedPeopleRow, type BlockedPeopleRowInjected, type BlockedPeopleRowProps } from '../src/client/BlockedPeopleRow.tsx'
import { apply, inject } from '../src/client/index.ts'
import { en, es, zh, type SafetyKey } from '../src/client/locales.ts'
import { ReportMessage, ReportReply, type ReportMessageProps, type ReportReplyProps } from '../src/client/ReportActions.tsx'
import { SafetyDialogs, type SafetyDialogsInjected, type SafetyDialogsProps } from '../src/client/SafetyDialogs.tsx'

const IPHONE = 'AevenNative (iPhone)'
const scope = globalThis as { __AVN_AEVEN_READER__?: unknown }
const SLOTS = ['shell.overlay', 'conversation.chat.assistant-actions', 'conversation.chat.user-actions', 'settings.general.item'] as const

const t = (key: SafetyKey, params: Readonly<Record<string, string>> = {}): string =>
  en[key].replace(/\{(\w+)\}/g, (slot, name: string) => params[name] ?? slot)
const hookOf = <T,>(source: ObservableSnapshot<T>) =>
  <R,>(select: (value: T) => R): R => select(useSyncExternalStore(listener => source.subscribe(listener), () => source.getSnapshot()))

/** Mount the plugin in a client that names itself `agent`, signed in to an account whose API is `answer`. */
async function mount(agent: string, answer: (route: string, init?: RequestInit) => unknown = () => ({ blocks: [] })) {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(agent)
  const safety = vi.fn(async (route: string, init?: RequestInit) => answer(route, init))
  let changed = (): void => {}
  scope.__AVN_AEVEN_READER__ = {
    userId: 'u-1', safety, onNotifications: (listener: () => void) => { changed = listener; return () => { changed = () => {} } },
  }
  const ctx = new Context()
  await ctx.plugin(SlotRegistry).await()
  ctx.provide('connection', { api: { settings: {} }, isLoopback: false } as never)
  ctx.provide('remote', { $on: () => () => {} } as never)
  ctx.provide('settingsScope', { bind: () => stubSettingsScope().scope } as never)
  await ctx.plugin({ inject: localeInject, apply: applyLocale }).await()
  ctx.slots.register({ name: 'root', children: Object.fromEntries(SLOTS.map(name => [name, { kind: 'list', scope: 'root' }])) } as never, () => null)
  const plugin = ctx.plugin({ inject: [...inject], apply })
  await plugin.await()
  ctx.locale.setLocale('en')
  const entry = (name: (typeof SLOTS)[number], id: string) => ctx.slots.entries(name).find(item => item.options.id === id)
  const face = (name: (typeof SLOTS)[number], id: string): unknown => (entry(name, id)?.inject as (() => unknown) | undefined)?.()
  const Dialogs = (): ReactNode => {
    const { hooks, ...calls } = face('shell.overlay', 'safety') as SafetyDialogsInjected
    return (
      <SafetyDialogs {...{
        ...calls, useDialog: hookOf(hooks.dialog), useFailure: hookOf(hooks.failure), useBusy: hookOf(hooks.busy), t,
      } as unknown as SafetyDialogsProps} />
    )
  }
  return { ctx, plugin, safety, face, Dialogs, change: () => { changed() } }
}

/** Press the button of a name. */
const press = (name: string): void => { fireEvent.click(screen.getByRole('button', { name })) }
/** The body of the last call to a route. */
const sent = (safety: { mock: { calls: [route: string, init?: RequestInit | undefined][] } }, route: string): unknown => {
  const call = safety.mock.calls.findLast(([to, init]) => to === route && init?.method === 'POST')
  return typeof call?.[1]?.body === 'string' ? JSON.parse(call[1].body) : undefined
}
/** What a shared surface sees. */
function Probe() {
  const actions = useSafetyActions()
  return <p data-testid="probe">{actions === undefined ? 'none' : [...actions.blocked].join(',')}</p>
}

beforeEach(() => { localStorage.clear() })
afterEach(() => {
  cleanup()
  delete scope.__AVN_AEVEN_READER__
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('outside the iPhone and iPad app', () => {
  it.each([
    ['a browser', 'Mozilla/5.0 (Macintosh) Safari/605.1.15'],
    ['Safari on an iPhone', 'Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) Safari/604.1'],
    ['the desktop app', 'Mozilla/5.0 (Macintosh) Aeven/0.4.3 Electron/40.0.0'],
    ['the Android app', 'AevenNative (Android)'],
  ])('adds nothing and asks nothing in %s', async (_name, agent) => {
    const b = await mount(agent)
    const added = SLOTS.flatMap(slot => b.ctx.slots.entries(slot).map(entry => String(entry.options.id)))
    expect(added.filter(id => ['safety', 'report', 'blocked-people'].includes(id))).toEqual([])
    expect(b.safety).not.toHaveBeenCalled()
    const view = render(<><Probe /><PersonSafetyMenu person={{ userId: 'u-2', name: 'Sam' }} /></>)
    expect(view.container.innerHTML).toBe('<p data-testid="probe">none</p>')
  })
})

describe('in the iPhone and iPad app', () => {
  it('takes its actions back when the plugin stops', async () => {
    const b = await mount(IPHONE)
    render(<Probe />)
    expect(screen.getByTestId('probe').textContent).toBe('')
    await act(async () => { await b.plugin.dispose() })
    expect(screen.getByTestId('probe').textContent).toBe('none')
  })

  it('reports a reply after a reason is chosen, and confirms it', async () => {
    const b = await mount(IPHONE, route => route === '/reports' ? { reportId: 'r1' } : { blocks: [] })
    const action = b.face('conversation.chat.assistant-actions', 'report') as object
    render(<>
      <ReportReply {...{ ...action, messageId: 'm-1', text: 'the reply', sessionId: 's-1', t } as unknown as ReportReplyProps} />
      <b.Dialogs />
    </>)
    press('Report')
    expect(screen.getByRole('dialog', { name: 'Report' }).textContent).toContain('What is wrong with this reply?')
    expect(screen.getByRole('button', { name: 'Send' }).hasAttribute('disabled')).toBe(true)
    press('Choose')
    fireEvent.click(screen.getByRole('menuitem', { name: 'Harassment' }))
    fireEvent.change(screen.getByLabelText('Add a note (optional)'), { target: { value: ' rude ' } })
    press('Send')
    await screen.findByRole('dialog', { name: 'Report sent' })
    expect(sent(b.safety, '/reports')).toEqual({
      kind: 'reply', reason: 'harassment', note: 'rude', excerpt: 'the reply', subject: { sessionId: 's-1', messageId: 'm-1' },
    })
  })

  it('reports another member\'s message, and offers nothing on the reader\'s own', async () => {
    const b = await mount(IPHONE)
    const props = { ...b.face('conversation.chat.user-actions', 'report') as object, seq: 7, text: 'hello', sessionId: 's-1', t }
    const own = render(<ReportMessage {...props as unknown as ReportMessageProps} />)
    expect(own.container.innerHTML).toBe('')
    render(<><ReportMessage {...{ ...props, sender: { account: 'u-2', name: 'Sam' } } as unknown as ReportMessageProps} /><b.Dialogs /></>)
    press('Report')
    press('Choose')
    fireEvent.click(screen.getByRole('menuitem', { name: 'Hate' }))
    press('Send')
    await screen.findByRole('dialog', { name: 'Report sent' })
    expect(sent(b.safety, '/reports')).toEqual({
      kind: 'message', reason: 'hate', excerpt: 'hello', subject: { sessionId: 's-1', messageId: '7', userId: 'u-2' },
    })
  })

  it.each([
    ['with the picture\'s bytes', 200, ['data:image/png;base64,AQID']],
    ['without them when they cannot be read', 404, undefined],
  ])('sends a picture report %s', async (_name, status, pictures) => {
    const b = await mount(IPHONE)
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: status === 200, blob: async () => ({ type: 'image/png', size: 3, arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer }),
    })))
    function Open() {
      const actions = useSafetyActions()
      return <button onClick={() => { actions?.report({ kind: 'picture', subject: { sessionId: 's-1' }, pictures: ['/made'] }) }}>open</button>
    }
    render(<><Open /><b.Dialogs /></>)
    press('open')
    press('Choose')
    fireEvent.click(screen.getByRole('menuitem', { name: 'Violence' }))
    press('Send')
    await screen.findByRole('dialog', { name: 'Report sent' })
    expect((sent(b.safety, '/reports') as { pictures?: unknown }).pictures).toEqual(pictures)
  })

  it('says in the error modal why a report did not go through, and keeps the form', async () => {
    const b = await mount(IPHONE, (route) => {
      if (route === '/reports') throw new Error('report-limit')
      return { blocks: [] }
    })
    render(<><PersonSafetyMenu person={{ userId: 'u-2', name: 'Sam', projectId: 'p-1' }} /><b.Dialogs /></>)
    press('More actions for Sam')
    fireEvent.click(screen.getByRole('menuitem', { name: 'Report' }))
    press('Choose')
    fireEvent.click(screen.getByRole('menuitem', { name: 'Something else' }))
    press('Send')
    const failure = await screen.findByRole('dialog', { name: 'That didn’t work' })
    expect(failure.textContent).toContain('You sent too many reports today. Try again tomorrow.')
    expect(screen.getByRole('dialog', { name: 'Report' })).toBeTruthy()
    expect(sent(b.safety, '/reports')).toMatchObject({ kind: 'person', subject: { userId: 'u-2', projectId: 'p-1' } })
  })

  it('blocks a person after confirming, and every surface sees it at once', async () => {
    const b = await mount(IPHONE, (_route, init) => ({ blocks: init?.method === 'POST' ? [{ userId: 'u-2', name: 'Sam', image: null, at: '' }] : [] }))
    const blocked = vi.fn()
    render(<><PersonSafetyMenu person={{ offerId: 'a'.repeat(32), name: 'Sam' }} onBlocked={blocked} /><Probe /><b.Dialogs /></>)
    press('More actions for Sam')
    fireEvent.click(screen.getByRole('menuitem', { name: 'Block' }))
    expect(screen.getByRole('dialog', { name: 'Block Sam?' })).toBeTruthy()
    expect(sent(b.safety, '/blocks')).toBeUndefined()
    press('Block')
    await screen.findByRole('dialog', { name: 'Sam is blocked' })
    expect(sent(b.safety, '/blocks')).toEqual({ offerId: 'a'.repeat(32) })
    expect(screen.getByTestId('probe').textContent).toBe('u-2')
    expect(blocked).toHaveBeenCalledOnce()
  })

  it('reads the blocked people again when another device changed them, and keeps them for an offline start', async () => {
    let blocks: unknown[] = []
    const b = await mount(IPHONE, () => ({ blocks }))
    render(<Probe />)
    blocks = [{ userId: 'u-9', name: 'Kim', image: null, at: '' }]
    act(() => { b.change() })
    await waitFor(() => { expect(screen.getByTestId('probe').textContent).toBe('u-9') })
    await act(async () => { await b.plugin.dispose() })
    await act(async () => { await mount(IPHONE, () => { throw new Error('offline') }) })
    expect(screen.getByTestId('probe').textContent).toBe('u-9')
  })

  it('lists the blocked people in Settings and unblocks one', async () => {
    let blocks = [{ userId: 'u-2', name: 'Sam', image: null, at: '' }]
    const b = await mount(IPHONE, (_route, init) => {
      if (init?.method === 'DELETE') blocks = []
      return { blocks }
    })
    const { hooks, unblock } = b.face('settings.general.item', 'blocked-people') as BlockedPeopleRowInjected
    render(<BlockedPeopleRow {...{ usePeople: hookOf(hooks.people), unblock, t } as unknown as BlockedPeopleRowProps} />)
    press('View')
    expect(screen.getByRole('dialog', { name: 'Blocked people' }).textContent).toContain('Sam')
    press('Unblock')
    await waitFor(() => { expect(screen.getByRole('dialog', { name: 'Blocked people' }).textContent).toContain('You have not blocked anyone.') })
    expect(b.safety).toHaveBeenLastCalledWith('/blocks/u-2', { method: 'DELETE' })
  })

  it('has the same copy in each language', () => {
    expect(Object.keys(en).sort()).toEqual(Object.keys(zh).sort())
    expect(Object.keys(es).sort()).toEqual(Object.keys(zh).sort())
  })
})
