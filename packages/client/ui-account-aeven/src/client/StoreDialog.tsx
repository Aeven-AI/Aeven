/** What the reader sees before the store's payment sheet: the price, the store's part of it, and how it renews. */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Button, Modal, Spinner } from '@aeven/client-ui-primitives'
import type { AccountSectionProps } from './AccountSection.tsx'
import type { AccountAevenKey } from './locales.ts'
import { STORE_NAME, type StoreAccess, type StoreItem } from './store.ts'
import css from './AccountSection.module.css'

/** What a purchase does to the plan the reader has. */
export type StoreChange = 'first' | 'upgrade' | 'downgrade'

type Phase = 'review' | 'buying' | 'pending' | { readonly failed: AccountAevenKey }

/**
 * Why the store or Aeven refused, as the API's code says it.
 * @param error - what the call rejected with; the API's code travels as the message.
 * @returns the dictionary key, or undefined when no refusal explains it.
 */
function refusalKey(error: unknown): AccountAevenKey | undefined {
  switch (error instanceof Error ? error.message : '') {
    case 'already_subscribed': return 'store.alreadySubscribed'
    case 'belongs_to_other_account': return 'store.otherAccount'
    default: return undefined
  }
}

/**
 * The dialog after restoring purchases, or opening the store's page of subscriptions, failed.
 * @param props - the store and what the call rejected with.
 * @returns the dialog.
 */
export function StoreFailure({ t, store, error, onClose }: {
  readonly t: AccountSectionProps['t']
  readonly store: StoreAccess
  readonly error: unknown
  readonly onClose: () => void
}): ReactNode {
  const refusal = refusalKey(error)
  const seller = STORE_NAME[store.id]
  return (
    <Modal
      open
      onClose={onClose}
      closeLabel={t('payment.close')}
      title={t(refusal === undefined ? 'store.unreachableTitle' : 'store.failedTitle', { store: seller })}
      description={t(refusal ?? 'store.unreachable', { store: seller })}
      footer={<Button variant="primary" className={css.dialogClose} onClick={onClose}>{t('payment.close')}</Button>}
    />
  )
}

/**
 * The store's fee as a percentage, without needless decimals.
 * @param item - the product.
 * @returns the percentage.
 */
export function feePercent(item: StoreItem): string {
  return String(item.feeBasisPoints / 100)
}

/**
 * The dialog that starts a purchase and stays until it is settled.
 * @param props - the item, what it is called, and what buying it changes.
 * @returns the dialog.
 */
export function StoreDialog({ t, store, item, name, change, periodEnd, legalUrl, money, onBought, onClose }: {
  readonly t: AccountSectionProps['t']
  readonly store: StoreAccess
  readonly item: StoreItem
  /** The plan's name, or the credit. */
  readonly name: string
  readonly change: StoreChange
  /** When the current period ends, already formatted. */
  readonly periodEnd: string
  /** Address of the pages with the terms and the privacy policy; absent where the deployment names none. */
  readonly legalUrl: string | undefined
  readonly money: (micros: number, currency: string) => string
  readonly onBought: () => void
  readonly onClose: () => void
}): ReactNode {
  const [phase, setPhase] = useState<Phase>('review')
  const live = useRef(true)
  useEffect(() => {
    live.current = true
    return () => { live.current = false }
  }, [])
  const seller = STORE_NAME[store.id]
  const plan = item.kind === 'plan'
  const { price } = item
  const fee = Math.round(price.amountMicros * item.feeBasisPoints / 10_000)
  // US prices carry no tax, so the store's part is an exact amount. Elsewhere the price can include tax the store
  // does not take its part of, so only the percentage is certain.
  const exact = price.currency === 'USD'
  const busy = phase === 'buying'

  const buy = () => {
    setPhase('buying')
    store.buy(item).then(
      (outcome) => {
        if (!live.current) return
        if (outcome === 'bought') onBought()
        else setPhase(outcome === 'pending' ? 'pending' : 'review')
      },
      (error: unknown) => { if (live.current) setPhase({ failed: refusalKey(error) ?? 'store.failed' }) },
    )
  }

  if (phase === 'pending' || typeof phase === 'object') {
    const failed = typeof phase === 'object'
    return (
      <Modal
        open
        onClose={onClose}
        closeLabel={t('payment.close')}
        title={t(failed ? 'store.failedTitle' : 'store.pendingTitle')}
        description={t(failed ? phase.failed : 'store.pending', { store: seller })}
        footer={<Button variant="primary" className={css.dialogClose} onClick={onClose}>{t('payment.close')}</Button>}
      />
    )
  }

  const note = !plan
    ? t('store.creditNote')
    : change === 'upgrade'
      ? t('store.upgradeNote', { store: seller })
      : change === 'downgrade'
        ? t('store.downgradeNote', { date: periodEnd })
        : t('store.renews', { store: seller })

  return (
    <Modal
      open
      onClose={busy ? () => {} : onClose}
      closeLabel={t('payment.close')}
      title={name}
      description={note}
      footer={(
        <span className={css.confirmActions}>
          <Button variant="ghost" onClick={() => { if (!busy) onClose() }}>{t('plan.back')}</Button>
          <Button variant="primary" aria-busy={busy || undefined} onClick={() => { if (!busy) buy() }}>
            {busy ? <Spinner /> : t('store.continue')}
          </Button>
        </span>
      )}
    >
      <dl className={css.breakdown}>
        {exact && (
          <div className={css.breakdownRow}>
            <dt>{t(plan ? 'payment.plan' : 'payment.credit')}</dt>
            <dd>{money(price.amountMicros - fee, price.currency)}</dd>
          </div>
        )}
        <div className={css.breakdownRow}>
          <dt>{t('store.fee', { store: seller })}</dt>
          <dd>{exact ? `${money(fee, price.currency)} (${feePercent(item)}%)` : `${feePercent(item)}%`}</dd>
        </div>
        <div className={`${css.breakdownRow} ${css.breakdownTotal}`}>
          <dt>{t(plan ? 'store.totalWeek' : 'store.total')}</dt>
          <dd>{price.display}</dd>
        </div>
      </dl>
      {plan && legalUrl !== undefined && (
        <p className={css.legal}>
          <a href={`${legalUrl}/terms`} target="_blank" rel="noreferrer">{t('store.terms')}</a>
          <a href={`${legalUrl}/privacy`} target="_blank" rel="noreferrer">{t('store.privacy')}</a>
        </p>
      )}
    </Modal>
  )
}
