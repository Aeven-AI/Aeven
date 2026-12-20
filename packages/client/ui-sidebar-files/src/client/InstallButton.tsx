/**
 * A phone app's Install button and its modal: the app in its phone, and the steps that put it on one's own iPhone
 * through TestFlight or on one's own Android phone with a file it downloads. The phone the modal is opened on downloads
 * the file itself; another one scans a code.
 * @module
 */
import { useEffect, useState, type ReactNode } from 'react'
import { Button, IconLucideDownload, phonePlatform, Tooltip } from '@aeven/client-ui-primitives'
import type { TranslateNS } from '@aeven/client-ui-slots'
import type { PhoneAppWindow } from '@aeven/api-workspace-files/types'
import { downloadPhoneApp, loadPhoneApp } from './app-preview.ts'
import { AppStoreSteps, PageButton } from './AppStoreSteps.tsx'
import { PhoneSheet, SheetNote, Step, Steps } from './PhoneSheet.tsx'
import { AndroidMark, AppleMark } from './StoreMarks.tsx'
import { usePhoneBuild } from './use-phone-build.ts'
import pane from './FilesPane.module.css'
import css from './PhoneSheet.module.css'

/** One phone app, as its buttons take it. */
export interface PhoneAppProps {
  /** The conversation whose workspace holds the app. */
  readonly sessionId: string
  /** The app's page. */
  readonly path: string
  /** The app's name. */
  readonly name: string
  /** The window the model asked for: a button opens its own, on the phone asked for, and closes its own for the other's. */
  readonly asked?: PhoneAppWindow | undefined
  /** Told once a button has answered {@link asked}. */
  readonly onAsked?: (() => void) | undefined
  readonly t: TranslateNS<'sidebarFiles'>
}

/**
 * The Install button of one phone app.
 * @param props - see {@link PhoneAppProps}.
 * @returns the button, with its modal while it is open.
 */
export function InstallButton(props: PhoneAppProps): ReactNode {
  const { sessionId, path, name, asked, onAsked, t } = props
  const [open, setOpen] = useState(false)
  const [way, setWay] = useState<'ios' | 'android'>(() => phonePlatform() ?? 'ios')
  const [problem, setProblem] = useState<string | null>(null)
  useEffect(() => {
    loadPhoneApp(sessionId, path)
    loadAppPicture(sessionId, path)
  }, [sessionId, path])
  useEffect(() => {
    if (asked === undefined) return
    if (asked.sheet === 'install') setWay(asked.platform)
    setOpen(asked.sheet === 'install')
    onAsked?.()
  }, [asked, onAsked])
  return (
    <>
      <Tooltip label={t('install.tooltip')} side="top" anchor="icon">
        <Button
          variant="primary"
          size="sm"
          className={pane.publish}
          aria-haspopup="dialog"
          onPointerEnter={() => { loadAppPicture(sessionId, path) }}
          onClick={() => { setOpen(true) }}
        >
          {t('install.install')}
        </Button>
      </Tooltip>
      {open && (
        <PhoneSheet
          title={t('install.title', { name })}
          stage={<AppPicture sessionId={sessionId} path={path} />}
          ways={[{ id: 'ios', label: t('install.iphone'), mark: <AppleMark /> }, { id: 'android', label: t('install.android'), mark: <AndroidMark /> }]}
          way={way}
          onWay={setWay}
          problem={problem}
          onProblemRead={() => { setProblem(null) }}
          t={t}
          onClose={() => { setOpen(false) }}
        >
          {way === 'ios'
            ? <AppStoreSteps purpose="test" sessionId={sessionId} path={path} fail={setProblem} t={t} />
            : <AndroidSteps {...props} fail={setProblem} />}
        </PhoneSheet>
      )}
    </>
  )
}

/** The address of the picture the app's card shows. */
function appPictureUrl(sessionId: string, path: string): string {
  const picture = new URL('api/artifact-preview', document.baseURI)
  picture.searchParams.set('sessionId', sessionId)
  picture.searchParams.set('path', path)
  return picture.href
}

/**
 * Load the app's picture ahead of the modal that shows it: when the app's bar appears, as the Host may have to draw it
 * first, and again when the pointer comes to a button, as the app may have changed since.
 * @param sessionId - the conversation whose workspace holds the app.
 * @param path - the app's page.
 */
export function loadAppPicture(sessionId: string, path: string): void {
  new Image().src = appPictureUrl(sessionId, path)
}

/**
 * The app in its phone, cut from the room its card's picture stands it in; nothing until the Host has drawn it.
 * @param props.sessionId - the conversation whose workspace holds the app.
 * @param props.path - the app's page.
 * @returns the phone, as tall as what holds it.
 */
export function AppPicture({ sessionId, path }: { readonly sessionId: string; readonly path: string }): ReactNode {
  const [shown, setShown] = useState(false)
  return (
    <div className={css.appPhone} data-shown={shown || undefined}>
      <img src={appPictureUrl(sessionId, path)} alt="" onLoad={() => { setShown(true) }} />
    </div>
  )
}

/** The way to an Android phone: build, download here or scan from there, install. */
function AndroidSteps({ sessionId, path, t, fail }: PhoneAppProps & { readonly fail: (problem: string) => void }): ReactNode {
  const here = phonePlatform() === 'android'
  const { build, start } = usePhoneBuild(sessionId, path, 'android', t, fail, undefined, (told) => {
    // A browser lets only a press load a plain HTTP address of the computer's network.
    if (here && told.state === 'ready' && told.cloud === true) downloadPhoneApp(told.url)
  })
  if (build?.state === 'elsewhere') return <SheetNote>{t('install.elsewhere')}</SheetNote>
  const building = build?.state === 'building'
  const ready = build?.state === 'ready'
  const cloud = build?.cloud === true
  return (
    <Steps>
      <Step
        number={1}
        state={ready ? 'done' : 'next'}
        working={building}
        title={t('install.build')}
        text={t(cloud ? building ? 'install.cloudBuilding' : 'install.cloudBuildHow' : building ? 'install.building' : 'install.buildHow')}
        actions={!building && (
          <Button variant="primary" onClick={() => { void start() }}>{t('install.start')}</Button>
        )}
      />
      <Step
        number={2}
        state={ready ? 'next' : 'later'}
        title={t(here ? 'install.download' : 'install.scan')}
        text={t(here ? cloud ? 'install.cloudDownloadHow' : 'install.downloadHow' : cloud ? 'install.cloudScanHow' : 'install.scanHow')}
        actions={(
          <>
            {here && ready && <PageButton page={build.url} primary icon={<IconLucideDownload />}>{t('install.downloadNow')}</PageButton>}
            <Button variant="outline" onClick={() => { void start() }}>{t('install.again')}</Button>
          </>
        )}
        code={ready && !here ? { svg: build.qr, label: t('install.code') } : undefined}
      />
      <Step number={3} state="later" title={t('install.open')} />
    </Steps>
  )
}
