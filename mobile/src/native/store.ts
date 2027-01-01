/**
 * The phone's own app store, announced to the web client's Account page as `window.avnStore`.
 *
 * A purchase is finished only after Aeven granted it. An unfinished one stays with the store, which reports it again:
 * the sweep at every connection and every return to the app hands those over, so a purchase survives a lost network, a
 * closed app and a payment that is approved hours later.
 */

import { AppState, Platform } from 'react-native'
import Constants from 'expo-constants'
import { requireOptionalNativeModule } from 'expo'
import {
  deepLinkToSubscriptions, ErrorCode, fetchProducts, finishTransaction, getAvailablePurchases, getPendingTransactionsIOS, initConnection,
  purchaseUpdatedListener, requestPurchase, restorePurchases, type ProductOrSubscription, type Purchase,
} from 'expo-iap'
import type { StoreOutcome, StorePermit, StorePrice, StoreProduct, StorePurchase, StoreShell } from '@aeven/client-ui-account-aeven/client'
import { window } from '../dom/document'

type Deliver = (purchase: StorePurchase) => Promise<boolean>

/** Credit is used up when it is granted, so the same product can be bought again. */
const isCredit = (productId: string): boolean => productId.startsWith('io.aeven.credits.')

/** Whom purchases are handed to, while a reader is signed in. */
let deliver: Deliver | undefined
/** Purchases on their way to Aeven, so the store's event and the payment sheet's answer share one delivery. */
const underway = new Map<string, Promise<boolean>>()
/** Purchases granted to this reader, which the store may go on reporting for a moment. */
const granted = new Set<string>()
/** What the store last said of each product; a Google subscription is bought by the token of its offer. */
const known = new Map<string, ProductOrSubscription>()
let connection: Promise<unknown> | undefined

/**
 * The connection to the store. Google's service can end it at any time, and only a new call to the library makes it
 * again; that call answers at once while the connection stands, so every use asks. Apple's has no service to lose.
 */
async function connected(): Promise<void> {
  const own = connection ??= initConnection().then((open) => { if (!open) throw new Error('store_unavailable') })
  let open = false
  try { await own; open = true } finally { if (connection === own && !(open && Platform.OS === 'ios')) connection = undefined }
}

/** What identifies one payment: Apple signs a transaction anew at each report, Google keeps one token. */
const keyOf = (purchase: Purchase): string => Platform.OS === 'ios' ? purchase.id : purchase.purchaseToken ?? purchase.id

/**
 * Hand a purchase to Aeven and finish it once it is granted.
 * @returns whether it was granted; rejects when Aeven refused it or could not be reached.
 */
function hand(purchase: Purchase): Promise<boolean> {
  const { productId, purchaseToken } = purchase
  if (deliver === undefined || !purchaseToken || purchase.purchaseState === 'pending') return Promise.resolve(false)
  const key = keyOf(purchase)
  if (granted.has(key)) return Promise.resolve(true)
  const running = underway.get(key)
  if (running !== undefined) return running
  const to = deliver
  const delivery = to({ productId, purchaseToken }).then(async (done) => {
    if (!done) return false
    if (to === deliver) granted.add(key)
    // Aeven settles a Google purchase itself, after which the store may refuse a second time. An Apple transaction that
    // stays open is reported again, and granting it again changes nothing.
    await finishTransaction({ purchase, isConsumable: isCredit(productId) }).catch(() => undefined)
    return true
  }).finally(() => { underway.delete(key) })
  underway.set(key, delivery)
  return delivery
}

/** The purchases the store still waits on Aeven for. */
async function unfinished(): Promise<readonly Purchase[]> {
  if (Platform.OS === 'ios') return getPendingTransactionsIOS()
  const owned = await getAvailablePurchases()
  return owned.filter(each => isCredit(each.productId) || !('isAcknowledgedAndroid' in each && each.isAcknowledgedAndroid === true))
}

/** Hand over what earlier runs left open. What fails here stays open for the next sweep. */
async function sweep(): Promise<void> {
  if (deliver === undefined) return
  try {
    await connected()
    await Promise.allSettled((await unfinished()).map(hand))
  } catch { /* The store is out of reach (no account, no network); the next return to the app asks again. */ }
}

function connect(to: Deliver): () => void {
  deliver = to
  granted.clear()
  underway.clear()
  // The event of a purchase nobody waits for: a renewal, an approval that came later, a code redeemed in the store.
  const purchases = purchaseUpdatedListener((purchase) => { hand(purchase).catch(() => { /* Open until the next sweep. */ }) })
  const returns = AppState.addEventListener('change', (state) => { if (state === 'active') void sweep() })
  void sweep()
  return () => {
    purchases.remove()
    returns.remove()
    if (deliver === to) deliver = undefined
  }
}

/** The weekly terms of a Google subscription: the base plan, before any other offer. */
function offerOf(product: ProductOrSubscription | undefined) {
  const offers = (product?.subscriptionOffers ?? []).filter(offer => Boolean(offer.offerTokenAndroid))
  return offers.find(offer => offer.id === offer.basePlanIdAndroid) ?? offers[0]
}

async function read(products: readonly StoreProduct[]): Promise<void> {
  await connected()
  const found = await fetchProducts({ skus: products.map(each => each.productId), type: 'all' })
  for (const product of (found ?? []) as readonly ProductOrSubscription[]) known.set(product.id, product)
}

async function prices(products: readonly StoreProduct[]): Promise<readonly StorePrice[]> {
  await read(products)
  return products.flatMap(({ productId, kind }) => {
    const product = known.get(productId)
    const terms = Platform.OS === 'android' && kind === 'plan' ? offerOf(product) : product
    if (product === undefined || typeof terms?.price !== 'number') return []
    return [{ productId, amountMicros: Math.round(terms.price * 1_000_000), currency: terms.currency ?? product.currency, display: terms.displayPrice }]
  })
}

/** Open the store's payment sheet. */
async function ask(product: StoreProduct, { accountToken, replaces }: StorePermit): Promise<readonly Purchase[]> {
  const { productId, kind } = product
  // Google takes the token of an offer it named lately, and without one it sells the first offer, whatever its terms.
  if (kind === 'plan' && (Platform.OS === 'android' || !known.has(productId))) await read([product])
  const offer = offerOf(known.get(productId))
  if (kind === 'plan' && Platform.OS === 'android' && offer === undefined) throw Object.assign(new Error('store_unavailable'), { code: ErrorCode.ItemUnavailable })
  const answer = kind === 'credit'
    ? await requestPurchase({
        type: 'in-app',
        request: { apple: { sku: productId, appAccountToken: accountToken }, google: { skus: [productId], obfuscatedAccountId: accountToken } },
      })
    : await requestPurchase({
        type: 'subs',
        request: {
          apple: { sku: productId, appAccountToken: accountToken },
          google: {
            skus: [productId],
            obfuscatedAccountId: accountToken,
            subscriptionOffers: offer?.offerTokenAndroid ? [{ sku: productId, offerToken: offer.offerTokenAndroid }] : [],
            // A dearer plan starts now for the rest of the week; a cheaper one starts when the paid week ends.
            ...(replaces === null
              ? {}
              : {
                  purchaseToken: replaces.lineId,
                  subscriptionProductReplacementParams: { oldProductId: replaces.productId, replacementMode: replaces.upgrade ? 'charge-prorated-price' : 'deferred' },
                }),
          },
        },
      })
  return answer === null || answer === undefined ? [] : Array.isArray(answer) ? answer : [answer]
}

async function buy(product: StoreProduct, permit: StorePermit): Promise<StoreOutcome> {
  await connected()
  let bought: readonly Purchase[]
  try {
    bought = await ask(product, permit)
  } catch (error) {
    switch ((error as { code?: string }).code) {
      case ErrorCode.UserCancelled: return 'cancelled'
      case ErrorCode.DeferredPayment:
      case ErrorCode.Pending: return 'pending'
      // Paid for earlier and never granted: this is the purchase to grant.
      case ErrorCode.AlreadyOwned: bought = (await getAvailablePurchases()).filter(each => each.productId === product.productId); break
      default: throw error
    }
  }
  const results = await Promise.all(bought.map(hand))
  return results.length > 0 && results.every(Boolean) ? 'bought' : 'pending'
}

async function restore(): Promise<void> {
  await connected()
  try {
    await restorePurchases()
  } catch (error) {
    // The App Store asks for the Apple account's password first, and the reader may think better of it.
    if ((error as { code?: string }).code === ErrorCode.UserCancelled) return
    throw error
  }
  granted.clear()
  const results = await Promise.allSettled([...await getAvailablePurchases(), ...await unfinished()].map(hand))
  // One purchase Aeven refuses does not undo the others; it stays open, and the next sweep hands it over again.
  const refused = results.find(each => each.status === 'rejected')
  if (refused !== undefined && !results.some(each => each.status === 'fulfilled' && each.value)) throw refused.reason
}

async function manage(productId?: string): Promise<void> {
  await connected()
  await deepLinkToSubscriptions({ skuAndroid: productId, packageNameAndroid: Constants.expoConfig?.android?.package })
}

// A binary built before the store was added has no store to announce, and the Account page then sells nothing.
if (requireOptionalNativeModule('ExpoIap') !== null) {
  const shell: StoreShell = { id: Platform.OS === 'ios' ? 'apple' : 'google', connect, prices, buy, restore, manage }
  ;(window as unknown as { avnStore?: StoreShell }).avnStore = shell
}
