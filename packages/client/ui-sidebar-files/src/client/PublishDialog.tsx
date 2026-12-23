/**
 * The dialog the file bar's Publish button opens: whether the page's site is published, the site's address with a
 * name its owner can change, and the actions that publish, update and unpublish it.
 * @module
 */
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import {
  Button, IconCloseOutline16, IconEditOutline16, IconLucideCheck, IconLucideCopy, IconLucideGlobe, IconLucideGlobeX, IconLucideLink,
  IconLucideRefreshCw, Modal, ScrollFade, Tooltip, writeClipboard,
} from '@aeven/client-ui-primitives'
import type { TranslateNS } from '@aeven/client-ui-slots'
import {
  publishProgress, publishSitePage, renameSite, stageSitePage, unpublishSitePage, type KnownSitePage, type PublishedPage, type SitePage,
} from './app-preview.ts'
import css from './FilesPane.module.css'

/** The address card around one of its controls, whose ends their tooltips stay within. */
const addressCard = (control: Element): Element | null => control.closest(`.${css.publishAddressCard}`)

/** What the dialog is doing, or the last thing that went wrong. */
type Status = 'idle' | 'busy' | 'failed' | 'nameInvalid' | 'nameTaken' | 'needsDesktop' | 'tooLarge' | 'fileTooLarge' | 'tooManyFiles'
  | 'holdsCredential'

/**
 * The publish dialog of one workspace page.
 * @param props.site - the page on its preview site.
 * @param props.published - the site's published copy, or null while it has none.
 * @param props.sessionId - the conversation whose workspace holds the page.
 * @param props.path - the page's workspace-relative path.
 * @param props.t - namespace-bound translate.
 * @param props.onSite - the site after its name changed, with a new address.
 * @param props.onPublished - the published copy after a publish, or null after an unpublish.
 * @param props.onClose - closes the dialog.
 * @returns the dialog.
 */
export function PublishDialog({ site, published, sessionId, path, t, onSite, onPublished, onClose }: {
  site: KnownSitePage
  published: PublishedPage | null
  sessionId: string
  path: string
  t: TranslateNS<'sidebarFiles'>
  onSite: (site: SitePage) => void
  onPublished: (published: PublishedPage | null) => void
  onClose: () => void
}): ReactNode {
  const [name, setName] = useState(site.name)
  const [editing, setEditing] = useState(false)
  const [status, setStatus] = useState<Status>('idle')
  // The computer a publish needs, when the last publish was refused for want of it; null when the Host knows no name.
  const [desktop, setDesktop] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const input = useRef<HTMLInputElement | null>(null)
  useEffect(() => { setName(site.name) }, [site.name])
  // Whether the page's files changed since the site's publish: undefined until the Host answers, null when it cannot tell.
  const [changed, setChanged] = useState<boolean | null | undefined>(undefined)
  // The page's files travel to the server while the dialog is open, so pressing Publish mostly makes them live.
  useEffect(() => {
    let live = true
    void stageSitePage(sessionId, path).then((answer) => { if (live) setChanged(answer) })
    return () => { live = false }
  }, [sessionId, path])
  useEffect(() => {
    if (editing) input.current?.select()
  }, [editing])
  useEffect(() => {
    if (!copied) return undefined
    const timer = window.setTimeout(() => { setCopied(false) }, 2000)
    return () => { window.clearTimeout(timer) }
  }, [copied])
  const chosen = name.trim().toLowerCase()
  const busy = status === 'busy'
  // Which of the footer's actions is under way; its button shows a spinner in place of its label.
  const [doing, setDoing] = useState<'publish' | 'unpublish' | null>(null)
  // How far a publish has come, as the fill behind the address shows it; it only moves forward.
  const [progress, setProgress] = useState(0)
  const [filling, setFilling] = useState(false)
  /** The address as the card shows it when it is not being edited. */
  const shownAddress = (
    <>
      <IconLucideGlobe className={css.publishGlobe} />
      <span className={css.publishField}>
        <span className={css.publishShown}>{site.name}</span>
        <span className={css.publishSuffix}>{site.hostSuffix}</span>
      </span>
    </>
  )
  useEffect(() => {
    if (doing !== 'publish') return undefined
    let live = true
    const timer = window.setInterval(() => {
      void publishProgress(sessionId, path).then((done) => {
        if (live && done !== undefined) setProgress(previous => Math.max(previous, done))
      })
    }, 250)
    return () => { live = false; window.clearInterval(timer) }
  }, [doing, sessionId, path])
  // A finished publish fills the field, then the fill fades and resets out of sight.
  useEffect(() => {
    if (filling || progress === 0) return undefined
    const timer = window.setTimeout(() => { setProgress(0) }, 400)
    return () => { window.clearTimeout(timer) }
  }, [filling, progress])

  /** Give the site the typed name; a refused name stays in the field and the reason opens in the error dialog. */
  const rename = async (): Promise<void> => {
    if (chosen === site.name || chosen === '') {
      setName(site.name)
      setEditing(false)
      return
    }
    setStatus('busy')
    const renamed = await renameSite(sessionId, path, chosen)
    if (renamed === 'invalid' || renamed === 'taken' || renamed === undefined) {
      setStatus(renamed === 'invalid' ? 'nameInvalid' : renamed === 'taken' ? 'nameTaken' : 'failed')
      return
    }
    onSite(renamed)
    if (renamed.published !== undefined) onPublished(renamed.published)
    setStatus('idle')
    setEditing(false)
  }
  /** Publish the page's folder. */
  const publish = async (): Promise<void> => {
    setStatus('busy')
    setDoing('publish')
    setProgress(0.02)
    setFilling(true)
    const answer = await publishSitePage(sessionId, path)
    setDoing(null)
    const copy = answer !== undefined && 'url' in answer ? answer : undefined
    if (copy !== undefined) setProgress(1)
    // The field stays full a moment before the fill fades.
    window.setTimeout(() => { setFilling(false) }, copy === undefined ? 0 : 350)
    if (copy === undefined) {
      if (answer !== undefined && 'needsDesktop' in answer) {
        setDesktop(answer.needsDesktop)
        setStatus('needsDesktop')
      } else if (answer !== undefined && 'limit' in answer) {
        setStatus(answer.limit === 'file'
          ? 'fileTooLarge'
          : answer.limit === 'files' ? 'tooManyFiles' : answer.limit === 'credential' ? 'holdsCredential' : 'tooLarge')
      } else {
        setStatus('failed')
      }
      return
    }
    onPublished(copy)
    setChanged(false)
    setStatus('idle')
  }
  const unpublish = async (): Promise<void> => {
    setStatus('busy')
    setDoing('unpublish')
    const removed = await unpublishSitePage(sessionId, path)
    setDoing(null)
    if (removed) onPublished(null)
    setStatus(removed ? 'idle' : 'failed')
  }
  /** Leave the name as it was. */
  const cancel = (): void => {
    setName(site.name)
    setStatus('idle')
    setEditing(false)
  }
  // Until the page's files differ from the published copy's, or the Host cannot tell, the primary action opens the app.
  const visiting = published !== null && doing !== 'publish' && (changed === false || changed === undefined)
  const problem = status === 'nameInvalid'
    ? t('publish.nameInvalid')
    : status === 'nameTaken'
      ? t('publish.nameTaken')
      : status === 'failed'
        ? t('publish.failed')
        : status === 'needsDesktop'
          ? desktop === null ? t('publish.needsDesktopUnnamed') : t('publish.needsDesktop', { device: desktop })
          : status === 'fileTooLarge'
            ? t('publish.fileTooLarge')
            : status === 'tooManyFiles'
              ? t('publish.tooManyFiles')
              : status === 'tooLarge'
                ? t('publish.tooLarge')
                : status === 'holdsCredential'
                  ? t('publish.holdsCredential')
                  : null
  /** Close the error dialog; a refused name stays in the field to be corrected. */
  const dismiss = (): void => { setStatus('idle') }
  // Escape reaches both dialogs' listeners in one keydown; while the error dialog shows, only it closes.
  const close = (): void => { if (problem === null) onClose() }

  return (
    <>
      <Modal open headless onClose={close} title={t('publish.title')} width="440px" className={css.publishCard ?? ''}>
        <header className={css.publishHeader}>
          <h2 className={css.publishHeading}>{published === null ? t('publish.notPublished') : t('publish.published')}</h2>
          <button type="button" className={css.publishClose} aria-label={t('publish.close')} onClick={onClose}>
            <IconCloseOutline16 size={14} />
          </button>
        </header>
        <ScrollFade className={css.publishBody}>
          {/* Both states' texts take the same place and the taller one sets the height, so publishing or unpublishing
              never resizes the dialog; the other state's text stays hidden. */}
          <div className={css.publishIntroStack}>
            <div data-shown={published === null || undefined} aria-hidden={published !== null || undefined}>
              <p className={css.publishIntroTitle}>{t('publish.introTitle')}</p>
              <p className={css.publishIntro}>{t('publish.description')}</p>
            </div>
            <div data-shown={published !== null || undefined} aria-hidden={published === null || undefined}>
              <p className={css.publishIntro}>
                {t('publish.liveDescription', {
                  time: new Date(published?.at ?? Date.now()).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }),
                })}
              </p>
            </div>
          </div>
          <section className={css.publishSection}>
            <h3 className={css.publishLabel}>{t('publish.address')}</h3>
            <div
              className={css.publishAddressCard}
              data-filling={filling || undefined}
            >
              <span
                className={css.publishProgress}
                data-filling={filling || undefined}
                style={{ '--avn-publish-progress': String(progress) } as CSSProperties}
                aria-hidden="true"
              />
              <div className={css.publishAddress}>
                {editing
                  ? (
                    <>
                      <IconLucideGlobe className={css.publishGlobe} />
                      <span className={css.publishField}>
                        <input
                          ref={input}
                          className={css.publishName}
                          value={name}
                          size={Math.max(name.length, 3)}
                          aria-label={t('publish.address')}
                          spellCheck={false}
                          autoCapitalize="none"
                          autoCorrect="off"
                          readOnly={busy}
                          onChange={(event) => { setName(event.target.value); setStatus('idle') }}
                          onKeyDown={(event) => {
                            if (event.key === 'Escape') event.stopPropagation()
                            // The name being saved is the one in the field until the Host answered.
                            if (busy) return
                            if (event.key === 'Enter') void rename()
                            else if (event.key === 'Escape') cancel()
                          }}
                        />
                        <span className={css.publishSuffix}>{site.hostSuffix}</span>
                      </span>
                    </>
                  )
                  : published !== null
                    ? (
                      // Published, the address is a link: it opens the page everyone can read.
                      <a
                        className={css.publishLink}
                        href={published.url}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        {shownAddress}
                      </a>
                    )
                    : (
                      <span className={css.publishLink}>
                        {shownAddress}
                      </span>
                    )}
                {!editing && (
                  <>
                    <Tooltip label={t('publish.editName')} side="top" boundary={addressCard}>
                      <button type="button" className={css.publishIcon} aria-label={t('publish.editName')} onClick={() => { if (!busy) setEditing(true) }}>
                        <IconEditOutline16 />
                      </button>
                    </Tooltip>
                    <Tooltip label={copied ? t('publish.copied') : t('publish.copyLink')} side="top" boundary={addressCard}>
                      <button
                        type="button"
                        className={css.publishIcon}
                        aria-label={t('publish.copyLink')}
                        onClick={() => { void writeClipboard(published?.url ?? site.address).then(setCopied) }}
                      >
                        {copied ? <IconLucideCheck /> : <IconLucideCopy />}
                      </button>
                    </Tooltip>
                  </>
                )}
              </div>
            </div>
          </section>
        </ScrollFade>
        <footer className={css.publishFooter}>
          {editing
            ? (
              <>
                <Button variant="outline" onClick={() => { if (!busy) cancel() }}>{t('publish.cancel')}</Button>
                <Button variant="primary" className={css.publishAction} busy={busy} onClick={() => { if (!busy && chosen !== '') void rename() }}>
                  {t('publish.save')}
                </Button>
              </>
            )
            : (
              <>
                {published !== null && (
                  <Tooltip label={t('publish.unpublish')} side="top">
                    <Button
                      variant="primary"
                      className={css.publishRemove}
                      icon={<IconLucideGlobeX />}
                      aria-label={t('publish.unpublish')}
                      busy={doing === 'unpublish'}
                      onClick={() => { if (!busy) void unpublish() }}
                    />
                  </Tooltip>
                )}
                <Button
                  variant="primary"
                  className={css.publishAction}
                  busy={doing === 'publish'}
                  onClick={() => {
                    if (busy) return
                    if (visiting) window.open(published.url, '_blank', 'noopener,noreferrer')
                    else void publish()
                  }}
                >
                  {published === null
                    ? t('publish.publish')
                    : (
                      <>
                        <span className={css.publishActionLabel}>{visiting ? t('publish.visit') : t('publish.update')}</span>
                        {visiting
                          ? <IconLucideLink className={css.publishActionIcon} />
                          : <IconLucideRefreshCw className={css.publishActionIcon} />}
                      </>
                    )}
                </Button>
              </>
            )}
        </footer>
      </Modal>
      {problem !== null && (
        <Modal
          open
          onClose={dismiss}
          closeLabel={t('publish.close')}
          title={t('publish.failedTitle')}
          description={problem}
          footer={<Button variant="primary" onClick={dismiss}>{t('publish.dismiss')}</Button>}
        />
      )}
    </>
  )
}
