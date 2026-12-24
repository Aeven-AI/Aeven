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

/**
 * A page of a preview site as the browser keeps it between visits, so a page opened again is framed before the Host
 * has answered: its address without a grant. The site still admits only a reader whose browser holds its credential.
 */
export interface KnownSitePage {
  /** The site's origin, which every message from its frame carries. */
  readonly origin: string
  /**
   * The address the frame loads: the page's own, which a browser holding the site's credential loads at once and
   * which answers the entry document otherwise; or the site's entry address, for a site whose page address a reader
   * without a credential reads as its published copy.
   */
  readonly url: string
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
  /** For a phone app, whether the Host can also open it on a simulator or emulator. Absent for any other site. */
  readonly phone?: { readonly devices: boolean }
  /**
   * For an app whose build the Host serves, the pages a build writes, relative to the site's folder: a change to one
   * is a new build, which the preview loads.
   */
  readonly builds?: readonly string[]
  /**
   * For an app with no page file, such as a phone app, that the Host holds: its folder and its built page, as absolute
   * Host paths, which other applications open in place of the page.
   */
  readonly held?: { readonly folder: string; readonly page?: string }
}

/** A page of a preview site the reader may open, as the Host answers for it. */
export interface SitePage extends KnownSitePage {
  /** A grant the site exchanges once for the reader's access. */
  readonly grant: string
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

/** Read a site page without its grant, from a Host answer or the browser's record. */
function knownPageOf(value: unknown): KnownSitePage | undefined {
  const page = value as Partial<KnownSitePage> | null
  if (typeof page?.origin !== 'string' || typeof page.url !== 'string'
    || typeof page.name !== 'string' || typeof page.hostSuffix !== 'string' || typeof page.address !== 'string') return undefined
  const published = publishedOf(page.published)
  const phone = page.phone as { devices?: unknown } | null | undefined
  const held = page.held as { folder?: unknown; page?: unknown } | null | undefined
  const builds = Array.isArray(page.builds) ? page.builds.filter((build): build is string => typeof build === 'string') : []
  return {
    origin: page.origin, url: page.url, name: page.name, hostSuffix: page.hostSuffix, address: page.address,
    sharing: page.sharing === true,
    app: page.app === true,
    ...phone === null || typeof phone !== 'object' ? {} : { phone: { devices: phone.devices === true } },
    ...builds.length === 0 ? {} : { builds },
    ...typeof held?.folder === 'string' ? { held: { folder: held.folder, ...typeof held.page === 'string' ? { page: held.page } : {} } } : {},
    ...published === undefined ? {} : { published },
  }
}

/** Read a site page from a Host answer. */
function sitePageOf(value: unknown): SitePage | undefined {
  const known = knownPageOf(value)
  const grant = (value as { grant?: unknown } | null)?.grant
  return known === undefined || typeof grant !== 'string' ? undefined : { ...known, grant }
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
  route: string, sessionId: string, path: string, signal?: AbortSignal, fields: Readonly<Record<string, string | boolean>> = {},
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
 * Open a phone app on a simulator or emulator, which is started when it is off and shown in the conversation's device
 * pane. The app runs there from the dev server of its preview.
 * @param sessionId - the conversation whose workspace holds the app.
 * @param path - the app's page.
 * @param device - the device.
 * @returns undefined once the app is open, or why it is not, empty when the Host gave no reason.
 */
export async function openOnDevice(
  sessionId: string, path: string, device: { readonly hostId: string; readonly id: string; readonly platform: string },
): Promise<string | undefined> {
  try {
    const response = await post('api/app-preview/device', sessionId, path, undefined, {
      hostId: device.hostId, deviceId: device.id, platform: device.platform,
    })
    if (response.ok) return undefined
    const { error } = await response.json() as { error?: unknown }
    // A refusal's code says nothing to the reader; a device's or dev server's own message does.
    return typeof error === 'string' && error.includes(' ') ? error : ''
  } catch {
    // An unreachable Host, or an answer that is not JSON.
    return ''
  }
}

/**
 * A build of a phone app for Android as the Host tells it, or why it makes none. `cloud` is there when the Host builds
 * it in its own cloud, whose files a phone downloads from any network.
 */
export type PhoneBuild = { readonly cloud?: true } & (
  /** `made` is a finished file for Google Play, which {@link downloadPhoneFile} saves. */
  | { readonly state: 'none' | 'building' | 'made' }
  /** `url` is the address a phone downloads the app from, without `cloud` on the computer's network; `qr` an SVG document of it. */
  | { readonly state: 'ready'; readonly url: string; readonly qr: string }
  /** `detail` is what the build said went wrong, empty when it said nothing. */
  | { readonly state: 'failed'; readonly detail: string }
  /**
   * The computer lacks the Android tools, or the app is built on the person's computer alone: this Host does not hold
   * its folder, builds no such file, or lacks the app's packages.
   */
  | { readonly state: 'no-tools' | 'elsewhere' }
)

/** The build route's answer, before it is checked. */
interface BuildAnswer {
  readonly state?: unknown
  readonly url?: unknown
  readonly qr?: unknown
  readonly detail?: unknown
  readonly error?: unknown
  readonly cloud?: unknown
}

/** The state a build answer tells; undefined for one that tells none. */
function buildOf(response: Response, told: BuildAnswer | null): PhoneBuild | undefined {
  if (response.status === 409) return { state: told?.error === 'no-android-tools' ? 'no-tools' : 'elsewhere' }
  if (!response.ok) return undefined
  const cloud = told?.cloud === true ? { cloud: true as const } : {}
  if (told?.state === 'none' || told?.state === 'building' || told?.state === 'made') return { ...cloud, state: told.state }
  if (told?.state === 'ready' && typeof told.qr === 'string' && typeof told.url === 'string') {
    return { ...cloud, state: 'ready', url: told.url, qr: told.qr }
  }
  return told?.state === 'failed' ? { ...cloud, state: 'failed', detail: typeof told.detail === 'string' ? told.detail : '' } : undefined
}

// What the Host last said of each app's builds, way to Apple and store page, so a modal opened again shows it at once
// and reads anew beneath it. A page load, such as another account's sign-in, starts without any.
const builds = new Map<string, PhoneBuild>()
const stores = new Map<string, PhoneStore>()
const listings = new Map<string, PhoneListing | 'elsewhere'>()
/** The apps {@link loadPhoneApp} has asked about. */
const asked = new Set<string>()
const appKey = (sessionId: string, path: string): string => `${sessionId}\0${path}`

/**
 * What the Host last said of one build.
 * @param sessionId - the conversation whose workspace holds the app.
 * @param path - the app's page.
 * @param target - the file the build makes.
 * @returns the state, or null before its first answer.
 */
export const knownPhoneBuild = (sessionId: string, path: string, target: 'android' | 'play'): PhoneBuild | null =>
  builds.get(appKey(sessionId, `${path}\0${target}`)) ?? null

/**
 * Where the Host last said the app stands at Apple.
 * @param sessionId - the conversation whose workspace holds the app.
 * @param path - the app's page.
 * @returns the state, or null before its first answer.
 */
export const knownPhoneStore = (sessionId: string, path: string): PhoneStore | null => stores.get(appKey(sessionId, path)) ?? null

/**
 * The app's store page as the Host last told it.
 * @param sessionId - the conversation whose workspace holds the app.
 * @param path - the app's page.
 * @returns the page, or null before the Host's first answer.
 */
export const knownPhoneListing = (sessionId: string, path: string): PhoneListing | 'elsewhere' | null =>
  listings.get(appKey(sessionId, path)) ?? null

/**
 * Read how a phone app's Android build stands, or start one.
 * @param sessionId - the conversation whose workspace holds the app.
 * @param path - the app's page.
 * @param target - the file it makes: for one's own phone, or for Google Play.
 * @param start - whether to start a build; one already running goes on.
 * @param signal - aborts the request.
 * @returns the build, or undefined when the request failed.
 */
export async function phoneBuild(
  sessionId: string, path: string, target: 'android' | 'play', start: boolean, signal?: AbortSignal,
): Promise<PhoneBuild | undefined> {
  try {
    const response = await post('api/app-preview/phone-build', sessionId, path, signal, { target, ...start ? { start: true } : {} })
    const told = await response.json() as BuildAnswer | null
    const build = buildOf(response, told)
    // A computer without the tools is told so each time it is asked to build, and may have them by the next time.
    if (build !== undefined && build.state !== 'no-tools') builds.set(appKey(sessionId, `${path}\0${target}`), build)
    return build
  } catch {
    // An aborted request, an unreachable Host, or an answer that is not JSON.
    return undefined
  }
}

/** The addresses {@link downloadPhoneApp} has loaded, and the frame it loads them in. */
const downloaded = new Set<string>()
let downloads: HTMLIFrameElement | undefined

/**
 * Download a built app onto the phone this page runs on, once for each build. The address loads in a hidden frame, so
 * one that has ended leaves the page as it is, and the download goes on when the modal closes.
 * @param url - the address the Host serves the app at.
 */
export function downloadPhoneApp(url: string): void {
  if (downloaded.has(url)) return
  downloaded.add(url)
  if (downloads === undefined) {
    downloads = document.createElement('iframe')
    downloads.hidden = true
    document.body.append(downloads)
  }
  downloads.src = url
}

/**
 * Save the finished Android file for Google Play.
 * @param sessionId - the conversation whose workspace holds the app.
 * @param path - the app's page.
 * @returns whether the Host answered the file.
 */
export async function downloadPhoneFile(sessionId: string, path: string): Promise<boolean> {
  try {
    return await saveAnswer(await post('api/app-preview/phone-file', sessionId, path), 'app.aab')
  } catch {
    // An unreachable Host, or a download that broke off.
    return false
  }
}

/** The person's App Store Connect key as they enter it: the two ids and the `.p8` file's text. */
export interface AppStoreKeyFields {
  readonly issuerId: string
  readonly keyId: string
  readonly privateKey: string
}

/** Where a phone app stands on its way to TestFlight and the App Store, as the Host tells it. */
export type PhoneStore =
  | { readonly step: 'no-mac' | 'no-tools' | 'building' | 'processing' | 'elsewhere' }
  /** Nothing is on its way; `added` once the app is in App Store Connect. */
  | { readonly step: 'start'; readonly added?: true }
  /** The App Store Connect key is needed; `problem` is what is wrong with the last one. */
  | { readonly step: 'key'; readonly problem?: 'issuer' | 'key-id' | 'file' | 'refused' }
  /** The person has to add the app with this identifier in App Store Connect. */
  | { readonly step: 'record'; readonly identifier: string }
  | { readonly step: 'failed'; readonly detail: string }
  /** `url` is where an iPhone gets TestFlight, `qr` an SVG document of it, `store` Apple's name for its App Store state. */
  | { readonly step: 'testing'; readonly url: string; readonly qr: string; readonly app: string; readonly store?: string }

/**
 * Read where a phone app stands at Apple, or take it further.
 * @param sessionId - the conversation whose workspace holds the app.
 * @param path - the app's page.
 * @param fields - nothing to read, `start` to send a build, or the person's key to store it and go on.
 * @param signal - aborts the request.
 * @returns where the app stands, or undefined when the request failed.
 */
export async function phoneStore(
  sessionId: string, path: string, fields: { readonly start?: true } | AppStoreKeyFields, signal?: AbortSignal,
): Promise<PhoneStore | undefined> {
  try {
    const response = await post('api/app-preview/phone-store', sessionId, path, signal, { ...fields })
    const body = response.status === 409 ? { step: 'elsewhere' } as const : await response.json() as PhoneStore | null
    const told = response.status === 409 || response.ok && typeof body?.step === 'string' ? body ?? undefined : undefined
    if (told !== undefined) stores.set(appKey(sessionId, path), told)
    return told
  } catch {
    // An aborted request, an unreachable Host, or an answer that is not JSON.
    return undefined
  }
}

/** A picture of a listing: its absolute path, and a stamp that changes with it. */
export interface ListedPicture {
  readonly path: string
  readonly stamp: string
}

/** How a phone app presents itself in the stores. */
export interface PhoneListing {
  readonly name: string
  readonly description: string
  readonly icon?: ListedPicture
  readonly screenshots: ReadonlyArray<ListedPicture & { readonly file: string }>
  /** What Google Play asks for that the listing lacks. */
  readonly missing: ReadonlyArray<'icon' | 'name' | 'description' | 'screenshots'>
}

/** A change to a listing: pictures as base64, a screenshot to remove by its file name. */
export interface ListingFields {
  readonly name?: string
  readonly description?: string
  readonly icon?: string
  readonly addScreenshot?: string
  readonly removeScreenshot?: string
}

/**
 * Read a phone app's store listing, after changing what is given.
 * @param sessionId - the conversation whose workspace holds the app.
 * @param path - the app's page.
 * @param fields - what to change; nothing only reads.
 * @param signal - aborts the request.
 * @returns the listing, `elsewhere` on a Host that does not hold the app's folder, or undefined when it failed.
 */
export async function phoneListing(
  sessionId: string, path: string, fields: ListingFields, signal?: AbortSignal,
): Promise<PhoneListing | 'elsewhere' | undefined> {
  try {
    const response = await post('api/app-preview/phone-listing', sessionId, path, signal, { ...fields })
    const told = response.status === 409 ? 'elsewhere' : response.ok ? await response.json() as PhoneListing : undefined
    if (told !== undefined) listings.set(appKey(sessionId, path), told)
    return told
  } catch {
    // An aborted request, an unreachable Host, or an answer that is not JSON.
    return undefined
  }
}

/**
 * Ask ahead what the modals of a phone app show, once per app, so they open complete.
 * @param sessionId - the conversation whose workspace holds the app.
 * @param path - the app's page.
 */
export function loadPhoneApp(sessionId: string, path: string): void {
  const app = appKey(sessionId, path)
  if (asked.has(app)) return
  asked.add(app)
  void phoneBuild(sessionId, path, 'android', false)
  void phoneBuild(sessionId, path, 'play', false)
  void phoneStore(sessionId, path, {})
  void phoneListing(sessionId, path, {})
}

/** A publish that needs the computer holding the page's folder, named when the Host knows its name. */
export interface NeedsDesktop {
  readonly needsDesktop: string | null
}

/** A publish refused for what the app's files are: past a size or file-count cap, or holding a credential. */
export interface PublishLimitRefusal {
  readonly limit: 'file' | 'files' | 'size' | 'credential'
}

/** A typed publish refusal that the dialog can explain directly. */
export type PublishRefusal = NeedsDesktop | PublishLimitRefusal

/** Read a typed refusal from a failed publish answer or HTTP status. */
function publishRefusalOf(value: unknown, status?: number): PublishRefusal | undefined {
  const refusal = value as { error?: unknown; device?: unknown } | null | undefined
  if (refusal?.error === 'desktop-offline' || refusal?.error === 'desktop-unreachable') {
    return { needsDesktop: typeof refusal.device === 'string' && refusal.device !== '' ? refusal.device : null }
  }
  if (refusal?.error === 'file-too-large') return { limit: 'file' }
  if (refusal?.error === 'too-many-files') return { limit: 'files' }
  if (refusal?.error === 'holds-credential') return { limit: 'credential' }
  if (refusal?.error === 'publish-too-large' || refusal?.error === 'too-large' || status === 413) {
    return { limit: 'size' }
  }
  return undefined
}

/** Consecutive progress answers that tell nothing of a forwarded publish, such as after the Host restarted, before it counts as failed. */
const FORWARD_SILENCE_LIMIT = 20
/** Wait between progress requests while another device publishes, in milliseconds. */
const FORWARD_POLL_MS = 500

/**
 * Follow a publish the Host forwarded to the computer that holds the page's folder until it ends.
 * @returns the published copy, a typed refusal, or undefined when it failed.
 */
async function forwardedPublish(sessionId: string, path: string): Promise<PublishedPage | PublishRefusal | undefined> {
  let silent = 0
  while (silent < FORWARD_SILENCE_LIMIT) {
    await new Promise((resolve) => { setTimeout(resolve, FORWARD_POLL_MS) })
    let forwarded: { state?: unknown; published?: unknown } | undefined
    try {
      const response = await post('api/app-preview/progress', sessionId, path)
      forwarded = response.ok ? (await response.json() as { forwarded?: typeof forwarded } | null)?.forwarded : undefined
    } catch {
      // A network failure or an answer that is not JSON counts as an answer that tells nothing.
      forwarded = undefined
    }
    silent = forwarded === undefined ? silent + 1 : 0
    if (forwarded?.state === 'published') {
      const copy = publishedOf(forwarded.published)
      if (copy !== undefined) forgetSitePage(sessionId, path)
      return copy
    }
    if (forwarded?.state === 'failed') return publishRefusalOf(forwarded)
  }
  return undefined
}

/**
 * Publish the folder of a workspace page: everyone can then read a copy of it at the page's address on the site,
 * and publishing again replaces the copy. A page whose folder another computer holds is published by that computer
 * when it is on, which this call waits for.
 * @param sessionId - the conversation whose workspace holds the page.
 * @param path - the page's workspace-relative path.
 * @returns the published copy; a typed refusal (such as needing the computer holding the folder, or exceeding a
 * size/file-count limit); or undefined when the Host refused otherwise or the request failed.
 */
export async function publishSitePage(sessionId: string, path: string): Promise<PublishedPage | PublishRefusal | undefined> {
  try {
    const response = await post('api/app-preview/publish', sessionId, path)
    if (response.status === 202) return await forwardedPublish(sessionId, path)
    const answer = await response.json().catch(() => null) as unknown
    if (!response.ok) return publishRefusalOf(answer, response.status)
    const copy = publishedOf(answer)
    // Publishing can change the address the frame loads, so the Host is asked for it on the next visit.
    if (copy !== undefined) forgetSitePage(sessionId, path)
    return copy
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
 * @returns whether the folder's files changed since the site's publish; null when the Host cannot tell, such as for
 * a site published before it recorded its files, or when the request failed.
 */
export async function stageSitePage(sessionId: string, path: string): Promise<boolean | null> {
  try {
    const response = await post('api/app-preview/stage', sessionId, path)
    if (!response.ok) return null
    const changed = (await response.json() as { changed?: unknown } | null)?.changed
    return typeof changed === 'boolean' ? changed : null
  } catch {
    // The transfer only saves time: when it cannot start, publishing sends the files itself, and Update stays enabled.
    return null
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
    const renamed = response.ok ? sitePageOf(await response.json()) : undefined
    if (renamed !== undefined) rememberSitePage(sessionId, path, renamed)
    return renamed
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
    const removed = (await post('api/app-preview/unpublish', sessionId, path)).ok
    if (removed) forgetSitePage(sessionId, path)
    return removed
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

/** Build output folders whose `index.html` belongs to the parent app's site. */
const BUILD_OUTPUTS: readonly string[] = ['dist', 'dist/client', '.output/public', 'build']

/** The site folder of a page, as the Host files it: the page's folder without a leading slash. */
function siteFolderOf(path: string): string {
  return path.split('/').filter(part => part !== '').slice(0, -1).join('/')
}

/** The parent app folder of a build-output folder (e.g. `zenwax/dist` → `zenwax`), or undefined. */
function parentOfBuild(folder: string): string | undefined {
  for (const output of BUILD_OUTPUTS) {
    if (folder === output) return ''
    if (folder.endsWith(`/${output}`)) return folder.slice(0, -output.length - 1)
  }
  return undefined
}

/**
 * The folder of the app whose page stands in `folder`: the folder itself, or the one above it an app is built from.
 * @param folder - the page's folder, with `/` separators.
 * @returns the app's folder, empty for an app at the workspace root.
 */
export function appFolderOf(folder: string): string {
  return parentOfBuild(folder) ?? folder
}

/**
 * The pages an app in `folder` may be known by: its own, and the one it is built into.
 * @param folder - the app's folder, empty for the workspace root.
 * @returns the pages' paths.
 */
export function appPagesOf(folder: string): readonly string[] {
  return ['', ...BUILD_OUTPUTS].map(output => [folder, output, 'index.html'].filter(part => part !== '').join('/'))
}

/** The storage key of the signed-in account's known published site folders. */
function publishedStorageKey(): string {
  const reader = (globalThis as { __AVN_AEVEN_READER__?: { readonly userId?: string } }).__AVN_AEVEN_READER__
  return `aeven.published-sites.${reader?.userId ?? 'local'}`
}

/** The published site folders, read from the page global (authoritative when present) or localStorage on first use. */
function publishedFolders(): Map<string, Set<string>> {
  if (publishedSites !== undefined) return publishedSites
  publishedSites = new Map()
  const addFrom = (source: unknown): void => {
    if (typeof source !== 'object' || source === null) return
    for (const [sessionId, folders] of Object.entries(source)) {
      if (!Array.isArray(folders)) continue
      const set = publishedSites?.get(sessionId) ?? new Set<string>()
      for (const folder of folders) if (typeof folder === 'string') set.add(folder)
      publishedSites?.set(sessionId, set)
    }
  }
  const carried = (globalThis as Record<string, unknown>)[PUBLISHED_SITES_GLOBAL]
  if (typeof carried === 'object' && carried !== null) {
    // The Host's page global is authoritative on load; do not resurrect unpublished sites from stale storage.
    addFrom(carried)
  } else {
    try {
      const raw = typeof localStorage === 'undefined' ? null : localStorage.getItem(publishedStorageKey())
      if (raw !== null) addFrom(JSON.parse(raw))
    } catch {
      // Unreadable or unavailable storage falls back to an empty set.
    }
  }
  return publishedSites
}

/** Persist the known published site folders so reloads know shared/synced sites on first render. */
function savePublishedFolders(): void {
  if (publishedSites === undefined || typeof localStorage === 'undefined') return
  try {
    const entries: Record<string, string[]> = {}
    for (const [sessionId, folders] of publishedSites) {
      if (folders.size > 0) entries[sessionId] = [...folders]
    }
    localStorage.setItem(publishedStorageKey(), JSON.stringify(entries))
  } catch {
    // Full or unavailable storage only loses the warm-start hint.
  }
}

/**
 * Whether a page's site has a published copy, as the Host last said, before it answers for the page again.
 * @param sessionId - the conversation.
 * @param path - the page's path.
 * @returns true when the page's site is published.
 */
export function knownPublished(sessionId: string, path: string): boolean {
  const folders = publishedFolders().get(sessionId)
  if (folders === undefined || folders.size === 0) return false
  const folder = siteFolderOf(path)
  const parent = parentOfBuild(folder)
  if (folders.has(folder) || (parent !== undefined && folders.has(parent))) return true
  // A site may be recorded workspace-relative (`shopify-offline`) while the link names an absolute path (`.../shopify-offline`).
  for (const known of folders) {
    if (known === '') continue
    if (folder.endsWith(`/${known}`) || known.endsWith(`/${folder}`)) return true
    if (parent !== undefined && (parent.endsWith(`/${known}`) || known.endsWith(`/${parent}`))) return true
  }
  return false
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
  const folder = siteFolderOf(path)
  const parent = parentOfBuild(folder)
  if (published) {
    folders.add(folder)
  } else {
    folders.delete(folder)
    if (parent !== undefined) folders.delete(parent)
    // Remove workspace-relative or absolute spellings of the same folder (`shopify-offline` vs `.../shopify-offline`).
    for (const known of [...folders]) {
      if (known === '') continue
      const sameFolder = folder.endsWith(`/${known}`) || known.endsWith(`/${folder}`)
      const sameParent = parent !== undefined && (parent.endsWith(`/${known}`) || known.endsWith(`/${parent}`))
      if (sameFolder || sameParent) folders.delete(known)
    }
  }
  sites.set(sessionId, folders)
  savePublishedFolders()
}

/** Called with a conversation whose published sites changed, or with undefined when any conversation's may have. */
type PublishedListener = (sessionId: string | undefined) => void

const publishedListeners = new Set<PublishedListener>()

/**
 * Follow changes of published sites the Host reports, such as a publish on another device of the account.
 * @param listener - called after the known published sites are updated.
 * @returns the disposer that stops the calls.
 */
export function watchPublished(listener: PublishedListener): () => void {
  publishedListeners.add(listener)
  return () => { publishedListeners.delete(listener) }
}

/**
 * Take the Host's current list of a conversation's published sites, in place of what was known of them.
 * @param sessionId - the conversation.
 * @param folders - the folders whose sites are published, as the Host files them.
 */
export function takePublishedSites(sessionId: string, folders: readonly string[]): void {
  publishedFolders().set(sessionId, new Set(folders))
  savePublishedFolders()
  for (const listener of publishedListeners) listener(sessionId)
}

/** Have every open page ask the Host again: the connection was lost, so reports of changes may have been missed. */
export function recheckPublished(): void {
  for (const listener of publishedListeners) listener(undefined)
}

/**
 * Whether a page's site actions can show before the Host has answered for that page.
 * @returns false once the Host has said it serves no sites.
 */
export function mayServeSites(): boolean {
  return sitesServed
}

/** Format of the stored record of known site pages; a record of another format is ignored. */
const KNOWN_FORMAT = 1

/** Site pages kept at most; the ones opened longest ago are dropped first. */
const KNOWN_KEPT = 200

/** The storage key of the signed-in account's known site pages; one shared record where nobody is signed in. */
function knownStorageKey(): string {
  const reader = (globalThis as { __AVN_AEVEN_READER__?: { readonly userId?: string } }).__AVN_AEVEN_READER__
  return `aeven.preview-sites.${reader?.userId ?? 'local'}`
}

/** One page among the known and the awaited: its conversation and path. */
function pageKey(sessionId: string, path: string): string {
  return `${sessionId}\u0000${path}`
}

/** The known site pages, least recently opened first; read from the browser's storage on first use. */
let knownPages: Map<string, KnownSitePage> | undefined

/** The known site pages of the signed-in account. */
function known(): Map<string, KnownSitePage> {
  if (knownPages !== undefined) return knownPages
  knownPages = new Map()
  try {
    const stored = JSON.parse(localStorage.getItem(knownStorageKey()) ?? 'null') as { format?: unknown; pages?: unknown } | null
    if (stored?.format === KNOWN_FORMAT && Array.isArray(stored.pages)) {
      for (const entry of stored.pages as unknown[]) {
        const [key, value] = Array.isArray(entry) ? entry as unknown[] : []
        const page = knownPageOf(value)
        if (typeof key === 'string' && page !== undefined) knownPages.set(key, page)
      }
    }
  } catch {
    // A browser that refuses storage, or a record that is not JSON, keeps nothing: every page waits for the Host.
  }
  return knownPages
}

/** Write the known site pages to the browser's storage. */
function writeKnown(pages: Map<string, KnownSitePage>): void {
  try {
    localStorage.setItem(knownStorageKey(), JSON.stringify({ format: KNOWN_FORMAT, pages: [...pages] }))
  } catch {
    // A browser that refuses storage, or has no room, keeps the pages for this visit only.
  }
}

/**
 * A page's site as the Host last answered for it in this browser, so the page is framed before the Host answers
 * again.
 * @param sessionId - the conversation whose workspace holds the page.
 * @param path - the page's path.
 * @returns the page without a grant, or undefined for a page the Host has not answered for, or last refused.
 */
export function knownSitePage(sessionId: string, path: string): KnownSitePage | undefined {
  return known().get(pageKey(sessionId, path))
}

/** Keep a Host answer for a page as its known site page. */
function rememberSitePage(sessionId: string, path: string, page: SitePage): void {
  const pages = known()
  const key = pageKey(sessionId, path)
  // The page moves to the end, as the one opened last.
  pages.delete(key)
  pages.set(key, knownPageOf(page) ?? page)
  for (const oldest of pages.keys()) {
    if (pages.size <= KNOWN_KEPT) break
    pages.delete(oldest)
  }
  writeKnown(pages)
}

/** Whether the Host starts apps ahead; false once it answered that it has no such route. */
let startsAhead = true

/**
 * Have the Host start the dev server of the app a conversation's reader opened last in this browser, as the
 * conversation opens, so the app's page finds it running. The Host starts none for an app it shows from a build. A
 * conversation with no known app, and a Host that serves no sites or starts no dev servers, ask nothing.
 * @param sessionId - the conversation that opens.
 */
export function startAppAhead(sessionId: string): void {
  if (!sitesServed || !startsAhead) return
  const prefix = pageKey(sessionId, '')
  let path: string | undefined
  // The pages are kept least recently opened first, so the last app found is the one opened last.
  for (const [key, page] of known()) if (page.app && key.startsWith(prefix)) path = key.slice(prefix.length)
  if (path === undefined) return
  void post('api/app-preview/ahead', sessionId, path).then((response) => {
    if (response.status === 404 && response.headers.get('Content-Type')?.includes('json') !== true) startsAhead = false
  }, () => {
    // A network failure: the app's page starts its dev server itself when it opens.
  })
}

/**
 * Drop what the browser keeps about a page's site, and a request made ahead for it: the page then waits for the
 * Host's answer the next time it opens.
 * @param sessionId - the conversation whose workspace holds the page.
 * @param path - the page's path.
 */
export function forgetSitePage(sessionId: string, path: string): void {
  const key = pageKey(sessionId, path)
  ahead.delete(key)
  const pages = known()
  if (pages.delete(key)) writeKnown(pages)
}

/**
 * How long after it was asked for a Host answer's grant is handed to a frame. A grant is single-use and the Host
 * lets it lapse, so a frame that asks later gets a grant of its own.
 */
export const GRANT_PROMPT_MS = 10_000

/** Answers asked for ahead of a page's viewer, each taken once. */
const ahead = new Map<string, { readonly at: number; readonly answer: Promise<SitePage | null | undefined> }>()

/**
 * Ask the Host for a page's site once.
 * @returns the page; null when the Host answered that it serves no site for this file; undefined when the request
 * failed or was aborted.
 */
async function requestSitePage(sessionId: string, path: string, signal?: AbortSignal): Promise<SitePage | null | undefined> {
  try {
    const response = await post('api/app-preview', sessionId, path, signal)
    // A Host that serves no sites has no such route, and says so once for every page.
    if (response.status === 404 && response.headers.get('Content-Type')?.includes('json') !== true) sitesServed = false
    if (!response.ok) return response.status === 404 ? null : undefined
    return sitePageOf(await response.json())
  } catch {
    // A network failure, an abort, or a Host whose answer is not JSON: no site to show.
    return undefined
  }
}

/**
 * Whether a path names a page a preview site may serve, by its extension.
 * @param path - a file's path.
 * @returns true for an HTML file.
 */
export function isSitePagePath(path: string): boolean {
  return /\.html?$/iu.test(path)
}

/**
 * Ask the Host for a page's site ahead of the page's viewer, as soon as another surface asks for the file, so the
 * answer is on its way while the viewer mounts. The next {@link openSitePage} for the page takes the answer.
 * @param sessionId - the conversation whose workspace holds the page.
 * @param path - the page's path.
 */
export function prepareSitePage(sessionId: string, path: string): void {
  if (!sitesServed || !isSitePagePath(path)) return
  const key = pageKey(sessionId, path)
  const asked = ahead.get(key)
  if (asked !== undefined && Date.now() - asked.at < GRANT_PROMPT_MS) return
  ahead.set(key, { at: Date.now(), answer: requestSitePage(sessionId, path) })
}

/**
 * Whether the Host serves a page on the conversation's preview site, such as a page whose folder another device of
 * the account holds and this Host has a kept copy of. The answer is the one {@link prepareSitePage} asked for, which
 * the next {@link openSitePage} for the page takes.
 * @param sessionId - the conversation whose workspace holds the page.
 * @param path - the page's path.
 * @returns true when the Host answered with a site page; false for a file that is not a page, a Host that serves no
 * site for it, and a failed request.
 */
export async function sitePageServed(sessionId: string, path: string): Promise<boolean> {
  prepareSitePage(sessionId, path)
  const answer = await ahead.get(pageKey(sessionId, path))?.answer
  return answer !== undefined && answer !== null
}

/**
 * Ask the Host for a workspace page's address on the conversation's preview site, with a fresh grant. An answer
 * {@link prepareSitePage} asked for moments ago is taken instead of asking again. The answer becomes the page's
 * known site page; a Host that serves no site for the file ends the one kept.
 * @param sessionId - the conversation whose workspace holds the page.
 * @param path - the page's workspace-relative path.
 * @param signal - aborts the request.
 * @returns the page; null when the Host serves no site for the file, as for one outside the workspace or not on the
 * Host; undefined when the request failed or was aborted, which says nothing about the page.
 */
export async function openSitePage(sessionId: string, path: string, signal: AbortSignal): Promise<SitePage | null | undefined> {
  const key = pageKey(sessionId, path)
  const asked = ahead.get(key)
  ahead.delete(key)
  let answer = asked === undefined || Date.now() - asked.at >= GRANT_PROMPT_MS ? undefined : await asked.answer
  // An answer that took too long to arrive may hold a lapsed grant, and a failed one says nothing.
  if (asked === undefined || answer === undefined || Date.now() - asked.at >= GRANT_PROMPT_MS) {
    if (signal.aborted) return undefined
    answer = await requestSitePage(sessionId, path, signal)
  }
  if (signal.aborted) return undefined
  if (answer === null) forgetSitePage(sessionId, path)
  else if (answer !== undefined) rememberSitePage(sessionId, path, answer)
  return answer
}

/** The wait before the first repeat of a failed request, doubled for each further one up to {@link SITE_RETRY_MAX_MS}. */
const SITE_RETRY_MS = 500

/** The longest wait between two repeats of a failed request. */
const SITE_RETRY_MAX_MS = 5_000

/**
 * Ask the Host for a page's site until it answers. A request a phone's network dropped, or one made while the app
 * restarts, is made again, so the page gets its site and its Publish button without a visit.
 * @param sessionId - the conversation whose workspace holds the page.
 * @param path - the page's workspace-relative path.
 * @param signal - ends the asking.
 * @param onFailed - called after each failed request.
 * @returns the page, null when the Host serves no site for the file, or undefined once aborted.
 */
export async function answeredSitePage(
  sessionId: string, path: string, signal: AbortSignal, onFailed: () => void = () => {},
): Promise<SitePage | null | undefined> {
  for (let wait = SITE_RETRY_MS; !signal.aborted; wait = Math.min(wait * 2, SITE_RETRY_MAX_MS)) {
    const answer = await openSitePage(sessionId, path, signal)
    if (answer !== undefined) return answer
    if (readAborted(signal)) return undefined
    onFailed()
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, wait)
      signal.addEventListener('abort', () => { clearTimeout(timer); resolve() }, { once: true })
    })
  }
  return undefined
}

/** Whether a signal is aborted, read through a call: a check before an await does not hold after it. */
function readAborted(signal: AbortSignal): boolean {
  return signal.aborted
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
 * Save the source of a page's folder through the browser, as the zip the Host makes of it: the folder's files without
 * entries whose names start with a dot, `node_modules` or an app's build.
 * @param sessionId - the conversation whose workspace holds the page.
 * @param path - the page's path.
 * @returns whether the archive was saved; false when the Host refused it, such as for a folder past its size limit.
 */
export async function downloadSiteSource(sessionId: string, path: string): Promise<boolean> {
  return await saveAnswer(await post('api/app-preview/source', sessionId, path), 'source.zip')
}

/** Save an answered file under the name its answer gives; false for an answer that holds none. */
async function saveAnswer(response: Response, fallback: string): Promise<boolean> {
  if (!response.ok) return false
  const disposition = response.headers.get('content-disposition') ?? ''
  const encoded = /filename\*=UTF-8''([^;]+)/.exec(disposition)?.[1]
  const name = encoded === undefined ? /filename="([^"]+)"/.exec(disposition)?.[1] ?? fallback : decodeURIComponent(encoded)
  const url = URL.createObjectURL(await response.blob())
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.rel = 'noopener'
  link.click()
  // The browser has taken the bytes once the save starts; the URL is kept a while for a slow save dialog.
  setTimeout(() => { URL.revokeObjectURL(url) }, 60_000)
  return true
}

/** One earlier version of a site's folder, as the Host kept it before a change. */
export interface SiteVersion {
  readonly version: string
  /** When the change after it began, in epoch milliseconds. */
  readonly at: number
  /** Who made that change: the agent's turn, or the reader's restore. */
  readonly by: 'agent' | 'editor'
}

/** One text file an earlier version of a site's folder holds otherwise than the folder now. */
export interface SiteVersionChange {
  /** The file's place in the folder. */
  readonly place: string
  /** Its text in the version; null when the version does not hold it. */
  readonly before: string | null
  /** Its text now; null when the folder no longer holds it. */
  readonly now: string | null
}

/**
 * List the earlier versions the Host kept of a page's folder, newest first.
 * @param sessionId - the conversation whose workspace holds the page.
 * @param path - the page's path.
 * @param signal - aborts the request.
 * @returns the versions, or undefined when this Host keeps none or the request fails.
 */
export async function siteVersions(sessionId: string, path: string, signal: AbortSignal): Promise<readonly SiteVersion[] | undefined> {
  const response = await post('api/app-preview/versions', sessionId, path, signal)
  if (!response.ok) return undefined
  const answer = await response.json() as { available?: unknown; entries?: unknown } | null
  return answer?.available === true && Array.isArray(answer.entries) ? answer.entries as SiteVersion[] : undefined
}

/**
 * Read what an earlier version of a page's folder holds otherwise than the folder now, in its text files.
 * @param sessionId - the conversation whose workspace holds the page.
 * @param path - the page's path.
 * @param version - the version, as {@link siteVersions} lists it.
 * @param signal - aborts the request.
 * @returns the changed text files, or undefined when the request fails.
 */
export async function siteVersionChanges(
  sessionId: string, path: string, version: string, signal: AbortSignal,
): Promise<readonly SiteVersionChange[] | undefined> {
  const response = await post('api/app-preview/versions/changes', sessionId, path, signal, { version })
  if (!response.ok) return undefined
  const files = (await response.json() as { files?: unknown } | null)?.files
  return Array.isArray(files) ? files as SiteVersionChange[] : undefined
}

/**
 * Put a page's folder back as an earlier version holds it; the folder as it was stays an earlier version.
 * @param sessionId - the conversation whose workspace holds the page.
 * @param path - the page's path.
 * @param version - the version, as {@link siteVersions} lists it.
 * @returns whether the Host restored it.
 */
export async function restoreSiteVersion(sessionId: string, path: string, version: string): Promise<boolean> {
  return (await post('api/app-preview/versions/restore', sessionId, path, undefined, { version })).ok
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
 * A window that hands every new window to its own opener, as the desktop app does, returns no tab; the page's address
 * then goes to that opener once the Host has answered.
 * @param sessionId - the conversation whose workspace holds the page.
 * @param path - the page's path.
 * @returns whether the Host serves a site for the page.
 */
export async function openSiteTab(sessionId: string, path: string): Promise<boolean> {
  const opened = window.open('', '_blank')
  if (opened !== null) opened.opener = null
  const page = await openSitePage(sessionId, path, new AbortController().signal)
  if (page === undefined || page === null) {
    opened?.close()
    return false
  }
  const address = `${page.url}${GRANT_FRAGMENT}${page.grant}`
  // A browser that refuses the tab, such as one blocking pop-ups, refuses this one too and leaves the page alone.
  if (opened === null) window.open(address, '_blank', 'noopener,noreferrer')
  else opened.location.replace(address)
  return true
}
