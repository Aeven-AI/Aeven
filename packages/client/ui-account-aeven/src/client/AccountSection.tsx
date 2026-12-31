/** The Account settings page: who is signed in, the plans, their credits, and this period's usage. */
import { useCallback, useEffect, useId, useRef, useState, type ChangeEvent, type CSSProperties, type ReactNode } from 'react'
import {
  Button, IconCheckOutline14, IconLucideCamera, IconRightUpOutline16, IconTrashOutline16,
  LoadingBlock, Modal, SectionHeader, SettingsGroup, SettingsRow, Spinner, Switch,
} from '@aeven/client-ui-primitives'
import type { InjectFace, PropsLocale, PropsRenderSlots, PropsRuntime } from '@aeven/client-ui-slots'
import { externalWindow, MfaForm, useChangesWhileShown } from '@aeven/client-ui-primitives'
import type { AevenReader } from '@aeven/client-ui-auth-aeven'
import { Avatar } from './Avatar.tsx'
import { StoreDialog, StoreFailure, type StoreChange } from './StoreDialog.tsx'
import { aiConsentShell } from './ai-consent.ts'
import { STORE_NAME, type StoreAccess, type StoreItem } from './store.ts'
import type { AccountReader } from './AccountMenu.tsx'
import {
  MICROS_PER_USD,
  type BillingPortal, type CloudPayment, type CloudPayments, type CloudPlan, type CloudPlans,
  type CloudSubscription, type CloudUsage, type CloudWallet, type SubscriptionCheckout, type TopUpCheckout,
  type TopUpOptions,
} from './cloud.ts'
import type { AccountAevenKey, NS } from './locales.ts'
import css from './AccountSection.module.css'
import '../vendor/aeven-account.css'

/** Registration-side face of the Account section. */
export interface AccountSectionInjected {
  /** The signed-in reader, or undefined when nobody is. */
  reader: () => AccountReader | undefined
  /** Authenticator enrollment and account protection operations. */
  mfa: AevenReader['mfa']
  /**
   * The two-factor status, kept from one visit to the next: the answer changes only
   * when the reader changes it here, so re-reading it on every visit buys nothing
   * and costs the page its first paint.
   */
  security: {
    /** The status read last, or undefined when it has never been read. */
    readonly cached: () => boolean | undefined
    /** Read the status and keep the answer for the next visit. */
    readonly read: () => Promise<boolean>
    /** Record a status the reader just changed, so the next visit paints it. */
    readonly record: (enabled: boolean) => void
  }
  /** End the Aeven session and return the reader to the sign-in screen. */
  signOut: () => void
  /**
   * Store the picture the reader picked on their account.
   * @param image - the file the reader picked.
   * @returns the picture's absolute URL, absent when the account now has none.
   */
  setImage: (image: File) => Promise<string | undefined>
  /** Remove the reader's picture, leaving the initial in its place. */
  removeImage: () => Promise<void>
  /**
   * Call one of Aeven's `/api/cloud` account routes as the reader.
   * @param path - the route below `/api/cloud`.
   * @param init - method and body.
   * @returns the decoded response body.
   */
  cloud: <T>(path: string, init?: RequestInit) => Promise<T>
  /**
   * The last accepted answer for a route this page already read.
   * @param path - the route below `/api/cloud`.
   * @returns that answer, or undefined when the route has not settled yet.
   */
  cached: (path: string) => unknown
  /**
   * Host route, relative to the page, that streams the reader's data export as a zip; the fallback download where
   * the page cannot save a stream itself, authenticated by the Host account cookie.
   */
  exportUrl: string
  /**
   * Request the export through the page's authenticated Host transport, as the page's RPC calls are sent. The desktop
   * window's own scheme carries no Host cookie, so its export must go this way.
   * @returns the Host's response, whose body streams the zip.
   */
  fetchExport: () => Promise<Response>
  /**
   * How far the running export is, read from the Host.
   * @returns a fraction from 0 to just below 1, or undefined when the Host reports none.
   */
  exportProgress: () => Promise<number | undefined>
  /**
   * Schedule the reader's account for deletion. On success the API has signed every session out.
   * @param email - the account's email address, typed by the reader to confirm.
   * @param code - an authenticator or recovery code, required when two-factor protection is on.
   * @returns when the account will be erased, as an ISO date.
   */
  requestDeletion: (email: string, code?: string) => Promise<{ readonly purgeAt: string }>
  /** The phone's app store, the only way to pay in the phone app; absent everywhere else, where Stripe takes payments. */
  store?: StoreAccess
}

/** Full component props assembled by the slot renderer. */
export type AccountSectionProps =
  PropsRuntime<'settings.section'>
  & PropsRenderSlots<'account.security'>
  & PropsLocale<typeof NS>
  & InjectFace<AccountSectionInjected>

type Translate = AccountSectionProps['t']
type Load<T> = { readonly status: 'loading' } | { readonly status: 'error' } | { readonly status: 'ready'; readonly value: T }

/**
 * Feature lines per plan id. The plans, prices, and the recommended tier come from
 * `/plans`; the copy describing them is this client's, so it stays translated. A plan
 * the client does not know shows its server description instead.
 */
const FEATURES: Readonly<Record<string, readonly AccountAevenKey[]>> = {
  free: ['plan.feature.models', 'plan.feature.preview', 'plan.feature.storage'],
  pro: ['plan.feature.models', 'plan.feature.allowance', 'plan.feature.credits', 'plan.feature.storage'],
  heavy: ['plan.feature.everythingPro', 'plan.feature.allowance', 'plan.feature.multiple', 'plan.feature.storage'],
  superheavy: ['plan.feature.everythingHeavy', 'plan.feature.allowance', 'plan.feature.multiple', 'plan.feature.storage'],
}

/** The plan every account without a subscription is on. */
const FREE_PLAN = 'free'

/** Allowance use at which the page suggests upgrading. */
const NUDGE_PERCENT = 80

/** The allowance bar reads the percentage it fills from a row-local property. */
type MeterStyle = CSSProperties & { readonly '--avn-usage-percent': string }

/** What each purchased-credit line was. */
const PAYMENT_LABEL: Readonly<Record<'topup' | 'refund' | 'adjustment', AccountAevenKey>> = {
  topup: 'activity.topup',
  refund: 'activity.refund',
  adjustment: 'activity.adjustment',
}

function money(micros: number, currency: string, whole = false): string {
  const amount = micros / MICROS_PER_USD
  return new Intl.NumberFormat(undefined, {
    style: 'currency',
    currency,
    ...whole && Number.isInteger(amount) ? { minimumFractionDigits: 0, maximumFractionDigits: 0 } : {},
  }).format(amount)
}

/** Credit as a bare number: one credit is what one US dollar buys, and no currency is shown for it. */
function creditNumber(micros: number): string {
  const amount = micros / MICROS_PER_USD
  return new Intl.NumberFormat(undefined, Number.isInteger(amount)
    ? { maximumFractionDigits: 0 }
    : { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(amount)
}

/** Credit as the page names it, such as "5 credits". Prices, fees and taxes are money, see {@link money}. */
function credits(t: Translate, micros: number): string {
  return t(micros === MICROS_PER_USD ? 'credits.one' : 'credits.many', { n: creditNumber(micros) })
}

/** What a payment line shows: the credit an adjustment gave, or the money a payment moved. */
function paymentAmount(t: Translate, line: CloudPayment): string {
  return line.type === 'adjustment' ? credits(t, line.amountUsdMicros) : money(line.amountUsdMicros, line.currency)
}

function count(value: number): string {
  return new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 }).format(value)
}

function day(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

function fullDay(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' })
}

function planName(plan: CloudPlan, t: Translate): string {
  return plan.id === FREE_PLAN ? t('plan.free') : plan.name
}

function priceOf(plan: CloudPlan): number {
  return plan.price?.monthlyUsdMicros ?? 0
}

/**
 * What a plan lets the reader spend in one period: the monthly price rounded up to the dollar, or a week's share of it
 * for a plan bought through an app store.
 * @param plan - the plan.
 * @param weekly - whether a period is a week.
 * @returns the allowance in micros.
 */
function allowanceOf(plan: CloudPlan, weekly: boolean): number {
  const month = Math.ceil(priceOf(plan) / MICROS_PER_USD) * MICROS_PER_USD
  return weekly ? Math.ceil(month * 12 / 52) : month
}

/** What the page shows of the phone's app store: the store, and what it has on sale here. */
interface StoreOffer {
  readonly access: StoreAccess
  readonly items: readonly StoreItem[]
  /** Reads the prices again; present only while they could not be read. */
  readonly retry: (() => void) | undefined
  /** Address of the pages with the terms and the privacy policy; absent where the deployment names none. */
  readonly legalUrl: string | undefined
}

/** What the page reads below `/api/cloud` before it draws. */
const ROUTES = {
  usage: '/usage', subscription: '/subscription', options: '/topup/options', wallet: '/wallet', plans: '/plans', payments: '/payments',
} as const

/**
 * Read what the page draws before it opens, so its first visit finds the answers as a later one does.
 * @param face - the account face.
 */
export function warmAccountSection({ cloud, security, store }: Pick<AccountSectionInjected, 'cloud' | 'security' | 'store'>): void {
  const reads: Promise<unknown>[] = Object.values(ROUTES).map(path => cloud(path))
  if (security.cached() === undefined) reads.push(security.read())
  if (store !== undefined && store.cached() === undefined) reads.push(store.items())
  // The page reads a failed one again and shows its error there.
  void Promise.allSettled(reads)
}

/**
 * Load one account route and keep its latest outcome. The page's own cache
 * seeds the first state, so a revisit paints that answer and re-reads behind it
 * instead of showing the spinner again.
 * @param cloud - the account face's route reader.
 * @param cached - the account face's last-answer reader.
 * @param path - the route below `/api/cloud`.
 * @returns the outcome, a reload that shows the spinner, and a quiet refresh that does not.
 */
function useLoad<T>(
  cloud: AccountSectionInjected['cloud'],
  cached: AccountSectionInjected['cached'],
  path: string,
): { state: Load<T>; reload: () => void; refresh: () => Promise<T | undefined> } {
  const [state, setState] = useState<Load<T>>(() => {
    const value = cached(path) as T | undefined
    return value === undefined ? { status: 'loading' } : { status: 'ready', value }
  })
  const live = useRef(true)
  const refresh = useCallback(async () => {
    try {
      const value = await cloud<T>(path)
      if (live.current) setState({ status: 'ready', value })
      return value
    } catch {
      // The failure is shown as the row's error state with a retry.
      if (live.current) setState(current => current.status === 'ready' ? current : { status: 'error' })
      return undefined
    }
  }, [cloud, cached, path])
  const reload = useCallback(() => {
    setState({ status: 'loading' })
    void refresh()
  }, [refresh])
  useEffect(() => {
    live.current = true
    void refresh()
    return () => { live.current = false }
  }, [refresh])
  return { state, reload, refresh }
}

/**
 * The two-factor status: the cached answer paints, and a visit without one reads it.
 * @param security - the cached status face.
 * @returns the outcome, a reload, and a recorder for a status the reader just changed.
 */
function useTwoFactor(security: AccountSectionInjected['security']): {
  state: Load<boolean>
  reload: () => void
  record: (enabled: boolean) => void
} {
  const [state, setState] = useState<Load<boolean>>(() => {
    const known = security.cached()
    return known === undefined ? { status: 'loading' } : { status: 'ready', value: known }
  })
  const live = useRef(true)
  const reload = useCallback(() => {
    setState({ status: 'loading' })
    void security.read().then(
      (value) => { if (live.current) setState({ status: 'ready', value }) },
      () => { if (live.current) setState({ status: 'error' }) },
    )
  }, [security])
  useEffect(() => {
    live.current = true
    // A cached answer is the page's answer; only a visit without one reads again.
    if (security.cached() === undefined) reload()
    return () => { live.current = false }
  }, [reload, security])
  const record = useCallback((enabled: boolean) => {
    security.record(enabled)
    setState({ status: 'ready', value: enabled })
  }, [security])
  return { state, reload, record }
}

/**
 * Render the Account section.
 * @param props - composed slot props and the account face.
 * @returns the section element tree.
 */
export function AccountSection(props: AccountSectionProps) {
  const { t, cloud, cached } = props
  const usage = useLoad<CloudUsage>(cloud, cached, ROUTES.usage)
  const subscription = useLoad<CloudSubscription>(cloud, cached, ROUTES.subscription)
  const options = useLoad<TopUpOptions>(cloud, cached, ROUTES.options)
  const wallet = useLoad<CloudWallet>(cloud, cached, ROUTES.wallet)
  const plans = useLoad<CloudPlans>(cloud, cached, ROUTES.plans)
  const payments = useLoad<CloudPayments>(cloud, cached, ROUTES.payments)
  const twoFactor = useTwoFactor(props.security)
  const { store: access } = props
  const readStore = useCallback(<T,>() => (access === undefined ? Promise.resolve([]) : access.items()) as Promise<T>, [access])
  const cachedStore = useCallback(() => access === undefined ? [] : access.cached(), [access])
  const storeItems = useLoad<readonly StoreItem[]>(readStore, cachedStore, '/store')
  const helpCenterUrl = props.reader()?.helpCenterUrl
  const store: StoreOffer | undefined = access === undefined
    ? undefined
    : {
      access,
      items: storeItems.state.status === 'ready' ? storeItems.state.value : [],
      retry: storeItems.state.status === 'error' ? storeItems.reload : undefined,
      legalUrl: helpCenterUrl === undefined ? undefined : `${helpCenterUrl}/${t('helpCenter.locale')}/docs`,
    }
  const refreshPlan = useCallback(async () => {
    void usage.refresh()
    return subscription.refresh()
  }, [usage.refresh, subscription.refresh])
  // Billing changes happen in other windows — Stripe checkout, the billing
  // portal — so returning to the app is when the plan, balance, or payment
  // state may have moved. Each return re-reads them quietly.
  useChangesWhileShown(props.shown, observeReturn, () => {
    void subscription.refresh()
    void usage.refresh()
    void wallet.refresh()
    void payments.refresh()
  })
  const refreshBalance = useCallback(async () => {
    void wallet.refresh()
    // The purchase that just settled is a payment as well as a balance change.
    void payments.refresh()
    return (await usage.refresh())?.balance.purchasedUsdMicros
  }, [usage.refresh, wallet.refresh, payments.refresh])

  // The page appears in one step. The four routes settle independently, and
  // letting each group swap its loading row for its own content as that route
  // landed moved every group below it — the plan grid alone is hundreds of
  // pixels, and the usage group only exists once `/usage` has answered. The
  // latch lets a group be retried from its own error row without the rest of
  // the page collapsing back to the spinner.
  const settled = [subscription, usage, options, wallet, plans, payments, storeItems].every(load => load.state.status !== 'loading')
    && twoFactor.state.status !== 'loading'
  const [painted, setPainted] = useState(settled)
  useEffect(() => {
    if (settled) setPainted(true)
  }, [settled])
  const accountEmail = props.reader()?.email

  return (
    <div className={css.section}>
      <SectionHeader title={t('section.nav')} description={t('section.intro')} />

      {/* One loader for the section. Every read it shows settles before it is drawn,
          so no row can appear above or below a part of the page still arriving. */}
      {!painted && <LoadingBlock label={t('section.loading')} />}

      {painted && <>
        <Identity {...props} />
        <Group>
          <Loaded t={t} load={subscription.state} retry={subscription.reload}>
            {value => (
              <Plans
                t={t}
                cloud={cloud}
                subscription={value}
                plans={plans.state.status === 'ready' ? plans.state.value : undefined}
                usage={usage.state.status === 'ready' ? usage.state.value : undefined}
                store={store}
                refresh={refreshPlan}
              />
            )}
          </Loaded>
        </Group>

        <Group title={t('credits.heading')}>
          <Loaded t={t} load={usage.state} retry={usage.reload}>
            {value => (
              <Credits
                t={t}
                cloud={cloud}
                usage={value}
                options={options.state.status === 'ready' ? options.state.value : undefined}
                store={store}
                refresh={refreshBalance}
              />
            )}
          </Loaded>
        </Group>

        {usage.state.status === 'ready' && (
          <Group
            title={t('usage.heading')}
            aside={t('usage.period', {
              start: day(usage.state.value.billingPeriod.startsAt),
              end: day(usage.state.value.billingPeriod.endsAt),
            })}
          >
            <Usage t={t} usage={usage.state.value} payments={payments.state} retryPayments={payments.reload} />
          </Group>
        )}

        <YourData
          {...props}
          mfaEnabled={twoFactor.state.status === 'ready' && twoFactor.state.value}
          subscription={subscription.state.status === 'ready' ? subscription.state.value : undefined}
          usage={usage.state.status === 'ready' ? usage.state.value : undefined}
        />
        <Security mfa={props.mfa} t={t} status={twoFactor.state} reload={twoFactor.reload} record={twoFactor.record}>
          {props.renderSlot('account.security', { shown: props.shown, ...accountEmail === undefined ? {} : { email: accountEmail } })}
        </Security>
      </>}
    </div>
  )
}

function Group({ title, aside, children }: { readonly title?: string; readonly aside?: string; readonly children: ReactNode }) {
  return <SettingsGroup title={title} aside={aside}>{children}</SettingsGroup>
}

function Loaded<T>({ t, load, retry, children }: {
  readonly t: Translate
  readonly load: Load<T>
  readonly retry: () => void
  readonly children: (value: T) => ReactNode
}) {
  if (load.status === 'loading') return <LoadingBlock label={t('section.loading')} />
  if (load.status === 'error') return <FailedRow t={t} retry={retry} />
  return <>{children(load.value)}</>
}

function FailedRow({ t, retry }: { readonly t: Translate; readonly retry: () => void }) {
  return (
    <div className={css.row}>
      <span className={css.rowText}><span className={css.error}>{t('section.failed')}</span></span>
      <button type="button" className={css.pill} onClick={retry}>{t('section.retry')}</button>
    </div>
  )
}

function Identity({ t, reader, signOut, setImage, removeImage }: AccountSectionProps) {
  const person = reader()
  // The picture is the page's own working copy: the reader global is restated
  // by the account call, but nothing here subscribes to it.
  const [picture, setPicture] = useState(person?.imageUrl)
  const [busy, setBusy] = useState<'save' | 'remove' | undefined>(undefined)
  const [failed, setFailed] = useState(false)
  const picker = useRef<HTMLInputElement | null>(null)

  const chosen = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    // Clearing the input lets the same file be picked again after a refusal.
    event.target.value = ''
    if (file === undefined) return
    setFailed(false)
    setBusy('save')
    void setImage(file)
      .then((stored) => { setPicture(stored) })
      .catch(() => { setFailed(true) })
      .finally(() => { setBusy(undefined) })
  }, [setImage])

  const openPicker = useCallback(() => { picker.current?.click() }, [])

  const removed = useCallback(() => {
    setFailed(false)
    setBusy('remove')
    void removeImage()
      .then(() => { setPicture(undefined) })
      .catch(() => { setFailed(true) })
      .finally(() => { setBusy(undefined) })
  }, [removeImage])

  if (person === undefined) return null

  return (
    <div className={`${css.row} ${css.identity}`}>
      <button
        type="button"
        className={`${css.avatar} ${css.avatarButton}`}
        aria-label={t('avatar.choose')}
        title={t('avatar.choose')}
        aria-busy={busy !== undefined || undefined}
        onClick={() => { if (busy === undefined) openPicker() }}
      >
        <Avatar
          {...person.displayName === undefined ? {} : { name: person.displayName }}
          {...person.email === undefined ? {} : { email: person.email }}
          {...picture === undefined ? {} : { imageUrl: picture }}
          alt={t('avatar.alt')}
        />
      </button>
      <span className={css.rowText}>
        <span className={css.name}>{person.displayName ?? t('profile.unnamed')}</span>
        {person.email !== undefined && <span className={css.desc}>{person.email}</span>}
        {failed && <span className={css.error} role="alert">{t('avatar.failed')}</span>}
      </span>
      <span className={css.actions}>
        <input
          ref={picker}
          className={css.fileInput}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          onChange={chosen}
        />
        <button
          type="button"
          className={css.iconButton}
          aria-label={busy === 'save' ? t('avatar.uploading') : t('avatar.upload')}
          title={t('avatar.upload')}
          aria-busy={busy !== undefined || undefined}
          onClick={() => { if (busy === undefined) openPicker() }}
        >
          {busy === 'save' ? <Spinner /> : <IconLucideCamera className={css.icon} />}
        </button>
        {picture !== undefined && (
          <button
            type="button"
            className={css.iconButton}
            aria-label={busy === 'remove' ? t('avatar.removing') : t('avatar.remove')}
            title={t('avatar.remove')}
            aria-busy={busy !== undefined || undefined}
            onClick={() => { if (busy === undefined) removed() }}
          >
            {busy === 'remove' ? <Spinner /> : <IconTrashOutline16 />}
          </button>
        )}
        <button type="button" className={css.pill} onClick={signOut}>{t('logout')}</button>
      </span>
    </div>
  )
}

/** A plan change waiting for the reader's confirmation or for Stripe. */
type PlanFlow =
  | { readonly phase: 'idle' }
  | { readonly phase: 'confirm'; readonly plan: CloudPlan; readonly kind: 'upgrade' | 'downgrade' | 'cancel' }
  | { readonly phase: 'working' }
  | { readonly phase: 'checkout'; readonly plan: CloudPlan }
  | { readonly phase: 'done'; readonly plan: CloudPlan }
  | { readonly phase: 'soon'; readonly plan: CloudPlan }
  /** The phone app's payment dialog. */
  | { readonly phase: 'storeFailed'; readonly error: unknown }
  | { readonly phase: 'store'; readonly plan: CloudPlan; readonly item: StoreItem; readonly change: StoreChange }
  | { readonly phase: 'failed' }

function Plans({ t, cloud, subscription, plans, usage, store, refresh }: {
  readonly t: Translate
  readonly cloud: AccountSectionInjected['cloud']
  readonly subscription: CloudSubscription
  readonly plans: CloudPlans | undefined
  readonly usage: CloudUsage | undefined
  readonly store: StoreOffer | undefined
  readonly refresh: () => Promise<CloudSubscription | undefined>
}) {
  const [flow, setFlow] = useState<PlanFlow>({ phase: 'idle' })
  const offered = plans?.plans ?? []
  const itemOf = (plan: CloudPlan) => store?.items.find(item => item.planId === plan.id)
  /** Whether the phone's store sells plans here, by the week; until it does, the page shows the web's monthly prices. */
  const sold = store?.items.find(item => item.kind === 'plan')
  const weekly = sold !== undefined
  const seller = subscription.managed ? subscription.provider ?? 'stripe' : null
  // A plan is changed where it was bought: nobody else can change what its buyer pays.
  const elsewhere = seller !== null && seller !== (store?.access.id ?? 'stripe')
  const used = usage?.allowance.usedPercent
  const currentIndex = offered.findIndex(plan => plan.id === subscription.plan)
  const current = offered[currentIndex]
  const recommended = offered.find(plan => plan.recommended && priceOf(plan) > (current === undefined ? 0 : priceOf(current)))
  const warn = used !== undefined && used >= NUDGE_PERCENT
  const pastDue = subscription.status === 'past_due'
  const periodEnd = day(subscription.billingPeriod.endsAt)
  const proPrice = offered.find(plan => plan.id === 'pro')?.price?.monthlyUsdMicros

  // Checkout finishes in another window; returning here is when the plan may have
  // changed, so the subscription is read again on every return until it has.
  useEffect(() => {
    if (flow.phase !== 'checkout') return
    const target = flow.plan
    const check = () => {
      void refresh().then((next) => {
        if (next?.plan === target.id) setFlow({ phase: 'done', plan: target })
      })
    }
    return observeReturn(check)
  }, [flow, refresh])

  const act = (path: string, body?: unknown) => {
    setFlow({ phase: 'working' })
    cloud(path, { method: 'POST', body: JSON.stringify(body ?? {}) })
      .then(() => refresh())
      .then(() => { setFlow({ phase: 'idle' }) }, () => { setFlow({ phase: 'failed' }) })
  }

  const subscribe = (plan: CloudPlan) => {
    const target = externalWindow()
    setFlow({ phase: 'working' })
    cloud<SubscriptionCheckout>('/subscription/checkout', { method: 'POST', body: JSON.stringify({ plan: plan.id }) }).then(
      (started) => {
        target.navigate(started.checkoutUrl)
        setFlow({ phase: 'checkout', plan })
      },
      () => {
        target.cancel()
        setFlow({ phase: 'failed' })
      },
    )
  }

  const openBilling = () => {
    const target = externalWindow()
    cloud<BillingPortal>('/billing/portal', { method: 'POST', body: '{}' }).then(
      (portal) => { target.navigate(portal.portalUrl) },
      () => {
        target.cancel()
        setFlow({ phase: 'failed' })
      },
    )
  }

  const manageInStore = () => {
    const current = store?.items.find(item => item.planId === subscription.plan)
    store?.access.manage(current?.productId).catch((error: unknown) => { setFlow({ phase: 'storeFailed', error }) })
  }

  const restore = () => {
    setFlow({ phase: 'working' })
    store?.access.restore().then(() => refresh()).then(
      () => { setFlow({ phase: 'idle' }) },
      (error: unknown) => { setFlow({ phase: 'storeFailed', error }) },
    )
  }

  const choose = (plan: CloudPlan, index: number) => {
    if (store !== undefined) {
      const item = itemOf(plan)
      if (plan.id === FREE_PLAN) manageInStore()
      else if (item !== undefined) setFlow({ phase: 'store', plan, item, change: seller === null ? 'first' : index > currentIndex ? 'upgrade' : 'downgrade' })
      return
    }
    if (plans?.subscriptionsEnabled !== true) {
      setFlow({ phase: 'soon', plan })
      return
    }
    if (!subscription.managed) {
      subscribe(plan)
      return
    }
    if (plan.id === FREE_PLAN) setFlow({ phase: 'confirm', plan, kind: 'cancel' })
    else setFlow({ phase: 'confirm', plan, kind: index > currentIndex ? 'upgrade' : 'downgrade' })
  }

  const busy = flow.phase === 'working'
  const changing = subscription.cancelAtPeriodEnd || subscription.pendingPlan !== null
  const currentName = current === undefined ? subscription.planName : planName(current, t)

  let statusLine: string
  if (subscription.pendingPlan !== null) {
    statusLine = t('plan.changesTo', { plan: subscription.pendingPlan.name, date: day(subscription.pendingPlan.startsAt) })
  } else {
    statusLine = t(subscription.renews ? 'plan.renews' : 'plan.ends', { date: periodEnd })
  }

  return (
    <>
      <div className={css.meterRow}>
        <span className={css.rowText}>
          <span className={`${css.title} ${css.headTitle}`}>{t('plan.status', { plan: subscription.planName })}</span>
          {/* The read-out shares the line that names the period end, so the
              number sits against the date it belongs to. */}
          <span className={css.meterLine}>
            <span className={css.desc}>{statusLine}</span>
            {used !== undefined && (
              <span className={css.meterLabel}>{t('plan.used', { percent: String(used) })}</span>
            )}
          </span>
        </span>
        {used !== undefined && (
          <span
            className={css.meter}
            role="meter"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={used}
            aria-label={t('plan.used', { percent: String(used) })}
            style={{ '--avn-usage-percent': `${used}%` } as MeterStyle}
          >
            <span style={{ width: `${Math.max(used, 2)}%` }} />
          </span>
        )}
      </div>

      {elsewhere && (
        <div className={css.row}>
          <span className={css.rowText}>
            <span className={css.title}>{t('plan.billing')}</span>
            <span className={css.desc}>
              {seller === 'stripe' ? t('store.managedWeb') : t('store.managedStore', { store: STORE_NAME[seller] })}
            </span>
          </span>
        </div>
      )}
      {subscription.managed && !elsewhere && store !== undefined && (
        <div className={css.row}>
          <span className={css.rowText}>
            <span className={css.title}>{t('plan.billing')}</span>
            <span className={css.desc}>{t('store.manageNote', { store: STORE_NAME[store.access.id] })}</span>
          </span>
          <button type="button" className={css.pill} onClick={manageInStore}>
            {t('store.manage')}
            <IconRightUpOutline16 size={14} />
          </button>
        </div>
      )}
      {!subscription.managed && store !== undefined && (
        <div className={css.row}>
          <span className={css.rowText}>
            <span className={css.title}>{t('store.restoreTitle')}</span>
            <span className={css.desc}>{t('store.restoreNote', { store: STORE_NAME[store.access.id] })}</span>
          </span>
          <button type="button" className={css.pill} aria-busy={busy || undefined} onClick={() => { if (!busy) restore() }}>{t('store.restore')}</button>
        </div>
      )}
      {subscription.managed && !elsewhere && store === undefined && (
        <div className={css.row}>
          <span className={css.rowText}>
            <span className={css.title}>{t('plan.billing')}</span>
            <span className={css.desc}>{t('plan.billingNote')}</span>
          </span>
          <button type="button" className={css.pill} onClick={openBilling}>
            {t('plan.manageBilling')}
            <IconRightUpOutline16 size={14} />
          </button>
        </div>
      )}

      <div className={css.plansBlock}>
        {pastDue && (
          <div className={css.nudge} data-tone="error">
            <span className={css.title}>{t('plan.pastDueTitle')}</span>
            <span className={css.desc}>{t('plan.pastDueBody', { plan: currentName })}</span>
          </div>
        )}
        {!pastDue && warn && recommended !== undefined && (
          <div className={css.nudge}>
            <span className={css.title}>{t('plan.nudgeTitle', { percent: String(used) })}</span>
            <span className={css.desc}>{t('plan.nudgeBody')}</span>
          </div>
        )}

        {store?.retry !== undefined && <FailedRow t={t} retry={store.retry} />}
        {store?.retry === undefined && <div className={css.plans}>
          {offered.map((plan, index) => {
            const isCurrent = index === currentIndex
            const isRecommended = plan === recommended
            const higher = currentIndex < 0 || index > currentIndex
            const features = FEATURES[plan.id]
            const multiple = proPrice !== undefined && proPrice > 0 ? Math.round(priceOf(plan) / proPrice) : undefined
            // Every plan answers with the tile's own quiet pill: the tone of
            // the tile says which plan is being recommended, so no action
            // needs a fill of its own.
            const pill = `${css.pill} ${css.planAction}`
            const item = itemOf(plan)
            let action: ReactNode
            if (elsewhere && !isCurrent) {
              action = null
            } else if (isCurrent && !elsewhere && store !== undefined && changing) {
              action = <button type="button" className={pill} onClick={manageInStore}>{t('store.manage')}</button>
            } else if (isCurrent && elsewhere) {
              action = <button type="button" className={pill} disabled>{t('plan.current')}</button>
            } else if (isCurrent && subscription.managed && subscription.cancelAtPeriodEnd) {
              action = <button type="button" className={pill} aria-busy={busy || undefined} onClick={() => { if (!busy) act('/subscription/resume') }}>{t('plan.resume')}</button>
            } else if (isCurrent && subscription.pendingPlan !== null) {
              action = <button type="button" className={pill} aria-busy={busy || undefined} onClick={() => { if (!busy) act('/subscription/change', { plan: plan.id }) }}>{t('plan.keep', { plan: planName(plan, t) })}</button>
            } else if (isCurrent) {
              action = <button type="button" className={pill} disabled>{t('plan.current')}</button>
            } else if (plan.id === FREE_PLAN ? !subscription.managed : store !== undefined && item === undefined) {
              action = null
            } else {
              action = (
                <button
                  type="button"
                  className={pill}
                  disabled={plan.id === FREE_PLAN && subscription.cancelAtPeriodEnd}
                  aria-busy={busy || undefined}
                  onClick={() => { if (!busy) choose(plan, index) }}
                >
                  {isRecommended ? t('plan.upgradeTo', { plan: planName(plan, t) }) : t(higher ? 'plan.upgrade' : 'plan.downgrade')}
                </button>
              )
            }
            return (
              <div
                key={plan.id}
                className={css.plan}
                data-current={isCurrent ? 'true' : undefined}
                data-recommended={isRecommended ? 'true' : undefined}
              >
                <div className={css.planHead}>
                  <span className={css.planName}>{planName(plan, t)}</span>
                  {isRecommended && <span className={css.badge}>{t('plan.recommended')}</span>}
                </div>
                {/* What the phone's store sells carries the store's price, since the store charges it. */}
                {item !== undefined && store !== undefined
                  ? (
                    <div className={css.price}>
                      <span className={css.priceAmount}>{item.price.display}</span>
                      <span className={css.pricePer}>{t('store.perWeek')}</span>
                    </div>
                  )
                  : (!weekly || priceOf(plan) === 0) && (
                    <div className={css.price}>
                      <span className={css.priceAmount}>{money(priceOf(plan), sold?.price.currency ?? plan.price?.currency ?? 'USD', true)}</span>
                      <span className={css.pricePer}>{t(weekly ? 'store.perWeek' : 'plan.perMonth')}</span>
                    </div>
                  )}
                <ul className={css.features}>
                  {features === undefined
                    ? plan.description !== undefined && <li>{plan.description}</li>
                    : features.filter(feature => feature !== 'plan.feature.storage' || plan.storage !== undefined).map(feature => (
                      <li key={feature}>
                        <IconCheckOutline14 className={css.check} />
                        {t(feature === 'plan.feature.allowance' && weekly ? 'store.allowance' : feature, {
                          amount: credits(t, allowanceOf(plan, weekly)),
                          n: String(multiple ?? ''),
                          size: plan.storage === undefined ? '' : byteSize(t, plan.storage.bytes),
                        })}
                      </li>
                    ))}
                </ul>
                {action}
              </div>
            )
          })}
        </div>}

        <PlanNotice
          t={t}
          flow={flow}
          currentName={currentName}
          periodEnd={periodEnd}
          storageNote={flow.phase === 'confirm' && flow.kind !== 'upgrade'
            ? storageOver(t, subscription, flow.kind === 'cancel' ? offered.find(plan => plan.id === FREE_PLAN) : flow.plan, periodEnd, plans?.storageGraceDays)
            : undefined}
          dismiss={() => { setFlow({ phase: 'idle' }) }}
          confirm={(confirmed) => {
            if (confirmed.kind === 'cancel') act('/subscription/cancel')
            else act('/subscription/change', { plan: confirmed.plan.id })
          }}
        />
        {flow.phase === 'storeFailed' && store !== undefined && (
          <StoreFailure t={t} store={store.access} error={flow.error} onClose={() => { setFlow({ phase: 'idle' }) }} />
        )}
        {flow.phase === 'store' && store !== undefined && (
          <StoreDialog
            t={t}
            store={store.access}
            item={flow.item}
            name={planName(flow.plan, t)}
            change={flow.change}
            periodEnd={periodEnd}
            legalUrl={store.legalUrl}
            onBought={() => {
              const { plan, change } = flow
              // A smaller plan starts at the renewal, so the reader is not on it yet.
              void refresh().then(() => { setFlow(change === 'downgrade' ? { phase: 'idle' } : { phase: 'done', plan }) })
            }}
            onClose={() => { setFlow({ phase: 'idle' }) }}
          />
        )}
      </div>
    </>
  )
}

/**
 * What a downgrade or cancellation means for a folder that holds more than the plan it moves to includes.
 * @param t - the section's translator.
 * @param subscription - the current subscription, with the folder's latest measurement.
 * @param target - the plan the account moves to.
 * @param date - the period end, when the plan changes.
 * @param graceDays - days the account keeps working over the smaller plan.
 * @returns the sentence, or undefined when the folder fits the target plan or a figure is unknown.
 */
function storageOver(
  t: Translate,
  subscription: CloudSubscription,
  target: CloudPlan | undefined,
  date: string,
  graceDays: number | undefined,
): string | undefined {
  const used = subscription.storage?.usedBytes
  const limit = target?.storage?.bytes
  if (target === undefined || used === undefined || used === null || limit === undefined || graceDays === undefined) return undefined
  if (used <= limit) return undefined
  return t('plan.storageOver', {
    used: byteSize(t, used),
    plan: planName(target, t),
    limit: byteSize(t, limit),
    date,
    days: String(graceDays),
  })
}

function PlanNotice({ t, flow, currentName, periodEnd, storageNote, dismiss, confirm }: {
  readonly t: Translate
  readonly flow: PlanFlow
  readonly currentName: string
  readonly periodEnd: string
  /** Appended to a downgrade or cancellation confirmation when the folder holds more than the target plan includes. */
  readonly storageNote: string | undefined
  readonly dismiss: () => void
  readonly confirm: (flow: Extract<PlanFlow, { phase: 'confirm' }>) => void
}) {
  switch (flow.phase) {
    case 'idle':
    case 'store':
    case 'storeFailed':
      return null
    case 'working':
      return <div className={css.notice} role="status"><span className={css.pending}><Spinner /> {t('plan.opening')}</span></div>
    case 'checkout':
      return <div className={css.notice} role="status"><span>{t('plan.waiting')}</span></div>
    case 'done':
      return (
        <div className={css.notice} role="status">
          <span className={css.success}><IconCheckOutline14 /> {t('plan.done', { plan: planName(flow.plan, t) })}</span>
          <Button variant="ghost" onClick={dismiss}>{t('plan.dismiss')}</Button>
        </div>
      )
    case 'soon':
      return (
        <div className={css.notice} role="status">
          <span>{t('plan.soon', { plan: planName(flow.plan, t) })}</span>
          <Button variant="ghost" onClick={dismiss}>{t('plan.dismiss')}</Button>
        </div>
      )
    case 'failed':
      return (
        <div className={css.notice} role="alert">
          <span className={css.error}>{t('plan.failed')}</span>
          <Button variant="ghost" onClick={dismiss}>{t('plan.dismiss')}</Button>
        </div>
      )
    case 'confirm': {
      const name = planName(flow.plan, t)
      const message = flow.kind === 'upgrade'
        ? t('plan.confirmUpgrade', { plan: name })
        : flow.kind === 'downgrade'
          ? t('plan.confirmDowngrade', { plan: name, date: periodEnd, current: currentName })
          : t('plan.confirmCancel', { current: currentName, date: periodEnd })
      const text = storageNote === undefined ? message : `${message} ${storageNote}`
      const label = flow.kind === 'upgrade' ? 'plan.upgradeNow' : flow.kind === 'downgrade' ? 'plan.scheduleDowngrade' : 'plan.cancelSubscription'
      return (
        <div className={`${css.notice} ${css.confirm}`} role="alertdialog" aria-label={text}>
          <span>{text}</span>
          <span className={css.confirmActions}>
            <Button variant="ghost" onClick={dismiss}>{t('plan.back')}</Button>
            <Button variant="primary" onClick={() => { confirm(flow) }}>{t(label)}</Button>
          </span>
        </div>
      )
    }
  }
}

type Checkout =
  | { readonly phase: 'idle' }
  | { readonly phase: 'opening' }
  | { readonly phase: 'waiting'; readonly baseline: number }
  | { readonly phase: 'added' }
  | { readonly phase: 'refused' }

/** Adding credit in the phone app: fixed amounts, each a product of the store. */
function StoreCredits({ t, store, refresh }: {
  readonly t: Translate
  readonly store: StoreOffer
  readonly refresh: () => Promise<number | undefined>
}) {
  const offer = store.items.filter(item => item.kind === 'credit')
  const [picked, setPicked] = useState<string>()
  const [open, setOpen] = useState(false)
  const [added, setAdded] = useState(false)
  const selected = offer.find(item => item.productId === picked) ?? offer[1] ?? offer[0]
  if (store.retry !== undefined) return <FailedRow t={t} retry={store.retry} />
  if (selected === undefined) {
    return (
      <div className={css.row}>
        <span className={css.rowText}><span className={css.desc}>{t('credits.unavailable')}</span></span>
      </div>
    )
  }
  return (
    <div className={`${css.row} ${css.wrapRow}`}>
      <span className={css.rowText}>
        <span className={css.title}>{t('credits.add')}</span>
        <span className={css.desc} role="status">
          {added
            ? <span className={css.success}><IconCheckOutline14 /> {t('credits.added')}</span>
            : selected.price.display}
        </span>
      </span>
      <span className={css.actions}>
        <span className={css.segmented} role="radiogroup" aria-label={t('credits.amounts')}>
          {offer.map(item => (
            <button
              key={item.productId}
              type="button"
              role="radio"
              aria-checked={item === selected}
              className={css.segment}
              onClick={() => {
                setPicked(item.productId)
                setAdded(false)
              }}
            >
              {creditNumber(item.creditUsdMicros ?? 0)}
            </button>
          ))}
        </span>
        <Button variant="primary" className={css.addButton} onClick={() => { setOpen(true) }}>
          {t('credits.submit', { amount: credits(t, selected.creditUsdMicros ?? 0) })}
        </Button>
      </span>
      {open && (
        <StoreDialog
          t={t}
          store={store.access}
          item={selected}
          name={t('credits.submit', { amount: credits(t, selected.creditUsdMicros ?? 0) })}
          change="first"
          periodEnd=""
          legalUrl={store.legalUrl}
          onBought={() => {
            void refresh()
            setOpen(false)
            setAdded(true)
          }}
          onClose={() => { setOpen(false) }}
        />
      )}
    </div>
  )
}

function Credits({ t, cloud, usage, options, store, refresh }: {
  readonly t: Translate
  readonly cloud: AccountSectionInjected['cloud']
  readonly usage: CloudUsage
  readonly options: TopUpOptions | undefined
  readonly store: StoreOffer | undefined
  readonly refresh: () => Promise<number | undefined>
}) {
  const balance = usage.balance
  // In the phone app only its store may take the payment.
  const offer = options?.enabled === true && store === undefined ? options : undefined
  const [preset, setPreset] = useState<string | undefined>(undefined)
  const [custom, setCustom] = useState('')
  const [checkout, setCheckout] = useState<Checkout>({ phase: 'idle' })
  const customInput = useRef<HTMLInputElement | null>(null)
  const amountsId = useId()

  const selected = offer === undefined ? undefined : preset ?? offer.presets[1]?.id ?? offer.presets[0]?.id
  const customMicros = Math.round(Number(custom) * MICROS_PER_USD)
  const customValid = offer !== undefined && custom.trim() !== '' && Number.isFinite(customMicros)
    && customMicros >= offer.minUsdMicros && customMicros <= offer.maxUsdMicros
  const amount = selected === 'other'
    ? (customValid ? customMicros : undefined)
    : offer?.presets.find(item => item.id === selected)?.amountUsdMicros

  useEffect(() => { if (selected === 'other') customInput.current?.focus() }, [selected])

  // The payment completes in another window; returning here is when the
  // credit may have landed, so the balance is read again on every return.
  useEffect(() => {
    if (checkout.phase !== 'waiting') return
    const check = () => {
      void refresh().then((next) => {
        if (next !== undefined && next > checkout.baseline) setCheckout({ phase: 'added' })
      })
    }
    return observeReturn(check)
  }, [checkout, refresh])

  const topUp = () => {
    if (amount === undefined || offer === undefined) return
    const target = externalWindow()
    setCheckout({ phase: 'opening' })
    const body = selected === 'other' ? { amountUsdMicros: amount } : { preset: selected }
    cloud<TopUpCheckout>('/topup/checkout', { method: 'POST', body: JSON.stringify(body) }).then(
      (started) => {
        target.navigate(started.checkoutUrl)
        setCheckout({ phase: 'waiting', baseline: balance.purchasedUsdMicros })
      },
      () => {
        target.cancel()
        setCheckout({ phase: 'refused' })
      },
    )
  }

  let addNote: ReactNode
  switch (checkout.phase) {
    case 'idle':
      addNote = offer === undefined ? undefined : t('credits.addNote', {
        min: creditNumber(offer.minUsdMicros),
        max: credits(t, offer.maxUsdMicros),
      })
      break
    case 'opening': addNote = <span className={css.pending}><Spinner /> {t('credits.opening')}</span>; break
    case 'waiting': addNote = t('credits.waiting'); break
    case 'added': addNote = <span className={css.success}><IconCheckOutline14 /> {t('credits.added')}</span>; break
    case 'refused': addNote = <span className={css.error}>{t('credits.refused')}</span>; break
  }

  return (
    <>
      <div className={css.row}>
        <span className={css.rowText}>
          <span className={css.title}>{t('credits.balance')}</span>
          <span className={css.desc}>{t('credits.balanceNote')}</span>
        </span>
        <span className={css.balance}>{credits(t, balance.purchasedUsdMicros)}</span>
      </div>
      {store !== undefined && <StoreCredits t={t} store={store} refresh={refresh} />}
      {options !== undefined && offer === undefined && store === undefined && (
        <div className={css.row}>
          <span className={css.rowText}><span className={css.desc}>{t('credits.unavailable')}</span></span>
        </div>
      )}
      {offer !== undefined && (
        <div className={`${css.row} ${css.wrapRow}`}>
          <span className={css.rowText}>
            <span className={css.title}>{t('credits.add')}</span>
            {addNote !== undefined && <span className={css.desc} role="status">{addNote}</span>}
          </span>
          <span className={css.actions}>
            <span className={css.segmented} role="radiogroup" aria-label={t('credits.amounts')} id={amountsId}>
              {offer.presets.map(item => (
                <button
                  key={item.id}
                  type="button"
                  role="radio"
                  aria-checked={selected === item.id}
                  className={css.segment}
                  onClick={() => { setPreset(item.id) }}
                >
                  {creditNumber(item.amountUsdMicros)}
                </button>
              ))}
              {selected === 'other'
                ? (
                  <label className={css.customSegment} data-invalid={custom.trim() !== '' && !customValid ? 'true' : undefined}>
                    <input
                      ref={customInput}
                      type="number"
                      inputMode="decimal"
                      min={offer.minUsdMicros / MICROS_PER_USD}
                      max={offer.maxUsdMicros / MICROS_PER_USD}
                      step={1}
                      value={custom}
                      aria-label={t('credits.otherAria')}
                      aria-invalid={custom.trim() !== '' && !customValid}
                      style={{ width: `${Math.max(custom.length, 2)}ch` }}
                      onChange={(event) => { setCustom(event.target.value) }}
                      onKeyDown={(event) => { if (event.key === 'Enter') topUp() }}
                    />
                  </label>
                )
                : (
                  <button
                    type="button"
                    role="radio"
                    aria-checked={false}
                    className={css.segment}
                    onClick={() => { setPreset('other') }}
                  >
                    {t('credits.other')}
                  </button>
                )}
            </span>
            <Button
              variant="primary"
              className={css.addButton}
              disabled={amount === undefined}
              aria-busy={checkout.phase === 'opening' || undefined}
              onClick={() => { if (checkout.phase !== 'opening') topUp() }}
            >
              {amount === undefined ? t('credits.submitEmpty') : t('credits.submit', { amount: credits(t, amount) })}
            </Button>
          </span>
        </div>
      )}
    </>
  )
}

/** What one payment line was called, and whether its amount reads as money in. */
function paymentLabel(line: CloudPayment): AccountAevenKey {
  return line.kind === 'subscription' ? 'activity.subscription' : PAYMENT_LABEL[line.type]
}

/** The parts of a payment that are known, in reading order: what was bought, then the fee, then VAT. */
function breakdownRows(line: CloudPayment): ReadonlyArray<readonly [AccountAevenKey, number]> {
  const parts = line.breakdown ?? {}
  const rows: Array<readonly [AccountAevenKey, number]> = []
  if (parts.creditUsdMicros !== undefined) rows.push(['payment.credit', parts.creditUsdMicros])
  if (parts.planUsdMicros !== undefined) rows.push(['payment.plan', parts.planUsdMicros])
  if (parts.feeUsdMicros !== undefined && parts.feeUsdMicros > 0) rows.push(['payment.fee', parts.feeUsdMicros])
  if (parts.taxUsdMicros !== undefined && parts.taxUsdMicros > 0) rows.push(['payment.tax', parts.taxUsdMicros])
  return rows
}

/** A payment's details: what it bought, the fee and VAT it carried, and the total charged. */
function PaymentDetails({ t, line, onClose }: {
  readonly t: Translate
  readonly line: CloudPayment
  readonly onClose: () => void
}) {
  return (
    <Modal
      open
      onClose={onClose}
      closeLabel={t('payment.close')}
      title={t('payment.title')}
      description={`${t(paymentLabel(line))} · ${fullDay(line.createdAt)}`}
      footer={<Button variant="primary" className={css.dialogClose} onClick={onClose}>{t('payment.close')}</Button>}
    >
      <dl className={css.breakdown}>
        {breakdownRows(line).map(([key, micros]) => (
          <div key={key} className={css.breakdownRow}>
            <dt>{t(key)}</dt>
            <dd>{key === 'payment.credit' ? credits(t, micros) : money(micros, line.currency)}</dd>
          </div>
        ))}
        <div className={`${css.breakdownRow} ${css.breakdownTotal}`}>
          <dt>{t('payment.total')}</dt>
          <dd>{paymentAmount(t, line)}</dd>
        </div>
      </dl>
    </Modal>
  )
}

function Usage({ t, usage, payments, retryPayments }: {
  readonly t: Translate
  readonly usage: CloudUsage
  readonly payments: Load<CloudPayments>
  readonly retryPayments: () => void
}) {
  const [shown, setShown] = useState<CloudPayment>()
  const figures = usage.usage
  return (
    <>
      <div className={css.row}>
        <span className={css.rowText}><span className={css.title}>{t('usage.requests')}</span></span>
        <span className={css.figure}>{count(figures.requests)}</span>
      </div>
      <div className={css.row}>
        <span className={css.rowText}>
          <span className={css.title}>{t('usage.tokens')}</span>
          <span className={css.desc}>
            {t('usage.breakdown', {
              input: count(figures.inputTokens),
              output: count(figures.outputTokens),
              cached: count(figures.cacheHitInputTokens),
            })}
          </span>
        </span>
        <span className={css.figure}>{count(figures.tokens)}</span>
      </div>
      {/* The heading arrives with its list: a payment read that is still in flight has
          nothing to say yet, and an empty heading would claim it had. */}
      {payments.status !== 'loading' && (
        <>
          <div className={css.row}>
            <span className={css.rowText}>
              <span className={`${css.title} ${css.headTitle}`}>{t('usage.payments')}</span>
            </span>
          </div>
          <Loaded t={t} load={payments} retry={retryPayments}>
            {answer => (
              <div className={css.payments}>
                {answer.payments.length === 0
                  ? <p className={`${css.desc} ${css.empty}`}>{t('activity.empty')}</p>
                  : answer.payments.map((line, index) => {
                    // One amount per payment: what was charged, fee and VAT included. The
                    // whole row opens the parts rather than a second column.
                    const amount = `${line.kind === 'credit' && line.amountUsdMicros > 0 ? '+' : ''}${paymentAmount(t, line)}`
                    return (
                      <button
                        key={`${line.createdAt}-${index}`}
                        type="button"
                        className={css.payment}
                        aria-haspopup="dialog"
                        aria-label={t('payment.open', { amount })}
                        onClick={() => { setShown(line) }}
                      >
                        <span className={css.desc}>{day(line.createdAt)}</span>
                        <span>{t(paymentLabel(line))}</span>
                        <span className={`${css.figureSmall} ${css.paymentAmount}`}>{amount}</span>
                      </button>
                    )
                  })}
              </div>
            )}
          </Loaded>
        </>
      )}
      {shown !== undefined && <PaymentDetails t={t} line={shown} onClose={() => { setShown(undefined) }} />}
    </>
  )
}

/**
 * A byte count as the reader reads sizes: MB below a gigabyte, GB from there.
 * @param t - the section's translator, which owns the units.
 * @param bytes - the count.
 * @returns the formatted size.
 */
function byteSize(t: Translate, bytes: number): string {
  const gigabytes = bytes / 1024 ** 3
  return gigabytes >= 1
    ? t('data.sizeGb', { n: new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 }).format(gigabytes) })
    : t('data.sizeMb', { n: new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 }).format(bytes / 1024 ** 2) })
}

/** Where an in-page export stands. */
type ExportState = 'idle' | 'saving' | 'done' | 'busy' | 'failed'

/** The File System Access save picker, which Chromium and the desktop window provide and other browsers lack. */
interface SavePickerWindow {
  showSaveFilePicker?: (options: {
    suggestedName: string
    types: ReadonlyArray<{ description: string; accept: Record<string, readonly string[]> }>
  }) => Promise<{ createWritable: () => Promise<WritableStream<Uint8Array>> }>
}

/** How long after a deletion request the account is erased; the API states the exact date on success. */
const DELETION_GRACE_DAYS = 30

/**
 * The reader's data rights: a download of everything, and deleting the account. Deleting is the page's last row.
 * @param props - section props, plus the two-factor status and the plan and balance the dialog names.
 * @returns the group.
 */
function YourData({
  t, exportUrl, fetchExport, exportProgress, requestDeletion, signOut, reader, mfaEnabled, subscription, usage,
}: AccountSectionProps & {
  readonly mfaEnabled: boolean
  readonly subscription: CloudSubscription | undefined
  readonly usage: CloudUsage | undefined
}) {
  const [deleting, setDeleting] = useState(false)
  const [exporting, setExporting] = useState<ExportState>('idle')
  const [percent, setPercent] = useState<number | undefined>(undefined)
  const [written, setWritten] = useState(0)
  const writtenRef = useRef(0)
  // While the archive streams, the Host's estimate of how far it is fills the bar once a second.
  useEffect(() => {
    if (exporting !== 'saving') return
    let live = true
    const timer = setInterval(() => {
      // The bytes this page has written always move, so the row shows progress even before the Host has an estimate.
      setWritten(writtenRef.current)
      void exportProgress().then((fraction) => {
        if (live && fraction !== undefined) setPercent(Math.round(fraction * 100))
      }, () => undefined)
    }, 1000)
    return () => {
      live = false
      clearInterval(timer)
    }
  }, [exporting, exportProgress])
  const email = reader()?.email
  const consent = aiConsentShell()
  const days = String(DELETION_GRACE_DAYS)
  const download = () => {
    const picker = (window as SavePickerWindow).showSaveFilePicker
    // Without a save picker the browser's own download is the stream; the Host cookie authenticates it.
    if (picker === undefined) {
      const link = document.createElement('a')
      link.href = exportUrl
      link.download = ''
      link.click()
      return
    }
    void picker({
      suggestedName: `aeven-export-${new Date().toISOString().slice(0, 10)}.zip`,
      types: [{ description: t('data.zipType'), accept: { 'application/zip': ['.zip'] } }],
    }).then(async (handle) => {
      setPercent(undefined)
      writtenRef.current = 0
      setWritten(0)
      setExporting('saving')
      try {
        const response = await fetchExport()
        if (response.status === 429) {
          setExporting('busy')
          return
        }
        if (!response.ok || response.body === null) throw new Error(`export answered ${String(response.status)}`)
        // The archive is written to the chosen file as the Host produces it, so nothing is held in the page.
        const count = new TransformStream<Uint8Array, Uint8Array>({
          transform: (chunk, controller) => {
            writtenRef.current += chunk.byteLength
            controller.enqueue(chunk)
          },
        })
        await response.body.pipeThrough(count).pipeTo(await handle.createWritable())
        setPercent(100)
        setExporting('done')
      } catch {
        // The row says the export failed; the reader can start it again.
        setExporting('failed')
      }
    }, () => {
      // The reader closed the save dialog: nothing was asked of the Host.
    })
  }
  let exportNote: ReactNode = t('data.exportShort')
  switch (exporting) {
    case 'idle': break
    case 'saving': exportNote = percent === undefined
      ? t('data.exportingBytes', { size: byteSize(t, written) })
      : t('data.exportingPercent', { percent: String(percent), size: byteSize(t, written) }); break
    case 'done': exportNote = <span className={css.success}><IconCheckOutline14 /> {t('data.exported')}</span>; break
    case 'busy': exportNote = <span className={css.error}>{t('data.exportBusy')}</span>; break
    case 'failed': exportNote = <span className={css.error}>{t('data.exportFailed')}</span>; break
  }
  return (
    <Group title={t('data.heading')}>
      <SettingsRow
        title={t('data.export')}
        description={exportNote}
        info={{ title: t('data.exportInfoTitle'), body: t('data.exportInfo'), closeLabel: t('data.close') }}
        control={(
          <Button variant="primary" className={css.dataButton} aria-busy={exporting === 'saving' || undefined} onClick={() => { if (exporting !== 'saving') download() }}>
            {t('data.exportAction')}
          </Button>
        )}
      >
        {exporting === 'saving' && (
          <span
            className={css.meter}
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={percent ?? 0}
            aria-label={t('data.exportingBytes', { size: byteSize(t, written) })}
          >
            <span style={{ width: `${Math.max(percent ?? 0, 2)}%` }} />
          </span>
        )}
      </SettingsRow>
      {consent !== undefined && (
        <SettingsRow
          title={t('data.ai')}
          description={t('data.aiShort')}
          control={(
            <Button variant="primary" className={css.dataButton} onClick={() => { consent.withdraw() }}>
              {t('data.aiAction')}
            </Button>
          )}
        />
      )}
      <SettingsRow
        title={t('data.delete')}
        description={t('data.deleteShort', { days })}
        info={{ title: t('data.deleteInfoTitle'), body: t('data.deleteInfo', { days }), closeLabel: t('data.close') }}
        control={(
          <Button variant="primary" className={css.dataButton} onClick={() => { setDeleting(true) }}>
            {t('data.deleteAction')}
          </Button>
        )}
      />
      {deleting && (
        <DeleteAccount
          t={t}
          email={email}
          mfaEnabled={mfaEnabled}
          subscription={subscription}
          usage={usage}
          requestDeletion={requestDeletion}
          onDeleted={signOut}
          onClose={() => { setDeleting(false) }}
        />
      )}
    </Group>
  )
}

/** The confirmation dialog: what deletion removes and costs, the typed email, and the authenticator code. */
function DeleteAccount({ t, email, mfaEnabled, subscription, usage, requestDeletion, onDeleted, onClose }: {
  readonly t: Translate
  readonly email: string | undefined
  readonly mfaEnabled: boolean
  readonly subscription: CloudSubscription | undefined
  readonly usage: CloudUsage | undefined
  readonly requestDeletion: AccountSectionInjected['requestDeletion']
  readonly onDeleted: () => void
  readonly onClose: () => void
}) {
  const [typed, setTyped] = useState('')
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<AccountAevenKey>()
  const purgeDay = fullDay(new Date(Date.now() + DELETION_GRACE_DAYS * 24 * 60 * 60 * 1000).toISOString())
  const balance = usage?.balance
  const paidPlan = subscription !== undefined && subscription.plan !== FREE_PLAN && subscription.renews
  const matches = email !== undefined && typed.trim().toLowerCase() === email.trim().toLowerCase()
  const filled = matches && (!mfaEnabled || code.trim() !== '')
  const ready = filled && !busy

  const confirm = () => {
    if (!ready) return
    setBusy(true)
    setFailure(undefined)
    requestDeletion(typed.trim(), mfaEnabled ? code.trim() : undefined).then(
      () => { onDeleted() },
      (error: unknown) => {
        setBusy(false)
        setFailure(deletionFailure(error))
      },
    )
  }

  return (
    <Modal
      open
      onClose={busy ? () => {} : onClose}
      closeLabel={t('delete.cancel')}
      title={t('delete.title')}
      description={t('delete.intro', { date: purgeDay })}
      footer={(
        <span className={css.confirmActions}>
          <Button variant="ghost" onClick={() => { if (!busy) onClose() }}>{t('delete.cancel')}</Button>
          <Button variant="primary" className={css.dataButton} disabled={!filled} busy={busy} onClick={confirm}>
            {t('delete.confirm')}
          </Button>
        </span>
      )}
    >
      <ul className={css.deleteList}>
        <li>{t('delete.local')}</li>
        <li>{t('delete.cloud')}</li>
        {paidPlan && <li>{subscription.provider === 'apple' ? t('store.deletePlan') : t('delete.plan', { plan: subscription.planName })}</li>}
        {balance !== undefined && balance.purchasedUsdMicros > 0 && (
          <li>{t('delete.credit', { amount: credits(t, balance.purchasedUsdMicros) })}</li>
        )}
      </ul>
      <p className={css.desc}>{t('delete.restore', { date: purgeDay })}</p>
      <form
        className={css.deleteForm}
        onSubmit={(event) => {
          event.preventDefault()
          confirm()
        }}
      >
        <label className={css.deleteField}>
          <span className={css.title}>{t('delete.emailLabel')}</span>
          <input
            className={css.deleteInput}
            type="email"
            autoComplete="off"
            placeholder={email}
            value={typed}
            disabled={busy}
            onChange={(event) => { setTyped(event.target.value) }}
          />
        </label>
        {mfaEnabled && (
          <label className={css.deleteField}>
            <span className={css.title}>{t('delete.codeLabel')}</span>
            <input
              className={css.deleteInput}
              inputMode="numeric"
              autoComplete="one-time-code"
              value={code}
              disabled={busy}
              onChange={(event) => { setCode(event.target.value) }}
            />
          </label>
        )}
        {failure !== undefined && <span className={css.error} role="alert">{t(failure)}</span>}
      </form>
    </Modal>
  )
}

/**
 * The message a refused deletion request shows.
 * @param error - what the request rejected with; the API's code travels as the message.
 * @returns the dictionary key.
 */
function deletionFailure(error: unknown): AccountAevenKey {
  const code = error instanceof Error ? error.message : ''
  switch (code) {
    case 'email-mismatch': return 'delete.emailMismatch'
    case 'mfa-required':
    case 'invalid-code':
    case 'code-already-used': return 'delete.codeInvalid'
    case 'too-many-attempts': return 'delete.tooMany'
    default: return 'delete.failed'
  }
}

/** Observe returns from an external checkout window. */
function observeReturn(check: () => void): () => void {
  const onVisible = () => { if (document.visibilityState === 'visible') check() }
  window.addEventListener('focus', check)
  document.addEventListener('visibilitychange', onVisible)
  return () => {
    window.removeEventListener('focus', check)
    document.removeEventListener('visibilitychange', onVisible)
  }
}

/**
 * Account protection switch; enabling and disabling both require a verified code.
 *
 * The status is the section's, not this cell's: the page does not draw until every
 * read it shows has answered, so the switch arrives already carrying an answer.
 */
function Security({ mfa, t, status, reload, record, children }: {
  readonly mfa: AevenReader['mfa']
  readonly t: Translate
  readonly status: Load<boolean>
  readonly reload: () => void
  readonly record: (enabled: boolean) => void
  /** Rows other plugins add under two-step verification: the passkeys and the encryption they hold. */
  readonly children?: ReactNode
}) {
  const [mode, setMode] = useState<'setup' | 'disable'>()
  const enabled = status.status === 'ready' ? status.value : undefined
  const failed = status.status === 'error'
  const request = useCallback((action: 'setup' | 'enable' | 'disable' | 'login', code?: string) =>
    mfa(action, code).then((answer) => {
      if (action === 'enable') record(true)
      if (action === 'disable') record(false)
      return answer
    }), [mfa, record])
  // The switch states the feature; the enrollment it opens belongs to the same
  // cell, so it draws no surface of its own below the row.
  return (
    <Group title={t('security.heading')}>
      <SettingsRow
        title={t('security.title')}
        description={t('security.info')}
        info={{ title: t('security.title'), body: t('security.infoBody'), closeLabel: t('data.close') }}
        control={(
          <Switch
            checked={enabled === true}
            label={t('security.title')}
            disabled={failed || mode !== undefined}
            busy={status.status === 'loading'}
            onChange={() => { setMode(enabled ? 'disable' : 'setup') }}
          />
        )}
      />
      {failed && (
        <div role="alert" className={css.row}>
          <span className={css.rowText}><span className={css.desc}>{t('security.failed')}</span></span>
          <button type="button" className={css.pill} onClick={reload}>{t('section.retry')}</button>
        </div>
      )}
      {mode !== undefined && (
        <div className={css.securityForm}>
          <MfaForm key={mode} layout="cells" mode={mode} t={t} request={request}
            onDone={() => { setMode(undefined) }} onCancel={() => { setMode(undefined) }} />
        </div>
      )}
      {children}
    </Group>
  )
}
