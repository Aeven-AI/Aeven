// Server function `whatsapp`: the business's own WhatsApp number, through Meta's WhatsApp Business Platform.
//
// Who may do what:
// - its timer sends the reminders that are due, each visit once;
// - Meta delivers messages and their status, signed with the app secret;
// - the app's owner reads who is due, starts the reminders now, and answers a client;
// - everyone else is refused.
//
// Secrets: WHATSAPP_TOKEN, WHATSAPP_PHONE_ID, WHATSAPP_APP_SECRET and WHATSAPP_VERIFY_TOKEN. Tables and database
// functions: see whatsapp.md.
import { createHmac, timingSafeEqual } from 'node:crypto'
import { fittingTimes, timeText } from './free-times.ts'
import { call, forbidden, isOwner, isTimer, json, rows, secret } from './server.ts'

/** The approved message template, and the language it was approved in. Its one variable is the client's name. */
const TEMPLATE = 'visit_reminder'
const LANGUAGE = 'en'

/** Answer a client who writes with free times that fit, and where to book them. Needs `free_times()`. */
const ANSWER_WITH_FREE_TIMES = false
const BOOKING_PAGE = 'https://example.aeven.app/book'
const TIME_ZONE = 'Europe/Amsterdam'
/** The most answers one number gets in a day, so nobody empties the owner's credit. */
const ANSWERS_PER_DAY = 10

const GRAPH = 'https://graph.facebook.com/v26.0'

/** How long one call goes on sending; a call may take 30 seconds. The next run goes on with the rest. */
const SENDING_MS = 18_000
const AT_ONCE = 5

/** How long the conversations are kept. */
const KEEP_DAYS = 365

/** Meta's error codes about one receiver: no WhatsApp, opted out, or enough marketing for now. Any other stops the run. */
const RECEIVER_ERRORS = new Set([131026, 131030, 131049, 131050])

/** The words, alone in a message, that stop the reminders. */
const STOP = /^\s*(stop|unsubscribe|afmelden|stoppen|baja|parar|退订)\s*[.!]?\s*$/i

interface Due {
  readonly client_id: number | string
  readonly phone: string
  readonly name: string
  readonly last_visit: string
}

interface Incoming {
  readonly id: string
  readonly from: string
  readonly text?: { readonly body?: string }
}

/** What became of a message that was sent. */
interface Status {
  readonly id: string
  readonly status: string
  readonly errors?: readonly { readonly title?: string }[]
}

interface Delivery {
  readonly entry?: readonly { readonly changes?: readonly { readonly value?: {
    readonly metadata?: { readonly phone_number_id?: string }
    readonly messages?: readonly Incoming[]
    readonly statuses?: readonly Status[]
  } }[] }[]
}

/** What Meta refused, with its code. */
class WhatsAppError extends Error {
  constructor(readonly code: number, message: string) { super(message) }
}

/** Send one message; answers WhatsApp's id of it. */
async function send(phone: string, message: Record<string, unknown>): Promise<string> {
  const response = await fetch(`${GRAPH}/${secret('WHATSAPP_PHONE_ID')}/messages`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${secret('WHATSAPP_TOKEN')}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ messaging_product: 'whatsapp', to: phone.replace(/\D/g, ''), ...message }),
  })
  const answer = (await response.json()) as { messages?: { id: string }[]; error?: { code: number; message: string } }
  const id = answer.messages?.[0]?.id
  if (id === undefined) throw new WhatsAppError(answer.error?.code ?? response.status, answer.error?.message ?? 'WhatsApp did not take the message')
  return id
}

/** Keep a message that was sent, for the conversation the owner reads. */
async function keepSent(id: string, phone: string, body: string): Promise<void> {
  await rows('whatsapp_messages', { method: 'POST', body: { id, phone: phone.replace(/\D/g, ''), outgoing: true, body, status: 'sent' } })
}

/**
 * Remind one client. Claiming the visit first means no second run sends it again, even when this one is cut off.
 * @returns whether a message went out.
 */
async function remindOne(due: Due): Promise<boolean> {
  const at = `whatsapp_reminders?client_id=eq.${encodeURIComponent(String(due.client_id))}&last_visit=eq.${encodeURIComponent(due.last_visit)}`
  const claimed = await rows('whatsapp_reminders?on_conflict=client_id,last_visit', {
    method: 'POST', prefer: 'resolution=ignore-duplicates', body: { client_id: due.client_id, last_visit: due.last_visit },
  })
  if (claimed.length === 0) return false
  let id: string
  try {
    id = await send(due.phone, {
      type: 'template',
      template: { name: TEMPLATE, language: { code: LANGUAGE }, components: [{ type: 'body', parameters: [{ type: 'text', text: due.name }] }] },
    })
  } catch (error) {
    if (!(error instanceof WhatsAppError)) {
      // The connection broke: the message may be on its way, so it is not tried again.
      await rows(at, { method: 'PATCH', body: { state: 'unknown', error: String(error) } })
      throw error
    }
    if (!RECEIVER_ERRORS.has(error.code)) {
      // Nothing went out and nobody's number is the reason, such as an expired token: leave the client due and stop.
      await rows(at, { method: 'DELETE' })
      throw error
    }
    await rows(at, { method: 'PATCH', body: { state: 'failed', error: error.message } })
    return false
  }
  await rows(at, { method: 'PATCH', body: { state: 'sent', message_id: id } })
  await keepSent(id, due.phone, `[${TEMPLATE}] ${due.name}`)
  return true
}

/** Send the reminders that are due, as many as fit in one call. */
async function remind(): Promise<{ sent: number; left: number }> {
  const old = new Date(Date.now() - KEEP_DAYS * 86_400_000).toISOString()
  await rows(`whatsapp_messages?created_at=lt.${encodeURIComponent(old)}&select=id`, { method: 'DELETE' })
  const due = await call<Due[]>('whatsapp_reminders_due')
  const until = Date.now() + SENDING_MS
  let sent = 0
  let at = 0
  while (at < due.length && Date.now() < until) {
    const results = await Promise.allSettled(due.slice(at, at + AT_ONCE).map(remindOne))
    at += results.length
    sent += results.filter(result => result.status === 'fulfilled' && result.value).length
    const broken = results.find(result => result.status === 'rejected')
    if (broken !== undefined) throw new Error(`stopped after ${String(sent)} reminders: ${String(broken.reason)}`)
  }
  console.log(`sent ${String(sent)} reminders, ${String(due.length - at)} left for the next run`)
  return { sent, left: due.length - at }
}

/** Whether Meta sent this: the body signed with the app secret. */
function signedByMeta(body: Buffer, signature: string): boolean {
  const expected = Buffer.from(`sha256=${createHmac('sha256', secret('WHATSAPP_APP_SECRET')).update(body).digest('hex')}`)
  const given = Buffer.from(signature)
  return given.length === expected.length && timingSafeEqual(given, expected)
}

/** Answer a client with free times, at most `ANSWERS_PER_DAY` a day. */
async function answer(message: Incoming): Promise<void> {
  const words = message.text?.body ?? ''
  if (!ANSWER_WITH_FREE_TIMES || words.trim() === '') return
  const since = encodeURIComponent(new Date(Date.now() - 86_400_000).toISOString())
  const answered = await rows(`whatsapp_messages?phone=eq.${message.from}&outgoing=is.true&created_at=gte.${since}&select=id&limit=${String(ANSWERS_PER_DAY)}`)
  if (answered.length >= ANSWERS_PER_DAY) return
  const found = await fittingTimes(words, TIME_ZONE)
  if (found.times.length === 0) return
  const body = [found.message, ...found.times.map(time => `• ${timeText(time, TIME_ZONE, LANGUAGE)}`), BOOKING_PAGE].filter(Boolean).join('\n')
  await keepSent(await send(message.from, { type: 'text', text: { body } }), message.from, body)
}

/** Keep what Meta delivered. Meta repeats a delivery it thinks was missed, so a message counts once. */
async function receive(delivery: Delivery): Promise<void> {
  for (const value of (delivery.entry ?? []).flatMap(entry => entry.changes ?? []).map(change => change.value)) {
    if (value?.metadata?.phone_number_id !== secret('WHATSAPP_PHONE_ID')) continue
    for (const message of value.messages ?? []) {
      const added = await rows('whatsapp_messages?on_conflict=id', {
        method: 'POST', prefer: 'resolution=ignore-duplicates',
        body: { id: message.id, phone: message.from, outgoing: false, body: message.text?.body ?? '', status: 'received' },
      })
      if (added.length === 0) continue
      if (STOP.test(message.text?.body ?? '')) await call('whatsapp_stop', { sender: message.from })
      else await answer(message).catch((error: unknown) => { console.log(`no answer: ${String(error)}`) })
    }
    for (const status of value.statuses ?? []) {
      await rows(`whatsapp_messages?id=eq.${encodeURIComponent(status.id)}`, { method: 'PATCH', body: { status: status.status, error: status.errors?.[0]?.title ?? null } })
    }
  }
}

/** Meta checks the address once, with the word the owner gave it. */
function confirmAddress(query: URLSearchParams): Response {
  const challenge = query.get('hub.challenge') ?? ''
  const known = query.get('hub.mode') === 'subscribe' && query.get('hub.verify_token') === secret('WHATSAPP_VERIFY_TOKEN')
  return known && /^\w+$/.test(challenge) ? new Response(challenge, { headers: { 'Content-Type': 'text/plain' } }) : forbidden()
}

export default async function handler(request: Request): Promise<Response> {
  if (request.method === 'GET') return confirmAddress(new URL(request.url).searchParams)
  if (isTimer(request)) return json(await remind())
  const body = Buffer.from(await request.arrayBuffer())
  const signature = request.headers.get('x-hub-signature-256')
  if (signature !== null) {
    if (!signedByMeta(body, signature)) return forbidden()
    await receive(JSON.parse(body.toString('utf8')) as Delivery)
    return json({ received: true })
  }
  if (!isOwner(request)) return forbidden()
  const asked = JSON.parse(body.toString('utf8') || '{}') as { action?: string; phone?: string; text?: string }
  switch (asked.action) {
    case 'due': return json({ due: await call<Due[]>('whatsapp_reminders_due') })
    case 'remind': return json(await remind())
    case 'answer': {
      // WhatsApp takes free text only within 24 hours of the client's last message.
      if (typeof asked.phone !== 'string' || typeof asked.text !== 'string' || asked.text.trim() === '') return json({ error: 'name the phone and the text' }, 400)
      await keepSent(await send(asked.phone, { type: 'text', text: { body: asked.text } }), asked.phone, asked.text)
      return json({ sent: true })
    }
    default: return json({ error: 'unknown action' }, 400)
  }
}
