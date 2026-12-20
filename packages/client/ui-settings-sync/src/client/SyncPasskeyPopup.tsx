/**
 * The passkey popup: after a sign-in on this page it offers to move the account key onto a passkey, and whenever
 * this device waits on the account's passkey, or on the user after the relay took the key back, it asks for that.
 * Putting a question off hides it for the rest of the page and, through the registration side, for a while on this
 * device; finishing a step does not count as putting it off. Settings → Sync offers the same actions. A locked device
 * names the passkeys that unlock it and offers a recovery key, when the account has one, and starting over from its
 * own data. Protecting the account offers a recovery key once the passkey holds the key. After a passkey sign-in whose
 * prompt also unlocked the account, the popup applies that unlock first and asks nothing when it works.
 */
import { useEffect, useState, type ReactNode } from 'react'
import type { SyncPasskeyPurpose, SyncSignInUnlock, SyncView } from '@aeven/api-remotes/client'
import { Button, Input, Modal } from '@aeven/client-ui-primitives'
import type { InjectFace, PropsLocale, PropsRuntime } from '@aeven/client-ui-slots'
import type {} from '@aeven/client-ui-layout/client'
import { hasRecoveryKey, unlockHint } from './holders.ts'
import { openPasskeyPage, useFocusAfterPasskey, useSyncStatus, type SyncOperations } from './passkey.ts'
import { RecoveryKeyDialog } from './RecoveryKeyDialog.tsx'
import css from './SyncSection.module.css'

/** Registration-side operations the popup calls. */
export interface SyncPasskeyPopupInjected extends SyncOperations {
  /** Whether the reader signed in on this page rather than arriving with a restored session. */
  signedInThisPage: () => boolean
  /**
   * Take, once, the unlock a passkey sign-in on this page prepared.
   * @returns the unlock, or undefined when the reader did not sign in with a passkey here.
   */
  takeSignInUnlock: () => SyncSignInUnlock | undefined
  /**
   * Whether the reader put this question off on this device recently enough that it stays hidden.
   * @param question - the question the status calls for.
   * @returns true while the question is put off.
   */
  snoozed: (question: SyncPasskeyQuestion) => boolean
  /**
   * Record that the reader put this question off now.
   * @param question - the question the reader dismissed.
   */
  snooze: (question: SyncPasskeyQuestion) => void
}

/** Composed props: standard kit, the injected operations, and the `settings.sync` dictionaries. */
export type SyncPasskeyPopupProps =
  PropsRuntime<'shell.overlay'>
  & PropsLocale<'settings.sync'>
  & InjectFace<SyncPasskeyPopupInjected>

/** Shortest time between two status reads the popup makes; it only follows who holds the account key. */
const STATUS_INTERVAL_MS = 2_000

/** What the popup asks: protecting the account, unlocking this device, or continuing after the relay took the key back. */
export type SyncPasskeyQuestion = 'offer' | 'unlock' | 'downgraded'

/** A screen the reader opened from a question: typing a recovery key, confirming a start over, or saving a new key. */
type Screen = 'recovery' | 'startOver' | 'recoveryOffer' | 'recoveryKey'

/**
 * The question the status calls for, if any.
 * @param view - the caller's sync status.
 * @param signedIn - whether the reader signed in on this page.
 * @returns the question, or undefined when nothing waits on the reader.
 */
function questionOf(view: SyncView, signedIn: boolean): SyncPasskeyQuestion | undefined {
  const protection = view.protection
  if (protection === undefined || view.state === 'disabled') return undefined
  if (protection.downgraded) return 'downgraded'
  if (protection.locked) return 'unlock'
  if (protection.mode === 'server' && signedIn && view.state === 'online') return 'offer'
  return undefined
}

/**
 * Render the popup, or nothing while no question waits and no step started here runs.
 * @param props - standard kit, injected operations, and the `settings.sync` dictionaries.
 * @returns the popup or null.
 */
export function SyncPasskeyPopup(props: SyncPasskeyPopupProps) {
  const { t } = props
  const ops: SyncPasskeyPopupInjected = props
  const { load, refresh } = useSyncStatus(ops, true, STATUS_INTERVAL_MS)
  const [later, setLater] = useState<ReadonlySet<SyncPasskeyQuestion>>(new Set())
  // A step started from this popup stays in it until the step ends.
  const [started, setStarted] = useState<SyncPasskeyPurpose | undefined>(undefined)
  const [failed, setFailed] = useState(false)
  const [screen, setScreen] = useState<Screen | undefined>(undefined)
  const [typed, setTyped] = useState('')
  const [recoveryKey, setRecoveryKey] = useState<string | undefined>(undefined)
  const [signInUnlock] = useState(() => ops.takeSignInUnlock())
  const [unlocking, setUnlocking] = useState<'pending' | 'running' | 'settled'>(signInUnlock === undefined ? 'settled' : 'pending')
  const view = load.status === 'ready' ? load.view : undefined
  useFocusAfterPasskey(view)
  // A protect step started here that ended with the passkey holding the key offers a recovery key, once.
  useEffect(() => {
    if (started !== 'protect' || view === undefined || view.passkey !== undefined) return
    setStarted(undefined)
    if (view.protection?.mode === 'passkey' && !view.protection.locked) setScreen('recoveryOffer')
  }, [started, view])
  // A passkey sign-in on this page evaluated the passkey for the account key too; apply that before asking again.
  useEffect(() => {
    if (unlocking !== 'pending' || signInUnlock === undefined || view === undefined) return
    const protection = view.protection
    // Who holds the key is unknown until this device reads it from the relay; the next status report decides.
    if (protection === undefined) return
    if (!protection.locked) {
      setUnlocking('settled')
      return
    }
    setUnlocking('running')
    void ops.unlockFromSignIn(signInUnlock)
      .then(() => refresh(), () => undefined)
      .finally(() => { setUnlocking('settled') })
  }, [ops, view, refresh, signInUnlock, unlocking])
  if (view === undefined) return null
  const question = questionOf(view, ops.signedInThisPage())
  // The sign-in's own unlock runs before the popup asks for the passkey a second time.
  if (unlocking !== 'settled' && question === 'unlock') return null
  const step = started === undefined ? undefined : view.passkey
  if (screen === undefined && step === undefined && (question === undefined || later.has(question) || ops.snoozed(question))) return null
  const holders = view.protection?.holders ?? []

  // `dismissed` is false when the popup closes because a step it ran finished.
  const reset = (dismissed: boolean): void => {
    if (dismissed && question !== undefined && screen !== 'recoveryOffer' && screen !== 'recoveryKey') {
      setLater(new Set([...later, question]))
      ops.snooze(question)
    }
    if (step !== undefined) void ops.cancelPasskey().finally(() => { void refresh() })
    setStarted(undefined)
    setFailed(false)
    setScreen(undefined)
    setTyped('')
    setRecoveryKey(undefined)
  }
  const close = (): void => { reset(true) }
  const finish = (): void => { reset(false) }
  const act = (operation: () => Promise<unknown>, after?: () => void): void => {
    setFailed(false)
    void operation().then(() => { after?.(); return refresh() }, () => { setFailed(true) })
  }
  const passkey = (purpose: SyncPasskeyPurpose): void => {
    setStarted(purpose)
    setScreen(undefined)
    act(() => openPasskeyPage(ops, purpose))
  }
  const open = (next: Screen): void => {
    setFailed(false)
    setScreen(next)
  }

  // Every question is one sentence or two in the Modal description, as in the app's other confirmations.
  let title: string
  let description: string
  let footer: ReactNode
  let body: ReactNode
  if (screen === 'recoveryKey' && recoveryKey !== undefined) return <RecoveryKeyDialog recoveryKey={recoveryKey} t={t} onClose={close} />
  if (screen === 'recoveryOffer') {
    title = t('recoveryOfferTitle')
    description = t('recoveryOfferBody')
    footer = (
      <>
        <Button variant="outline" onClick={close}>{t('skip')}</Button>
        <Button variant="primary" onClick={() => {
          setFailed(false)
          void ops.createRecoveryKey().then(({ key }) => {
            setRecoveryKey(key)
            setScreen('recoveryKey')
          }, () => { setFailed(true) })
        }}>{t('createRecovery')}</Button>
      </>
    )
  } else if (step !== undefined) {
    title = question === 'unlock' ? t('unlockTitle') : t('offerTitle')
    description = step.state === 'waiting' ? t('waiting')
      : step.state === 'wrong-passkey' ? `${t('wrongPasskey')} ${unlockHint(holders, t)}`
        : step.state === 'duplicate' ? t('duplicate')
          : step.state === 'failed' ? t('stepFailed')
            : t('unsupported')
    footer = step.state === 'failed' || step.state === 'wrong-passkey' || step.state === 'duplicate'
      ? (
        <>
          <Button variant="outline" onClick={close}>{t('close')}</Button>
          <Button variant="primary" onClick={() => { passkey(step.purpose) }}>{t('tryAgain')}</Button>
        </>
      )
      : <Button variant="outline" onClick={close}>{step.state === 'waiting' ? t('cancel') : t('dismiss')}</Button>
  } else if (screen === 'recovery') {
    title = t('recoveryTitle')
    description = t('recoveryBody')
    body = (
      <Input
        value={typed}
        autoFocus
        autoComplete="off"
        spellCheck={false}
        placeholder={t('recoveryPlaceholder')}
        aria-label={t('recoveryTitle')}
        onChange={(event) => { setTyped(event.target.value) }}
      />
    )
    footer = (
      <>
        <Button variant="outline" onClick={() => { setScreen(undefined) }}>{t('back')}</Button>
        <Button variant="primary" disabled={typed.trim() === ''} onClick={() => { act(() => ops.unlockWithRecoveryKey(typed), finish) }}>{t('unlockRecovery')}</Button>
      </>
    )
  } else if (screen === 'startOver') {
    title = t('startOverTitle')
    description = t('startOverBody')
    footer = (
      <>
        <Button variant="outline" onClick={() => { setScreen(undefined) }}>{t('back')}</Button>
        <Button variant="primary" onClick={() => { act(() => ops.unprotect(), finish) }}>{t('startOverConfirm')}</Button>
      </>
    )
  } else if (question === 'downgraded') {
    title = t('downgraded')
    description = t('downgradedBody')
    footer = (
      <>
        <Button variant="outline" onClick={close}>{t('notNow')}</Button>
        <Button variant="primary" onClick={() => { act(() => ops.acceptServerKey()) }}>{t('keepSyncing')}</Button>
      </>
    )
  } else if (question === 'unlock') {
    title = t('unlockTitle')
    description = unlockHint(holders, t)
    // One wrapper child keeps the Modal footer a single row; the fallbacks sit under the main actions.
    footer = (
      <div className={css.unlockFooter}>
        <div className={css.unlockActions}>
          <Button variant="outline" onClick={close}>{t('notNow')}</Button>
          <Button variant="primary" onClick={() => { passkey('unlock') }}>{t('unlock')}</Button>
        </div>
        <p className={css.fallbackLabel}>{t('cantUsePasskey')}</p>
        <div className={css.fallbackActions}>
          {hasRecoveryKey(holders) ? <Button variant="primary" onClick={() => { open('recovery') }}>{t('useRecovery')}</Button> : undefined}
          <Button variant="primary" onClick={() => { open('startOver') }}>{t('startOver')}</Button>
        </div>
      </div>
    )
  } else {
    title = t('offerTitle')
    description = `${t('offerBody')} ${t('passkeyLoss')}`
    footer = (
      <>
        <Button variant="outline" onClick={close}>{t('notNow')}</Button>
        <Button variant="primary" onClick={() => { passkey('protect') }}>{t('usePasskey')}</Button>
      </>
    )
  }
  const error = failed ? <p className={css.failed} role="alert">{screen === 'recovery' ? t('recoveryWrong') : t('failed')}</p> : undefined
  return (
    <Modal open onClose={close} title={title} description={description} closeLabel={t('close')} footer={footer}>
      {/* undefined, not false: Modal draws its body area for any child it is given. */}
      {body === undefined && error === undefined ? undefined : <>{body}{error}</>}
    </Modal>
  )
}
