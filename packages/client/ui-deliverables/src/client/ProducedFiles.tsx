import { useEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent, type ReactNode } from 'react'
import {
  fileKindOf, IconChevronDownOutline14, ImageLightbox, type ImageLightboxLabels,
  IconChevronUpOutline14, IconLucideCode, IconLucideFolderOpen,
  IconLucideFolderSearch2, IconLucideList, IconLucidePlay, Tooltip, VideoPlayer, videoPlayerLabels,
} from '@aeven/client-ui-primitives'
import type { HostObservable, InjectFace, PropsLocale } from '@aeven/client-ui-slots'
import type { ImageAttachmentRef } from '@aeven/attachment'
import type { TurnTailOwnerProps } from '@aeven/client-ui-chat/client'
import type { UseProjection } from '@aeven/api-session-controller/client'
import type { FileOpened } from '@aeven/client-ui-sidebar-files/client'
import {
  basename, producedFilesForClosing, type ProducedFile, type ProducedFilesMatch,
} from './turn-deliverables.ts'
import { revealLabel } from './file-menu.ts'
import { openProducedFile } from './file-links.ts'
import type { NS } from './locales.ts'
import { Counts, FileRows } from './FileRows.tsx'
import css from './ProducedFiles.module.css'

/** Rows or cards shown before the fold. */
const COLLAPSED_COUNT = 4

/** A web page, which makes a Turn's files a site or app. */
const WEB_PAGE = /\.html?$/i

/** The part of a path before its last separator, empty for a file at the root. */
function dirname(path: string): string {
  const cut = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
  return cut < 0 ? '' : path.slice(0, cut)
}

/** A folder an app is built into, which is named after the app's own folder above it, as on the Created page. */
const BUILD_OUTPUT = /(?:^|[\\/])(?:dist(?:[\\/]client)?|\.output[\\/]public|build)$/

/** The name of the app whose page stands in `folder`, empty for an app at the root. */
function appNameOf(folder: string): string {
  return basename(folder.replace(BUILD_OUTPUT, ''))
}

/** Whether a path lies inside a folder, on either separator. */
function inside(path: string, folder: string): boolean {
  return path.startsWith(`${folder}/`) || path.startsWith(`${folder}\\`)
}

/**
 * The folder a Turn moved an app's folder to: the nearest folder above the Turn's last produced file that bears the
 * app folder's name, when that file lies outside the app folder. A Turn whose commands copy a folder it built
 * elsewhere, such as one the sandbox let it write first, and then writes on there, leaves only those later files.
 * @param files - the Turn's produced files, in first-seen order.
 * @param folder - the folder of the app's page.
 * @returns the folder the app moved to, or undefined when the Turn's last file is inside its folder.
 */
function movedTo(files: readonly ProducedFile[], folder: string): string | undefined {
  const last = files.at(-1)?.path
  if (last === undefined || folder === '' || inside(last, folder)) return undefined
  const name = basename(folder)
  for (let above = dirname(last); above !== ''; above = dirname(above)) {
    if (basename(above) === name && !inside(folder, above)) return above
  }
  return undefined
}

/**
 * Whether a produced page is its folder's index page, the entry point of a site or app.
 * @param file - one of the Turn's produced files.
 * @returns true for `index.html` or `index.htm`, in any letter case.
 */
function isIndexPage(file: ProducedFile): boolean {
  return /^index\.html?$/i.test(basename(file.path))
}

/**
 * Infer a preview only when the turn has no explicit entry. Prefer an index page, then a file-tool page.
 * Only turns without any recorded roles infer a move from a later write under a folder of the same name.
 * @param files - the Turn's produced files.
 * @param cwd - the Session workspace root.
 * @returns the page and the name, or null when no file is the Turn's app page.
 */
function appOf(files: readonly ProducedFile[], cwd: string | undefined): { page: ProducedFile; name: string } | null {
  const pages = files.filter(file => file.appEntry !== false && WEB_PAGE.test(file.path))
  const indexes = pages.filter(isIndexPage)
  const candidates = indexes.length > 0 ? pages : pages.filter(file => file.declared !== true)
  const depth = (file: ProducedFile) => file.path.split(/[\\/]/).length
  const nearest = (among: readonly ProducedFile[]) => among.slice().sort((a, b) =>
    Number(isIndexPage(b)) - Number(isIndexPage(a))
    || Number(a.declared === true) - Number(b.declared === true)
    || depth(a) - depth(b))[0]
  const first = nearest(candidates)
  if (first === undefined) return null
  const folder = dirname(first.path)
  const moved = files.some(file => file.appEntry !== undefined) ? undefined : movedTo(files, folder)
  const page = moved === undefined
    ? first
    : nearest(pages.filter(file => inside(file.path, moved))) ?? { path: `${moved}${first.path.slice(folder.length)}`, created: first.created }
  const root = cwd?.replace(/[\\/]+$/, '')
  const name = appNameOf(folder) || (root !== undefined && root !== '' ? basename(root) : basename(page.path).replace(WEB_PAGE, ''))
  return { page, name }
}

/** Registration-side Host capability facts. */
export interface ProducedFilesInjected {
  /**
   * Open a produced file in the session's Files sidebar.
   * @param path - Produced file path.
   * @param copy - URL of the file's stored copy, which a media file plays from.
   * @returns What the open did; see `FileOpened`.
   */
  previewFile(path: string, copy?: string): Promise<FileOpened>
  /**
   * Open an app's page as a Created card does: in the Files sidebar, with the page kept in the conversation's
   * address while a Files pill shows it, so a reload opens it again.
   * @param page - the app's page.
   * @returns false where no plugin keeps that address, and the page is left to {@link previewFile}.
   */
  previewApp(page: ProducedFile): boolean
  /**
   * Open an app's code in the Files sidebar: its page's source, or a phone app's main file with the folder tree.
   * @param page - the app's page.
   */
  sourceApp(page: ProducedFile): void
  /**
   * The URL of one produced file's bytes.
   * @param path - Produced file path.
   * @param download - Whether the browser saves the file instead of showing it.
   */
  fileUrl(path: string, download?: boolean): string
  /**
   * The URL of a produced file's stored copy.
   * @param attachmentId - the copy the tool result recorded.
   * @param download - Whether the browser saves the file instead of showing it.
   */
  attachmentUrl(attachmentId: string, download?: boolean): string
  /** Whether the browser itself is connected over loopback. */
  isLoopback: boolean
  /** Load the opener capability when this row first reaches the page. */
  ensureWorkspacePathOpen(): void
  /**
   * Show the row's own right-click menu for one produced path. Absent where the
   * client has no menu to offer — served over HTTP, the platform's own menu is
   * what its reader expects.
   * @param path - the produced path as the assistant wrote it.
   * @param cwd - the Session workspace root, used to resolve a relative path.
   */
  openFileMenu?: ((path: string, cwd: string | undefined) => void) | undefined
  /**
   * Reveal one produced file in the Host's file manager.
   * @param path - the produced path as the assistant wrote it.
   * @param cwd - the Session workspace root, used to resolve a relative path.
   */
  revealFile(path: string, cwd: string | undefined): void
  /** @returns the strings of the lightbox a produced image opens in, in the reader's language. */
  lightboxLabels(): ImageLightboxLabels
  hooks: {
    /** Current generation's Session workspace opener capability. */
    workspacePathOpen: HostObservable<boolean | undefined>
  }
}

/** The opener, workspace root, locale, and injected Host capability a produced-files row renders with. */
type ProducedFilesRowProps = Pick<TurnTailOwnerProps, 'openFile' | 'cwd' | 'renderImages' | 'shownImages'>
  & Partial<Pick<TurnTailOwnerProps, 'turn'>> & {
    matched: readonly ProducedFile[]
  } & PropsLocale<typeof NS> & InjectFace<ProducedFilesInjected>

/** The selector match plus the closing seq, the Session's projection reader, and the row's own props. */
export type ProducedFilesProps = Omit<ProducedFilesRowProps, 'matched'> & Partial<Pick<TurnTailOwnerProps, 'seq'>> & {
  matched: ProducedFilesMatch
  /** The Session's Host-computed projection values, which hold a Turn's files when its `turn/start` is not loaded. */
  useProjection: UseProjection
}

type Translate = ProducedFilesProps['t']

/**
 * Render one turn's produced files. A Turn whose `turn/start` the loaded window lacks lists the files the Host's
 * `turnDeliverables` projection holds for it, and renders nothing while that lists none.
 * @param props - the selector match, the closing seq, the projection reader, and the row's props.
 * @returns The produced-files section, or null when the projection lists no files for the Turn.
 */
export function ProducedFiles({ matched, seq, useProjection, ...row }: ProducedFilesProps) {
  const projectedTurn = Array.isArray(matched) ? undefined : (matched as { readonly projectedTurn: number }).projectedTurn
  // The selector returns the Turn's own entry, whose reference changes only when its files change.
  const entry = useProjection('turnDeliverables', value =>
    projectedTurn === undefined ? undefined : value?.find(candidate => candidate.turn === projectedTurn))
  const files = useMemo(() => (Array.isArray(matched)
    ? matched as readonly ProducedFile[]
    : producedFilesForClosing(entry, seq)), [matched, entry, seq])
  return files.length === 0 ? null : <ProducedFilesRow {...row} matched={files} />
}

/**
 * Render one turn's produced files: a changed-files card for the files it
 * edited, then the same table without change counts for files it created.
 * @param props - selector-matched files, the chat view's file opener and workspace root, and the locale seat.
 * @returns The produced-files section.
 */
function ProducedFilesRow({
  matched, openFile, previewFile, previewApp, sourceApp, fileUrl, attachmentUrl, cwd, isLoopback, ensureWorkspacePathOpen,
  openFileMenu, useWorkspacePathOpen, renderImages, shownImages, turn, lightboxLabels, t,
}: ProducedFilesRowProps) {
  useEffect(() => { ensureWorkspacePathOpen() }, [ensureWorkspacePathOpen])
  const hostCanOpenPath = useWorkspacePathOpen(available => available === true)
  const canOpenPath = isLoopback && hostCanOpenPath
  // A stored copy plays in the sidebar where this Host lacks the file, such as one another device wrote.
  const openFileOfRow = (file: ProducedFile): void => {
    openProducedFile(file, { previewFile, fileUrl, attachmentUrl, canOpenPath: () => canOpenPath, openFile })
  }
  const media = matched.filter((file) => {
    const kind = fileKindOf(basename(file.path))
    return kind === 'video' || kind === 'audio'
  })
  // A produced image shows as itself, from its stored copy where one was recorded, as a generated image does; one
  // this Host cannot serve returns to its row.
  const [unshown, setUnshown] = useState<ReadonlySet<string>>(() => new Set())
  const images = matched.filter(file => fileKindOf(basename(file.path)) === 'image' && !unshown.has(file.path))
  // An image a reply of the Turn already shows in its text stays there alone; its row remains in the file table.
  const drawn = images.filter(file => !shownIn(shownImages, file))
  const listed = matched.filter(file => !drawn.includes(file))
  const menu = openFileMenu === undefined
    ? undefined
    : (path: string) => (event: MouseEvent) => {
      event.preventDefault()
      openFileMenu(path, cwd)
    }
  const entries = matched.filter(file => file.appEntry === true)
  const inferred = entries.length === 0 ? appOf(matched, cwd) : null
  const apps = inferred === null ? entries.map(page => ({
    page, name: appNameOf(dirname(page.path)) || basename(cwd ?? '') || basename(page.path),
  })) : [inferred]
  const openWorkspace = canOpenPath ? () => { openFile('.') } : undefined
  const tables = (rows: readonly ProducedFile[], open = openFileOfRow) => {
    const edited = rows.filter(file => !file.created)
    const created = rows.filter(file => file.created)
    return <>
      {edited.length > 0 && (
        <FilesTable files={edited} openFile={open} menu={menu} t={t} openWorkspace={openWorkspace} />
      )}
      {created.length > 0 && (
        <FilesTable files={created} created openFile={open} menu={menu} t={t} openWorkspace={openWorkspace} />
      )}
    </>
  }
  // An app's changed files open as code: a web page in its source view rather than running.
  const openChanged = (file: ProducedFile): void => {
    if (WEB_PAGE.test(file.path)) sourceApp(file)
    else openFileOfRow(file)
  }
  // A page a command only declared, such as a phone app's `index.html` that stands for the running app, is no file
  // the Turn changed.
  const changed = (page: ProducedFile, rows: readonly ProducedFile[]) =>
    rows.filter(file => file !== page || file.declared !== true)
  return (
    <section className={css.root} aria-label={t('produced.label')} data-produced-files-row>
      {media.map(file => (
        <MediaPlayer key={file.path} path={file.path} t={t}
          src={file.attachmentId === undefined ? fileUrl(file.path) : attachmentUrl(file.attachmentId)} />
      ))}
      {drawn.length > 0 && (
        <ProducedImages files={drawn} lightboxLabels={lightboxLabels} menu={menu} t={t}
          renderImages={renderImages} turn={turn?.turn}
          imageOf={file => file.image}
          src={file => file.attachmentId === undefined ? fileUrl(file.path) : attachmentUrl(file.attachmentId)}
          onUnavailable={(path) => { setUnshown(previous => new Set(previous).add(path)) }} />
      )}
      {apps.length === 0 && tables(listed)}
      {apps.map(({ page, name }) => {
        const rows = changed(page, apps.length === 1 ? listed : [page])
        return (
          <AppCard key={page.path} name={apps.some(other => other.page !== page && other.name === name) ? page.path : name}
            onPreview={() => { if (!previewApp(page)) openFileOfRow(page) }} onSource={() => { sourceApp(page) }}
            openWorkspace={openWorkspace} t={t}>
            {rows.length === 0 ? null : tables(rows, openChanged)}
          </AppCard>
        )
      })}
      {apps.length > 1 && tables(listed.filter(file => file.appEntry !== true))}
    </section>
  )
}

/**
 * Whether a reply of the Turn shows the produced image in its own text, by the attachment id of the image's copy.
 * @param shown - attachment ids of the images the Turn's replies show.
 * @param file - the produced image.
 * @returns true when a reply shows the file's copy.
 */
function shownIn(shown: ReadonlySet<string> | undefined, file: ProducedFile): boolean {
  if (shown === undefined) return false
  const id = file.image?.attachmentId ?? file.attachmentId
  return id !== undefined && shown.has(id)
}

/**
 * A Turn that made a site or app: the file tables' card and header, titled with the app's name; the header scrolls
 * away with the card and never pins. Preview opens
 * the app's page in the Files sidebar, Source beside it opens the app's code there, and Show in Finder at the row's
 * end opens the workspace. Changed files, at the header's end beside the name, shows and hides the Turn's file rows
 * above the buttons.
 */
function AppCard({ name, onPreview, onSource, openWorkspace, t, children }: {
  name: string
  onPreview: () => void
  onSource: () => void
  /** Open the Session workspace; absent where the Host cannot open it. */
  openWorkspace: (() => void) | undefined
  t: Translate
  /** The Turn's changed files, or null when it changed none the card lists. */
  children: ReactNode
}) {
  const [open, setOpen] = useState(false)
  const heading = (
    <span className={`${css.heading} ${css.appHeading}`}>
      <button type="button" className={css.title} title={name} onClick={onPreview}>{name}</button>
    </span>
  )
  return (
    <div className={css.card} data-app-files>
      <FloatingHeader heading={heading} openWorkspace={openWorkspace} t={t} pins={false} action={children === null ? null : (
        <Tooltip label={t('app.details')} side="top" boundary={appCard}>
          <button type="button" className={`${css.iconButton} ${css.glassAction}`} aria-label={t('app.details')}
            aria-expanded={open}
            onClick={() => { setOpen(value => !value) }}>
            <IconLucideList />
          </button>
        </Tooltip>
      )} />
      <div className={css.appBody}>
        {children !== null && <div className={css.appDetails} data-open={open || undefined}>{children}</div>}
        <div className={css.appActions}>
          <Tooltip label={t('app.preview')} side="top" boundary={appCard}>
            <button type="button" className={css.appButton} aria-label={t('app.preview')} onClick={onPreview}>
              <IconLucidePlay />
            </button>
          </Tooltip>
          <Tooltip label={t('app.source')} side="top" boundary={appCard}>
            <button type="button" className={css.appButton} aria-label={t('app.source')} onClick={onSource}>
              <IconLucideCode />
            </button>
          </Tooltip>
          {openWorkspace !== undefined && (
            <Tooltip label={revealLabel(t)} side="top" boundary={appCard}>
              <button type="button" className={`${css.appButton} ${css.appEnd}`} aria-label={revealLabel(t)}
                onClick={openWorkspace}>
                <IconLucideFolderSearch2 />
              </button>
            </Tooltip>
          )}
        </div>
      </div>
    </div>
  )
}

/** The app card around a control, which its header's tooltip ends flush with. */
const appCard = (control: Element): Element | null => control.closest('[data-app-files]')

/**
 * A file card's sticky 50px header, as the code block's: its title pill and folder button take a backdrop only once
 * the header pins under the column's navigation band.
 */
function FloatingHeader({ heading, openWorkspace, t, action, pins = true }: {
  heading: ReactNode
  /** Open the Session workspace; absent where the Host cannot open it. */
  openWorkspace: (() => void) | undefined
  t: Translate
  /**
   * The control at the header's end in place of the folder button, as the app card's Changed files glass circle;
   * null for none. Omitted, the header holds the folder button.
   */
  action?: ReactNode
  /** False for a header that scrolls away with its card, as the app card's; true pins it. */
  pins?: boolean
}) {
  const sentinelRef = useRef<HTMLDivElement | null>(null)
  const [scrolled, setScrolled] = useState(false)
  useEffect(() => {
    const sentinel = sentinelRef.current
    if (!pins || sentinel === null || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver(
      ([entry]) => { setScrolled(entry !== undefined && !entry.isIntersecting) },
      { rootMargin: '-40px 0px 0px 0px' },
    )
    observer.observe(sentinel)
    return () => { observer.disconnect() }
  }, [pins])
  return (
    <>
      <div ref={sentinelRef} className={css.sentinel} aria-hidden="true" />
      <div className={css.header} data-scroll={scrolled || undefined}>
        {heading}
        {action !== undefined ? action : openWorkspace !== undefined && (
          <Tooltip label={revealLabel(t)} side="top" anchor="icon">
            <button type="button" className={css.iconButton} aria-label={revealLabel(t)} onClick={openWorkspace}>
              <IconLucideFolderOpen />
            </button>
          </Tooltip>
        )}
      </div>
    </>
  )
}

/**
 * Addresses of the images that loaded taller than wide. An image drawn again, as when its Turn comes back into reach
 * of a long conversation, takes its portrait frame at once and the content around it stays where it is.
 */
const tall = new Set<string>()

/**
 * A turn's produced images, drawn the way generated images are: through the conversation's image renderer in 3:2 or
 * 2:3 frames, a lone landscape image across the column and a lone portrait in two thirds of it. An image whose stored
 * reference the Turn does not carry shows from its URL instead, and a click opens it in the lightbox, as the others do.
 */
function ProducedImages({ files, imageOf, renderImages, turn, src, lightboxLabels, menu, onUnavailable, t }: {
  files: readonly ProducedFile[]
  /** The stored image a file's copy is, when the Turn carries its full reference. */
  imageOf: (file: ProducedFile) => ImageAttachmentRef | undefined
  renderImages: TurnTailOwnerProps['renderImages']
  turn: number | undefined
  src: (file: ProducedFile) => string
  lightboxLabels: () => ImageLightboxLabels
  menu: ((path: string) => (event: MouseEvent) => void) | undefined
  /** An image that failed to load, which goes back to the file table. */
  onUnavailable: (path: string) => void
  t: Translate
}) {
  const [, redraw] = useState(0)
  /** The path of the image the lightbox shows. */
  const [opened, setOpened] = useState<string | null>(null)
  const byUrl = files.filter(file => imageOf(file) === undefined || renderImages === undefined)
  const openedAt = opened === null ? -1 : byUrl.findIndex(file => file.path === opened)
  return (
    <div className={css.images} data-produced-images={files.length}>
      {files.map((file) => {
        const image = imageOf(file)
        if (image !== undefined && renderImages !== undefined) {
          return (
            <div key={file.path} className={css.imageFrame} data-orientation={image.height > image.width ? 'portrait' : 'landscape'}
              onContextMenu={menu?.(file.path)}>
              {renderImages({ images: [{ attachment: image }], align: 'start', layout: 'fill', turn })}
            </div>
          )
        }
        return (
          <button key={file.path} type="button" className={css.imageFrame} title={file.path}
            data-orientation={tall.has(src(file)) ? 'portrait' : 'landscape'}
            aria-label={t('produced.open', { name: file.path })}
            onClick={() => { setOpened(file.path) }}
            onContextMenu={menu?.(file.path)}>
            <img className={css.image} src={src(file)} alt={basename(file.path)} loading="lazy" decoding="async" draggable={false}
              onLoad={(event) => {
                const image = event.currentTarget
                if (image.naturalHeight <= image.naturalWidth || tall.has(src(file))) return
                tall.add(src(file))
                redraw(count => count + 1)
              }}
              onError={() => { onUnavailable(file.path) }} />
          </button>
        )
      })}
      {openedAt >= 0 && (
        <ImageLightbox
          images={byUrl.map(file => ({ src: src(file), alt: basename(file.path), name: basename(file.path) }))}
          index={openedAt} labels={lightboxLabels()} onClose={() => { setOpened(null) }} />
      )}
    </div>
  )
}

/** The frame a produced video takes before its metadata reports the clip's own shape. */
const DEFAULT_RATIO = 16 / 9

/**
 * One produced video or audio file, playable in place: a video under the product's own player chrome, the same the
 * conversation's generated clips and motion films wear. A file this Host cannot serve, such as one another device
 * wrote, leaves the player out and keeps only its row.
 */
function MediaPlayer({ path, src, t }: { path: string; src: string; t: Translate }) {
  const [failed, setFailed] = useState(false)
  const [ratio, setRatio] = useState(DEFAULT_RATIO)
  if (failed) return null
  const name = basename(path)
  const onError = () => { setFailed(true) }
  return fileKindOf(name) === 'video'
    ? (
      <div className={css.videoFrame} style={{ aspectRatio: String(ratio) }}>
        <VideoPlayer src={src} label={name} saveName={name} labels={videoPlayerLabels(t)} onRatio={setRatio} onError={onError} />
      </div>
    )
    : <audio className={css.audio} src={src} controls preload="metadata" aria-label={name} onError={onError} />
}

/** Expand or collapse a folded list. */
function FoldToggle({ expanded, count, onToggle, className, t }: {
  expanded: boolean
  count: number
  onToggle: () => void
  className: string | undefined
  t: Translate
}) {
  return (
    <button type="button" className={className} aria-expanded={expanded} onClick={onToggle}>
      <span>{expanded ? t('produced.collapse') : t('produced.all', { count: String(count) })}</span>
      {expanded ? <IconChevronUpOutline14 /> : <IconChevronDownOutline14 />}
    </button>
  )
}

/** Summed counts across files, absent when any file recorded none. */
function totalCounts(files: readonly ProducedFile[]): ProducedFile['counts'] {
  let added = 0
  let deleted = 0
  for (const file of files) {
    if (file.counts === undefined) return undefined
    added += file.counts.added
    deleted += file.counts.deleted
  }
  return { added, deleted }
}

/**
 * A turn's file table, folded after four rows. Created-file tables omit
 * per-file and total line counts.
 */
function FilesTable({ files, created = false, openFile, menu, openWorkspace, t }: {
  created?: boolean
  files: readonly ProducedFile[]
  openFile: (file: ProducedFile) => void
  menu: ((path: string) => (event: MouseEvent) => void) | undefined
  /** Open the Session workspace; absent where the Host cannot open it. */
  openWorkspace: (() => void) | undefined
  t: Translate
}) {
  const [expanded, setExpanded] = useState(false)
  const foldable = files.length > COLLAPSED_COUNT
  const count = expanded ? files.length : Math.min(files.length, COLLAPSED_COUNT)
  // The rows past the fold stay until the list has closed over them.
  const [kept, setKept] = useState(count)
  if (count > kept) setKept(count)
  const total = created ? undefined : totalCounts(files)
  const heading = (
    <span className={css.heading}>
      <span className={css.title}>{files.length === 1
        ? t(created ? 'produced.titleOne' : 'changes.titleOne')
        : t(created ? 'produced.title' : 'changes.title', { count: String(files.length) })}</span>
      {total !== undefined && <span className={css.counts}><Counts counts={total} t={t} /></span>}
    </span>
  )
  return (
    <div className={css.card} data-changed-files={!created || undefined} data-created-files={created || undefined}>
      <FloatingHeader heading={heading} openWorkspace={openWorkspace} t={t} />
      <div className={css.content}>
        <div className={css.rowsFold} style={{ '--deliverable-rows': String(count) } as CSSProperties} onTransitionEnd={() => { setKept(count) }}>
          <FileRows files={files.slice(0, kept)} created={created} openFile={openFile} menu={menu} t={t} />
        </div>
        {foldable && (
          <FoldToggle className={css.listToggle} expanded={expanded} count={files.length} t={t}
            onToggle={() => { setExpanded(value => !value) }} />
        )}
      </div>
    </div>
  )
}
