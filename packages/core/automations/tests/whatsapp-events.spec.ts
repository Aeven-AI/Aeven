/**
 * Bots an incoming WhatsApp message wakes: which messages count as new, whom a trigger names, what a run that anybody
 * can wake may do, and that the Host admits one run for what one person sent.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SessionId } from '@aeven/session'
import type { AutomationInput, WhatsAppMessage, WhatsAppSender } from '../src/types.ts'
import { matchesWhatsApp, newWhatsApp, readFrom, visitorRefusal, type WhatsAppArrival } from '../src/whatsapp-events.ts'
import { advanceUntil, listAutomations, mountAutomations, type AutomationHarness } from './harness.ts'

const OWNER = 'owner-1'
const ACCOUNT = 'whatsapp_1a2b3c4d'
const ANA = '31612345678@s.whatsapp.net'
const BO = '31687654321@s.whatsapp.net'

const message = (id: string, chat: string, at: string, text = 'Hi'): WhatsAppMessage =>
  ({ id, account: ACCOUNT, chat, phone: `+${chat.split('@')[0] ?? ''}`, name: 'Ana', at, text })

describe('new messages', () => {
  it('start at the first check, so nothing received earlier wakes a bot', () => {
    expect(readFrom(undefined, Date.parse('2026-12-20T10:00:00.700Z'))).toBe('2026-12-20T10:00:00.000Z')
  })

  it('are looked for at most two days back after a Host was off', () => {
    expect(readFrom({ seen: [], since: '2026-12-01T10:00:00.000Z' }, Date.parse('2026-12-20T10:00:00Z'))).toBe('2026-12-18T10:00:00.000Z')
  })

  it('are grouped by person, oldest first, and each counts once', () => {
    const since = '2026-12-20T10:00:00.000Z'
    const first = [message('2', ANA, '2026-12-20T10:00:05Z', 'and Friday?'), message('1', ANA, '2026-12-20T10:00:01Z'), message('1', BO, '2026-12-20T10:00:02Z')]
    const { arrivals, cursor } = newWhatsApp(first, undefined, since)
    expect(arrivals.map(({ sender, messages }) => [sender.chat, messages.map(({ id }) => id)])).toEqual([[ANA, ['1', '2']], [BO, ['1']]])
    const again = newWhatsApp([...first, message('3', BO, '2026-12-20T10:01:00Z')], cursor, since)
    expect(again.arrivals.map(({ sender, messages }) => [sender.chat, messages.map(({ id }) => id)])).toEqual([[BO, ['3']]])
  })
})

describe('whom a trigger names', () => {
  const arrival = (phone: string | undefined, text: string): WhatsAppArrival => ({
    sender: { account: ACCOUNT, chat: ANA, ...phone === undefined ? {} : { phone } }, name: 'Ana', messages: [message('1', ANA, '2026-12-20T10:00:00Z', text)],
  })

  it('is compared by digits, and a hidden number matches no list', () => {
    expect(matchesWhatsApp({ numbers: ['+31 6 1234 5678'] }, arrival('+31612345678', 'Hi'))).toBe(true)
    expect(matchesWhatsApp({ numbers: ['+31687654321'] }, arrival('+31612345678', 'Hi'))).toBe(false)
    expect(matchesWhatsApp({ numbers: ['+31612345678'] }, arrival(undefined, 'Hi'))).toBe(false)
  })

  it('is everybody without numbers, narrowed by the text', () => {
    expect(matchesWhatsApp({}, arrival(undefined, 'Hi'))).toBe(true)
    expect(matchesWhatsApp({ text: 'book' }, arrival('+31612345678', 'I want to BOOK'))).toBe(true)
    expect(matchesWhatsApp({ text: 'book' }, arrival('+31612345678', 'Hi'))).toBe(false)
  })
})

describe('a run anybody can wake', () => {
  const sender: WhatsAppSender = { account: ACCOUNT, chat: ANA, phone: '+31612345678', known: false }
  const refuses = (tool: string, args: unknown = {}): string | undefined => visitorRefusal(sender, tool, args)

  it('reads and answers the chat of the person who wrote, and no other', () => {
    expect(refuses(`mcp__${ACCOUNT}__send_message`, { recipient: ANA })).toBeUndefined()
    expect(refuses(`mcp__${ACCOUNT}__list_messages`, { chat_jid: ANA })).toBeUndefined()
    expect(refuses(`mcp__${ACCOUNT}__send_message`, { recipient: BO })).toContain(`set recipient to ${ANA}`)
    expect(refuses(`mcp__${ACCOUNT}__list_messages`)).toContain(`set chat_jid to ${ANA}`)
    expect(refuses('mcp__whatsapp_ffffffff__send_message', { recipient: ANA })).toContain('Anybody can wake this bot')
  })

  it.each([
    ['app_database', { action: 'sql', sql: 'select * from clients' }], ['app_database', { action: 'set_secret' }], ['app_database', undefined],
    ['bash', { command: 'env' }], ['read', { path: '/etc/passwd' }], ['web_fetch', { url: 'https://example.com' }], ['memory_search', {}],
    [`mcp__${ACCOUNT}__list_chats`, {}], [`mcp__${ACCOUNT}__send_file`, { recipient: ANA, media_path: '/secret' }], ['mcp__gmail_1__search', {}],
  ])('may not call %s', (tool, args) => {
    expect(refuses(tool, args)).toContain('Anybody can wake this bot')
  })

  it('reaches an app only through the functions made for people who write', () => {
    expect(refuses('app_database', { action: 'call_for_sender', function: 'whatsapp_visits' })).toBeUndefined()
  })
})

describe('the Host', () => {
  const harnesses: AutomationHarness[] = []

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    vi.setSystemTime(new Date('2026-12-20T10:00:00.000Z'))
  })

  afterEach(async () => {
    await Promise.all(harnesses.splice(0).map(harness => harness.dispose()))
    vi.useRealTimers()
  })

  /** A Host with one linked number, whose messages the test adds to `inbox`. */
  async function host(wakesPerHour = 20) {
    const harness = await mountAutomations({ whatsappWakesPerHour: wakesPerHour })
    harnesses.push(harness)
    const inbox: WhatsAppMessage[] = []
    const read = vi.fn(async (_owner: string, _account: string, since: string) =>
      await Promise.resolve(inbox.filter(sent => Date.parse(sent.at) >= Date.parse(since))))
    harness.automations.registerWhatsAppSource({ accounts: owner => owner === OWNER ? [ACCOUNT] : [], messages: read })
    const agent = { ctx: harness.ctx, session: { id: SessionId('whatsapp-root'), header: { owner: OWNER }, turnClientApp: () => undefined } }
    const create = async (overrides: Partial<AutomationInput> = {}) => await harness.automations.create({
      name: 'Answer clients', prompt: 'Answer what the client asks.', permission: 'read-only', connectors: ['whatsapp'],
      triggers: [{ kind: 'event', source: 'whatsapp', filter: {} }], ...overrides,
    }, agent as never)
    const runs = async () => (await listAutomations(harness)).runs.filter(run => run.trigger === 'event')
    const arrives = (sent: WhatsAppMessage): void => { inbox.push(sent) }
    /** Let the Host check the number until it read it again after now. */
    const checked = async (): Promise<void> => {
      const before = read.mock.calls.length
      await advanceUntil(10_000, () => Promise.resolve(read.mock.calls.length > before ? true : undefined), 'a check of the number')
    }
    return { harness, create, runs, arrives, checked, read }
  }

  it('runs a bot once for what one person sent, and tells it whom to answer', async () => {
    const { create, runs, arrives, checked } = await host()
    arrives(message('0', ANA, '2026-12-20T09:00:00Z', 'an old message'))
    await create()
    await checked()
    arrives(message('1', ANA, '2026-12-20T10:00:30Z', 'Can I come tomorrow?'))
    const [run] = await advanceUntil(10_000, async () => { const found = await runs(); return found.length > 0 ? found : undefined }, 'a run')
    expect(run?.event).toMatchObject({ source: 'whatsapp', sender: { account: ACCOUNT, chat: ANA, phone: '+31612345678', known: false } })
    await checked()
    await checked()
    expect(await runs()).toHaveLength(1)
  })

  it('marks the person known when the trigger names their number, and lets others pass', async () => {
    const { create, runs, arrives, checked } = await host()
    await create({ triggers: [{ kind: 'event', source: 'whatsapp', filter: { numbers: ['+31612345678'] } }] })
    await checked()
    arrives(message('1', BO, '2026-12-20T10:00:20Z'))
    arrives(message('2', ANA, '2026-12-20T10:00:21Z'))
    const found = await advanceUntil(10_000, async () => { const all = await runs(); return all.length > 0 ? all : undefined }, 'a run')
    expect(found.map(run => run.event?.sender)).toEqual([{ account: ACCOUNT, chat: ANA, phone: '+31612345678', known: true }])
  })

  it('stops waking for a chat that writes without end', async () => {
    const { create, runs, arrives, checked } = await host(2)
    await create({ overlap: 'queue' })
    await checked()
    for (let sent = 1; sent <= 4; sent += 1) {
      arrives(message(String(sent), ANA, new Date(Date.now()).toISOString()))
      await checked()
    }
    expect(await runs()).toHaveLength(2)
  })

  it('refuses a bot that waits for messages where no number is linked', async () => {
    const harness = await mountAutomations()
    harnesses.push(harness)
    const agent = { ctx: harness.ctx, session: { id: SessionId('whatsapp-root'), header: { owner: OWNER }, turnClientApp: () => undefined } }
    await expect(harness.automations.create({
      name: 'Answer clients', prompt: 'Answer.', permission: 'read-only', triggers: [{ kind: 'event', source: 'whatsapp', filter: {} }],
    }, agent as never)).rejects.toThrow('No WhatsApp number is linked here')
  })
})
