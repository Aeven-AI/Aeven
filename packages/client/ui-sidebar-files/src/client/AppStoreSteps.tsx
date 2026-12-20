/**
 * The steps that take a phone app to Apple: to TestFlight, for trying it on one's own iPhone, and from there to the App
 * Store. The Host says which is next: the person's App Store Connect key, the app's record there, the build on its way,
 * or the build Apple holds.
 * @module
 */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Button, IconLucideCheck, IconLucideCopy, IconLucideExternalLink, Input, phonePlatform, Tooltip, writeClipboard } from '@aeven/client-ui-primitives'
import type { TranslateNS } from '@aeven/client-ui-slots'
import { knownPhoneStore, phoneStore, type AppStoreKeyFields, type PhoneStore } from './app-preview.ts'
import { SheetNote, Step, Steps } from './PhoneSheet.tsx'
import css from './PhoneSheet.module.css'

/** The problem each app's reader was told last, so the modal does not tell it again each time it opens. */
const seen = new Map<string, string>()

/** Wait between two reads while a build runs here and while Apple prepares it, in milliseconds. */
const BUILDING_MS = 2000
const PROCESSING_MS = 15_000

/** Where the person makes a key, and where their apps are. */
const KEYS_PAGE = 'https://appstoreconnect.apple.com/access/integrations/api'
const APPS_PAGE = 'https://appstoreconnect.apple.com/apps'

/** The words for Apple's states of an App Store version, for those that say more than that TestFlight has the app. */
const STORE_WORDS = new Map<string, 'inReview' | 'live' | 'changes'>([
  ['WAITING_FOR_REVIEW', 'inReview'], ['IN_REVIEW', 'inReview'], ['ACCEPTED', 'inReview'], ['PENDING_DEVELOPER_RELEASE', 'inReview'],
  ['PENDING_APPLE_RELEASE', 'inReview'], ['PROCESSING_FOR_DISTRIBUTION', 'inReview'], ['PROCESSING_FOR_APP_STORE', 'inReview'],
  ['READY_FOR_DISTRIBUTION', 'live'], ['READY_FOR_SALE', 'live'],
  ['REJECTED', 'changes'], ['METADATA_REJECTED', 'changes'], ['INVALID_BINARY', 'changes'], ['DEVELOPER_REJECTED', 'changes'],
])

/**
 * A button that opens an address, such as a page of a store's, in the browser.
 * @param props.page - the page's address.
 * @param props.icon - its glyph, an arrow out of the page unless the address is a file.
 * @param props.children - its label.
 * @returns the button.
 */
export const PageButton = ({ page, primary = false, icon = <IconLucideExternalLink />, children }: {
  readonly page: string
  readonly primary?: boolean
  readonly icon?: ReactNode
  readonly children: string
}): ReactNode => (
  <Button variant={primary ? 'primary' : 'outline'} icon={icon} onClick={() => { window.open(page, '_blank', 'noopener,noreferrer') }}>
    {children}
  </Button>
)

/**
 * The steps of one phone app.
 * @param props.purpose - whether they end on one's own iPhone, or in the App Store.
 * @param props.sessionId - the conversation whose workspace holds the app.
 * @param props.path - the app's page.
 * @param props.fail - told what went wrong, in the reader's words.
 * @param props.t - namespace-bound translate.
 * @returns the steps.
 */
export function AppStoreSteps({ purpose, sessionId, path, fail, t }: {
  readonly purpose: 'test' | 'launch'
  readonly sessionId: string
  readonly path: string
  readonly fail: (problem: string) => void
  readonly t: TranslateNS<'sidebarFiles'>
}): ReactNode {
  const [store, setStore] = useState<PhoneStore | null>(() => knownPhoneStore(sessionId, path))
  const [busy, setBusy] = useState(false)
  const step = store?.step
  const take = useRef<(told: PhoneStore | undefined, acted: boolean) => void>(() => {})
  take.current = (told, acted) => {
    if (told === undefined) {
      fail(t('publish.failed'))
      return
    }
    setStore(told)
    const problem = told.step === 'failed' ? told.detail === '' ? t('publish.failed') : told.detail
      : told.step === 'key' && told.problem !== undefined ? t(`appStore.wrong.${told.problem}`) : undefined
    const app = `${sessionId}\0${path}`
    if (problem !== undefined && (acted || seen.get(app) !== problem)) fail(problem)
    if (problem === undefined) seen.delete(app)
    else seen.set(app, problem)
  }
  // What is shown at first is what the Host said before; it is read once however fresh that is.
  const fresh = useRef(false)
  // Whether the reader was told that nothing can be shown yet; the reads go on.
  const unread = useRef(false)
  useEffect(() => {
    const controller = new AbortController()
    let timer: number | undefined
    const read = (): void => {
      void phoneStore(sessionId, path, {}, controller.signal).then((told) => {
        if (controller.signal.aborted) return
        fresh.current ||= told !== undefined
        if (told !== undefined) take.current(told, false)
        else if (step === undefined && !unread.current) {
          unread.current = true
          take.current(undefined, false)
        }
        // The same step keeps this effect, so it reads again; another step starts it anew.
        if (told === undefined || told.step === step) wait()
      })
    }
    const wait = (): void => {
      const after = !fresh.current || step === 'building' ? BUILDING_MS : step === 'processing' ? PROCESSING_MS : undefined
      if (after !== undefined) timer = window.setTimeout(read, after)
    }
    if (!fresh.current) read()
    else wait()
    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [sessionId, path, step])

  const ask = async (fields: Parameters<typeof phoneStore>[2]): Promise<void> => {
    if (busy) return
    setBusy(true)
    const told = await phoneStore(sessionId, path, fields)
    take.current(told, true)
    setBusy(false)
  }
  if (step === 'elsewhere') return <SheetNote>{t('install.elsewhere')}</SheetNote>
  if (step === 'no-mac') return <SheetNote>{t('appStore.noMac')}</SheetNote>
  if (step === 'no-tools') return <SheetNote>{t('appStore.noTools')}</SheetNote>

  const working = step === 'building' || step === 'processing'
  const next = store === null ? 0
    : store.step === 'key' ? 1
      : store.step === 'record' || (store.step === 'start' && store.added !== true) ? 2
        : store.step === 'testing' ? 4 : 3
  const stateOf = (number: number): 'done' | 'next' | 'later' => number < next ? 'done' : number === next ? 'next' : 'later'
  const goOn = (label: string): ReactNode => (
    <Button variant="primary" busy={busy} onClick={() => { void ask({ start: true }) }}>{label}</Button>
  )
  const here = phonePlatform() === 'ios'
  const word = store?.step === 'testing' ? STORE_WORDS.get(store.store ?? '') : undefined
  return (
    <Steps>
      <KeyStep state={stateOf(1)} busy={busy} enter={(key) => { void ask(key) }} t={t} />
      <Step
        number={2}
        state={stateOf(2)}
        title={t('appStore.add')}
        text={t(step === 'record' ? 'appStore.addHow' : 'appStore.register')}
        actions={(
          <>
            {goOn(t('appStore.continue'))}
            {step === 'record' && <PageButton page={APPS_PAGE}>{t('appStore.open')}</PageButton>}
          </>
        )}
      >
        {store?.step === 'record' && <Identifier identifier={store.identifier} t={t} />}
      </Step>
      <Step
        number={3}
        state={stateOf(3)}
        working={working}
        title={t('appStore.send')}
        text={t(step === 'building' ? 'install.building' : step === 'processing' ? 'appStore.processing' : 'install.buildHow')}
        actions={!working && goOn(t('appStore.start'))}
      />
      {purpose === 'test'
        ? (
          <Step
            number={4}
            state={stateOf(4)}
            title={t('appStore.try')}
            text={t(here ? 'appStore.tryHereHow' : 'appStore.tryHow')}
            actions={(
              <>
                {here && store?.step === 'testing' && <PageButton page={store.url} primary>{t('appStore.get')}</PageButton>}
                <Button variant="outline" busy={busy} onClick={() => { void ask({ start: true }) }}>{t('appStore.again')}</Button>
              </>
            )}
            code={store?.step === 'testing' && !here ? { svg: store.qr, label: t('appStore.code') } : undefined}
          />
        )
        : (
          <Step
            number={4}
            state={word === 'live' ? 'done' : stateOf(4)}
            title={t(word === undefined ? 'appStore.review' : `launch.state.${word}`)}
            text={t(word === 'inReview' ? 'appStore.inReviewHow' : 'appStore.reviewHow')}
            actions={store?.step === 'testing' && (
              <>
                <PageButton page={`${APPS_PAGE}/${store.app}/distribution`} primary>{t('appStore.open')}</PageButton>
                <Button variant="outline" busy={busy} onClick={() => { void ask({ start: true }) }}>{t('appStore.again')}</Button>
              </>
            )}
          />
        )}
    </Steps>
  )
}

/** The step that takes the person's App Store Connect key. */
function KeyStep({ state, busy, enter, t }: {
  readonly state: 'done' | 'next' | 'later'
  readonly busy: boolean
  readonly enter: (key: AppStoreKeyFields) => void
  readonly t: TranslateNS<'sidebarFiles'>
}): ReactNode {
  const [key, setKey] = useState<AppStoreKeyFields>({ issuerId: '', keyId: '', privateKey: '' })
  const [chosen, setChosen] = useState('')
  const file = useRef<HTMLInputElement | null>(null)
  const complete = key.issuerId.trim() !== '' && key.keyId.trim() !== '' && key.privateKey !== ''
  return (
    <Step
      number={1}
      state={state}
      title={t('appStore.connect')}
      text={t('appStore.connectHow')}
      actions={(
        <>
          <Button variant="primary" busy={busy} disabled={!complete} onClick={() => { enter(key) }}>{t('appStore.continue')}</Button>
          <PageButton page={KEYS_PAGE}>{t('appStore.open')}</PageButton>
        </>
      )}
    >
      <div className={css.fields}>
        <Input
          placeholder={t('appStore.issuerId')}
          aria-label={t('appStore.issuerId')}
          value={key.issuerId}
          spellCheck={false}
          autoComplete="off"
          onChange={(event) => { setKey({ ...key, issuerId: event.target.value }) }}
        />
        <Input
          placeholder={t('appStore.keyId')}
          aria-label={t('appStore.keyId')}
          value={key.keyId}
          spellCheck={false}
          autoComplete="off"
          onChange={(event) => { setKey({ ...key, keyId: event.target.value }) }}
        />
        <input
          ref={file}
          type="file"
          accept=".p8"
          hidden
          aria-label={t('appStore.file')}
          onChange={(event) => {
            const picked = event.currentTarget.files?.[0]
            if (picked === undefined) return
            void picked.text().then((text) => {
              setKey(current => ({ ...current, privateKey: text }))
              setChosen(picked.name)
            })
          }}
        />
        <button type="button" className={css.fileField} onClick={() => { file.current?.click() }}>
          <span>{chosen === '' ? t('appStore.file') : chosen}</span>
          {chosen !== '' && <IconLucideCheck />}
        </button>
      </div>
    </Step>
  )
}

/** The bundle ID the person picks in App Store Connect, with its copy button. */
function Identifier({ identifier, t }: { readonly identifier: string; readonly t: TranslateNS<'sidebarFiles'> }): ReactNode {
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return undefined
    const timer = window.setTimeout(() => { setCopied(false) }, 2000)
    return () => { window.clearTimeout(timer) }
  }, [copied])
  return (
    <div className={css.identifier}>
      <code>{identifier}</code>
      <Tooltip label={copied ? t('publish.copied') : t('appStore.copyIdentifier')} side="top">
        <button type="button" aria-label={t('appStore.copyIdentifier')} onClick={() => { void writeClipboard(identifier).then(setCopied) }}>
          {copied ? <IconLucideCheck /> : <IconLucideCopy />}
        </button>
      </Tooltip>
    </div>
  )
}
