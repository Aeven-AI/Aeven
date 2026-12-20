// Buying digital goods in the phone app, through the App Store and Google Play. The server function `store` checks
// each purchase; a screen opens what was bought only from the person's row in `purchases`, never from what is here.
import { requireOptionalNativeModule } from 'expo'
import { Platform } from 'react-native'
import type { Purchase } from 'expo-iap'
import { db } from './aeven-db'

/** Whether this copy of the app can buy: one from a store or TestFlight, not the preview, Expo Go or the web. */
export const canBuy = Platform.OS !== 'web' && requireOptionalNativeModule('ExpoIap') !== null

/** A thing for sale, with the price as the store shows it to this person. */
export interface Offer {
  readonly id: string
  readonly title: string
  readonly price: string
  readonly kind: 'once' | 'subscription'
}

/** Products that can be bought again after they are used up, such as a pack of credits. */
export type UsedUp = (productId: string) => boolean

// Loaded only where the app can buy: without its native part, the package fails as soon as it is imported.
const store = () => import('expo-iap')

/** Connect to the store once. */
let connected: Promise<unknown> | undefined
const connect = async () => {
  const iap = await store()
  connected ??= iap.initConnection()
  await connected
  return iap
}

/** Have the server check a purchase, then tell the store it arrived; an unchecked one stays open and comes back. */
async function settle(purchase: Purchase, usedUp: UsedUp): Promise<boolean> {
  if (purchase.purchaseState !== 'purchased' || !purchase.purchaseToken) return false
  const { data, error } = await db.functions.invoke('store', {
    body: { store: Platform.OS === 'ios' ? 'apple' : 'google', token: purchase.purchaseToken },
  })
  if (error) return false
  const iap = await connect()
  await iap.finishTransaction({ purchase, isConsumable: usedUp(purchase.productId) })
  return (data as { paid: boolean }).paid
}

/** What the stores sell under these ids; empty where the app cannot buy. */
export async function offers(ids: { readonly once?: string[]; readonly subscriptions?: string[] }): Promise<Offer[]> {
  if (!canBuy) return []
  const iap = await connect()
  const found: Offer[] = []
  for (const [kind, type, skus] of [['once', 'in-app', ids.once], ['subscription', 'subs', ids.subscriptions]] as const) {
    if (skus === undefined || skus.length === 0) continue
    for (const product of (await iap.fetchProducts({ skus, type })) ?? []) {
      found.push({ id: product.id, title: product.title, price: product.displayPrice, kind })
    }
  }
  return found
}

/**
 * Open the store's own payment sheet. `listenToPurchases` hears how it ended.
 * @param userId the signed-in person's id, which the store keeps with the purchase.
 */
export async function buy(offer: Offer, userId: string): Promise<void> {
  const iap = await connect()
  if (offer.kind === 'once') {
    await iap.requestPurchase({ type: 'in-app', request: { apple: { sku: offer.id, appAccountToken: userId }, google: { skus: [offer.id], obfuscatedAccountId: userId } } })
    return
  }
  const product = ((await iap.fetchProducts({ skus: [offer.id], type: 'subs' })) ?? [])[0]
  const details = product !== undefined && 'subscriptionOffers' in product ? product.subscriptionOffers : undefined
  const offerToken = details?.find(detail => detail.offerTokenAndroid)?.offerTokenAndroid
  await iap.requestPurchase({
    type: 'subs',
    request: {
      apple: { sku: offer.id, appAccountToken: userId },
      google: {
        skus: [offer.id], obfuscatedAccountId: userId,
        ...(offerToken ? { subscriptionOffers: [{ sku: offer.id, offerToken }] } : {}),
      },
    },
  })
}

/**
 * Hear about purchases while a signed-in person uses the app; start it once, in the root layout.
 * @returns the function that stops it.
 */
export function listenToPurchases(onPaid: () => void, onFailed: (canceled: boolean) => void, usedUp: UsedUp = () => false): () => void {
  if (!canBuy) return () => {}
  let stop = () => {}
  let ended = false
  void connect().then((iap) => {
    if (ended) return
    const bought = iap.purchaseUpdatedListener((purchase) => { void settle(purchase, usedUp).then((paid) => { if (paid) onPaid() }) })
    const failed = iap.purchaseErrorListener((error) => { onFailed(error.code === iap.ErrorCode.UserCancelled) })
    stop = () => { bought.remove(); failed.remove() }
  }).catch(() => { onFailed(false) })
  return () => { ended = true; stop() }
}

/** Find what the person bought before, also on another phone. Apple asks for a button that does this. */
export async function restore(usedUp: UsedUp = () => false): Promise<boolean> {
  if (!canBuy) return false
  const iap = await connect()
  const results = await Promise.all((await iap.getAvailablePurchases()).map(async purchase => await settle(purchase, usedUp)))
  return results.includes(true)
}
