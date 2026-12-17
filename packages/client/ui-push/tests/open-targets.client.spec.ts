// @vitest-environment jsdom
/**
 * What a clicked or tapped notification opens, on each channel: an invitation goes to the account menu's
 * `invitation/open` listener, a chat is selected, and a notification naming neither opens nothing.
 */
import { Context } from '@deepseek-ai/cordis'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AevenReader } from '@aeven/client-ui-auth-aeven'
import { streamDesktop } from '../src/client/channels.ts'
import { apply } from '../src/client/index.ts'

const INVITATION = 'a'.repeat(32)
const worker = new EventTarget()
let ctx: Context
let opened: string[]
let invitations: string[]

beforeEach(() => {
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: worker })
  opened = []
  invitations = []
  ctx = new Context()
  ctx.provide('locale', { register: () => () => {} } as never)
  ctx.provide('slots', { inject: () => () => {} } as never)
  ctx.provide('sessions', {
    list: { getSnapshot: () => ({ ids: ['session-1'], current: undefined }), subscribe: () => () => {} },
    open: (id: string) => { opened.push(id) },
  } as never)
  ctx.on('invitation/open', (offerId) => { invitations.push(offerId) })
})

afterEach(async () => {
  await ctx.fiber.dispose()
  vi.unstubAllGlobals()
  Reflect.deleteProperty(navigator, 'serviceWorker')
})

describe('opening what a notification names', () => {
  it.each([
    ['the service worker', (detail: object) => worker.dispatchEvent(new MessageEvent('message', { data: { type: 'aeven-push/open', ...detail } }))],
    ['the mobile app', (detail: object) => window.dispatchEvent(new CustomEvent('aeven:push-open', { detail }))],
  ])('takes an invitation or a chat from %s', async (_channel, send) => {
    await ctx.plugin({ inject: ['sessions', 'slots', 'locale'], apply })
    send({ invitationId: INVITATION })
    send({ sessionId: 'session-1' })
    send({})
    send({ invitationId: 7, sessionId: null })
    expect(invitations).toEqual([INVITATION])
    expect(opened).toEqual(['session-1'])
  })

  it('asks the desktop stream for invitations, and opens a clicked one', async () => {
    const shown: { readonly options?: NotificationOptions | undefined; onclick: (() => void) | null }[] = []
    vi.stubGlobal('Notification', class {
      onclick: (() => void) | null = null
      constructor(_title: string, readonly options?: NotificationOptions) { shown.push(this) }
    })
    const stop = new AbortController()
    const payloads = [
      { id: `invitation:${INVITATION}:1`, kind: 'invitation', invitationId: INVITATION, title: 'Æven', body: 'Sam invited you' },
      { id: 'turn:1', kind: 'turn', sessionId: 'session-1', title: 'Plan', body: 'Done' },
    ]
    const cloudResponse = vi.fn(async (_path: string) => new Response(payloads.map(payload => `data: ${JSON.stringify(payload)}\n\n`).join('')))
    const targets: unknown[] = []
    const streaming = streamDesktop({ cloudResponse } as unknown as AevenReader, (target) => { targets.push(target) }, stop.signal)
    await vi.waitFor(() => { expect(shown).toHaveLength(2) })
    stop.abort()
    await streaming
    expect(new URLSearchParams(cloudResponse.mock.calls[0]![0].split('?')[1]).get('include')).toBe('invitation')
    expect(shown.map(entry => entry.options?.tag)).toEqual([INVITATION, 'session-1'])
    for (const entry of shown) entry.onclick?.()
    expect(targets).toEqual([expect.objectContaining({ invitationId: INVITATION }), expect.objectContaining({ sessionId: 'session-1' })])
  })
})
