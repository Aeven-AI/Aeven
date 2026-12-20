// Server function `store`: what people bought in the phone app through the App Store or Google Play.
//
//   POST store         { store: 'apple' | 'google', token } keeps a signed-in person's purchase, answers { id, paid }
//   POST store/apple   Apple's reports of renewals and refunds
//   its time           asks Google again about the purchases it was asked about longest ago
//
// What a phone says is never believed: Apple signs its purchases, and the function checks that signature up to Apple's
// own root certificate; Google is asked about each one. A purchase belongs to the person who first showed it.
//
// Secret, for Google Play only: GOOGLE_PLAY_KEY, the JSON key of a service account. Table: see store.md.
import { createSign, verify, X509Certificate } from 'node:crypto'
import { forbidden, isTimer, json, personOf, rows, secret } from './server.ts'

/** The app's identifier in both stores, as `ios.bundleIdentifier` and `android.package` in app.json name it. */
const APP_ID = 'com.example.app'

/** SHA-256 of the Apple Root CA - G3 certificate, from apple.com/certificateauthority. */
const APPLE_ROOT = '63343ABFB89A6A03EBB57E9B3F5FA7BE7C4F5C756F3017B3A8C488C3653E9179'
/** Marks, in DER, that Apple puts on the certificates that sign purchases: the signer's, then its issuer's. */
const APPLE_MARKS = ['060a2a864886f76364060b01', '060a2a864886f76364060201']
/** How many of Google's purchases one timed run asks about. */
const ASKED_AT_ONCE = 40

/** A purchase as the store says it stands. */
interface Purchase {
  readonly id: string
  readonly store: 'apple' | 'google'
  readonly product: string
  /** Until when a subscription is paid; null for something bought once. */
  readonly paid_until: string | null
  /** Paid back or taken away. */
  readonly revoked: boolean
  /** Bought with a tester's account, without money. */
  readonly test: boolean
}

/** A purchase, and the person the app named when it was bought. */
interface Stated {
  readonly purchase: Purchase
  readonly person: string | undefined
}

/** What the phone sent is not a purchase of this app. */
class Refused extends Error {}

interface AppleTransaction {
  readonly bundleId: string
  readonly productId: string
  readonly transactionId: string
  readonly originalTransactionId: string
  readonly type: string
  readonly environment: string
  readonly expiresDate?: number
  readonly revocationDate?: number
  readonly appAccountToken?: string
}

/** What Apple signed; throws {@link Refused} for anything Apple did not sign. */
export function signedByApple<T>(signed: string, root = APPLE_ROOT): T {
  const [head = '', body = '', signature = ''] = signed.split('.')
  try {
    const { alg, x5c = [] } = JSON.parse(Buffer.from(head, 'base64url').toString('utf8')) as { alg?: string; x5c?: string[] }
    const chain = x5c.map(certificate => new X509Certificate(Buffer.from(certificate, 'base64')))
    const [signer, issuer, top] = chain
    const now = Date.now()
    if (alg === 'ES256' && chain.length === 3 && signer && issuer && top
      && top.fingerprint256.replaceAll(':', '') === root && issuer.verify(top.publicKey) && signer.verify(issuer.publicKey)
      && chain.every(({ validFrom, validTo }) => Date.parse(validFrom) <= now && now <= Date.parse(validTo))
      && APPLE_MARKS.every((mark, at) => chain[at]?.raw.toString('hex').includes(mark) === true)
      && verify('sha256', Buffer.from(`${head}.${body}`), { key: signer.publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64url'))) {
      return JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as T
    }
  } catch { /* Not a signed message at all; refused below like one somebody else signed. */ }
  throw new Refused('Apple did not sign this')
}

/** A purchase Apple signed. */
function fromApple(signed: string): Stated {
  const bought = signedByApple<AppleTransaction>(signed)
  if (bought.bundleId !== APP_ID) throw new Refused('a purchase of another app')
  const renews = bought.expiresDate !== undefined
  return {
    purchase: {
      id: `apple:${renews ? bought.originalTransactionId : bought.transactionId}`, store: 'apple', product: bought.productId,
      paid_until: renews ? new Date(bought.expiresDate ?? 0).toISOString() : null,
      revoked: bought.revocationDate !== undefined, test: bought.environment !== 'Production',
    },
    person: bought.appAccountToken?.toLowerCase(),
  }
}

let access: { readonly token: string; readonly until: number } | undefined

/** An access token of the service account. */
async function googleToken(): Promise<string> {
  if (access !== undefined && access.until > Date.now()) return access.token
  const key = JSON.parse(secret('GOOGLE_PLAY_KEY')) as { client_email: string; private_key: string }
  const now = Math.floor(Date.now() / 1000)
  const part = (value: object): string => Buffer.from(JSON.stringify(value)).toString('base64url')
  const claim = `${part({ alg: 'RS256', typ: 'JWT' })}.${part({
    iss: key.client_email, scope: 'https://www.googleapis.com/auth/androidpublisher', aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600,
  })}`
  const signature = createSign('RSA-SHA256').update(claim).sign(key.private_key, 'base64url')
  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${claim}.${signature}` }),
  })
  const answer = (await response.json()) as { access_token?: string; error?: string }
  if (answer.access_token === undefined) throw new Error(`Google refused the service account: ${answer.error ?? String(response.status)}`)
  access = { token: answer.access_token, until: Date.now() + 3_000_000 }
  return access.token
}

/** Ask Google about a purchase; undefined when it knows none by this token. */
async function google<T>(kind: 'productsv2' | 'subscriptionsv2', token: string): Promise<T | undefined> {
  const response = await fetch(
    `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${APP_ID}/purchases/${kind}/tokens/${encodeURIComponent(token)}`,
    { headers: { Authorization: `Bearer ${await googleToken()}` } },
  )
  if ([400, 404, 410].includes(response.status)) return undefined
  if (!response.ok) throw new Error(`Google Play answered ${String(response.status)}; check that the service account may see orders`)
  return (await response.json()) as T
}

/** A purchase as Google says it stands; throws {@link Refused} for a token Google does not know or a purchase not paid. */
async function fromGoogle(token: string): Promise<Stated> {
  const id = `google:${token}`
  const renewing = await google<{
    subscriptionState: string
    lineItems?: { productId: string; expiryTime?: string }[]
    externalAccountIdentifiers?: { obfuscatedExternalAccountId?: string }
    testPurchase?: object
  }>('subscriptionsv2', token)
  const item = renewing?.lineItems?.[0]
  if (renewing !== undefined && item?.expiryTime !== undefined) {
    const stopped = ['SUBSCRIPTION_STATE_ON_HOLD', 'SUBSCRIPTION_STATE_PAUSED', 'SUBSCRIPTION_STATE_PENDING', 'SUBSCRIPTION_STATE_PENDING_PURCHASE_CANCELED']
    return {
      purchase: { id, store: 'google', product: item.productId, paid_until: item.expiryTime, revoked: stopped.includes(renewing.subscriptionState), test: renewing.testPurchase !== undefined },
      person: renewing.externalAccountIdentifiers?.obfuscatedExternalAccountId,
    }
  }
  const once = await google<{
    productLineItem?: { productId: string }[]
    purchaseStateContext?: { purchaseState?: string }
    obfuscatedExternalAccountId?: string
    testPurchaseContext?: object
  }>('productsv2', token)
  const product = once?.productLineItem?.[0]?.productId
  const state = once?.purchaseStateContext?.purchaseState
  if (once === undefined || product === undefined || (state !== 'PURCHASED' && state !== 'CANCELLED')) throw new Refused('Google Play knows no paid purchase by this token')
  return {
    purchase: { id, store: 'google', product, paid_until: null, revoked: state === 'CANCELLED', test: once.testPurchaseContext !== undefined },
    person: once.obfuscatedExternalAccountId,
  }
}

/** Write how known purchases stand now. */
async function update(purchase: Purchase, owner = ''): Promise<number> {
  const body = { ...purchase, checked_at: new Date().toISOString() }
  return (await rows(`purchases?id=eq.${encodeURIComponent(purchase.id)}${owner}`, { method: 'PATCH', body })).length
}

/** Keep a person's purchase; whoever showed it first has it, so one payment never opens the app for two people. */
async function keep({ purchase, person }: Stated, buyer: string): Promise<Response> {
  if (person !== undefined && person !== buyer) return forbidden()
  await rows('purchases?on_conflict=id', { method: 'POST', prefer: 'resolution=ignore-duplicates', body: { ...purchase, user_id: buyer } })
  if (await update(purchase, `&user_id=eq.${buyer}`) === 0) return forbidden()
  const running = purchase.paid_until === null || Date.parse(purchase.paid_until) > Date.now()
  return json({ id: purchase.id, paid: !purchase.revoked && running })
}

/** Ask Google again about its purchases: it has no signed report to send, and people end and get back payments there. */
async function askAgain(): Promise<{ asked: number }> {
  const known = await rows<{ id: string }>(`purchases?store=eq.google&revoked=is.false&select=id&order=checked_at&limit=${String(ASKED_AT_ONCE)}`)
  for (const { id } of known) {
    try {
      await update((await fromGoogle(id.slice('google:'.length))).purchase)
    } catch (error) {
      if (!(error instanceof Refused)) throw error
      await rows(`purchases?id=eq.${encodeURIComponent(id)}`, { method: 'PATCH', body: { revoked: true, checked_at: new Date().toISOString() } })
    }
  }
  return { asked: known.length }
}

export default async function handler(request: Request): Promise<Response> {
  if (isTimer(request)) return json(await askAgain())
  if (request.method !== 'POST') return json({ error: 'not-found' }, 404)
  const body = (await request.json().catch(() => ({}))) as { store?: unknown; token?: unknown; signedPayload?: unknown }
  try {
    if (new URL(request.url).pathname.endsWith('/store/apple')) {
      const report = signedByApple<{ data?: { signedTransactionInfo?: string } }>(String(body.signedPayload))
      // A report without a purchase, such as Apple's test report, changes nothing.
      if (report.data?.signedTransactionInfo !== undefined) await update(fromApple(report.data.signedTransactionInfo).purchase)
      return json({ received: true })
    }
    const person = personOf(request)
    if (person === null) return forbidden()
    if (typeof body.token !== 'string' || body.token === '' || body.token.length > 20_000) return json({ error: 'name the purchase' }, 400)
    switch (body.store) {
      case 'apple': return await keep(fromApple(body.token), person.id)
      case 'google': return await keep(await fromGoogle(body.token), person.id)
      default: return json({ error: 'name the store' }, 400)
    }
  } catch (error) {
    if (!(error instanceof Refused)) throw error
    console.log(`refused: ${error.message}`)
    return json({ error: 'not-a-purchase' }, 400)
  }
}
