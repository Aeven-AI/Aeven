/**
 * Buying through the phone's app store, which the phone app announces as `window.avnStore`.
 *
 * The app shows the store's payment sheet and hands every purchase over; Aeven reads the purchase from the store
 * itself before it grants anything, and only then does the app finish it. A purchase that was interrupted anywhere in
 * between is handed over again when the app next starts.
 */

import type { AccountSectionInjected } from './AccountSection.tsx'

/** The store a phone sells through. */
export type StoreId = 'apple' | 'google'

/** Who sold a plan, and so where it is changed. */
export type PlanSeller = 'stripe' | StoreId

/** The stores' own names, the same in every language. */
export const STORE_NAME: Readonly<Record<StoreId, string>> = { apple: 'App Store', google: 'Google Play' }

/** One product of `GET /api/cloud/store/products`. */
export interface StoreProduct {
  readonly productId: string
  readonly kind: 'plan' | 'credit'
  /** The plan it pays for by the week; null for credit. */
  readonly planId: string | null
  /** The credit it adds; null for a plan. */
  readonly creditUsdMicros: number | null
}

/** What the store charges for a product where the reader is. */
export interface StorePrice {
  readonly productId: string
  readonly amountMicros: number
  readonly currency: string
  /** The price as the store writes it. */
  readonly display: string
}

/** A product on sale, with its price here. */
export interface StoreItem extends StoreProduct {
  readonly price: StorePrice
}

/** `POST /api/cloud/store/prepare`. */
export interface StorePermit {
  /** Ties the purchase to the reader's account. */
  readonly accountToken: string
  /** The subscription a new plan takes over from; null for a first plan and for credit. */
  readonly replaces: { readonly lineId: string; readonly productId: string; readonly upgrade: boolean } | null
}

/** A purchase as the store reports it to the phone. */
export interface StorePurchase {
  readonly productId: string
  readonly purchaseToken: string
}

/** How an attempt to buy ended. `pending`: the store waits for the payment, such as a parent's approval. */
export type StoreOutcome = 'bought' | 'pending' | 'cancelled'

/** What the phone app does for this page. */
export interface StoreShell {
  readonly id: StoreId
  /**
   * Hand over every purchase the store reports, now and later, those of earlier runs included.
   * @param deliver - resolves to whether the purchase was granted and may be finished; rejects to be asked again.
   * @returns a disposer that stops the reports.
   */
  readonly connect: (deliver: (purchase: StorePurchase) => Promise<boolean>) => () => void
  /** The prices of products where the reader is; a product the store does not know is left out. */
  readonly prices: (products: readonly StoreProduct[]) => Promise<readonly StorePrice[]>
  /** Show the store's payment sheet; settles once the purchase was delivered, and rejects with the refusal's code. */
  readonly buy: (product: StoreProduct, permit: StorePermit) => Promise<StoreOutcome>
  /** Hand over again what the reader bought before, on this phone or another. */
  readonly restore: () => Promise<void>
  /** Open the store's own page of the reader's subscriptions. */
  readonly manage: (productId?: string) => Promise<void>
}

/** The store as the Account page uses it. */
export interface StoreAccess {
  readonly id: StoreId
  /** What is on sale, with its prices; empty when nothing is. Rejects when the store gave no price for any of it. */
  readonly items: () => Promise<readonly StoreItem[]>
  /** The items read last, or undefined before the first read. */
  readonly cached: () => readonly StoreItem[] | undefined
  /** Buy an item: Aeven allows it, the store charges it, and Aeven grants it. */
  readonly buy: (item: StoreItem) => Promise<StoreOutcome>
  readonly restore: () => Promise<void>
  readonly manage: (productId?: string) => Promise<void>
  /** Grant what the store reports, for as long as the reader is signed in. */
  readonly connect: () => () => void
}

/**
 * The store the phone app announces.
 * @returns the store, or undefined in a browser, in the desktop app, and in a phone app that sells nothing.
 */
export function storeShell(): StoreShell | undefined {
  return (window as { avnStore?: StoreShell }).avnStore
}

/**
 * The store as the Account page uses it, over Aeven's routes.
 * @param shell - the phone app's half.
 * @param cloud - calls an `/api/cloud` route as the reader.
 * @returns the store.
 */
export function storeAccess(shell: StoreShell, cloud: AccountSectionInjected['cloud']): StoreAccess {
  let known: readonly StoreItem[] | undefined
  const post = <T>(path: string, body: object): Promise<T> =>
    cloud<T>(path, { method: 'POST', body: JSON.stringify({ store: shell.id, ...body }) })
  return {
    id: shell.id,
    cached: () => known,
    items: async () => {
      const { products } = await cloud<{ readonly products: readonly StoreProduct[] }>(`/store/products?store=${shell.id}`)
      const prices = products.length === 0 ? [] : await shell.prices(products)
      known = products.flatMap((product) => {
        const price = prices.find(each => each.productId === product.productId)
        return price === undefined ? [] : [{ ...product, price }]
      })
      // Products without one price between them were not read: nobody can buy them, and no other price is theirs.
      if (products.length > 0 && known.length === 0) {
        known = undefined
        throw new Error('store_unavailable')
      }
      return known
    },
    buy: async (item) => {
      const permit = await post<StorePermit>('/store/prepare', { productId: item.productId })
      return shell.buy(item, permit)
    },
    restore: () => shell.restore(),
    manage: productId => shell.manage(productId),
    connect: () => shell.connect(async ({ productId, purchaseToken }) => {
      const { outcome } = await post<{ readonly outcome: string }>('/store/purchases', { productId, purchaseToken })
      return outcome !== 'pending'
    }),
  }
}
