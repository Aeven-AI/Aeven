// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AccountSection, type AccountSectionProps } from '../src/client/AccountSection.tsx'
import type { CloudPayment, CloudPlan } from '../src/client/cloud.ts'
import { en } from '../src/client/locales.ts'
import { storeAccess, type StoreShell } from '../src/client/store.ts'

const period = { id: 'period-1', startsAt: '2026-10-01T00:00:00.000Z', endsAt: '2026-11-01T00:00:00.000Z' }

const usage = {
  plan: 'pro',
  planName: 'Pro',
  status: 'active',
  billingPeriod: { ...period, renews: true },
  usage: { tokens: 0, inputTokens: 0, outputTokens: 0, reasoningTokens: 0, cacheHitInputTokens: 0, requests: 0 },
  allowance: { usedPercent: 0, remainingPercent: 100 },
  balance: { purchasedUsdMicros: 0, currency: 'USD' },
  actions: [],
}

const subscription = {
  plan: 'pro',
  planName: 'Pro',
  status: 'active',
  renews: true,
  price: { monthlyUsdMicros: 20_000_000, currency: 'USD' },
  billingPeriod: period,
  managed: false,
  cancelAtPeriodEnd: false,
  pendingPlan: null,
}

const credit = (type: 'topup' | 'refund' | 'adjustment', micros: number, createdAt: string): CloudPayment =>
  ({ kind: 'credit', type, amountUsdMicros: micros, currency: 'USD', createdAt })

const plan = (micros: number, createdAt: string): CloudPayment =>
  ({ kind: 'subscription', type: null, amountUsdMicros: micros, currency: 'USD', createdAt })

/**
 * Render the account page with one payment answer. The other account routes answer
 * with an empty account, so only the usage group carries content.
 * @param payments - what `/payments` answers with, or a refusal.
 * @param warm - whether the page finds every answer already read.
 * @param plans - the plans on offer.
 * @param store - the phone's app store.
 * @returns the render handle, and the route double.
 */
function show(payments: readonly CloudPayment[] | Error, warm = false, plans: readonly object[] = [], store?: object) {
  const cloud = vi.fn(async (path: string) => {
    if (path === '/usage') return usage
    if (path === '/subscription') return subscription
    if (path === '/topup/options') return { enabled: false, currency: null, presets: [] }
    if (path === '/wallet') {
      return { currency: 'USD', balance: { purchasedUsdMicros: 0, currency: 'USD' }, transactions: [] }
    }
    if (path === '/plans') return { subscriptionsEnabled: false, plans }
    if (path === '/payments') {
      if (payments instanceof Error) throw payments
      return { currency: 'USD', payments: payments }
    }
    throw new Error(`unexpected route ${path}`)
  })
  const known: Record<string, unknown> = {
    '/usage': usage, '/subscription': subscription, '/topup/options': { enabled: false, currency: null, presets: [] },
    '/wallet': { currency: 'USD', balance: { purchasedUsdMicros: 0, currency: 'USD' }, transactions: [] },
    '/plans': { subscriptionsEnabled: false, plans: [] }, '/payments': { currency: 'USD', payments },
  }
  const props = {
    reader: () => ({ userId: 'reader-1', displayName: 'Ollie', email: 'ollie@example.test' }),
    signOut: vi.fn(),
    setImage: vi.fn(async () => undefined),
    removeImage: vi.fn(async () => {}),
    mfa: vi.fn(async () => ({ enabled: false })),
    security: {
      cached: () => false,
      read: async () => false,
      record: () => {},
    },
    cloud,
    ...store === undefined ? {} : { store },
    cached: (path: string) => (warm ? known[path] : undefined),
    t: vi.fn((key: keyof typeof en, values: Readonly<Record<string, string>> = {}) =>
      en[key].replace(/\{(\w+)\}/g, (slot, name: string) => values[name] ?? slot)),
    renderSlot: () => null,
  }
  const page = (shown: boolean) => <AccountSection {...{ ...props, shown } as unknown as AccountSectionProps} />
  const rendered = render(page(true))
  return { ...rendered, cloud, t: props.t, show: (shown: boolean) => { rendered.rerender(page(shown)) } }
}

afterEach(cleanup)

describe('the first drawing of the page', () => {
  it('waits for the answers, and shows them at once when they were read before', () => {
    expect(show([]).t).toHaveBeenCalledWith('section.loading')
    cleanup()
    const { t } = show([], true)
    expect(screen.getByText(en['usage.payments'])).toBeDefined()
    expect(t).not.toHaveBeenCalledWith('section.loading')
  })
})

describe('the plans in the phone app', () => {
  const plans = [['pro', 20], ['heavy', 100]].map(([id, dollars]) => ({ id, name: id, price: { monthlyUsdMicros: Number(dollars) * 1_000_000, currency: 'USD' } }))
  const store = (items: readonly object[]) => ({ id: 'google', cached: () => items, items: async () => items })

  it('carry the web price and no button until the store sells them', async () => {
    show([], false, plans, store([]))
    expect(await screen.findByText('$100')).toBeDefined()
    expect(screen.getAllByText(en['plan.perMonth'])).toHaveLength(2)
    expect(screen.queryByText(en['store.perWeek'])).toBeNull()
    expect(screen.queryByRole('button', { name: en['plan.upgrade'] })).toBeNull()
  })

  it('carry the store price and a button once it does', async () => {
    show([], false, plans, store([{ productId: 'heavy.week', kind: 'plan', planId: 'heavy', creditUsdMicros: null, price: { productId: 'heavy.week', amountMicros: 27_000_000, currency: 'EUR', display: '27 EUR' } }]))
    expect(await screen.findByText('27 EUR')).toBeDefined()
    expect(screen.queryByText('$100')).toBeNull()
    // The store's price is all a buyer reads, on the plan and in the dialog that starts the purchase.
    fireEvent.click(screen.getByRole('button', { name: en['plan.upgrade'] }))
    const dialog = await screen.findByRole('dialog')
    expect(dialog.textContent).toContain(`${en['store.totalWeek']}27 EUR`)
    expect(document.body.textContent).not.toMatch(/fee/i)
  })

  it('keep the label of the purchase button in place, under a spinner in its own colour, while the store answers', async () => {
    const heavy = { productId: 'heavy.week', kind: 'plan', planId: 'heavy', creditUsdMicros: null, price: { productId: 'heavy.week', amountMicros: 27_000_000, currency: 'EUR', display: '27 EUR' } }
    show([], false, plans, { ...store([heavy]), buy: () => new Promise(() => {}) })
    fireEvent.click(await screen.findByRole('button', { name: en['plan.upgrade'] }))
    const buy = (await screen.findByText(en['store.continue'])).closest('button')!
    fireEvent.click(buy)
    expect(buy.getAttribute('aria-busy')).toBe('true')
    expect(buy.textContent).toBe(en['store.continue'])
    expect(buy.querySelector('[class*="busySpinner"]')).not.toBeNull()
  })

  it('show the free plan in the currency of the store beside the plans it sells', async () => {
    const free = { id: 'free', name: 'free', price: { monthlyUsdMicros: 0, currency: 'USD' } }
    show([], false, [free, ...plans], store([{ productId: 'heavy.week', kind: 'plan', planId: 'heavy', creditUsdMicros: null, price: { productId: 'heavy.week', amountMicros: 27_000_000, currency: 'EUR', display: '27 EUR' } }]))
    expect(await screen.findByText('27 EUR')).toBeDefined()
    expect(screen.getByText('€0')).toBeDefined()
    expect(screen.queryByText('$0')).toBeNull()
  })

  it('make way for a retry when the store gives no price, and return with the store price', async () => {
    const heavy = { productId: 'heavy.week', kind: 'plan', planId: 'heavy', creditUsdMicros: null }
    const prices = vi.fn(async () => [] as readonly object[])
    const access = storeAccess({ id: 'apple', prices } as unknown as StoreShell, (async () => ({ products: [heavy] })) as Parameters<typeof storeAccess>[1])
    show([], false, plans, access)
    const retries = await screen.findAllByRole('button', { name: en['section.retry'] })
    expect(retries).toHaveLength(2)
    expect(document.body.textContent).not.toContain('$100')
    expect(screen.queryByText(en['plan.perMonth'])).toBeNull()

    prices.mockResolvedValue([{ productId: 'heavy.week', amountMicros: 27_000_000, currency: 'EUR', display: '27 EUR' }])
    fireEvent.click(retries[0]!)
    expect(await screen.findByText('27 EUR')).toBeDefined()
    expect(screen.queryByRole('button', { name: en['section.retry'] })).toBeNull()
  })
})

describe('the usage payment history', () => {
  it('lists plan and credit payments as soon as the page has answered, with no control to open them', async () => {
    show([plan(20_000_000, '2026-10-02T09:00:00.000Z'), credit('topup', 25_000_000, '2026-10-05T10:00:00.000Z')])

    expect(await screen.findByText(en['usage.payments'])).toBeDefined()
    expect(screen.getByText(en['activity.subscription'])).toBeDefined()
    expect(screen.getByText(en['activity.topup'])).toBeDefined()
    // Payment history is part of the page, so it carries no show/hide control.
    expect(screen.queryByRole('button', { name: /show|hide/i })).toBeNull()
  })

  it('states an empty statement when nothing has been paid', async () => {
    show([])

    expect(await screen.findByText(en['activity.empty'])).toBeDefined()
    expect(screen.queryByText(en['activity.topup'])).toBeNull()
  })

  it('offers a retry in place of the list when the payment read failed', async () => {
    const { cloud } = show(new Error('unavailable'))

    const retry = await screen.findByRole('button', { name: en['section.retry'] })
    expect(screen.getByText(en['usage.payments'])).toBeDefined()
    // The retry re-reads the broken route rather than the whole page.
    const before = cloud.mock.calls.filter(call => call[0] === '/payments').length
    fireEvent.click(retry)
    expect(cloud.mock.calls.filter(call => call[0] === '/payments').length).toBeGreaterThan(before)
  })
})

describe('the plan cards', () => {
  it('state the allowance as the price rounded up to the dollar, beside the price itself', async () => {
    const offer = (id: string, name: string, micros: number): CloudPlan =>
      ({ id, name, price: { monthlyUsdMicros: micros, currency: 'USD' }, recommended: false })
    show([], false, [offer('pro', 'Pro', 9_990_000), offer('heavy', 'Heavy', 19_990_000), offer('superheavy', 'Super Heavy', 100_000_000)])

    expect(await screen.findByText('10 credits every month')).toBeDefined()
    expect(screen.getByText('$9.99')).toBeDefined()
    expect(screen.getByText('20 credits every month')).toBeDefined()
    expect(screen.getByText('$19.99')).toBeDefined()
    expect(screen.getByText('100 credits every month')).toBeDefined()
  })
})

describe('returning to the window', () => {
  it('reads the plan and the credits again, and for a hidden page only once it shows', async () => {
    const { cloud, show: setShown } = show([])
    await screen.findByText(en['activity.empty'])
    const reads = () => cloud.mock.calls.filter(call => call[0] === '/usage').length
    const first = reads()
    fireEvent.focus(window)
    expect(reads()).toBe(first + 1)
    setShown(false)
    fireEvent.focus(window)
    fireEvent.focus(window)
    expect(reads()).toBe(first + 1)
    setShown(true)
    expect(reads()).toBe(first + 2)
    await screen.findByText(en['activity.empty'])
  })
})
