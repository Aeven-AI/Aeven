/**
 * A Motion film in the Files pane: the composition a folder holds, played in the HyperFrames player under the
 * product's own clip chrome, as the chat's film card plays it, with Export MP4 in its save action. A film opened with
 * its stored copy, as a Created link names it, plays that copy, which the browser caches; any other film, or one whose
 * copy does not load, plays this Host's bundle of the folder, named with its conversation so a Host serving several
 * accounts bundles only the caller's own folder. Export renders the folder to an MP4 on a Host that holds it; a
 * stored copy's export renders that copy where the Host lacks the folder, and saves as its page only where the Host
 * cannot render it either.
 */
import { useEffect, useRef, useState } from 'react'
// Side-effect import: registers the `hyperframes-player` custom element.
import '@hyperframes/player'
import clsx from 'clsx'
import {
  createFilmPlayer, FILM_DEFAULT_RATIO, hostFetch, MediaPlayer, saveClip, videoPlayerLabels, type FilmPlayerElement,
} from '@aeven/client-ui-primitives'
import type { TranslateNS } from '@aeven/client-ui-slots'
import css from './FilesPane.module.css'


/** Where the film on show came from: the folder this Host bundled, or the stored copy at its URL. */
type FilmSource = { readonly kind: 'folder' } | { readonly kind: 'stored'; readonly url: string }

/**
 * Play the composition in `folder`.
 * @param props - the composition folder and its conversation, the film's stored copy when known, the stage class, the
 * film's name and the translator.
 * @returns the film with its playback chrome, centred in the preview area.
 */
export function MotionStage({ folder, sessionId, copy, className, title, t }: {
  folder: string
  sessionId: string
  copy: string | undefined
  className: string | undefined
  title: string
  t: TranslateNS<'sidebarFiles'>
}) {
  const stage = useRef<HTMLDivElement>(null)
  const [film, setFilm] = useState<{ html: string; source: FilmSource } | undefined>(undefined)
  const [failed, setFailed] = useState(false)
  const [media, setMedia] = useState<FilmPlayerElement | null>(null)
  const [ratio, setRatio] = useState(FILM_DEFAULT_RATIO)
  const [exporting, setExporting] = useState(false)
  const [exportError, setExportError] = useState<string | undefined>(undefined)

  useEffect(() => {
    setFilm(undefined)
    setFailed(false)
    const controller = new AbortController()
    void (async () => {
      if (copy !== undefined) {
        const stored = await hostFetch(new URL(copy, document.baseURI), { signal: controller.signal })
        if (stored.ok) return { html: await stored.text(), source: { kind: 'stored', url: copy } as const }
      }
      const preview = new URL('api/motion/preview', document.baseURI)
      preview.searchParams.set('dir', folder)
      preview.searchParams.set('sessionId', sessionId)
      // The preview route answers 204 on a Host that serves no folders.
      const bundled = await hostFetch(preview, { signal: controller.signal })
      return bundled.status === 200 ? { html: await bundled.text(), source: { kind: 'folder' } as const } : undefined
    })().then((loaded) => {
      if (controller.signal.aborted) return
      if (loaded === undefined) setFailed(true)
      else setFilm(loaded)
    }, () => { if (!controller.signal.aborted) setFailed(true) })
    return () => { controller.abort() }
  }, [folder, sessionId, copy])

  const html = film?.html
  useEffect(() => {
    const container = stage.current
    if (html === undefined || container === null) return
    const player = createFilmPlayer(html, (filmRatio) => { if (filmRatio !== undefined) setRatio(filmRatio) })
    container.append(player)
    setMedia(player)
    return () => {
      player.remove()
      setMedia(null)
    }
  }, [html])

  /**
   * Render the film to an MP4 on this Host and save it: the folder, or for a stored copy the call's folder where this
   * Host holds it and the copy itself where it does not. A Host that reads Host paths answers a folder export with the
   * film's path; every other export answers with the MP4 itself. A stored copy this Host cannot render saves as its page.
   */
  const exportFilm = async (): Promise<void> => {
    if (film === undefined) return
    setExporting(true)
    setExportError(undefined)
    try {
      // A stored copy's export names the film, so a Host lacking the folder renders the stored page.
      const storedId = film.source.kind === 'stored' ? new URL(film.source.url, document.baseURI).searchParams.get('id') : null
      const ask = (): Promise<Response> => hostFetch(new URL(storedId === null ? 'api/motion/export' : 'api/motion/export-call', document.baseURI), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(storedId === null ? { dir: folder, sessionId } : { sessionId, attachmentId: storedId }),
      })
      // 202 means the render is still running; asking again joins it.
      let response = await ask()
      while (response.status === 202) response = await ask()
      if (response.status === 404 && film.source.kind === 'stored') {
        const url = new URL(film.source.url, document.baseURI)
        url.searchParams.set('download', '1')
        saveClip(url.href, title)
        return
      }
      if (!response.ok) throw new Error((await response.text()) || String(response.status))
      if (response.headers.get('Content-Type') === 'video/mp4') {
        const name = /filename="([^"]+)"/.exec(response.headers.get('Content-Disposition') ?? '')?.[1] ?? 'film.mp4'
        const blob = URL.createObjectURL(await response.blob())
        saveClip(blob, name)
        // The browser reads the object URL when the download starts.
        setTimeout(() => { URL.revokeObjectURL(blob) }, 60_000)
        return
      }
      const rendered = await response.json() as { path: string }
      const url = new URL('api/motion/film', document.baseURI)
      url.searchParams.set('path', rendered.path)
      saveClip(url.href, rendered.path.split(/[\\/]/).pop() ?? 'film.mp4')
    } catch (error) {
      setExportError(error instanceof Error ? error.message : String(error))
    } finally {
      setExporting(false)
    }
  }

  return (
    <div className={clsx(className, css.motionArea)} aria-busy={film === undefined && !failed}>
      {failed
        ? <div className={css.note}>{t('motion.unavailable')}</div>
        : (
          <div className={css.motionFrame} style={{ aspectRatio: String(ratio) }}>
            <MediaPlayer
              media={media}
              onDownload={() => { void exportFilm() }}
              busy={exporting}
              labels={{ ...videoPlayerLabels(t), download: t('motion.export') }}
            >
              <div ref={stage} className={css.motionStage} role="img" aria-label={title} />
            </MediaPlayer>
          </div>
        )}
      {exportError !== undefined && <div className={css.note}>{t('motion.exportFailed', { message: exportError })}</div>}
    </div>
  )
}
