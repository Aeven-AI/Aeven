/**
 * A phone app's Launch button and its modal: the app's screens in its phone, its icon, name and description, changed in
 * place, and the steps that bring it into the App Store and Google Play. What the store page still needs can be handed
 * to the agent, as a request in the composer that the person sends.
 * @module
 */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Button, IconCloseOutline16, IconLucideCamera, IconLucideRectangleVerticalArrowDown, IconPlusOutline20, phonePlatform, Tooltip, workspaceFileUrl } from '@aeven/client-ui-primitives'
import type { TranslateNS } from '@aeven/client-ui-slots'
import { downloadPhoneFile, knownPhoneListing, phoneListing, type ListingFields, type ListedPicture, type PhoneListing } from './app-preview.ts'
import { AppStoreSteps, PageButton } from './AppStoreSteps.tsx'
import { AppPicture, loadAppPicture, type PhoneAppProps } from './InstallButton.tsx'
import { PhoneSheet, SheetNote, SheetProblem, Step, Steps } from './PhoneSheet.tsx'
import { AppStoreMark, GooglePlayMark } from './StoreMarks.tsx'
import { usePhoneBuild } from './use-phone-build.ts'
import pane from './FilesPane.module.css'
import css from './PhoneSheet.module.css'

/** The width and height of the icon both stores take, in pixels. */
const ICON_SIZE = 1024
/** The longest name either store takes, and the longest description. */
const NAME_LENGTH = 30
const DESCRIPTION_LENGTH = 4000
/** How long the person pauses typing before their words are kept, in milliseconds. */
const KEEP_MS = 600
/** Where the person uploads the file for Google Play. */
const PLAY_CONSOLE = 'https://play.google.com/console'

/** The address of a picture of the listing; another version of it has another one, so each is loaded once. */
const pictureUrl = (sessionId: string, { path, stamp }: ListedPicture): string => workspaceFileUrl(sessionId, path, false, stamp)

/** A file's bytes as base64. */
async function base64Of(file: Blob): Promise<string> {
  const address = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => { resolve(reader.result as string) }
    reader.onerror = () => { reject(reader.error ?? new Error('unreadable')) }
    reader.readAsDataURL(file)
  })
  return address.slice(address.indexOf(',') + 1)
}

/** A picture cut square and set on white, as both stores take an icon: a PNG with nothing transparent. */
async function iconOf(file: Blob): Promise<Blob> {
  const canvas = document.createElement('canvas')
  canvas.width = ICON_SIZE
  canvas.height = ICON_SIZE
  const pen = canvas.getContext('2d')
  if (pen === null) throw new Error('This browser cannot draw the icon.')
  const picture = await createImageBitmap(file)
  pen.fillStyle = '#ffffff'
  pen.fillRect(0, 0, ICON_SIZE, ICON_SIZE)
  const side = Math.min(picture.width, picture.height)
  pen.drawImage(picture, (picture.width - side) / 2, (picture.height - side) / 2, side, side, 0, 0, ICON_SIZE, ICON_SIZE)
  picture.close()
  return await new Promise((resolve, reject) => {
    canvas.toBlob((drawn) => { if (drawn === null) reject(new Error('The icon could not be drawn.')); else resolve(drawn) }, 'image/png')
  })
}

/** The Launch button's app, and the way to the conversation's composer. */
export interface LaunchButtonProps extends PhoneAppProps {
  /**
   * Add a request to the conversation's composer, for the person to send.
   * @param text - the request.
   * @returns whether the composer took it.
   */
  readonly draft?: ((text: string) => boolean) | undefined
}

/** The store a Launch window is on. */
type LaunchWay = 'appStore' | 'play'

/** The store of the phone the window is opened on; the App Store on a computer. */
const ownWay = (): LaunchWay => phonePlatform() === 'android' ? 'play' : 'appStore'

/**
 * The Launch button of one phone app.
 * @param props - see {@link LaunchButtonProps}.
 * @returns the button, with its modal while it is open.
 */
export function LaunchButton(props: LaunchButtonProps): ReactNode {
  const { sessionId, path, asked, onAsked, t } = props
  const [open, setOpen] = useState(false)
  const [way, setWay] = useState<LaunchWay>(ownWay)
  // Closing the modal keeps what was typed last, so a failure of that is told after the modal is gone.
  const [problem, setProblem] = useState<string | null>(null)
  useEffect(() => {
    if (asked === undefined) return
    if (asked.sheet === 'launch') setWay(asked.platform === 'ios' ? 'appStore' : 'play')
    setOpen(asked.sheet === 'launch')
    onAsked?.()
  }, [asked, onAsked])
  return (
    <>
      <Tooltip label={t('launch.button')} side="top" anchor="icon">
        <button
          type="button"
          className={pane.launchButton}
          aria-label={t('launch.button')}
          aria-haspopup="dialog"
          onPointerEnter={() => { loadAppPicture(sessionId, path) }}
          onClick={() => {
            setWay(ownWay())
            setOpen(true)
          }}
        >
          <IconLucideRectangleVerticalArrowDown />
        </button>
      </Tooltip>
      {open && (
        <LaunchSheet {...props} way={way} setWay={setWay} problem={problem} setProblem={setProblem} onClose={() => { setOpen(false) }} />
      )}
      {!open && problem !== null && <SheetProblem problem={problem} onRead={() => { setProblem(null) }} t={t} />}
    </>
  )
}

/** The modal, which reads the app's store page each time it opens. */
function LaunchSheet({ sessionId, path, name, draft, t, way, setWay, problem, setProblem, onClose }: LaunchButtonProps & {
  readonly way: LaunchWay
  readonly setWay: (way: LaunchWay) => void
  readonly problem: string | null
  readonly setProblem: (problem: string | null) => void
  readonly onClose: () => void
}): ReactNode {
  const [listing, setListing] = useState<PhoneListing | 'elsewhere' | null>(() => knownPhoneListing(sessionId, path))
  // The read of the page as it opened, which says nothing once a change was asked for.
  const opening = useRef<AbortController | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    opening.current = controller
    void phoneListing(sessionId, path, {}, controller.signal).then((told) => {
      if (told !== undefined && !controller.signal.aborted) setListing(told)
    })
    return () => { controller.abort() }
  }, [sessionId, path])
  // One change at a time: each writes the same files, and pictures keep the order they were chosen in.
  const changes = useRef<Promise<void>>(Promise.resolve())
  const change = (fields: ListingFields): void => {
    opening.current?.abort()
    changes.current = changes.current.then(async () => {
      const told = await phoneListing(sessionId, path, fields)
      if (told === undefined) setProblem(t('publish.failed'))
      else setListing(told)
    })
  }
  const page = listing === 'elsewhere' ? null : listing
  const title = page === null || page.name === '' ? name : page.name
  const ask = draft === undefined ? undefined : (parts: string): void => {
    if (draft(t('launch.askDraft', { name: title, parts }))) onClose()
    else setProblem(t('publish.failed'))
  }
  return (
    <PhoneSheet
      title={t('launch.title', { name: title })}
      stage={<Screens sessionId={sessionId} path={path} listing={page} change={change} fail={setProblem} t={t} />}
      ways={[{ id: 'appStore', label: t('launch.appStore'), mark: <AppStoreMark /> }, { id: 'play', label: t('launch.playStore'), mark: <GooglePlayMark /> }]}
      way={way}
      onWay={setWay}
      problem={problem}
      onProblemRead={() => { setProblem(null) }}
      t={t}
      onClose={onClose}
    >
      {listing === 'elsewhere'
        ? <SheetNote>{t('install.elsewhere')}</SheetNote>
        : (
          <>
            {page !== null && <StoreEntry sessionId={sessionId} listing={page} change={change} fail={setProblem} ask={ask} t={t} />}
            {way === 'appStore'
              ? <AppStoreSteps purpose="launch" sessionId={sessionId} path={path} fail={setProblem} t={t} />
              : <PlaySteps sessionId={sessionId} path={path} fail={setProblem} t={t} />}
          </>
        )}
    </PhoneSheet>
  )
}

/** The app's screenshots: the one on show in a phone, and all of them below; before there are any, the app itself. */
function Screens({ sessionId, path, listing, change, fail, t }: {
  readonly sessionId: string
  readonly path: string
  readonly listing: PhoneListing | null
  readonly change: (fields: ListingFields) => void
  readonly fail: (problem: string) => void
  readonly t: TranslateNS<'sidebarFiles'>
}): ReactNode {
  const [chosen, setChosen] = useState<string | null>(null)
  const picker = useRef<HTMLInputElement | null>(null)
  const shots = listing?.screenshots ?? []
  const shown = shots.find(shot => shot.file === chosen) ?? shots[0]
  const pick = (): void => { picker.current?.click() }
  return (
    <div className={css.screens}>
      <div className={css.view} data-shots={shown === undefined ? undefined : ''}>
        {shown === undefined
          ? <AppPicture sessionId={sessionId} path={path} />
          : <div className={css.phone}><img src={pictureUrl(sessionId, shown)} alt="" decoding="async" /></div>}
      </div>
      {listing !== null && (shots.length === 0
        ? (
          <button type="button" className={css.addRow} onClick={pick}>
            <IconPlusOutline20 />
            <span>
              <span>{t('launch.addScreenshots')}</span>
              <span className={css.hint}>{t('launch.addScreenshotsHow')}</span>
            </span>
          </button>
        )
        : (
          <div className={`${css.strip ?? ''} no-scrollbar`}>
            {shots.map((shot, index) => (
              <span key={shot.file} className={css.thumb}>
                <button
                  type="button"
                  className={css.thumbShow}
                  aria-label={t('launch.screenshot', { n: String(index + 1) })}
                  aria-pressed={shot === shown}
                  onClick={() => { setChosen(shot.file) }}
                >
                  <img src={pictureUrl(sessionId, shot)} alt="" decoding="async" loading="lazy" />
                </button>
                <button
                  type="button"
                  className={css.thumbRemove}
                  aria-label={t('launch.removeScreenshot')}
                  onClick={() => { change({ removeScreenshot: shot.file }) }}
                >
                  <IconCloseOutline16 size={10} />
                </button>
              </span>
            ))}
            <button type="button" className={css.addTile} aria-label={t('launch.addScreenshots')} onClick={pick}><IconPlusOutline20 size={16} /></button>
          </div>
        ))}
      <input
        ref={picker}
        type="file"
        accept="image/png,image/jpeg"
        multiple
        hidden
        onChange={(event) => {
          const files = [...event.currentTarget.files ?? []]
          event.currentTarget.value = ''
          void Promise.all(files.map(base64Of)).then((pictures) => {
            for (const picture of pictures) change({ addScreenshot: picture })
          }, () => { fail(t('launch.unreadable')) })
        }}
      />
    </div>
  )
}

/** The app as a store lists it: its icon, name and description, changed where they stand, and what is still needed. */
function StoreEntry({ sessionId, listing, change, fail, ask, t }: {
  readonly sessionId: string
  readonly listing: PhoneListing
  readonly change: (fields: ListingFields) => void
  readonly fail: (problem: string) => void
  readonly ask: ((parts: string) => void) | undefined
  readonly t: TranslateNS<'sidebarFiles'>
}): ReactNode {
  const [words, setWords] = useState({ name: listing.name, description: listing.description })
  // The Host's words replace the ones last known, until the person types.
  const touched = useRef(false)
  useEffect(() => {
    if (!touched.current) setWords({ name: listing.name, description: listing.description })
  }, [listing.name, listing.description])
  const picker = useRef<HTMLInputElement | null>(null)
  // What was typed and not yet kept; closing the modal keeps it at once.
  const typed = useRef<{ readonly words: typeof words; readonly timer: number } | null>(null)
  const keep = useRef<() => void>(() => {})
  keep.current = () => {
    const waiting = typed.current
    if (waiting === null) return
    window.clearTimeout(waiting.timer)
    typed.current = null
    const kept = waiting.words.name.trim()
    change({ ...kept === '' ? {} : { name: kept }, description: waiting.words.description.trim() })
  }
  useEffect(() => () => { keep.current() }, [])
  const write = (next: typeof words): void => {
    touched.current = true
    setWords(next)
    if (typed.current !== null) window.clearTimeout(typed.current.timer)
    typed.current = { words: next, timer: window.setTimeout(() => { keep.current() }, KEEP_MS) }
  }
  const parts = listing.missing.map(part => t(`launch.part.${part}`)).join(t('launch.partSeparator'))
  return (
    <section className={css.entry}>
      <Tooltip label={t('launch.chooseIcon')} side="bottom">
        <button type="button" className={css.icon} aria-label={t('launch.chooseIcon')} onClick={() => { picker.current?.click() }}>
          {listing.icon !== undefined && <img src={pictureUrl(sessionId, listing.icon)} alt="" />}
          <span className={css.iconChange} data-empty={listing.icon === undefined || undefined}><IconLucideCamera /></span>
        </button>
      </Tooltip>
      <div className={css.words}>
        <input
          className={css.name}
          placeholder={t('launch.name')}
          aria-label={t('launch.name')}
          value={words.name}
          maxLength={NAME_LENGTH}
          spellCheck={false}
          onChange={(event) => { write({ ...words, name: event.target.value }) }}
          onBlur={() => { keep.current() }}
        />
        <textarea
          className={css.description}
          placeholder={t('launch.description')}
          aria-label={t('launch.description')}
          value={words.description}
          maxLength={DESCRIPTION_LENGTH}
          rows={2}
          onChange={(event) => { write({ ...words, description: event.target.value }) }}
          onBlur={() => { keep.current() }}
        />
      </div>
      {listing.missing.length > 0 && (
        <div className={css.needs}>
          <p>{t('launch.needs', { parts })}</p>
          {ask !== undefined && <Button variant="primary" size="sm" onClick={() => { ask(parts) }}>{t('launch.ask')}</Button>}
        </div>
      )}
      <input
        ref={picker}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        hidden
        onChange={(event) => {
          const file = event.currentTarget.files?.[0]
          event.currentTarget.value = ''
          if (file !== undefined) iconOf(file).then(base64Of).then((icon) => { change({ icon }) }, () => { fail(t('launch.unreadable')) })
        }}
      />
    </section>
  )
}

/** The way into Google Play: download the file, upload it. */
function PlaySteps({ sessionId, path, fail, t }: {
  readonly sessionId: string
  readonly path: string
  readonly fail: (problem: string) => void
  readonly t: TranslateNS<'sidebarFiles'>
}): ReactNode {
  const save = (): void => { void downloadPhoneFile(sessionId, path).then((saved) => { if (!saved) fail(t('publish.failed')) }) }
  const { build, start } = usePhoneBuild(sessionId, path, 'play', t, fail, save)
  if (build?.state === 'elsewhere') return <SheetNote>{t('install.elsewhere')}</SheetNote>
  const building = build?.state === 'building'
  const made = build?.state === 'made'
  return (
    <Steps>
      <Step
        number={1}
        state={made ? 'done' : 'next'}
        working={building}
        title={t('launch.file')}
        text={t(building ? 'install.building' : 'launch.fileHow')}
        actions={!building && (
          <Button variant="primary" onClick={() => { void start() }}>{t('launch.download')}</Button>
        )}
      />
      <Step
        number={2}
        state={made ? 'next' : 'later'}
        title={t('launch.upload')}
        text={t('launch.uploadHow')}
        actions={(
          <>
            <PageButton page={PLAY_CONSOLE} primary>{t('launch.console')}</PageButton>
            <Button variant="outline" onClick={save}>{t('launch.downloadAgain')}</Button>
            <Button variant="outline" onClick={() => { void start() }}>{t('install.again')}</Button>
          </>
        )}
      />
    </Steps>
  )
}
