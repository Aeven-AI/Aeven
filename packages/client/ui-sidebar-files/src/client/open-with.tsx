/**
 * "Open with": hand a workspace path to the serving desktop, in its default
 * application, in another registered application, or revealed in the file
 * manager. The application list is the Host's own (`session.
 * workspacePathApplications`), queried per file and refreshed each time a menu
 * opens, so it follows the desktop's current handlers. Until a file's list
 * arrives, its button shows the default application the Host saved for the
 * file's extension, which the index page carries.
 */
import type { ReactNode } from 'react'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { ClientRemote, SessionId } from '@aeven/api-remotes/client'
import type { SessionWorkspacePathApplication } from '@aeven/api-session-controller/types'
import {
  extensionOf, fileKindOf, workspaceFileUrl, IconLucideChevronDown, IconLucideFolderOpen,
  IconLucideSquareArrowOutUpRight, Menu, Tooltip, type MenuItem, Spinner,
} from '@aeven/client-ui-primitives'
import type { TranslateNS } from '@aeven/client-ui-slots'
import { openSiteInApplication, sitePageServed } from './app-preview.ts'
import css from './FilesPane.module.css'

const DOCUMENTS = new Set([
  'pdf', 'doc', 'docx', 'docm', 'dot', 'dotx', 'dotm', 'rtf',
  'xls', 'xlsx', 'xlsm', 'xlsb', 'xlt', 'xltx', 'xltm',
  'ppt', 'pptx', 'pptm', 'pot', 'potx', 'potm', 'pps', 'ppsx', 'ppsm',
  'odt', 'ott', 'ods', 'ots', 'odp', 'otp', 'odg', 'otg',
  'pages', 'numbers', 'key', 'keynote', 'epub',
])

/**
 * How the Files sidebar can show a file: `viewer` in its own viewer; `served` in its viewer from the bytes the file
 * route serves, which for a path that holds nothing here is the copy the conversation stored of the file; `external`
 * by another application, for a document or other binary file the sidebar has no viewer for; `missing` not at all,
 * for a file neither here nor stored, such as one another device of the account wrote and has not synced.
 */
export type FilePreview = 'viewer' | 'served' | 'external' | 'missing'

/**
 * Find how the Files sidebar can show a path.
 * @param remote - workspace reader used to detect other binary formats.
 * @param sessionId - session owning the workspace.
 * @param path - workspace-relative or absolute file path.
 * @param copied - whether a stored copy of the file is at hand, which the viewer reads when the path holds no file.
 * @returns the {@link FilePreview} for the path. A page this Host cannot read is still `viewer` when the Host serves
 * it on the conversation's preview site, as it does from the copy another device kept of the page's folder.
 */
export async function canPreviewFile(remote: ClientRemote, sessionId: SessionId, path: string, copied = false): Promise<FilePreview> {
  const ext = extensionOf(path)
  if (DOCUMENTS.has(ext)) return copied || await servedHere(sessionId, path) ? 'external' : 'missing'
  const kind = fileKindOf(path)
  if (copied) return 'viewer'
  if (kind === 'image' || kind === 'video' || kind === 'audio') return await servedHere(sessionId, path) ? 'viewer' : 'missing'
  const result = await remote.workspaceFiles.read(sessionId, path)
  if (result.ok) return 'viewer'
  const code = result.error.code
  if (code === 'workspace-file/not-text') return 'external'
  if (code !== 'workspace-file/outside-workspace' && code !== 'workspace-file/not-found') return 'viewer'
  if (await sitePageServed(sessionId, path)) return 'viewer'
  return await servedHere(sessionId, path) ? 'served' : 'missing'
}

/**
 * Ask the file route, without its bytes, whether it serves a path: from the folder here or from the copy the
 * conversation stored.
 * @param sessionId - session owning the workspace.
 * @param path - workspace-relative or absolute file path.
 * @returns false only for a route that answers 404; a request that fails otherwise leaves the open to report it.
 */
async function servedHere(sessionId: SessionId, path: string): Promise<boolean> {
  try {
    return (await fetch(workspaceFileUrl(sessionId, path), { method: 'HEAD', credentials: 'same-origin' })).status !== 404
  } catch {
    // The request never reached the Host, such as while offline: the open goes on and reports its own failure.
    return true
  }
}

/** The Session-scoped URL of one workspace file's bytes; `@aeven/client-ui-primitives` owns its shape. */
export { workspaceFileUrl }

/**
 * Save one workspace file through the browser.
 * @param sessionId - Session owning the workspace.
 * @param path - workspace-relative or absolute file path.
 */
export function downloadWorkspaceFile(sessionId: string, path: string): void {
  const link = document.createElement('a')
  link.href = workspaceFileUrl(sessionId, path, true)
  // A save, never a navigation: an error answer must not replace the app.
  link.download = ''
  link.rel = 'noopener'
  link.click()
}

/**
 * Save a file's stored copy through the browser, for a file that is not on this device, such as a generated picture.
 * @param copy - the copy's URL on this app's origin.
 * @param name - the name to save it under.
 */
export function saveCopy(copy: string, name: string): void {
  const url = new URL(copy, document.baseURI)
  url.searchParams.set('download', '1')
  const link = document.createElement('a')
  link.href = url.href
  // A save, never a navigation: an error answer must not replace the app.
  link.download = name
  link.rel = 'noopener'
  link.click()
}

/** One desktop handoff for a path. */
export type OpenOperation =
  | { readonly kind: 'default' }
  | { readonly kind: 'application'; readonly id: string }
  | { readonly kind: 'reveal' }

/** A file's current handlers as the menus show them. */
export interface Applications {
  readonly apps: readonly SessionWorkspacePathApplication[]
  readonly loading: boolean
  readonly failed: boolean
  readonly refresh: () => void
}

/** The last handler query and the path it was for. */
interface Query {
  readonly path: string | null
  readonly apps: readonly SessionWorkspacePathApplication[]
  readonly loading: boolean
  readonly failed: boolean
}

/** Menu row ids: `app:<id>` for a handler, `reveal` for the file manager. */
const APP_PREFIX = 'app:'

/** A page the Host serves on a preview site, which a browser opens at its preview address instead of its file. */
export interface SitePageOf {
  /** The conversation whose workspace holds the page. */
  readonly sessionId: string
  /** The page's path, as the preview site's routes take it. */
  readonly path: string
}

/**
 * Hand one absolute path to the Host desktop.
 * @param remote - the client's Remote namespaces.
 * @param path - absolute Host path.
 * @param operation - which handoff to make.
 * @param site - the page on its preview site, when the Host serves one: a browser then opens the page's preview
 * address, and any other application, or a Host that opens no addresses, opens the file.
 * @returns after the Host accepted or refused the handoff; refusals are logged.
 */
export async function openOnDesktop(
  remote: ClientRemote, path: string, operation: OpenOperation, site?: SitePageOf,
): Promise<void> {
  if (operation.kind === 'application' && site !== undefined
    && await openSiteInApplication(site.sessionId, site.path, operation.id)) return
  const result = await remote.session.openWorkspacePath(
    operation.kind === 'reveal' ? { path, action: 'reveal' }
      : operation.kind === 'application' ? { path, application: operation.id }
        : { path },
  )
  if (!result.ok) console.warn(`open failed for ${path}: ${result.error.message}`)
}

/**
 * Map a selected menu row id back to its handoff.
 * @param id - the row id from {@link applicationItems}.
 * @returns the handoff, or null for rows that are not handoffs.
 */
export function operationOf(id: string): OpenOperation | null {
  if (id === 'reveal') return { kind: 'reveal' }
  if (id.startsWith(APP_PREFIX)) return { kind: 'application', id: id.slice(APP_PREFIX.length) }
  return null
}

/**
 * The label for revealing a path in the desktop's file manager.
 * @param t - namespace-bound translate.
 * @returns "Show in Finder" on macOS, "Show in Explorer" on Windows, otherwise "Show in folder".
 */
export function revealLabel(t: TranslateNS<'sidebarFiles'>): string {
  const platform = typeof navigator === 'undefined' ? '' : navigator.userAgent
  if (/Mac/.test(platform)) return t('reveal.finder')
  if (/Windows/.test(platform)) return t('reveal.explorer')
  return t('reveal.folder')
}

/** Page global in which the Host writes each file extension's saved default application. */
const DEFAULT_APPLICATIONS_GLOBAL = '__AVN_DEFAULT_APPLICATIONS__'

/** Page global in which the Host writes whether it opens paths on a desktop. */
const OPENS_PATHS_GLOBAL = '__AVN_OPENS_PATHS__'

/**
 * Whether the Host opens paths on a desktop, as the index page carried it, so the file bar shows its way to open a
 * file from the first render.
 * @returns the Host's answer, or undefined for a page that carried none.
 */
export function carriedOpensPaths(): boolean | undefined {
  const carried: unknown = (globalThis as Record<string, unknown>)[OPENS_PATHS_GLOBAL]
  return typeof carried === 'boolean' ? carried : undefined
}

/** Default application per extension: the Host's saved set as the page carried it, then every later listing. */
let savedDefaults: Map<string, SessionWorkspacePathApplication> | undefined

/** The extension a path's default application is saved under, as the Host files it: lower case, without its dot. */
function savedExtensionOf(path: string): string | undefined {
  const name = path.slice(path.lastIndexOf('/') + 1)
  const dot = name.lastIndexOf('.')
  return dot <= 0 || dot === name.length - 1 ? undefined : name.slice(dot + 1).toLowerCase()
}

/** The saved default applications, read from the page global on first use. */
function defaults(): Map<string, SessionWorkspacePathApplication> {
  if (savedDefaults !== undefined) return savedDefaults
  savedDefaults = new Map()
  const carried: unknown = (globalThis as Record<string, unknown>)[DEFAULT_APPLICATIONS_GLOBAL]
  if (typeof carried === 'object' && carried !== null) {
    for (const [extension, value] of Object.entries(carried)) {
      const app = value as Partial<SessionWorkspacePathApplication> | null
      if (typeof app?.id === 'string' && typeof app.name === 'string' && (typeof app.icon === 'string' || app.icon === null)) {
        savedDefaults.set(extension, { id: app.id, name: app.name, icon: app.icon, default: true })
      }
    }
  }
  return savedDefaults
}

/**
 * Keep a file's default application from a fresh listing, for the next file of its extension.
 * @param path - the listed file.
 * @param apps - its handlers.
 */
function noteDefault(path: string, apps: readonly SessionWorkspacePathApplication[]): void {
  const extension = savedExtensionOf(path)
  if (extension === undefined) return
  const preferred = apps.find(app => app.default)
  if (preferred === undefined) defaults().delete(extension)
  else defaults().set(extension, preferred)
}

/**
 * The default application the Host saved for a file's extension, shown until the file's own list arrives.
 * @param path - the file.
 * @returns the saved default, or undefined when none is saved.
 */
function savedDefaultOf(path: string): SessionWorkspacePathApplication | undefined {
  const extension = savedExtensionOf(path)
  return extension === undefined ? undefined : defaults().get(extension)
}

/**
 * Query a file's handlers while `path` is non-null and `enabled`.
 * @param remote - the client's Remote namespaces.
 * @param path - absolute Host path, or null when there is nothing to query.
 * @param enabled - whether the Host can open paths at all.
 * @returns the handlers, their query state, and a re-query callback.
 */
export function useApplications(remote: ClientRemote, path: string | null, enabled: boolean): Applications {
  const [state, setState] = useState<Query>({ path: null, apps: [], loading: true, failed: false })
  const controller = useRef<AbortController | null>(null)
  const refresh = useCallback(() => {
    controller.current?.abort()
    if (path === null || !enabled) return
    const current = new AbortController()
    controller.current = current
    setState(previous => previous.path === path
      ? { ...previous, loading: previous.apps.length === 0 }
      : { path, apps: [], loading: true, failed: false })
    void remote.session.workspacePathApplications({ path }, current.signal).then((result) => {
      if (current.signal.aborted) return
      if (result.ok) noteDefault(path, result.value)
      setState(result.ok
        ? { path, apps: result.value, loading: false, failed: false }
        : { path, apps: [], loading: false, failed: true })
    }, () => {
      if (!current.signal.aborted) setState({ path, apps: [], loading: false, failed: true })
    })
  }, [enabled, path, remote])
  useEffect(() => {
    refresh()
    return () => { controller.current?.abort() }
  }, [refresh])
  const own = state.path === path
  return { apps: own ? state.apps : [], loading: !own || state.loading, failed: own && state.failed, refresh }
}

/** A handler's name as the desktop shows it, without macOS's bundle suffix. */
function displayName(app: SessionWorkspacePathApplication): string {
  return app.name.replace(/\.app$/i, '')
}

/** One handler's icon, or a generic glyph when the desktop gave none or it fails to load. */
function ApplicationIcon({ source }: { source: string | null }): ReactNode {
  const [failed, setFailed] = useState(false)
  return source === null || failed
    ? <IconLucideSquareArrowOutUpRight />
    : <img src={source} width={16} height={16} className={css.appIcon} alt="" draggable={false} onError={() => { setFailed(true) }} />
}

/**
 * The menu rows for a file's handlers, the default first, then the reveal row.
 * @param applications - the file's handlers.
 * @param t - namespace-bound translate.
 * @returns rows whose ids {@link operationOf} maps back to handoffs.
 */
export function applicationItems(applications: Applications, t: TranslateNS<'sidebarFiles'>): MenuItem[] {
  const ordered = [...applications.apps].sort((left, right) => Number(right.default) - Number(left.default))
  return [
    ...ordered.map(app => ({
      id: `${APP_PREFIX}${app.id}`,
      icon: <ApplicationIcon key={app.icon} source={app.icon} />,
      label: app.default ? t('openWith.default', { app: displayName(app) }) : displayName(app),
    })),
    ...applications.loading && ordered.length === 0 ? [{ id: 'loading', label: t('openWith.loading'), disabled: true }] : [],
    ...applications.failed ? [{ id: 'failed', label: t('openWith.error'), disabled: true }] : [],
    ...!applications.loading && !applications.failed && ordered.length === 0 ? [{ id: 'none', label: t('openWith.none'), disabled: true }] : [],
    { id: 'reveal', icon: <IconLucideFolderOpen />, label: revealLabel(t) },
  ]
}

/**
 * The open file's split button: its default application's icon opens it
 * there, the chevron lists every handler and the file manager.
 * @param props.path - absolute Host path of the open file.
 * @param props.remote - the client's Remote namespaces.
 * @param props.t - namespace-bound translate.
 * @param props.ready - whether the Host has said the file opens on its desktop; until then the button shows its
 * spinner and its chevron, and neither half acts.
 * @param props.site - the page on its preview site, when the Host serves one; a browser opens its preview address.
 * @param props.folder - absolute Host path the file manager shows in place of `path`, for an app with no page file.
 * @returns the button pair and its menu.
 */
export function OpenWithButton({ path, remote, t, ready, site, folder }: {
  path: string
  remote: ClientRemote
  t: TranslateNS<'sidebarFiles'>
  ready: boolean
  site?: SitePageOf
  folder?: string
}): ReactNode {
  const [open, setOpen] = useState(false)
  const applications = useApplications(remote, path, ready)
  const preferred = applications.apps.find(app => app.default) ?? (applications.loading ? savedDefaultOf(path) : undefined)
  const run = (operation: OpenOperation) => {
    setOpen(false)
    void openOnDesktop(remote, operation.kind === 'reveal' ? folder ?? path : path, operation, site)
  }
  const label = preferred === undefined ? revealLabel(t) : t('openWith.open', { app: displayName(preferred) })
  return (
    <Menu
      open={open}
      portal
      align="end"
      hideScrollbar
      onClose={() => { setOpen(false) }}
      items={applicationItems(applications, t)}
      onSelect={(id) => {
        const operation = operationOf(id)
        if (operation !== null) run(operation)
      }}
      anchor={(
        <span className={css.openWith} aria-busy={!ready || undefined}>
          <Tooltip label={label} side="bottom" anchor="icon">
            <button
              type="button"
              className={css.openWithMain}
              aria-label={label}
              onClick={() => {
                // The default application by name, so a browser that is the default opens the page's preview address.
                if (ready) {
                  run(preferred === undefined ? { kind: 'reveal' }
                    : site === undefined ? { kind: 'default' } : { kind: 'application', id: preferred.id })
                }
              }}
            >
              {preferred !== undefined
                ? <ApplicationIcon key={preferred.icon} source={preferred.icon} />
                : applications.loading ? <Spinner className={css.spinner} /> : <IconLucideFolderOpen />}
            </button>
          </Tooltip>
          {/* The open menu replaces the bubble, which would otherwise cover its first item. */}
          <Tooltip label={t('openWith.more')} side="bottom" anchor="icon" disabled={open}>
            <button
              type="button"
              className={css.openWithMore}
              aria-haspopup="menu"
              aria-expanded={open}
              aria-label={t('openWith.more')}
              onClick={() => {
                if (!ready) return
                if (!open) applications.refresh()
                setOpen(value => !value)
              }}
            >
              <IconLucideChevronDown />
            </button>
          </Tooltip>
        </span>
      )}
    />
  )
}
