// Server function `stripe`: payments and subscriptions on the owner's own Stripe account.
//
//   GET  stripe/setup     tell Stripe where to report payments; safe to repeat
//   POST stripe/checkout  { items: [{ id, quantity }], back } answers { url }, Stripe's payment page
//   POST stripe/portal    { back } answers { url }, where a signed-in person changes or ends their subscription
//   POST stripe/refund    { payment } pays a payment back in full; the owner only
//   POST stripe/webhook   Stripe's reports
//
// Prices come from the `products` table, never from the page. A report is only a hint to look: the function reads the
// event from Stripe itself with the secret key, so a made-up report changes nothing, and it writes what Stripe says now,
// so a report that comes twice or late changes nothing either.
//
// Secret: STRIPE_SECRET_KEY. Tables: see payments.md.
import { forbidden, isOwner, json, mailNewRows, personOf, rows, secret } from './server.ts'

const API = 'https://api.stripe.com/v1'
const VERSION = '2026-08-26.dahlia'

/** What Stripe reports to this function. */
const EVENTS = [
  'checkout.session.completed', 'checkout.session.async_payment_succeeded', 'charge.refunded',
  'customer.subscription.created', 'customer.subscription.updated', 'customer.subscription.deleted',
]

interface Product {
  readonly id: string
  readonly name: string
  readonly price_cents: number
  readonly currency: string
  /** `month` or `year` for a subscription, null for one payment. */
  readonly every: 'month' | 'year' | null
}

interface Line {
  readonly description: string
  readonly quantity: number
  readonly amount_total: number
}

interface Session {
  readonly id: string
  readonly payment_status: string
  readonly amount_total: number
  readonly currency: string
  readonly payment_intent: string | null
  readonly metadata: Record<string, string>
  readonly customer_details: { readonly email: string | null; readonly name: string | null } | null
  readonly line_items?: { readonly data: readonly Line[] }
}

interface Subscription {
  readonly id: string
  readonly status: string
  readonly customer: string
  readonly cancel_at_period_end: boolean
  readonly metadata: Record<string, string>
  readonly items: { readonly data: readonly { readonly current_period_end: number }[] }
}

type Fields = { readonly [name: string]: string | number | boolean | Fields | readonly Fields[] | readonly string[] }

/** Fields as Stripe takes them: `line_items[0][quantity]=1`. */
function form(fields: Fields | readonly unknown[], under = ''): [string, string][] {
  return Object.entries(fields).flatMap(([name, value]): [string, string][] => {
    const at = under === '' ? name : `${under}[${name}]`
    return typeof value === 'object' && value !== null ? form(value as Fields, at) : [[at, String(value)]]
  })
}

/** Ask Stripe; `once` makes a repeated request act once. */
async function stripe<T>(method: 'GET' | 'POST', path: string, fields: Fields = {}, once?: string): Promise<T> {
  const body = new URLSearchParams(form(fields))
  const response = await fetch(`${API}${path}${method === 'GET' && body.size > 0 ? `?${body.toString()}` : ''}`, {
    method,
    headers: {
      Authorization: `Bearer ${secret('STRIPE_SECRET_KEY')}`,
      'Stripe-Version': VERSION,
      ...(once === undefined ? {} : { 'Idempotency-Key': once }),
    },
    ...(method === 'POST' ? { body } : {}),
  })
  const answer = (await response.json()) as T & { error?: { message?: string } }
  if (!response.ok) throw new Error(`Stripe refused ${path.split('?')[0]}: ${answer.error?.message ?? String(response.status)}`)
  return answer
}

/** This function's own address. */
const address = (path: string): string => `${secret('AEVEN_DB_URL')}/functions/v1/stripe/${path}`

/** Where the person returns: a page of the site that called, or the plain page below for a phone app. */
function returnTo(request: Request, back: unknown, outcome: 'paid' | 'canceled'): string {
  const origin = request.headers.get('origin')
  if (origin === null || !/^https?:\/\//.test(origin)) return address(`done?payment=${outcome}`)
  const page = new URL(typeof back === 'string' ? back : '/', origin)
  if (page.origin !== origin) return address(`done?payment=${outcome}`)
  page.searchParams.set('payment', outcome)
  return page.href
}

/** Have Stripe report to this function, once for each address. */
async function setup(): Promise<Response> {
  const webhook = address('webhook')
  const { data } = await stripe<{ data: { id: string; url: string }[] }>('GET', '/webhook_endpoints', { limit: 100 })
  const known = data.find(endpoint => endpoint.url === webhook)
  await stripe('POST', known === undefined ? '/webhook_endpoints' : `/webhook_endpoints/${known.id}`, {
    enabled_events: EVENTS, ...(known === undefined ? { url: webhook, api_version: VERSION } : {}),
  })
  return json({ ready: true, test: !secret('STRIPE_SECRET_KEY').includes('_live_') })
}

/** Open Stripe's payment page for products of one kind: paid once, or every month or year. */
async function checkout(request: Request): Promise<Response> {
  const { items, back } = (await request.json().catch(() => ({}))) as { items?: Partial<Record<'id' | 'quantity', unknown>>[]; back?: unknown }
  const given = Array.isArray(items) ? items.slice(0, 50) : []
  const wanted = given.map(item => ({ id: String(item?.id), quantity: Number(item?.quantity ?? 1) }))
  const orderable = (id: string, quantity: number): boolean =>
    /^[\w-]{1,64}$/.test(id) && Number.isInteger(quantity) && quantity >= 1 && quantity <= 99
  if (wanted.length === 0 || !wanted.every(({ id, quantity }) => orderable(id, quantity))) {
    return json({ error: 'name the products and how many' }, 400)
  }
  const products = await rows<Product>(`products?active=is.true&id=in.(${wanted.map(item => item.id).join(',')})`)
  const chosen = wanted.map(item => ({ ...item, product: products.find(product => String(product.id) === item.id) }))
  if (chosen.some(item => item.product === undefined)) return json({ error: 'a product is not for sale' }, 400)
  const lines = chosen as { id: string; quantity: number; product: Product }[]
  const subscribes = lines.some(line => line.product.every !== null)
  const person = personOf(request)
  // A subscription belongs to somebody, who can find it again and end it.
  if (subscribes && person === null) return json({ error: 'signed-out' }, 401)
  const metadata = { app: secret('AEVEN_DB_KEY'), ...(person === null ? {} : { user_id: person.id }) }
  const session = await stripe<{ url: string }>('POST', '/checkout/sessions', {
    mode: subscribes ? 'subscription' : 'payment',
    line_items: lines.map(({ product, quantity }) => ({
      quantity,
      price_data: {
        currency: product.currency, unit_amount: product.price_cents, product_data: { name: product.name },
        ...(product.every === null ? {} : { recurring: { interval: product.every } }),
      },
    })),
    metadata,
    ...(subscribes ? { subscription_data: { metadata } } : {}),
    ...(person?.email ? { customer_email: person.email } : {}),
    success_url: returnTo(request, back, 'paid'),
    cancel_url: returnTo(request, back, 'canceled'),
  })
  return json({ url: session.url })
}

/** Open Stripe's page where the signed-in person manages their own subscription. */
async function portal(request: Request): Promise<Response> {
  const person = personOf(request)
  if (person === null) return json({ error: 'signed-out' }, 401)
  const { back } = (await request.json().catch(() => ({}))) as { back?: unknown }
  const [own] = await rows<{ customer: string }>(`subscriptions?user_id=eq.${person.id}&order=updated_at.desc&limit=1`)
  if (own === undefined) return json({ error: 'no subscription' }, 404)
  const { url } = await stripe<{ url: string }>('POST', '/billing_portal/sessions', {
    customer: own.customer, return_url: returnTo(request, back, 'paid'),
  })
  return json({ url })
}

/** Pay a payment back in full. Stripe then reports it, which updates the row. */
async function refund(request: Request): Promise<Response> {
  if (!isOwner(request)) return forbidden()
  const { payment } = (await request.json().catch(() => ({}))) as { payment?: unknown }
  const [paid] = await rows<{ id: string; payment_intent: string | null }>(`payments?id=eq.${encodeURIComponent(String(payment))}`)
  if (paid?.payment_intent == null) return json({ error: 'no such payment' }, 404)
  await stripe('POST', '/refunds', { payment_intent: paid.payment_intent }, `refund-${paid.id}`)
  return json({ refunded: true })
}

/** Write a payment as Stripe states it now. Money still on its way, such as a bank transfer, is reported again later. */
async function savePayment(id: string): Promise<void> {
  const session = await stripe<Session>('GET', `/checkout/sessions/${id}`, { expand: ['line_items'] })
  if (session.metadata.app !== secret('AEVEN_DB_KEY') || session.payment_status === 'unpaid') return
  await rows('payments?on_conflict=id', {
    method: 'POST', prefer: 'resolution=ignore-duplicates',
    body: {
      id: session.id, user_id: session.metadata.user_id ?? null,
      email: session.customer_details?.email ?? null, name: session.customer_details?.name ?? null,
      amount_cents: session.amount_total, currency: session.currency, payment_intent: session.payment_intent,
      items: (session.line_items?.data ?? []).map(({ description, quantity, amount_total }) => ({
        name: description, quantity, amount_cents: amount_total,
      })),
    },
  })
  await mailNewRows()
}

/** Write a subscription as Stripe states it now. */
async function saveSubscription(id: string): Promise<void> {
  const subscription = await stripe<Subscription>('GET', `/subscriptions/${id}`)
  if (subscription.metadata.app !== secret('AEVEN_DB_KEY') || subscription.metadata.user_id === undefined) return
  await rows('subscriptions?on_conflict=id', {
    method: 'POST', prefer: 'resolution=merge-duplicates',
    body: {
      id: subscription.id, user_id: subscription.metadata.user_id, customer: subscription.customer, status: subscription.status,
      ends: subscription.cancel_at_period_end,
      paid_until: new Date((subscription.items.data[0]?.current_period_end ?? 0) * 1000).toISOString(),
      updated_at: new Date().toISOString(),
    },
  })
}

/** Look at what a report is about. */
async function webhook(request: Request): Promise<Response> {
  const { id } = (await request.json().catch(() => ({}))) as { id?: unknown }
  if (typeof id !== 'string' || !/^evt_\w+$/.test(id)) return json({ error: 'no event' }, 400)
  const event = await stripe<{ type: string; data: { object: { id: string } } }>('GET', `/events/${id}`)
  const about = event.data.object.id
  if (event.type.startsWith('checkout.session.')) await savePayment(about)
  else if (event.type.startsWith('customer.subscription.')) await saveSubscription(about)
  else if (event.type === 'charge.refunded') {
    const charge = await stripe<{ payment_intent: string | null; amount_refunded: number }>('GET', `/charges/${about}`)
    if (charge.payment_intent !== null) {
      await rows(`payments?payment_intent=eq.${encodeURIComponent(charge.payment_intent)}`, { method: 'PATCH', body: { refunded_cents: charge.amount_refunded } })
    }
  }
  return json({ received: true })
}

export default async function handler(request: Request): Promise<Response> {
  const path = new URL(request.url).pathname.split('/functions/v1/stripe/')[1] ?? ''
  switch (`${request.method} ${path}`) {
    case 'GET setup': return await setup()
    case 'POST checkout': return await checkout(request)
    case 'POST portal': return await portal(request)
    case 'POST refund': return await refund(request)
    case 'POST webhook': return await webhook(request)
    case 'GET done': return new Response('<!doctype html><meta name="viewport" content="width=device-width"><title>Done</title><p style="font:18px system-ui;text-align:center;margin-top:40vh">You can close this page and go back to the app.', { headers: { 'Content-Type': 'text/html; charset=utf-8' } })
    default: return json({ error: 'not found' }, 404)
  }
}
