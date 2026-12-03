/**
 * The Host's preview site of a conversation: a workspace page served from a web origin of its own, where it runs as
 * an ordinary page. A Host that serves no such site, and a file it cannot serve, answer nothing here, and the viewer
 * shows the inlined preview instead.
 * @module
 */
import { hostFetch } from '@aeven/client-ui-primitives'

/** Message field that marks a message between a preview site's frame and the app; the Host's site scripts use the same. */
export const SITE_CHANNEL = 'avnAppPreview'

/** What the frame of a preview site may do: it is another site, so it runs as a page of its own origin. */
export const SITE_SANDBOX = 'allow-scripts allow-same-origin allow-forms allow-popups allow-modals allow-downloads'

/** A page of a preview site the reader may open. */
export interface SitePage {
  /** The site's origin, which every message from its frame carries. */
  readonly origin: string
  /** The address the frame loads: the site's entry address, which lets the reader in and then loads the page. */
  readonly url: string
  /** A grant the site exchanges once for the reader's access. */
  readonly grant: string
  /** What everyone can read of the site, while its owner has published it. */
  readonly published?: PublishedPage
  /** The site's name, which its owner may change. */
  readonly name: string
  /** What follows the name in the site's public host, with its port: `.aeven.app`. */
  readonly hostSuffix: string
  /** The site's public address, which it has once published: `https://<name>.aeven.app/`. */
  readonly address: string
  /** Whether the owner can invite people to the site. */
  readonly sharing: boolean
  /**
   * Whether the site is an app whose addresses are routes, not files: one that runs on its project's dev server, or
   * whose build the Host serves.
   */
  readonly app: boolean
  /**
   * For an app whose build the Host serves, the pages a build writes, relative to the site's folder: a change to one
   * is a new build, which the preview loads.
   */
  readonly builds?: readonly string[]
}

/** A site's published copy. */
export interface PublishedPage {
  /** Address of the published page, which anyone can open. */
  readonly url: string
  /** When the copy was taken, in milliseconds since the epoch. */
  readonly at: number
}

/** Read a published copy from a Host answer. */
function publishedOf(value: unknown): PublishedPage | undefined {
  const published = value as Partial<PublishedPage> | null | undefined
  return typeof published?.url === 'string' && typeof published.at === 'number' ? { url: published.url, at: published.at } : undefined
}

/** Read a site page from a Host answer. */
function sitePageOf(value: unknown): SitePage | undefined {
  const page = value as Partial<SitePage> | null
  if (typeof page?.origin !== 'string' || typeof page.url !== 'string' || typeof page.grant !== 'string'
    || typeof page.name !== 'string' || typeof page.hostSuffix !== 'string' || typeof page.address !== 'string') return undefined
  const published = publishedOf(page.published)
  const builds = Array.isArray(page.builds) ? page.builds.filter((build): build is string => typeof build === 'string') : []
  return {
    origin: page.origin, url: page.url, grant: page.grant, name: page.name, hostSuffix: page.hostSuffix, address: page.address,
    sharing: page.sharing === true,
    app: page.app === true,
    ...builds.length === 0 ? {} : { builds },
    ...published === undefined ? {} : { published },
  }
}

/** One address the owner invited, and whether a verified Æven account holds it. */
export interface SiteInvite {
  readonly email: string
  readonly member: boolean
}

/** Who is invited to a site, and the link an invited reader opens it with. */
export interface SiteInvites {
  readonly invites: readonly SiteInvite[]
  readonly link: string
}

/** Why the Host did not change the invitations: a refusal it names, or `failed` for anything else. */
export type InviteRefusal = 'invalid-email' | 'own-email' | 'invite-limit' | 'mail-limit' | 'failed'

/** Read the invitations from a Host answer. */
function invitesOf(value: unknown): SiteInvites | undefined {
  const answer = value as { invites?: unknown; link?: unknown } | null
  if (typeof answer?.link !== 'string' || !Array.isArray(answer.invites)) return undefined
  const invites: SiteInvite[] = []
  for (const entry of answer.invites as unknown[]) {
    const invite = entry as { email?: unknown; member?: unknown } | null
    if (typeof invite?.email !== 'string') return undefined
    invites.push({ email: invite.email, member: invite.member === true })
  }
  return { invites, link: answer.link }
}

/**
 * Change or read who is invited to a page's site.
 * @param route - `invites` to read, `invite` to add `email`, `uninvite` to withdraw it.
 * @param sessionId - the conversation whose workspace holds the page.
 * @param path - the page's path.
 * @param email - the address, for `invite` and `uninvite`.
 * @returns the invitations after the change, or why it was refused.
 */
export async function siteInvites(
  route: 'invites' | 'invite' | 'uninvite', sessionId: string, path: string, email?: string,
): Promise<SiteInvites | InviteRefusal> {
  try {
    const response = await hostFetch(new URL(`api/app-preview/${route}`, document.baseURI), {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, path, ...email === undefined ? {} : { email } }),
    })
    const answer = await response.json() as unknown
    if (response.ok) return invitesOf(answer) ?? 'failed'
    const error = (answer as { error?: unknown } | null)?.error
    return error === 'invalid-email' || error === 'own-email' || error === 'invite-limit' || error === 'mail-limit' ? error : 'failed'
  } catch {
    // A network failure or an answer that is not JSON.
    return 'failed'
  }
}

/** Post one request about a workspace page to a route of the Host's preview site. */
async function post(
  route: string, sessionId: string, path: string, signal?: AbortSignal, fields: Readonly<Record<string, string>> = {},
): Promise<Response> {
  // Through the page's transport, which presents the signed-in reader's credential: the API admits a POST only with it.
  return hostFetch(new URL(route, document.baseURI), {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sessionId, path, ...fields }),
    ...signal === undefined ? {} : { signal },
  })
}

/**
 * Publish the folder of a workspace page: everyone can then read a copy of it at the page's address on the site,
 * and publishing again replaces the copy.
 * @param sessionId - the conversation whose workspace holds the page.
 * @param path - the page's workspace-relative path.
 * @returns the published copy, or undefined when the Host refused or the request failed.
 */
export async function publishSitePage(sessionId: string, path: string): Promise<PublishedPage | undefined> {
  try {
    const response = await post('api/app-preview/publish', sessionId, path)
    return response.ok ? publishedOf(await response.json()) : undefined
  } catch {
    // A network failure or an answer that is not JSON: nothing was published as far as the reader can tell.
    return undefined
  }
}

/**
 * Have the Host send the folder of a workspace page to the server ahead of a publish, such as when the publish
 * dialog opens, so publishing then finds the files there. Nothing becomes readable until the page is published.
 * @param sessionId - the conversation whose workspace holds the page.
 * @param path - the page's workspace-relative path.
 */
export async function stageSitePage(sessionId: string, path: string): Promise<void> {
  try {
    await post('api/app-preview/stage', sessionId, path)
  } catch {
    // The transfer only saves time: when it cannot start, publishing sends the files itself.
  }
}

/**
 * How far the publish of a workspace page's folder has come.
 * @param sessionId - the conversation whose workspace holds the page.
 * @param path - the page's workspace-relative path.
 * @returns the fraction done, from 0 to 1, or undefined when no publish runs or the request failed.
 */
export async function publishProgress(sessionId: string, path: string): Promise<number | undefined> {
  try {
    const response = await post('api/app-preview/progress', sessionId, path)
    if (!response.ok) return undefined
    const progress = (await response.json() as { progress?: unknown } | null)?.progress
    return typeof progress === 'number' ? progress : undefined
  } catch {
    // A network failure: the bar keeps what it showed.
    return undefined
  }
}

/**
 * Give the conversation's site the name its owner chose. Its address changes with the name, and the name it had
 * is not given out again.
 * @param sessionId - the conversation whose workspace holds the page.
 * @param path - the page's workspace-relative path.
 * @param name - the name asked for.
 * @returns the page at the site's new address; `invalid` for a name that cannot be used, `taken` for one a site
 * has or had; undefined when the request failed.
 */
export async function renameSite(sessionId: string, path: string, name: string): Promise<SitePage | 'invalid' | 'taken' | undefined> {
  try {
    const response = await post('api/app-preview/rename', sessionId, path, undefined, { name })
    if (response.status === 409) {
      const refusal = await response.json() as { error?: unknown } | null
      return refusal?.error === 'taken' ? 'taken' : 'invalid'
    }
    return response.ok ? sitePageOf(await response.json()) : undefined
  } catch {
    // A network failure or an answer that is not JSON: the name is unchanged as far as the reader can tell.
    return undefined
  }
}

/**
 * Remove a site's published copy, after which its address is private again.
 * @param sessionId - the conversation whose workspace holds the page.
 * @param path - the page's workspace-relative path.
 * @returns whether the Host removed it.
 */
export async function unpublishSitePage(sessionId: string, path: string): Promise<boolean> {
  try {
    return (await post('api/app-preview/unpublish', sessionId, path)).ok
  } catch {
    // A network failure: the copy may still be served.
    return false
  }
}

/** Whether the Host may serve preview sites: true until it answers that it has no such route. */
let sitesServed = true

/** Page global in which the Host's app-preview plugin writes the reader's published site folders, per conversation. */
const PUBLISHED_SITES_GLOBAL = '__AVN_PUBLISHED_SITES__'

/** Published site folders per conversation: the Host's registry as the page carried it, then every later answer. */
let publishedSites: Map<string, Set<string>> | undefined

/** The site folder of a page, as the Host files it: the page's folder without a leading slash. */
function siteFolderOf(path: string): string {
  return path.split('/').filter(part => part !== '').slice(0, -1).join('/')
}

/** The published site folders, read from the page global on first use. */
function publishedFolders(): Map<string, Set<string>> {
  if (publishedSites !== undefined) return publishedSites
  publishedSites = new Map()
  const carried: unknown = (globalThis as Record<string, unknown>)[PUBLISHED_SITES_GLOBAL]
  if (typeof carried === 'object' && carried !== null) {
    for (const [sessionId, folders] of Object.entries(carried)) {
      if (Array.isArray(folders)) publishedSites.set(sessionId, new Set(folders.filter(folder => typeof folder === 'string')))
    }
  }
  return publishedSites
}

/**
 * Whether a page's site has a published copy, as the Host last said, before it answers for the page again.
 * @param sessionId - the conversation.
 * @param path - the page's path.
 * @returns true when the page's site is published.
 */
export function knownPublished(sessionId: string, path: string): boolean {
  return publishedFolders().get(sessionId)?.has(siteFolderOf(path)) === true
}

/**
 * Record whether a page's site has a published copy, from a Host answer, a publish or an unpublish.
 * @param sessionId - the conversation.
 * @param path - the page's path.
 * @param published - whether the site is published.
 */
export function notePublished(sessionId: string, path: string, published: boolean): void {
  const sites = publishedFolders()
  const folders = sites.get(sessionId) ?? new Set<string>()
  if (published) folders.add(siteFolderOf(path))
  else folders.delete(siteFolderOf(path))
  sites.set(sessionId, folders)
}

/**
 * Whether a page's site actions can show before the Host has answered for that page.
 * @returns false once the Host has said it serves no sites.
 */
export function mayServeSites(): boolean {
  return sitesServed
}

/**
 * Ask the Host for a workspace page's address on the conversation's preview site, with a fresh grant.
 * @param sessionId - the conversation whose workspace holds the page.
 * @param path - the page's workspace-relative path.
 * @param signal - aborts the request.
 * @returns the page, or undefined when the Host serves no site, the file is outside the workspace or not on the
 * Host, or the request fails.
 */
export async function openSitePage(sessionId: string, path: string, signal: AbortSignal): Promise<SitePage | undefined> {
  try {
    const response = await post('api/app-preview', sessionId, path, signal)
    // A Host that serves no sites has no such route, and says so once for every page.
    if (response.status === 404 && response.headers.get('Content-Type')?.includes('json') !== true) sitesServed = false
    return response.ok ? sitePageOf(await response.json()) : undefined
  } catch {
    // A network failure, an abort, or a Host whose answer is not JSON: no site to show.
    return undefined
  }
}

/**
 * The workspace path a preview site's address path names.
 * @param pathname - a URL path on the site, percent-encoded.
 * @returns the workspace-relative path, or undefined for a path that does not decode.
 */
export function sitePagePath(pathname: string): string | undefined {
  try {
    return decodeURIComponent(pathname).replace(/^\/+/, '')
  } catch {
    // A malformed percent escape names no file.
    return undefined
  }
}

/**
 * Open a workspace page's preview address in a browser of the Host's desktop, so the page runs there as it does in
 * the preview, served by its project's dev server when it has one.
 * @param sessionId - the conversation whose workspace holds the page.
 * @param path - the page's path.
 * @param application - the browser, as the Host's file association query names it.
 * @returns true when the browser took the address; false when the application is not a browser, the Host opens no
 * addresses or serves no site, or the request fails: the caller then opens the file itself.
 */
export async function openSiteInApplication(sessionId: string, path: string, application: string): Promise<boolean> {
  try {
    const response = await post('api/app-preview/open-in', sessionId, path, undefined, { application })
    return response.ok && (await response.json() as { opened?: unknown } | null)?.opened === true
  } catch {
    // A network failure or an answer that is not JSON: the file opens instead.
    return false
  }
}

/** The addresses of a site the path pill lists. */
export interface SiteRoutes {
  /** Whether the addresses are an app's routes; else they are the site's pages. */
  readonly app: boolean
  /** The addresses, `/` first. */
  readonly routes: readonly string[]
}

/**
 * Ask the Host for the addresses of a page's site: an app's routes as its source declares them, or the site's pages.
 * @param sessionId - the conversation whose workspace holds the page.
 * @param path - the page's path.
 * @param signal - aborts the request.
 * @returns the addresses, or undefined when the Host serves no site or the request fails.
 */
export async function siteRoutes(sessionId: string, path: string, signal: AbortSignal): Promise<SiteRoutes | undefined> {
  try {
    const response = await post('api/app-preview/routes', sessionId, path, signal)
    if (!response.ok) return undefined
    const answer = await response.json() as { app?: unknown; routes?: unknown } | null
    if (!Array.isArray(answer?.routes)) return undefined
    const routes = (answer.routes as unknown[]).filter((route): route is string => typeof route === 'string')
    return { app: answer.app === true, routes }
  } catch {
    // A network failure, an abort, or an answer that is not JSON: the pill lists nothing.
    return undefined
  }
}

/** Start of the address fragment that carries a grant to a site opened in a tab of its own; the Host's site reads it. */
const GRANT_FRAGMENT = '#__aeven_grant='

/**
 * Open a preview site's page in a new browser tab. The tab is opened at once, while the press that asked for it
 * still allows one, and is cut off from this window before the page loads, so the page cannot reach or navigate
 * the app. A fresh grant travels in the address fragment, which the site removes once it has let the reader in.
 * @param sessionId - the conversation whose workspace holds the page.
 * @param path - the page's path.
 */
export function openSiteTab(sessionId: string, path: string): void {
  const opened = window.open('', '_blank')
  // A browser that refuses the tab, such as one blocking pop-ups, leaves the page in the explorer alone.
  if (opened === null) return
  opened.opener = null
  void openSitePage(sessionId, path, new AbortController().signal).then((page) => {
    if (page === undefined) opened.close()
    else opened.location.replace(`${page.url}${GRANT_FRAGMENT}${page.grant}`)
  })
}
