/**
 * A conversation's workspace as a private web site on its own origin, for the Files pane's page preview.
 *
 * Each conversation gets one site name, and the site's origin is that name in the configured address, such as
 * `https://olivier-white-3f9a1c2e.aeven.app`. The site's root is the conversation's workspace root, so the page
 * at `cv/cv.html` has the address `/cv/cv.html`, and relative and rooted references resolve as they do on disk. A
 * page there is an ordinary web page: it has storage, history and same-origin requests, which the opaque-origin
 * frame of the inlined preview does not.
 *
 * Only the conversation's owner reads the site, and only through the app:
 *
 * 1. The app, signed in, posts the conversation and a page to `/api/app-preview`. The Host checks the conversation
 *    belongs to the caller and answers the site's origin, the page's address and a grant: one use, short-lived.
 * 2. The app frames the address. Without a credential the site answers its entry document, which asks the app for
 *    a grant over `postMessage` and hands it to a service worker of the site's origin. The worker states the grant
 *    on the page load that follows, and the Host answers that load with the page and the credential the grant bought.
 * 3. The service worker states the credential in a request header on every request of that origin, and the Host
 *    serves the workspace's files to requests that carry it, resolved as the owner under the read rules of
 *    `/api/workspace-file`.
 *
 * The site sets no cookie where there are service workers, since a browser may refuse one to a frame of another site.
 * A browser without them, such as an iPhone app's web view, gets the credential as a cookie no script can read, which
 * counts only on requests the site's own pages or the reader make. The site's address alone opens
 * nothing: any request without a valid credential gets the same `404` as a name that was never assigned. Grants are
 * held in memory. Credentials are too unless `credentialsFile` names a file to keep them in, under a hash of each
 * token: without it a Host restart ends every credential and the entry document obtains a new one.
 *
 * The owner can publish a site: `POST /api/app-preview/publish` copies the folder of the page they publish from,
 * and from then on the site answers everyone with that copy for addresses inside the folder, while a request that
 * carries the owner's credential still reads the workspace. Publishing again replaces the copy whole;
 * `POST /api/app-preview/unpublish` removes it, and `POST /api/app-preview/unpublish-session` removes the copies of
 * every site of one conversation. Entries whose names start with a dot are left out of a copy.
 *
 * A page's script can read the credential its origin holds. The credential opens only the files that script could
 * already request, for as long as the credential lasts.
 * @module @aeven/host-app-preview
 */
import { createHash, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { createReadStream } from 'node:fs'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { basename, dirname, isAbsolute, join, normalize, relative, sep } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { setTimeout as sleep } from 'node:timers/promises'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent, PreStepDecision } from '@aeven/agent'
import z from '@deepseek-ai/schemastery'
import mime from 'mime-types'
import type {} from '@aeven/aeven-folder-sync'
import type {} from '@aeven/api-session-controller'
import { matchesEtag } from '@aeven/api-workspace-files'
import type {} from '@aeven/session-persistence'
import type {} from '@aeven/client-connection'
import { conflictOriginal, type FileSyncFolderId } from '@aeven/file-sync'
import type {} from '@aeven/session-handoff'
import { accountNow } from '@aeven/sync'
import type { FsInfo, FsTarget } from '@aeven/fs'
import type {} from '@aeven/host-webserver'
import type {} from '@aeven/sandbox'
import type { SubprocessRuntime } from '@aeven/subprocess'
import type { User } from '@aeven/identity-user'
import { brandString } from '@aeven/brand'
import { assertNever } from '@aeven/util-values'
import { credentialKey, credentialRef } from '@aeven/credentials'
import type { DeviceHostId, DeviceId, DeviceSession } from '@aeven/device'
import { openNativeUrlApplication } from '@aeven/native-command'
import { sessionDirectory, sessionWorkspaceRoot } from '@aeven/working-directory'
import type { Session, SessionHeader, SessionId } from '@aeven/session'
import { AppDatabases, appFolder, registerAppDatabaseTool, type AppSite, type AppTransferredSite } from './database.ts'
import { registerPhoneAppTool, type PhoneBuildAnswer } from './phone-app-tool.ts'
import { registerAppPublishTool } from './publish-tool.ts'
import { ServedPhoneBuilds, type ServedPhoneApp, type ServedPhoneBuildState } from './served-phone-builds.ts'
import { zipStream } from './source-zip.ts'
import { AppVersions, VersionContentMissingError, type AppVersionFile, type AppVersionId } from './versions.ts'
import { BUILD_OUTPUTS, DevServers, LOCKFILES, devProjectOf, type DevProject, type DevServerLoan } from './dev-server.ts'
import { SiteDirectory, type DirectoryRefusal, type PreparedFile, type PublishFile, type SiteInvite } from './directory.ts'
import { SITE_NAME, SiteNames, type AdoptedSite, type PublishedSite, type SiteRecord } from './names.ts'
import { PageCopies, type PublishRequest } from './page-copies.ts'
import { COPY_CONCURRENCY, FILE_CONCURRENCY, mapBounded } from './bounded.ts'
import { BuildPages, currentBuild, type CurrentBuild } from './current-build.ts'
import { PhoneDevices, type PhoneOpenResult } from './phone-devices.ts'
import { PublishedCopies } from './published.ts'
import { SiteDocuments } from './site-documents.ts'
import type {} from './types.ts'
import { expoAddress, pageAddress, ROUTE_SOURCES, routesIn, sortedAddresses } from './routes.ts'
import { credentialIn, holdsText, PublishCredentialError } from './credentials.ts'
import { KeptCredentials, type Pass } from './kept-credentials.ts'
import { importMapsIn, isLeftOut, referencesIn, resolveReference, TRACED } from './trace.ts'
import {
  CREDENTIAL_COOKIE, CREDENTIAL_HEADER, GRANT_HEADER,
  ENTER_PATH, GRANT_FRAGMENT, GRANT_PATH, NAVIGATION_HEADER, PAGE_SCRIPT_PATH, PAGE_SCRIPT_VERSION, PAGE_TAG_HEADER,
  FOLLOW_PATH, PHONE_APP_PREFIX, WORKER_PATH,
  entryDocument, followScript, pageScript, withFollowScript, withPageScript, workerScript,
} from './pages.ts'
import { AppStoreUnreachableError, type AppStoreKey } from './app-store.ts'
import { PhoneBuilds, type UploadKey } from './phone-builds.ts'
import { changeListing, diskFiles, ensureIdentifier, ListingError, readListing, type AppFiles } from './phone-listing.ts'
import { PhoneStore, type StoreApp } from './phone-store.ts'
import { PHONE_PAGE_VERSION, PHONE_PICTURE, withPhonePage, type PhonePicture } from './phone-page.ts'

export { CHANNEL } from './pages.ts'
export type { DevProject, DevServerLoan } from './dev-server.ts'
export type { PhoneOpenRefusal, PhoneOpenResult } from './phone-devices.ts'
export type { PhonePicture } from './phone-page.ts'

/** A page that is the `index.html` of a dev-server project on this machine's disk, such as a Vite, TanStack or Expo app. */
export interface AppProject {
  /** The project and how its scripts run; its `root` is the page's folder. */
  readonly dev: DevProject
  /** The project's last build: the first of the build outputs that holds an `index.html`, or undefined before any build. */
  readonly built: { readonly page: string; readonly mtimeMs: number; readonly size: number } | undefined
  /** For a phone app, how its picture is taken; absent for any other app. */
  readonly phone?: PhonePicture
}

/**
 * The projects of pages on this machine's disk, and whether a page's site is published, for a reader outside the
 * preview such as the card pictures and the Created list.
 */
export interface AppProjects {
  /**
   * The project a page is the source page or the built page of.
   * @param page - the absolute path of a page on this machine's disk.
   * @returns the project, or undefined for a page that is not the `index.html` of a folder whose `package.json`
   * makes it a dev-server project, one of Vite or of Expo, nor of that project's build.
   */
  projectAt(page: string): Promise<AppProject | undefined>
  /**
   * Borrow the project's dev server, starting it when none runs; the caller releases it once done.
   * @param project - a project {@link AppProjects.projectAt} answered.
   * @returns the loan, or undefined on a Host without dev servers or when the server could not start.
   */
  lend(project: AppProject): Promise<DevServerLoan | undefined>
  /**
   * Open a phone app made in a conversation on a device the conversation holds, from the dev server its preview runs
   * on, which keeps running while the device stays open.
   * @param session - the conversation.
   * @param app - the app's folder as the model wrote it.
   * @param device - the conversation's open device.
   * @param signal - stops waiting for the app to open.
   * @returns whether the app opened, or why not.
   */
  openOnDevice(session: Session, app: string, device: DeviceSession, signal: AbortSignal): Promise<PhoneOpenResult>
  /**
   * Have a phone app's dev server compile its code for a platform while the device to show it starts. Never rejects: the
   * device asks for the code itself where this fails.
   * @param session - the conversation whose workspace holds the app.
   * @param app - the app's folder, as {@link AppProjects.openOnDevice} takes it.
   * @param platform - the device's platform.
   * @param signal - ends the work, such as when the device does not open.
   */
  compileForDevice(session: Session, app: string, platform: DeviceSession['platform'], signal: AbortSignal): Promise<void>
  /**
   * Whether a page's site has a published copy, read from the site registry in memory.
   * @param sessionId - the conversation whose workspace holds the page.
   * @param paths - the page's path in each form a site may have been opened under: relative to the workspace, or
   * absolute.
   * @returns true when the site of the folder named by any of the paths is published.
   */
  published(sessionId: SessionId, paths: readonly string[]): boolean
  /**
   * Public URL of a page's published copy, read from the site registry in memory.
   * @param sessionId - the conversation whose workspace holds the page.
   * @param paths - the page's path in each form a site may have been opened under, as for {@link AppProjects.published}.
   * @returns the published site's URL, or undefined when none of `paths` is published.
   */
  publishedUrl?(sessionId: SessionId, paths: readonly string[]): string | undefined
  /**
   * Keep a copy of a page's folder for the account's other devices, as the acting user: every file a preview of the
   * folder loads, including the files of {@link Config.leftOutFolders} its pages, scripts and stylesheets reference.
   * It runs in the background, one copy of a folder at a time, and a failure is logged. Nothing is kept on a Host
   * without {@link Config.keepCopies}, for a page this Host does not hold, or without an owner.
   * @param sessionId - the conversation whose workspace holds the page.
   * @param path - the page's path, relative to the workspace or absolute.
   * @param owner - the account the conversation belongs to.
   * @param stamp - a value that changes when the folder's files may have; a folder already kept under the same
   * stamp since this Host started is not read again. Absent, the folder is read.
   */
  keepCopy(sessionId: SessionId, path: string, owner: string | undefined, stamp?: string): void
  /**
   * Put a page's app online for a share link, as the caller: built and sent as a publish is, under a site of its own
   * whose name is derived from the account, conversation, and folder, so sharing the page again replaces that copy.
   * The page's own site, name, and published copy stay as they are. A page whose folder this Host does not hold is
   * sent from the copy another device of the account kept of it, as its preview here is served from that copy.
   * @param sessionId - the conversation whose workspace holds the page.
   * @param path - the page's path, relative to the workspace or absolute.
   * @param account - the account the share link is filed under.
   * @param signal - aborts the build and the transfer.
   * @returns the running app's address, or why it could not be put online.
   */
  shareSite(sessionId: SessionId, path: string, account: string, signal: AbortSignal): Promise<SharedSiteResult>
  /**
   * Find a page that has no file at its own path on this Host: in the copy another device of the caller's account kept
   * of its folder, such as one made in a folder of the desktop that file sync does not carry, or, for an app with no
   * page file, such as a phone app, in its build.
   * @param sessionId - the conversation the page belongs to.
   * @param path - the page's path, relative to the workspace or absolute.
   * @param account - the caller's account.
   * @param signal - aborts the lookup.
   * @returns the page's size and a reader of its bytes, or undefined when neither a copy the caller may read nor a
   * project held here has it.
   */
  keptPage(sessionId: SessionId, path: string, account: string, signal: AbortSignal): Promise<KeptPage | undefined>
}

/** A page with no file at its own path, as a kept copy of its folder or its project's build holds it. */
export interface KeptPage {
  /** Size in bytes; 0 for a project held here that has yet to be built. */
  readonly size: number
  /** Reads the bytes; it throws while they have yet to arrive on this Host, or while the project is not built. */
  readonly read: () => Promise<Uint8Array>
}

/** A page's app put online for a share link, or why it was not. */
export type SharedSiteResult =
  | { readonly url: string }
  | { readonly refused: 'signed-out' | 'not-found' | 'too-large' | 'holds-credential' | 'build-failed' | 'unavailable' }

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** The dev-server projects of pages on this machine's disk. */
    appProjects: AppProjects
  }
}

/** Cordis plugin name. */
export const name = 'app-preview'

/** The site is served by the web server, opened through the API channel, and read through the workspace file service. */
export const inject = ['webServer', 'connection', 'workspaceFiles', 'fs']

/** Deployment settings. */
export interface Config {
  /**
   * The address of a site, with `{name}` where the site's name goes, such as `https://{name}.aeven.app`. The name
   * must be the first label of the host or end it after a prefix that ends in `--`, such as
   * `https://p--{name}.aeven.app`, which keeps these hosts apart from other sites on the same domain because no site
   * name contains `--`. Every such host must reach this Host's web server.
   */
  readonly origin: string
  /** Origins that may frame a site, such as `https://chat.aeven.io`; empty lets any page frame it. */
  readonly frameAncestors: string[]
  /** Absolute path of the file that keeps each conversation's site name. */
  readonly registryFile: string
  /** How long a grant can be exchanged for a credential, in milliseconds. */
  readonly grantTtlMs: number
  /**
   * How long a credential opens its site after its last renewal, in milliseconds. Use renews it, so it lapses only
   * once its reader stayed away this long.
   */
  readonly credentialTtlMs: number
  /** The least time between two renewals of one credential, in milliseconds; it bounds how often `credentialsFile` is written. */
  readonly credentialRenewEveryMs: number
  /**
   * Absolute path of the file that keeps the credentials across a restart, each under a hash of its token. Absent, a
   * restart ends every credential, and each reader's next opening passes the entry document.
   */
  readonly credentialsFile?: string
  /** Inclusive byte cap on one served file; a larger file is refused with `413`. */
  readonly maxFileBytes: number
  /** Absolute path of the directory that holds the published copies; a static file server may serve it. */
  readonly publishDir: string
  /** Inclusive byte cap on one published copy; a larger folder is not published. */
  readonly maxPublishBytes: number
  /** Most files one published copy holds; a folder with more is not published. */
  readonly maxPublishFiles: number
  /**
   * Origin of the Aeven API that holds site names across Hosts and the people an owner invited, such as
   * `https://aeven.io/api`. Absent, names are unique on this Host only and nobody can be invited.
   */
  readonly apiUrl?: string
  /** Name of the credential that holds an account's Aeven access token. */
  readonly credentialRef: string
  /** Budget for one call to the Aeven API, in milliseconds. */
  readonly apiTimeoutMs: number
  /** Budget for sending one file of a publish to the Aeven API, in milliseconds. */
  readonly apiUploadTimeoutMs: number
  /**
   * Budget for one `app_database` call to the Aeven API, in milliseconds; it covers the longest migration the API lets
   * an app database's owner run.
   */
  readonly databaseTimeoutMs: number
  /**
   * The public address of a published site, with `{name}` where the name goes, such as `https://{name}.aeven.app`;
   * absent, it is `origin`. With `apiUrl`, the Aeven API holds and serves the published copies at this address.
   */
  readonly publicOrigin?: string
  /** How long an invited reader's credential opens a site, in milliseconds; it bounds how long a withdrawn reader stays in. */
  readonly visitorCredentialTtlMs: number
  /**
   * Origin of the app an invited reader signs in to, such as `https://chat.aeven.io`: invitation mails and copied
   * links lead there, and the Aeven API must list it in `sites.linkOrigins`. Absent, it is the origin of the app that
   * asked, which suits a Host the app reaches at its public address; a desktop Host, which the app reaches on
   * loopback, sets it.
   */
  readonly appUrl?: string
  /**
   * Names of folders a publish leaves out, such as `node_modules`, apart from the files the site's pages, scripts and
   * stylesheets reference, and what those reference in turn.
   */
  readonly leftOutFolders: string[]
  /** Files of a publish sent to the Aeven API at once. */
  readonly uploadConcurrency: number
  /**
   * Whether a site whose folder holds a Vite project, such as a TanStack one, or an Expo project previews through the
   * project's own dev script and publishes what its `build` script writes. The scripts run as this Host's user, through the
   * subprocess service, so only a Host whose workspaces belong to that user turns it on.
   */
  readonly devServers: boolean
  /** How long a dev server may take to print the address it answers at, in milliseconds. */
  readonly devServerStartTimeoutMs: number
  /**
   * How long installing a phone app's packages may take, in milliseconds, when it opens on a device and its folder
   * holds none, such as an app made on another device.
   */
  readonly installTimeoutMs: number
  /**
   * How long a dev server keeps running with no preview connected and no request, in milliseconds; an app opened again
   * within it shows without waiting for a start.
   */
  readonly devServerIdleMs: number
  /** Most dev servers kept running with no preview connected; the least recently used stop first. */
  readonly maxIdleDevServers: number
  /** How long a stopped dev server or build has between SIGTERM and SIGKILL, in milliseconds. */
  readonly devServerGraceMs: number
  /** Most bytes of a dev server's or build's output kept for the log entry of its failure. */
  readonly devServerOutputBytes: number
  /**
   * Most source files read to tell whether an app's last build in `dist` is newer than its source. Such an app shows
   * that build, and its dev server starts at the first change to its source; an app with more files, one whose page
   * needs its server, and with 0 every app, starts its dev server as it opens.
   */
  readonly currentBuildFiles: number
  /**
   * Absolute directory Expo's dev servers and builds keep their compiled files in. Absent, Expo keeps them in the
   * system's folder for temporary files, which the system clears.
   */
  readonly devCacheDir?: string
  /** Most bytes kept there; past it the least recently used files go once no Expo dev server runs. */
  readonly devCacheBytes: number
  /**
   * How long a phone app may take to open on a simulator or emulator, in milliseconds; the first one on a device
   * downloads Expo Go to it.
   */
  readonly phoneOpenTimeoutMs: number
  /**
   * Absolute path of the directory that holds phone apps' Android builds, one native project per app. Absent, this Host
   * builds none. Needs `devServers`.
   */
  readonly phoneBuildsDir?: string
  /** How long one Android build may take, in milliseconds; the first one on a computer downloads Android's libraries. */
  readonly phoneBuildTimeoutMs: number
  /** How long a phone can download a finished Android build from this computer, in milliseconds. */
  readonly phoneDownloadMs: number
  /** Processor types an Android build runs on, as Android names them; each adds to the build's time and size. */
  readonly androidArchitectures: string[]
  /**
   * Program and arguments that make the Android file of the phone app in the current folder, with the file's place
   * added as the last argument. It runs in the jail of the account that asks. Empty, a Host with `serveBuilds` makes
   * none. Needs `serveBuilds` and `phoneFilesDir`.
   */
  readonly phoneFileCommand: string[]
  /** Absolute path of the directory that holds the files `phoneFileCommand` made while they can be downloaded. */
  readonly phoneFilesDir?: string
  /** Most bytes of such a file. */
  readonly maxPhoneFileBytes: number
  /**
   * Whether `POST /api/app-preview/open-in` opens a page's preview address in a browser of this Host's desktop, for
   * the Files pane's Open with menu. Only a Host whose desktop is the reader's own turns it on.
   */
  readonly openInApplications: boolean
  /** Most files read for the addresses the path pill lists: an app's source files, or a plain site's pages. */
  readonly routeScanFiles: number
  /**
   * Whether a site whose folder holds a Vite or Expo project serves what the project's build last wrote, on a Host that runs
   * no dev server: the first of the build outputs that holds an `index.html`, with that page answering every page
   * request that names no file, and a publish copies it without building. The project's own commands build it, such
   * as the agent's in a sandbox. Exclusive with `devServers`.
   */
  readonly serveBuilds: boolean
  /**
   * Absolute path of the directory that holds each account's kept copies of page folders, one folder per account
   * that file sync shares with the account's other devices. A site whose folder this Host does not hold is served
   * from its copy. Absent, no copy is kept or read.
   */
  readonly copiesDir?: string
  /**
   * Whether this Host keeps a copy of a page's folder when the page is opened or listed here, when a turn of its
   * conversation ends, and when the Files pane changes a file in it; it then also publishes the folders other devices
   * ask it to. A Host whose workspaces are another device's folders, such as a hosted one, only reads copies. Needs
   * `copiesDir`.
   */
  readonly keepCopies: boolean
  /**
   * How long a Host that does not hold a page's folder waits for the device that holds it to start a publish it asked
   * for, in milliseconds. A page published as files is then published from its copy; a project's publish fails.
   */
  readonly forwardAckMs: number
  /**
   * Longest a publish waits for what the account's other devices have already sent, such as that one of them just
   * changed the page, before it goes on with what is here.
   */
  readonly receiveMs: number
  /** How long a Host waits for a publish another device started for it to end, in milliseconds. */
  readonly forwardTimeoutMs: number
  /** How often a Host waiting on another device's publish reads its answer, in milliseconds. */
  readonly forwardPollMs: number
  /** How often a Host that keeps copies looks for publish requests of the folders it holds, in milliseconds. */
  readonly requestPollMs: number
  /**
   * Absolute path of the directory that holds earlier versions of each site's folder: its files as each turn of the
   * agent found them, which Earlier versions lists and puts back. Absent, no version is kept.
   */
  readonly versionsDir?: string
  /** Versions kept per site; the oldest go first. */
  readonly maxVersions: number
}

/** Loader validation for the deployment settings. */
export const Config: z<Config> = z.object({
  origin: z.string().required(),
  frameAncestors: z.array(z.string()).default([]),
  registryFile: z.string().required(),
  grantTtlMs: z.natural().min(1).default(60_000),
  credentialTtlMs: z.natural().min(1).default(12 * 60 * 60 * 1000),
  credentialRenewEveryMs: z.natural().min(1).default(60 * 60 * 1000),
  credentialsFile: z.string(),
  maxFileBytes: z.natural().min(1).default(64 * 1024 * 1024),
  publishDir: z.string().required(),
  maxPublishBytes: z.natural().min(1).default(256 * 1024 * 1024),
  maxPublishFiles: z.natural().min(1).default(5000),
  apiUrl: z.string(),
  credentialRef: z.string().default('AEVEN_TOKEN'),
  apiTimeoutMs: z.natural().min(1).default(20_000),
  apiUploadTimeoutMs: z.natural().min(1).default(5 * 60 * 1000),
  databaseTimeoutMs: z.natural().min(1).default(90_000),
  publicOrigin: z.string(),
  visitorCredentialTtlMs: z.natural().min(1).default(60 * 60 * 1000),
  appUrl: z.string(),
  leftOutFolders: z.array(z.string()).default(['node_modules']),
  uploadConcurrency: z.natural().min(1).default(8),
  devServers: z.boolean().default(false),
  devServerStartTimeoutMs: z.natural().min(1).default(120_000),
  installTimeoutMs: z.natural().min(1).default(5 * 60 * 1000),
  devServerIdleMs: z.natural().min(1).default(15_000),
  maxIdleDevServers: z.natural().min(1).default(2),
  devServerGraceMs: z.natural().min(1).default(3_000),
  devServerOutputBytes: z.natural().min(1).default(16 * 1024),
  currentBuildFiles: z.natural().default(5000),
  devCacheDir: z.string(),
  devCacheBytes: z.natural().min(1).default(512 * 1024 * 1024),
  phoneOpenTimeoutMs: z.natural().min(1).default(5 * 60 * 1000),
  phoneBuildsDir: z.string(),
  phoneFileCommand: z.array(z.string()).default([]),
  phoneFilesDir: z.string(),
  maxPhoneFileBytes: z.natural().min(1).default(200 * 1024 * 1024),
  phoneBuildTimeoutMs: z.natural().min(1).default(45 * 60 * 1000),
  phoneDownloadMs: z.natural().min(1).default(15 * 60 * 1000),
  androidArchitectures: z.array(z.string()).default(['arm64-v8a']),
  openInApplications: z.boolean().default(false),
  routeScanFiles: z.natural().min(1).default(2000),
  serveBuilds: z.boolean().default(false),
  copiesDir: z.string(),
  keepCopies: z.boolean().default(false),
  forwardAckMs: z.natural().min(1).default(15_000),
  receiveMs: z.natural().min(1).default(5_000),
  forwardTimeoutMs: z.natural().min(1).default(10 * 60 * 1000),
  forwardPollMs: z.natural().min(1).default(500),
  requestPollMs: z.natural().min(1).default(2_000),
  versionsDir: z.string(),
  maxVersions: z.natural().min(1).default(30),
})

/** What `/api/app-preview` answers for a page the caller may preview. */
export interface AppPreviewOpened {
  /** The site's origin, which messages from the framed page carry. */
  readonly origin: string
  /**
   * The address the app frames. It is the page's own address, which a browser holding the site's credential loads
   * at once and which answers the entry document otherwise. Where this Host answers a request without a credential
   * from the site's published copy, it is the site's entry address, which always lets the reader in first.
   */
  readonly url: string
  /** A grant the site exchanges once for a credential. */
  readonly grant: string
  /** The published copy's page address and the time it was published, while the site has one. */
  readonly published?: AppPreviewPublished
  /** The site's name, which its owner may change. */
  readonly name: string
  /** What follows the name in the site's host, with its port: `.aeven.app`. */
  readonly hostSuffix: string
  /** Whether the owner can invite people to the site on this Host. */
  readonly sharing: boolean
  /** The site's public address, which it has once published: `https://<name>.aeven.app/`. */
  readonly address: string
  /**
   * Whether the site is an app whose addresses are routes, not files: one that runs on its project's dev server, or
   * whose build this Host serves.
   */
  readonly app: boolean
  /** For a phone app, whether this Host can also open it on a simulator or emulator. Absent for any other site. */
  readonly phone?: { readonly devices: boolean }
  /**
   * For an app whose build this Host serves, the pages a build writes, relative to the site's folder: a change to one
   * is a new build, which the preview loads.
   */
  readonly builds?: readonly string[]
  /**
   * For an app with no page file, such as a phone app, that this Host holds: its folder and its built page, as absolute
   * paths, which the app opens in other applications in place of the page.
   */
  readonly held?: { readonly folder: string; readonly page?: string }
}

/** What the invitation routes answer: who is invited, and the link that lets an invited reader in. */
export interface AppPreviewInvites {
  readonly invites: readonly SiteInvite[]
  readonly link: string
}

/** What everyone can read of a site. */
export interface AppPreviewPublished {
  /** Address of the published page. */
  readonly url: string
  /** When the copy was taken, in milliseconds since the epoch. */
  readonly at: number
}

/** A file of a folder listed for a publish, with a reader of its bytes. */
type ListedFile = PublishFile & { readonly read: (signal: AbortSignal) => Promise<Uint8Array> }

/**
 * Where a publish reads a folder: the folder this Host holds, or the files of the copy another device of the owner
 * kept, for a folder this Host does not hold.
 */
type PublishSource =
  | {
    readonly folder: FsTarget
    /** The folder's kept copy, by place, for the package files this Host's folder lacks. */
    readonly beside?: KeptListing | undefined
  }
  | { readonly kept: readonly ListedFile[] }

/** The files of a folder's kept copy by their place in the folder. */
type KeptListing = ReadonlyMap<string, ListedFile>

/** A project's build as a publish sends it: the project folder, and the build output's path inside it. */
interface BuildOrigin {
  readonly root: FsTarget
  /** Such as `dist`, with `/` separators. */
  readonly output: string
}

/** A folder that is too large to publish. */
class PublishLimitError extends Error {}

/** A page an open request names, with the site that serves it, the caller and the request's body. */
interface OpenedPage {
  readonly record: SiteRecord
  readonly page: string
  readonly user: User | undefined
  readonly body: Readonly<Record<string, unknown>>
}

/** Path of the route that opens a preview, below the API channel. */
const OPEN_ROUTE = '/api/app-preview'

/** Path of the route that starts an app's dev server before its page is opened. */
const AHEAD_ROUTE = '/api/app-preview/ahead'

/** Path of the route that opens a page's preview address in a desktop browser. */
const OPEN_IN_ROUTE = '/api/app-preview/open-in'

/** Path of the route that opens a phone app on a simulator or emulator. */
const DEVICE_ROUTE = '/api/app-preview/device'

/** Path of the route that tells how a phone app's Android build stands, and starts one when asked to. */
const PHONE_BUILD_ROUTE = '/api/app-preview/phone-build'

/** Path of the route that answers the Android file a phone app's build made for Google Play. */
const PHONE_FILE_ROUTE = '/api/app-preview/phone-file'

/** Path of the route that tells where a phone app stands on its way to TestFlight and the App Store, and takes it further. */
const PHONE_STORE_ROUTE = '/api/app-preview/phone-store'

/** Path of the route that reads and changes a phone app's store listing. */
const PHONE_LISTING_ROUTE = '/api/app-preview/phone-listing'

/** Where App Store Connect's API answers. */
const APP_STORE_ORIGIN = 'https://api.appstoreconnect.apple.com'

/** The person's App Store Connect key, kept on the device it was entered on. */
const APP_STORE_KEY = credentialKey('app-preview', 'app-store-connect')

/** Path of the route that lists a site's addresses, for the path pill. */
const ROUTES_ROUTE = '/api/app-preview/routes'

/** Path of the route that publishes the folder of a page. */
const PUBLISH_ROUTE = '/api/app-preview/publish'

/** Path of the route that downloads the source of a page's folder as a zip. */
const SOURCE_ROUTE = '/api/app-preview/source'

/** Path of the route that lists the earlier versions of a page's folder. */
const VERSIONS_ROUTE = '/api/app-preview/versions'

/** Path of the route that answers what an earlier version of a page's folder changes against the folder now. */
const VERSION_CHANGES_ROUTE = '/api/app-preview/versions/changes'

/** Path of the route that puts a page's folder back as an earlier version holds it. */
const VERSION_RESTORE_ROUTE = '/api/app-preview/versions/restore'

/** Path of the route that sends a folder's files ahead of its publish, such as while the publish dialog is open. */
const STAGE_ROUTE = '/api/app-preview/stage'

/** Path of the route that tells how far a site's publish has come. */
const PROGRESS_ROUTE = '/api/app-preview/progress'

/** Path of the route that gives a site the name its owner chose. */
const RENAME_ROUTE = '/api/app-preview/rename'

/**
 * Page global that carries the reader's published site folders into the app's index page, keyed by conversation id,
 * so the Files pane labels a page Published from its first render.
 */
export const PUBLISHED_SITES_GLOBAL = '__AVN_PUBLISHED_SITES__'

/** Path of the route that removes a site's published copy. */
const UNPUBLISH_ROUTE = '/api/app-preview/unpublish'

/** Path of the route that removes the published copies of every site of one conversation. */
const UNPUBLISH_SESSION_ROUTE = '/api/app-preview/unpublish-session'

/** Path of the route that lists the people invited to a site. */
const INVITES_ROUTE = '/api/app-preview/invites'

/** Path of the route that invites an address to a site. */
const INVITE_ROUTE = '/api/app-preview/invite'

/** Path of the route that withdraws an invitation. */
const UNINVITE_ROUTE = '/api/app-preview/uninvite'

/** Path of the route that lets a signed-in, invited reader into a site. */
const ENTER_ROUTE = '/api/app-preview/enter'

/** Start of the app address fragment that names a site an invited reader asks to open. */
const SITE_FRAGMENT = '#!site='

/** Placeholder of the site's name in the configured address. */
const NAME_SLOT = '{name}'

/** Largest body of a grant exchange, in bytes. */
const MAX_GRANT_BODY = 4096

/** Who a grant or credential acts for, and on which site. */
/** A byte range a request asks for, parsed against the file's length. */
type ByteRange = { readonly start: number; readonly end: number } | 'unsatisfiable' | undefined

/** A configured site address, split around the site's name. */
interface AddressParts {
  readonly scheme: string
  /** What precedes the name in the host's first label; empty when the name is the whole label. */
  readonly hostPrefix: string
  /** What follows the name in the host, from its dot on. */
  readonly hostSuffix: string
  readonly port: string
}

/**
 * Split the configured address around the site's name.
 * @param template - the address with its `{name}` placeholder.
 * @returns what precedes the name in an origin and in its host, and the host and origin text that follow it.
 * @throws when the address is not an http(s) origin whose first host label is the placeholder, alone or after a
 *   prefix of lowercase letters, digits and hyphens that ends in `--`.
 */
function addressParts(template: string): AddressParts {
  const probe = 'avn-site-name'
  let url: URL
  try {
    url = new URL(template.replace(NAME_SLOT, probe))
  } catch {
    throw new Error(`app-preview: origin "${template}" is not a URL`)
  }
  const at = url.hostname.indexOf(`${probe}.`)
  const hostPrefix = at < 0 ? '' : url.hostname.slice(0, at)
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || at < 0 || !/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?--)?$/.test(hostPrefix)
    || url.pathname !== '/' || url.search !== '' || url.hash !== '' || url.username !== '' || url.password !== '') {
    throw new Error(`app-preview: origin "${template}" must be an http(s) origin whose host starts with "${NAME_SLOT}.", or with a prefix that ends in "--" before it`)
  }
  return { scheme: url.protocol, hostPrefix, hostSuffix: url.hostname.slice(at + probe.length), port: url.port }
}

/**
 * The site a host name of a configured address names.
 * @param parts - the configured address.
 * @param hostname - a request's host, lowercase and without its port.
 * @returns the site's name, or undefined for a host outside the address or one that carries no site name.
 */
function siteOf(parts: AddressParts, hostname: string): string | undefined {
  if (!hostname.startsWith(parts.hostPrefix) || !hostname.endsWith(parts.hostSuffix)) return undefined
  const site = hostname.slice(parts.hostPrefix.length, hostname.length - parts.hostSuffix.length)
  return SITE_NAME.test(site) && !site.includes('--') ? site : undefined
}

/**
 * The workspace path a request names.
 * @param pathname - the request URL's path, percent-encoded.
 * @returns the workspace-relative path, with `index.html` for a folder address; undefined for a path that cannot
 * name a workspace file.
 */
function workspacePath(pathname: string): string | undefined {
  let decoded: string
  try {
    decoded = decodeURIComponent(pathname)
  } catch {
    return undefined
  }
  if (decoded.includes('\0') || decoded.includes('\\')) return undefined
  const parts = decoded.split('/').filter(part => part !== '')
  if (parts.some(part => part === '..' || part === '.')) return undefined
  if (decoded.endsWith('/') || parts.length === 0) parts.push('index.html')
  return parts.join('/')
}

/**
 * Whether an entry of a site's folder is part of the site: its name does not start with a dot, as `.env`'s does, and
 * it is not file sync's copy of another device's version of a file.
 * @param name - the entry's name.
 * @returns false for an entry no site serves, publishes or keeps.
 */
function belongs(name: string): boolean {
  return !name.startsWith('.') && !name.includes('/') && !name.includes('\0') && conflictOriginal(name) === undefined
}

/** How much later than a build its source may carry a time before the build counts as older, in milliseconds. */
const BUILD_AGE_MS = 2_000

/**
 * Split a page's path into the folder its site serves and the page's place inside that folder.
 * @param path - the page's path, as {@link workspacePath} answers it.
 * @returns the folder, empty for the workspace root, and the path inside it.
 */
function placeOf(path: string): { folder: string; page: string } {
  const at = path.lastIndexOf('/')
  return at < 0 ? { folder: '', page: path } : { folder: path.slice(0, at), page: path.slice(at + 1) }
}

/**
 * The path of a file inside a site's folder.
 * @param folder - the folder, empty for the workspace root.
 * @param inside - the file's path inside it.
 * @returns the path as the workspace file service takes it.
 */
function within(folder: string, inside: string): string {
  return folder === '' ? inside : `${folder}/${inside}`
}

/**
 * Parse a single-range `Range` header.
 * @param header - the header's value.
 * @param size - the file's byte length.
 * @returns the range, `unsatisfiable`, or undefined for no header or one this route answers whole.
 */
function byteRange(header: string | undefined, size: number): ByteRange {
  if (header === undefined) return undefined
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim())
  if (match === null || (match[1] === '' && match[2] === '')) return undefined
  // An empty file has no byte a range could start at; answered whole it is what any reader expects.
  if (size === 0) return undefined
  if (match[1] === '') {
    const length = Number(match[2])
    if (length === 0) return 'unsatisfiable'
    return { start: Math.max(0, size - length), end: size - 1 }
  }
  const start = Number(match[1])
  const end = match[2] === '' ? size - 1 : Math.min(Number(match[2]), size - 1)
  if (start >= size || start > end) return 'unsatisfiable'
  return { start, end }
}

/**
 * A file of a build output that the build named by its content, such as Vite's `assets/index-D8qoXu0F.js`, as a path
 * inside the output: its bytes never change under that name. The published sites' web server keeps the same names.
 */
const HASHED_ASSET = /^assets\/.+-[A-Za-z0-9_-]{8}\.[a-z0-9]+$/

/** How long a browser keeps a file whose address names its content, without asking for it again. */
const IMMUTABLE = 'max-age=31536000, immutable'

/**
 * Read the credential a browser without service workers states in a cookie as if a service worker had stated it, and
 * take the cookie off the request, so no dev server sees it. A browser sends a cookie with requests of other sites'
 * pages too; only one it marks as made by the site itself, or by the reader, counts.
 * @param req - the request, whose headers change.
 */
function takeCookie(req: IncomingMessage): void {
  const cookies = (req.headers.cookie ?? '').split(';').map(cookie => cookie.trim())
  const own = cookies.find(cookie => cookie.startsWith(`${CREDENTIAL_COOKIE}=`))
  if (own === undefined) return
  const rest = cookies.filter(cookie => cookie !== own).join('; ')
  if (rest === '') delete req.headers.cookie
  else req.headers.cookie = rest
  for (let at = 0; at < req.rawHeaders.length; at += 2) if (req.rawHeaders[at]?.toLowerCase() === 'cookie') req.rawHeaders[at + 1] = rest
  const from = req.headers['sec-fetch-site']
  if (from === 'same-origin' || from === 'none') req.headers[CREDENTIAL_HEADER] ??= own.slice(CREDENTIAL_COOKIE.length + 1)
}

/** Whether a request loads a document, as opposed to something a document loads. */
function isNavigation(req: IncomingMessage): boolean {
  if (req.headers[NAVIGATION_HEADER] !== undefined) return true
  const destination = req.headers['sec-fetch-dest']
  if (typeof destination === 'string') return destination === 'document' || destination === 'iframe' || destination === 'frame'
  return (req.headers.accept ?? '').includes('text/html')
}

/**
 * Whether an address names a page rather than a file a page loads: the root, a folder, an HTML file, or an address
 * whose last segment has no file extension, such as a built app's `/prices`.
 */
function namesPage(pathname: string): boolean {
  const last = pathname.slice(pathname.lastIndexOf('/') + 1)
  return last === '' || /\.html?$/i.test(last) || !last.includes('.')
}

/**
 * Whether a failed file lookup means the file is not there for this reader: a conversation that is gone or belongs
 * to another account, a workspace that is not on this machine, a path the read rule refuses, or a missing file.
 * Recognized by code and name, since an error's class may come from another package instance. A lookup the reader
 * ended and a file past a size limit say nothing about whether the file is there, so neither counts.
 */
function isAbsent(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false
  const code = 'code' in error ? String(error.code) : ''
  return (code.startsWith('FS_') && code !== 'FS_ABORTED' && code !== 'FS_TOO_LARGE') || code === 'session/not-found' || code === 'workspace-file/outside-workspace'
    || ('name' in error && error.name === 'WorkingDirectoryUnavailableError')
}

/** Whether a read stopped because the file is past the size the Host reads. */
function isTooLarge(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === 'FS_TOO_LARGE'
}

/** Why the workspace file service refused to change a conversation's files; undefined for any other failure. */
function refusedWrite(error: unknown): string | undefined {
  const code = (error as { code?: unknown } | null)?.code
  return code === 'workspace-file/read-only' || code === 'workspace-file/unsupported' || code === 'workspace-file/outside-workspace'
    ? code
    : undefined
}

/**
 * Read a request body of at most `limit` bytes.
 * @returns the body's text, or undefined when it is longer.
 */
async function bodyText(req: IncomingMessage, limit: number): Promise<string | undefined> {
  const chunks: Buffer[] = []
  let length = 0
  for await (const chunk of req as AsyncIterable<Buffer>) {
    length += chunk.byteLength
    if (length > limit) return undefined
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}

/**
 * Mount the preview sites and the route that opens them.
 * @param ctx - the plugin's context, carrying the web server, the API channel and the workspace file service.
 * @param config - validated deployment settings.
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  if (config.devServers && config.serveBuilds) throw new Error('app-preview: devServers and serveBuilds exclude each other')
  if (config.keepCopies && config.copiesDir === undefined) throw new Error('app-preview: keepCopies needs copiesDir')
  const address = addressParts(config.origin)
  const originOf = (site: string): string => `${address.scheme}//${address.hostPrefix}${site}${address.hostSuffix}${address.port === '' ? '' : `:${address.port}`}`
  /** Work started with no caller waiting on it, which the plugin's disposal waits for so none writes after it stops. */
  const detached = new Set<Promise<void>>()
  /**
   * Run work no caller waits on, tracked until it settles.
   * @param work - the work, with its failures already handled.
   */
  const detach = (work: Promise<unknown>): void => {
    const settled = work.then(() => undefined, () => undefined)
    detached.add(settled)
    void settled.then(() => { detached.delete(settled) })
  }
  // A stored record is settled with what the account's (or shared project's) other devices recorded of the same site.
  const names = new SiteNames(config.registryFile, (records) => {
    detach((async () => {
      const buckets = new Set<string>()
      for (const record of records) {
        const bucket = await siteBucketFor(record.sessionId, record.owner)
        if (bucket !== undefined) buckets.add(bucket)
        if (record.owner !== undefined) buckets.add(record.owner)
      }
      for (const bucket of buckets) await syncSites(bucket)
    })())
  }, (record) => { detach(announcePublished(record)) })
  await names.load()
  const credentials = new KeptCredentials(config.credentialsFile, (message) => { ctx.logger.warn(message) })
  await credentials.load()
  const copies = new PublishedCopies(config.publishDir)
  const pageCopies = config.copiesDir === undefined ? undefined : new PageCopies(config.copiesDir)
  /** Accounts whose kept copies file sync already shares. */
  const sharedCopies = new Set<string>()
  /** The file sync folder of an account's kept copies. */
  const copiesFolderId = (owner: string): FileSyncFolderId =>
    brandString<FileSyncFolderId>(`page-copies-${createHash('sha256').update(owner).digest('hex').slice(0, 20)}`)
  /** Accounts and shared projects whose app versions file sync already shares. */
  const sharedVersionBuckets = new Set<string>()
  /** The file sync folder of a scope's app versions. */
  const versionsFolderId = (scope: string): FileSyncFolderId =>
    brandString<FileSyncFolderId>(`app-versions-${createHash('sha256').update(scope).digest('hex').slice(0, 20)}`)
  /** Shared projects no account here is a member of any more, whose folders are not shared until one joins again. */
  const leftScopes = new Set<string>()
  /** The account of each shared copies folder, by its file sync folder. */
  const copiesOwners = new Map<string, string>()
  /** Sync bucket for a Session's site records, page copies, and versions: `project-<id>` when shared, else the account. */
  const siteBucketFor = async (sessionId: SessionId, fallback: string | undefined): Promise<string | undefined> => {
    const live = ctx.get('sessions')?.get(sessionId)?.header.project
    const project = live ?? (await ctx.get('sessionPersistence')?.snapshot(sessionId).catch(() => undefined))?.header.project
    return project !== undefined ? `project-${project}` : fallback
  }

  /** A conversation's header, running or stored; undefined for one this Host does not hold. */
  const headerOf = async (sessionId: SessionId): Promise<SessionHeader | undefined> =>
    ctx.get('sessions')?.get(sessionId)?.header
      ?? (await ctx.get('sessionPersistence')?.snapshot(sessionId).catch(() => undefined))?.header
  /**
   * The scopes that hold a kept copy of a conversation's page folder, the copy kept last first: its shared project, the
   * account, and its creator, where a device of an earlier version keeps a shared conversation's copies. The project's
   * and the creator's count only for a caller who may reach the conversation.
   * @param account - the account the copy is read for.
   */
  const copyScopes = async (sessionId: SessionId, folder: string, account: string | undefined): Promise<string[]> => {
    if (pageCopies === undefined) return []
    const header = await headerOf(sessionId)
    const reached = header !== undefined && ctx.get('identityUsers')?.mayReach(header) !== false ? header : undefined
    const scopes = [reached?.project === undefined ? undefined : `project-${reached.project}`, account, reached?.owner]
    const held: Array<{ readonly scope: string; readonly at: number }> = []
    for (const scope of new Set(scopes)) {
      if (scope === undefined) continue
      await shareCopies(scope)
      const at = await pageCopies.keptAt(scope, PageCopies.keyOf(sessionId, folder))
      if (at !== undefined) held.push({ scope, at })
    }
    return held.sort((left, right) => right.at - left.at).map(({ scope }) => scope)
  }

  /** Tell open pages and the Created list which of a conversation's sites are published now. */
  const announcePublished = async ({ sessionId, owner }: SiteRecord): Promise<void> => {
    const bucket = await siteBucketFor(sessionId, undefined)
    ctx.emit('app-preview/published', sessionId,
      names.ofSession(sessionId).filter(record => record.published !== undefined).map(record => record.folder),
      { ...owner === undefined ? {} : { owner }, ...bucket === undefined ? {} : { project: bucket.slice('project-'.length) } })
  }
  /** The site records other devices share through account sync; a change of theirs is settled as it arrives. */
  const documents = new SiteDocuments(ctx, (scope) => { detach(syncSites(scope)) })
  ctx.effect(() => () => documents.dispose(), 'app-preview: synced site records')

  /**
   * Share an account's or shared project's kept copies with its peers, where file sync runs; tried again on the next
   * use after a failure.
   */
  const shareCopies = async (owner: string): Promise<void> => {
    const fileSync = ctx.get('fileSync')
    const path = pageCopies?.folderOf(owner)
    if (fileSync === undefined || path === undefined || sharedCopies.has(owner) || leftScopes.has(owner)) return
    sharedCopies.add(owner)
    try {
      await mkdir(path, { recursive: true })
      const id = copiesFolderId(owner)
      await fileSync.share({ id, owner, path, derived: true })
      copiesOwners.set(id, owner)
    } catch (error: unknown) {
      sharedCopies.delete(owner)
      ctx.logger.warn(`app-preview: sharing the kept page copies failed: ${String(error)}`)
    }
  }
  /**
   * Have file sync send names of an account's copies folder now, instead of when its watcher next notices them, so
   * a request or an answer reaches the other device at once. A failure only leaves the watcher to send them.
   * @param paths - names relative to the account's copies folder.
   */
  const sendCopies = async (owner: string, paths: ReadonlyArray<string | undefined>): Promise<void> => {
    const named = paths.filter((path): path is string => path !== undefined)
    const fileSync = ctx.get('fileSync')
    if (fileSync === undefined || named.length === 0 || !sharedCopies.has(owner)) return
    await fileSync.scan(copiesFolderId(owner), named).catch((error: unknown) => {
      ctx.logger.warn(`app-preview: sending changed page copies failed: ${String(error)}`)
    })
  }
  /** This device's id in the account's vault, which publish requests of the folders it holds go to. */
  const deviceOf = (owner: string): string | undefined => ctx.get('sessionHandoff')?.devicesOf(owner)?.device
  /** What a settling read, which need not be read again while none of it changed. */
  interface Settled {
    /** The registry's revision, with the sites the settling itself took over. */
    readonly names: number
    /** The sites folder's {@link PageCopies.sitesStamp}. */
    readonly files: number | undefined
    /** The synced document's {@link SiteDocuments.stamp}. */
    readonly documents: number | undefined
    /** For a shared project, the conversations with sites that this Host could not read. */
    readonly unread: readonly SessionId[]
  }
  /** Each account's and shared project's sites as last settled. */
  const settled = new Map<string, Settled>()
  /** Each stored conversation's shared project, which never changes; undefined for none. */
  const storedProjects = new Map<SessionId, string | undefined>()
  /**
   * A conversation's shared project, read from its log once.
   * @returns the project's id, `none`, or undefined for a conversation this Host does not hold.
   */
  const projectOfSession = async (sessionId: SessionId): Promise<{ readonly id: string | undefined } | undefined> => {
    const live = ctx.get('sessions')?.get(sessionId)
    if (live !== undefined) return { id: live.header.project }
    if (storedProjects.has(sessionId)) return { id: storedProjects.get(sessionId) }
    const header = (await ctx.get('sessionPersistence')?.snapshot(sessionId).catch(() => undefined))?.header
    if (header === undefined) return undefined
    storedProjects.set(sessionId, header.project)
    return { id: header.project }
  }
  /** Whether this Host now holds one of these conversations. */
  const anyReadNow = async (sessionIds: readonly SessionId[]): Promise<boolean> => {
    let found = false
    await mapBounded(sessionIds, FILE_CONCURRENCY, async (sessionId) => { found ||= await projectOfSession(sessionId) !== undefined })
    return found
  }
  /** Whether a site file could still be written within the folder's modification time, whose steps are up to 2 s long. */
  const mayBeEarlier = (stamp: number | undefined): boolean => stamp !== undefined && Date.now() - stamp < 2_000
  /** Each account's settling of its sites while it runs, and whether a change asked for another once it ends. */
  const settling = new Map<string, { readonly done: Promise<void>; again: boolean }>()
  /**
   * Whether a synced record from another device should replace a local record of the same folder. Of one site's records
   * of the same change, the one that knows the account directory holds the name stands.
   */
  const preferRemote = (local: AdoptedSite, other: AdoptedSite): boolean => {
    if (other.id === local.id) {
      const later = (other.changedAt ?? 0) - (local.changedAt ?? 0)
      return later > 0 || (later === 0 && other.claimed === true && local.claimed !== true)
    }
    if ((other.published === undefined) !== (local.published === undefined)) return other.published !== undefined
    return other.createdAt !== local.createdAt ? other.createdAt < local.createdAt : other.id < local.id
  }

  /**
   * The account a site adopted from `bucket` belongs to here. The same site keeps the owner it has; another site
   * belongs to its conversation's creator, under whom every site of a conversation, shared or not, is named and
   * published; for a conversation this Host cannot read, to the account that stored it.
   * @param bucket - the account or `project-<id>` whose stored records `other` came from.
   * @param local - the record this Host holds for the folder, if any.
   * @param other - the adopted record.
   * @returns the owning account.
   */
  const adoptedOwner = async (bucket: string, local: SiteRecord | undefined, other: AdoptedSite): Promise<string> => {
    if (local?.owner !== undefined && local.id === other.id) return local.owner
    const header = ctx.get('sessions')?.get(other.sessionId)?.header
      ?? (await ctx.get('sessionPersistence')?.snapshot(other.sessionId).catch(() => undefined))?.header
    if (header?.owner !== undefined) return header.owner
    return bucket.startsWith('project-') ? (local?.owner ?? bucket) : bucket
  }

  /**
   * Settle an account's sites on this Host with those its other devices stored, so every device shows one site per
   * folder, under one name, published or not. A folder only another device recorded gets that site here. Of two
   * records of one site the later change stands; of two different sites for one folder the published one stands,
   * else the older, and the other device takes it over in turn. What stands here is stored for the other devices.
   * One settling runs per account at a time; a failure is logged and the next one tries again. While nothing it read
   * changed since the last one, there is nothing to settle.
   */
  function syncSites(owner: string): Promise<void> {
    const store = pageCopies
    if (store === undefined) return Promise.resolve()
    const running = settling.get(owner)
    if (running !== undefined) {
      running.again = true
      return running.done
    }
    const settle = async (): Promise<void> => {
      await shareCopies(owner)
      const stamp = await store.sitesStamp(owner)
      const last = settled.get(owner)
      if (last !== undefined && last.names === names.revision && last.files === stamp
        && last.documents !== undefined && last.documents === documents.stamp(owner)
        && !await anyReadNow(last.unread)) return
      settled.delete(owner)
      const early = mayBeEarlier(stamp)
      const read = documents.stamp(owner)
      const files = await store.sites(owner)
      const shared = await documents.read(owner)
      let revision = names.revision
      // A site removed on another device stays removed, unless the folder was given a site again since.
      const removed = (key: string, site: AdoptedSite): boolean =>
        (shared?.removed.get(key) ?? 0) >= (site.changedAt ?? site.createdAt)
      const stored = new Map<string, AdoptedSite>()
      for (const [key, site] of [...files, ...shared?.sites ?? []]) {
        const known = stored.get(key)
        if (!removed(key, site) && (known === undefined || preferRemote(known, site))) stored.set(key, site)
      }
      const written: string[] = []
      const standing: Array<readonly [string, AdoptedSite]> = []
      // What stands is stored wherever it is missing or an earlier record is, never over one that is as good: two
      // devices that each kept their own record would otherwise answer each other's writes without end.
      const keep = async (key: string, site: AdoptedSite): Promise<void> => {
        const file = files.get(key)
        if (file === undefined || preferRemote(file, site)) {
          await store.keepSite(owner, site)
          written.push(`sites/${key}.json`)
        }
        const entry = shared?.sites.get(key)
        if (shared !== undefined && (entry === undefined || preferRemote(entry, site))) await documents.keep(owner, site)
      }
      const taken: Array<{ readonly site: AdoptedSite; readonly owner: string }> = []
      const locals: SiteRecord[] = []
      const unread: SessionId[] = []
      if (owner.startsWith('project-')) {
        const projectId = owner.slice('project-'.length)
        const all = names.all()
        const inProject = new Set<SessionId>()
        await mapBounded([...new Set(all.map(record => record.sessionId))], FILE_CONCURRENCY, async (sessionId) => {
          const project = await projectOfSession(sessionId)
          if (project === undefined) unread.push(sessionId)
          else if (project.id === projectId) inProject.add(sessionId)
        })
        locals.push(...all.filter(record => inProject.has(record.sessionId)))
      } else {
        locals.push(...names.ownedBy(owner))
      }
      for (const local of locals) {
        const key = PageCopies.keyOf(local.sessionId, local.folder)
        // Its conversation's erase removes the record here too; until then it is not shared again.
        if (removed(key, local)) continue
        const other = stored.get(key)
        stored.delete(key)
        const replaced = other !== undefined && preferRemote(local, other)
        if (replaced) taken.push({ site: other, owner: await adoptedOwner(owner, local, other) })
        standing.push([key, replaced ? other : local])
      }
      for (const [key, other] of stored) {
        // A site of a shared conversation can be recorded here under another account, such as the project's creator;
        // the two records settle as one folder's do, so a member's unpublished copy never displaces a published site.
        const existing = names.known(other.sessionId, other.folder)
        const stands = existing === undefined || preferRemote(existing, other)
        if (stands) taken.push({ site: other, owner: await adoptedOwner(owner, existing, other) })
        standing.push([key, stands ? other : existing])
      }
      // A rename or publish made here while this settling read what is stored is later than that, and stands.
      const current = taken.filter(({ site }) => {
        const now = names.known(site.sessionId, site.folder)
        return now === undefined || preferRemote(now, site)
      })
      const unchanged = names.revision === revision
      const taking = names.adoptAll(current)
      if (unchanged) revision = names.revision
      await taking
      await mapBounded(standing, FILE_CONCURRENCY, ([key, site]) => keep(key, site))
      if (written.length > 0) await sendCopies(owner, written)
      // Files written meanwhile, here or by file sync, change the folder's stamp, which has the next settling read them.
      if (!early) settled.set(owner, { names: revision, files: stamp, documents: read, unread })
    }
    const entry: { done: Promise<void>; again: boolean } = { done: Promise.resolve(), again: false }
    entry.done = settle()
      .catch((error: unknown) => { ctx.logger.warn(`app-preview: settling the sites of an account failed: ${String(error)}`) })
      .then(() => {
        settling.delete(owner)
        if (entry.again) return syncSites(owner)
        return undefined
      })
    settling.set(owner, entry)
    return entry.done
  }
  /**
   * Take part in the sites and kept copies of an account or shared project as soon as sync serves it, so a site
   * another device publishes is recorded here before anyone opens the app.
   * @param scope - the sync scope, which is also the bucket its records are kept under.
   */
  const joinScope = (scope: string): void => {
    if (pageCopies === undefined || documents.has(scope) || !documents.served(scope)) return
    leftScopes.delete(scope)
    detach(syncSites(scope))
    detach(versionsStoreFor(scope))
  }
  /** Settle a scope whose documents started over: its records are shared again under the new key. */
  const rejoinScope = (scope: string): void => { detach(documents.close(scope).then(() => { joinScope(scope) })) }
  ctx.on('sync/status', joinScope)
  ctx.on('sync/project-status', joinScope)
  ctx.on('sync/reset', rejoinScope)
  ctx.on('sync/project-reset', rejoinScope)
  // The chats of a left project are erased here after this, which must not remove its sites for the remaining members.
  ctx.on('sync/project-left', async (scope) => {
    leftScopes.add(scope)
    sharedCopies.delete(scope)
    sharedVersionBuckets.delete(scope)
    copiesOwners.delete(copiesFolderId(scope))
    await documents.close(scope)
    for (const id of [copiesFolderId(scope), versionsFolderId(scope)]) {
      await ctx.get('fileSync')?.unshare(id).catch((error: unknown) => {
        ctx.logger.warn(`app-preview: ending the sharing of a left project's folder failed: ${String(error)}`)
      })
    }
  })
  /** Each account's stored site files as last settled, by {@link PageCopies.sitesStamp}. */
  const settledFiles = new Map<string, number>()
  // A device of an earlier version shares its sites only as files of the kept copies.
  ctx.on('file-sync/folder', (folder) => {
    const owner = copiesOwners.get(folder)
    if (owner === undefined || pageCopies === undefined) return
    detach(pageCopies.sitesStamp(owner).then(async (stamp) => {
      if (stamp === undefined || settledFiles.get(owner) === stamp) return
      settledFiles.set(owner, stamp)
      await syncSites(owner)
    }))
  })

  /**
   * Settle every sync bucket that may hold a site record for `sessionId` (its shared project, its creator, and the
   * acting account) so every caller sees the latest published state and digest before reading or mutating a site.
   */
  const syncSessionSites = async (
    sessionId: SessionId, account: string | undefined,
  ): Promise<{ readonly bucket: string | undefined; readonly owner: string | undefined }> => {
    const header = await headerOf(sessionId)
    const bucket = header?.project !== undefined ? `project-${header.project}` : account
    const toSync = new Set<string>()
    if (bucket !== undefined) toSync.add(bucket)
    if (header?.owner !== undefined) toSync.add(header.owner)
    if (account !== undefined) toSync.add(account)
    if (toSync.size > 0) await Promise.all([...toSync].map(owner => syncSites(owner)))
    return { bucket, owner: header?.owner ?? account }
  }

  /**
   * Stat a file of a site's folder from the folder's kept copy, for a Host that does not hold the folder.
   * @param path - the file's path as the workspace file service takes it, inside the folder.
   * @returns the file's metadata, `directory`, or undefined when no copy holds the path.
   */
  const keptFile = async (
    sessionId: SessionId, folder: string, owner: string | undefined, path: string,
  ): ReturnType<PageCopies['stat']> => {
    const inside = folder === '' ? path : path.startsWith(`${folder}/`) ? path.slice(folder.length + 1) : undefined
    if (pageCopies === undefined || inside === undefined) return undefined
    for (const scope of await copyScopes(sessionId, folder, owner)) {
      const found = await pageCopies.stat(scope, PageCopies.keyOf(sessionId, folder), inside)
      if (found !== undefined) return found
    }
    return undefined
  }
  const addressOf = (site: string, path: string): string => `${originOf(site)}/${path.split('/').map(encodeURIComponent).join('/')}`
  /**
   * A published copy's public address as the site's name is now: the directory moves the copy with a rename and stops
   * answering at the address the publish recorded.
   */
  const followName = (url: string | undefined, name: string): string | undefined => {
    if (url === undefined || config.publicOrigin === undefined) return url
    const at = new URL(url)
    return siteOf(publicParts, at.hostname) === undefined ? url : `${publicOf(name)}${at.pathname}`
  }
  const publishedOf = (record: SiteRecord): AppPreviewPublished | undefined => record.published === undefined
    ? undefined
    : {
      url: followName(record.published.url, record.name)
          ?? (record.published.page === 'index.html' ? `${originOf(record.name)}/` : addressOf(record.name, record.published.page)),
      at: record.published.at,
    }
  // The public address: what follows the name in its host, and the origin of a name.
  const publicParts = config.publicOrigin === undefined ? address : addressParts(config.publicOrigin)
  const publicSuffix = `${publicParts.hostSuffix}${publicParts.port === '' ? '' : `:${publicParts.port}`}`
  const publicOf = (site: string): string => `${publicParts.scheme}//${publicParts.hostPrefix}${site}${publicSuffix}`
  const sessionToken = async (account: string): Promise<string | undefined> => {
    const store = ctx.get('credentials')
    if (store === undefined) return undefined
    return (await store.resolve(credentialRef(config.credentialRef), account).catch(() => undefined))?.value
  }
  const directory = config.apiUrl === undefined
    ? undefined
    : new SiteDirectory({
      apiUrl: config.apiUrl,
      timeoutMs: config.apiTimeoutMs,
      uploadTimeoutMs: config.apiUploadTimeoutMs,
      sessionToken,
    })
  const databases = config.apiUrl === undefined
    ? undefined
    : new AppDatabases({ apiUrl: config.apiUrl, timeoutMs: config.databaseTimeoutMs, sessionToken })
  const grants = new Map<string, Pass>()
  ctx.effect(() => () => credentials.settled(), 'app-preview: kept credentials')

  /** The subprocess service, which runs a project's scripts. */
  const processes = (): SubprocessRuntime => {
    const service = ctx.get('subprocess')
    if (service === undefined) throw new Error('app-preview: devServers needs the subprocess service')
    return service
  }
  const devServers = config.devServers
    ? new DevServers({
      spawn: spec => processes().spawn(spec),
      resolve: command => processes().resolveExecutable(command),
      startTimeoutMs: config.devServerStartTimeoutMs,
      installTimeoutMs: config.installTimeoutMs,
      idleMs: config.devServerIdleMs,
      maxIdle: config.maxIdleDevServers,
      graceMs: config.devServerGraceMs,
      outputBytes: config.devServerOutputBytes,
      cache: config.devCacheDir === undefined ? undefined : { folder: config.devCacheDir, maxBytes: config.devCacheBytes },
      report: (message) => { ctx.logger.warn(message) },
    })
    : undefined
  if (devServers !== undefined) ctx.effect(() => () => devServers.stopAll(), 'app-preview: dev servers')
  const buildPages = new BuildPages({
    limit: config.currentBuildFiles,
    // The page loads again at once, and until its live-reload connection opens the pause of an opened page holds the server.
    start: async (project) => {
      const loan = await devServers?.lend(project, 'person')
      loan?.release()
      return loan !== undefined
    },
  })
  ctx.effect(() => () => { buildPages.closeAll() }, 'app-preview: pages of current builds')
  /** The build an app shows in place of its dev server; none while that server runs, which shows each edit as it is made. */
  const shownBuild = async (project: DevProject): Promise<CurrentBuild | undefined> => {
    if (devServers === undefined || devServers.runs(project.root)) return undefined
    const build = await currentBuild(project, config.currentBuildFiles)
    return devServers.runs(project.root) ? undefined : build
  }
  const phones = new PhoneDevices({
    devices: () => ctx.get('devices'), servers: devServers, openTimeoutMs: config.phoneOpenTimeoutMs,
  })
  ctx.effect(() => () => { phones.stopAll() }, 'app-preview: apps on devices')
  const phoneBuilds = devServers === undefined || config.phoneBuildsDir === undefined
    ? undefined
    : new PhoneBuilds({
      dir: config.phoneBuildsDir,
      servers: devServers,
      tools: () => ctx.get('devices')?.androidBuildTools(),
      timeoutMs: config.phoneBuildTimeoutMs,
      downloadMs: config.phoneDownloadMs,
      architectures: config.androidArchitectures,
    })
  if (phoneBuilds !== undefined) ctx.effect(() => () => phoneBuilds.stopAll(), 'app-preview: phone builds')
  if (config.phoneFileCommand.length > 0 && (!config.serveBuilds || config.phoneFilesDir === undefined)) {
    throw new Error('app-preview: phoneFileCommand needs serveBuilds and phoneFilesDir')
  }
  const servedPhones = config.phoneFileCommand.length === 0 || config.phoneFilesDir === undefined
    ? undefined
    : new ServedPhoneBuilds({ dir: config.phoneFilesDir, timeoutMs: config.phoneBuildTimeoutMs, downloadMs: config.phoneDownloadMs })
  if (servedPhones !== undefined) ctx.effect(() => () => servedPhones.stopAll(), 'app-preview: phone builds in jails')
  /** A key this plugin stored for a person, in the form it wrote it. */
  const storedKey = async <T>(key: ReturnType<typeof credentialKey>, user: string | undefined): Promise<T | undefined> => {
    const stored = await ctx.get('credentials')?.readRecord(key, user)
    return stored?.kind === 'grant' ? stored.payload as T : undefined
  }
  let appleTools: 'ready' | undefined
  const phoneStore = phoneBuilds === undefined || devServers === undefined
    ? undefined
    : new PhoneStore({
      builds: phoneBuilds,
      tools: async () => {
        if (process.platform !== 'darwin') return 'no-mac'
        // Every Mac has the command, which only works where Xcode is installed; what is missing is looked for again.
        appleTools ??= await devServers.offers('xcodebuild', ['-version']) && await devServers.offers('pod', ['--version']) ? 'ready' : undefined
        return appleTools ?? 'no-tools'
      },
      readKey: async user => await storedKey<AppStoreKey>(APP_STORE_KEY, user),
      writeKey: async (key, user) => {
        const store = ctx.get('credentials')
        if (store === undefined) throw new Error('app-preview: the App Store Connect key needs the credentials service')
        await store.modifyRecord(APP_STORE_KEY, () => Promise.resolve({ kind: 'grant', payload: key }), user)
      },
      origin: APP_STORE_ORIGIN,
      timeoutMs: config.apiTimeoutMs,
    })
  /** The key an app's uploads to Google Play are signed with, made on the first one and kept on this device. */
  const uploadKeyOf = async (place: string, user: string | undefined, signal: AbortSignal): Promise<UploadKey | undefined> => {
    const store = ctx.get('credentials')
    const javaHome = ctx.get('devices')?.androidBuildTools()?.javaHome
    if (store === undefined || javaHome === undefined || phoneBuilds === undefined) return undefined
    const key = credentialKey('app-preview', `play-${createHash('sha256').update(place).digest('hex').slice(0, 24)}`)
    const record = await store.modifyRecord(key, async (current) => {
      if (current !== undefined) return undefined
      const made = await phoneBuilds.uploadKey(javaHome, signal)
      return made === undefined ? undefined : { kind: 'grant', payload: made }
    }, user)
    return record?.kind === 'grant' ? record.payload as UploadKey : undefined
  }
  /** Each folder's project as its `package.json` last read, by that file's modification time and size. */
  const manifests = new Map<string, { readonly stamp: string; readonly dev: DevProject | undefined }>()
  const exists = (path: string): Promise<boolean> => stat(path).then(entry => entry.isFile(), () => false)
  /**
   * The parent app folder of a build-output folder (such as `zenwax/dist` → `zenwax`), or undefined when `folder`
   * does not end in one of {@link BUILD_OUTPUTS}.
   */
  const parentOfBuild = (folder: string): string | undefined => {
    for (const output of BUILD_OUTPUTS) {
      if (folder === output) return ''
      if (folder.endsWith(`/${output}`)) return folder.slice(0, -output.length - 1)
    }
    return undefined
  }
  const publishedRecordOf = (sessionId: SessionId, paths: readonly string[]): SiteRecord | undefined => {
    const folders: string[] = []
    for (const path of paths) {
      const page = workspacePath(`/${path.split('/').map(encodeURIComponent).join('/')}`)
      if (page === undefined) continue
      const folder = placeOf(page).folder
      const direct = names.known(sessionId, folder)
      if (direct?.published !== undefined) return direct
      const parent = parentOfBuild(folder)
      const parentRecord = parent === undefined ? undefined : names.known(sessionId, parent)
      if (parentRecord?.published !== undefined) return parentRecord
      folders.push(folder)
      if (parent !== undefined) folders.push(parent)
    }
    // Match a workspace-relative site folder (`shopify-offline`) against an absolute path (`.../shopify-offline`).
    for (const record of names.ofSession(sessionId)) {
      if (record.published === undefined || record.folder === '') continue
      if (folders.some(candidate => candidate.endsWith(`/${record.folder}`) || record.folder.endsWith(`/${candidate}`))) {
        return record
      }
    }
    return undefined
  }
  ctx.provide('appProjects', {
    published: (sessionId, paths) => publishedRecordOf(sessionId, paths) !== undefined,
    publishedUrl: (sessionId, paths) => {
      const record = publishedRecordOf(sessionId, paths)
      return record === undefined ? undefined : publishedOf(record)?.url
    },
    projectAt: async (page) => {
      if (!isAbsolute(page) || basename(page) !== 'index.html') return undefined
      const folder = dirname(page)
      const parent = await exists(join(folder, 'package.json')) ? undefined : parentOfBuild(folder.split(sep).join('/'))
      const root = parent === undefined ? folder : normalize(parent)
      const manifest = join(root, 'package.json')
      const entry = await stat(manifest).catch(() => undefined)
      if (entry === undefined || !entry.isFile() || entry.size > config.maxFileBytes) return undefined
      const stamp = `${String(entry.mtimeMs)}:${String(entry.size)}`
      let known = manifests.get(root)
      if (known?.stamp !== stamp) {
        const [text, locks] = await Promise.all([
          readFile(manifest, 'utf8').catch(() => ''),
          Promise.all(LOCKFILES.map(([name]) => exists(join(root, name)))),
        ])
        const found = devProjectOf(text, LOCKFILES[locks.indexOf(true)]?.[1])
        known = { stamp, dev: found === undefined ? undefined : { ...found, root } }
        manifests.set(root, known)
      }
      if (known.dev === undefined) return undefined
      const phone = known.dev.kind === 'expo' ? { phone: PHONE_PICTURE } : {}
      for (const output of BUILD_OUTPUTS) {
        const built = join(root, output, 'index.html')
        const info = await stat(built).catch(() => undefined)
        if (info?.isFile() === true) return { dev: known.dev, built: { page: built, mtimeMs: info.mtimeMs, size: info.size }, ...phone }
      }
      return { dev: known.dev, built: undefined, ...phone }
    },
    lend: async project => await devServers?.lend(project.dev, 'picture'),
    openOnDevice: async (session, app, device, signal) =>
      await phones.open(device, await projectIn(session.id, folderOf(session, app), signal), signal),
    compileForDevice: async (session, app, platform, signal) => {
      // A folder that cannot be read is told as the app opens.
      const project = await projectIn(session.id, folderOf(session, app), signal).catch(() => undefined)
      await phones.compile(project, platform, signal)
    },
    keepCopy: (sessionId, path, owner, stamp) => {
      const page = workspacePath(`/${path.split('/').map(encodeURIComponent).join('/')}`)
      if (page === undefined) return
      const folder = placeOf(page).folder
      const parent = parentOfBuild(folder)
      keepCopy(sessionId, parent !== undefined && names.known(sessionId, parent) !== undefined ? parent : folder, owner, stamp)
    },
    shareSite: (sessionId, path, account, signal) => shareSite(sessionId, path, account, signal),
    keptPage: async (sessionId, path, account, signal) => {
      const named = workspacePath(`/${path.split('/').map(encodeURIComponent).join('/')}`)
      if (named === undefined) return undefined
      const { folder, page } = placeOf(await keyedPath(sessionId, named, signal))
      // An app with no page file is shared as the page its build wrote, which a share link builds before it reads this.
      if (page === 'index.html' && await projectIn(sessionId, folder, signal) !== undefined) {
        const built = async (): Promise<Awaited<ReturnType<typeof locate>>> => {
          for (const output of BUILD_OUTPUTS) {
            const index = await locate(sessionId, within(folder, `${output}/index.html`), signal, false).catch(() => undefined)
            if (index?.info.type === 'file') return index
          }
          return undefined
        }
        return {
          size: (await built())?.info.size ?? 0,
          read: async () => {
            const index = await built()
            if (index === undefined) throw new Error('app-preview: the project is not built')
            return await ctx.fs.readBytes(index.target, signal, config.maxFileBytes)
          },
        }
      }
      const kept = await keptListing(sessionId, folder, account)
      const file = kept?.get(page)
        ?? (page === 'index.html' ? BUILD_OUTPUTS.map(output => kept?.get(`${output}/index.html`)).find(index => index !== undefined) : undefined)
      return file === undefined ? undefined : { size: file.size, read: () => file.read(signal) }
    },
  } satisfies AppProjects)
  /** Request headers of a preview that stay with this Host. */
  const ownHeaders: ReadonlySet<string> = new Set([CREDENTIAL_HEADER, GRANT_HEADER, NAVIGATION_HEADER])
  /** Each site's project, as last read: undefined for a folder served as files. Read again when a page loads. */
  const projects = new Map<string, DevProject | undefined>()
  /**
   * With served builds, each site's build output as last found, relative to its folder: undefined for a folder served
   * as files. Found again when a page loads.
   */
  const outputs = new Map<string, string | undefined>()
  /**
   * With dev servers, each project site whose folder holds no `node_modules`, such as an app another device made,
   * mapped to its last build output: the site shows that build while its packages are installed, and its dev server
   * once they are. Read again when a page loads.
   */
  const uninstalled = new Map<string, string>()
  /** Each site whose page last loaded from its project's current build, with that build. Read again when a page loads. */
  const current = new Map<string, CurrentBuild>()
  /** Projects whose packages could not be installed, by folder, with their manifest's stamp then: tried again once it changes. */
  const notInstalled = new Map<string, number>()
  /**
   * Install the packages of an app another device made, then have the pages that show it load again, so they show the
   * files as they are rather than the last build.
   */
  const installFor = (record: SiteRecord, project: DevProject): void => {
    if (devServers === undefined) return
    detach((async () => {
      const stamp = await stat(join(project.root, 'package.json')).then(entry => entry.mtimeMs, () => 0)
      if (notInstalled.get(project.root) === stamp) return
      if (!await devServers.install(project)) {
        notInstalled.set(project.root, stamp)
        return
      }
      notInstalled.delete(project.root)
      if (!stopped.signal.aborted) await announcePublished(record)
    })())
  }

  /**
   * Read whether a site's folder is a project the preview runs through its dev server. Runs as the reader, so the
   * read rule of the workspace applies.
   * @returns the project, or undefined for a folder served as files and on a Host with neither dev servers nor
   * served builds.
   */
  const projectOf = (record: SiteRecord, signal: AbortSignal): Promise<DevProject | undefined> =>
    projectIn(record.sessionId, record.folder, signal)

  /** What each page request being answered has read of its site's folder, by the request's signal. */
  const answering = new WeakMap<AbortSignal, Map<string, Promise<unknown>>>()
  /** Read something of a folder, once per page request: its steps all ask for the same few files. */
  const readOnce = <T>(signal: AbortSignal, what: string, sessionId: SessionId, folder: string, read: () => Promise<T>): Promise<T> => {
    const known = answering.get(signal)
    if (known === undefined) return read()
    const key = `${what}\0${sessionId}\0${folder}`
    const before = known.get(key) as Promise<T> | undefined
    const reading = before ?? read()
    if (before === undefined) known.set(key, reading)
    return reading
  }

  /**
   * Read whether a folder of a conversation's workspace is a project the preview runs. Runs as the reader.
   * @returns the project, or undefined for a folder served as files and on a Host with neither dev servers nor
   * served builds.
   */
  const projectIn = (sessionId: SessionId, folder: string, signal: AbortSignal): Promise<DevProject | undefined> =>
    devServers === undefined && !config.serveBuilds
      ? Promise.resolve(undefined)
      : readOnce(signal, 'project', sessionId, folder, () => readProject(sessionId, folder, signal))

  const readProject = async (sessionId: SessionId, folder: string, signal: AbortSignal): Promise<DevProject | undefined> => {
    const lookup = async (name: string): Promise<Awaited<ReturnType<typeof locate>>> => {
      try {
        return await locate(sessionId, within(folder, name), signal, false)
      } catch (error: unknown) {
        if (isAbsent(error)) return undefined
        throw error
      }
    }
    const manifest = await lookup('package.json')
    if (manifest?.info.type !== 'file') return undefined
    const [text, locks] = await Promise.all([
      ctx.fs.readBytes(manifest.target, signal, config.maxFileBytes),
      Promise.all(LOCKFILES.map(async ([name]) => (await lookup(name))?.info.type === 'file')),
    ])
    const found = devProjectOf(Buffer.from(text).toString('utf8'), LOCKFILES[locks.indexOf(true)]?.[1])
    return found === undefined ? undefined : { ...found, root: dirname(ctx.fs.processPath(manifest.target)) }
  }

  /**
   * The files of a site's folder as its reader may reach them: read under the read rule of the workspace, and written
   * inside the workspace only, so a link the account put in the folder leads to no other account's files.
   */
  const servedFiles = (record: SiteRecord, signal: AbortSignal): AppFiles => {
    const find = async (place: string): Promise<Awaited<ReturnType<typeof locate>>> => {
      try {
        return await locate(record.sessionId, within(record.folder, place), signal, false)
      } catch (error: unknown) {
        if (isAbsent(error)) return undefined
        throw error
      }
    }
    type Read = { readonly file: { readonly target: FsTarget; readonly info: FsInfo }; readonly bytes: Uint8Array }
    const read = async (place: string): Promise<Read | undefined> => {
      const file = await find(place)
      return file?.info.type === 'file' && (file.info.size ?? 0) <= config.maxFileBytes
        ? { file, bytes: await ctx.fs.readBytes(file.target, signal, config.maxFileBytes) }
        : undefined
    }
    return {
      read: async place => (await read(place))?.bytes,
      look: async (place) => {
        const found = await read(place)
        if (found === undefined) return undefined
        const { file: { target, info }, bytes } = found
        return { path: ctx.fs.processPath(target), stamp: `${String(info.version)}:${String(info.size ?? '')}`, head: bytes }
      },
      list: async (folder) => {
        const found = await find(folder)
        return found?.info.type === 'directory' ? (await ctx.fs.listDir(found.target, signal)).map(entry => entry.name) : []
      },
      change: (written, removed) => ctx.workspaceFiles.restoreFiles(
        record.sessionId, record.folder,
        written.map(file => ({ ...file, reported: true })), removed.map(place => ({ place, reported: true })), signal,
      ),
    }
  }

  /** A phone app as this Host builds it: its whole build runs in the jail of the account that asks. */
  const servedPhoneApp = (record: SiteRecord, project: DevProject, account: string | undefined): ServedPhoneApp => {
    const file = '.cache/android/app.apk'
    const name = basename(project.root)
    return {
      id: record.id,
      name,
      build: async (signal) => {
        const sandbox = ctx.get('sandbox')
        const subprocess = ctx.get('subprocess')
        if (sandbox === undefined || subprocess === undefined) throw new Error('app-preview: phoneFileCommand needs the sandbox and subprocess services')
        const { argv } = sandbox.confine([...config.phoneFileCommand, file], {
          mode: 'workspace-write', workspaceRoot: project.root, sessionId: record.sessionId, ...account === undefined ? {} : { account },
        })
        const output = { maxBytes: config.devServerOutputBytes }
        const handle = subprocess.spawn({
          argv, cwd: project.root, stdio: { stdin: 'ignore', stdout: output, stderr: output }, graceMs: config.devServerGraceMs, signal,
        })
        const { exitCode } = await handle.done
        const printed = `${handle.collected.stdout?.readFrom(0).text ?? ''}${handle.collected.stderr?.readFrom(0).text ?? ''}`
        if (exitCode !== 0) ctx.logger.warn(`app-preview: the Android build of ${project.root} ended with ${String(exitCode)}:\n${printed}`)
        // The compiler names a file by its place on this machine; the person knows it by its place in the app.
        return { exitCode, output: printed.replaceAll(`${project.root}/`, '') }
      },
      read: async (signal) => {
        const made = await locate(record.sessionId, within(record.folder, file), signal, false)
        if (made?.info.type !== 'file') throw new Error('The build made no file.')
        return await ctx.fs.readBytes(made.target, signal, config.maxPhoneFileBytes)
      },
      address: token => `${originOf(record.name)}${PHONE_APP_PREFIX}${token}/${encodeURIComponent(name)}.apk`,
    }
  }

  /**
   * Whether a path names a page a site opens: a file, or the `index.html` of a project folder that holds none, such
   * as a TanStack Start app, whose dev server or build answers the folder's address, or a page the kept copy of its
   * folder lists. Runs as the reader.
   * @param copies - the account whose copies count, with those of the conversation's project; absent, none does.
   * @returns true for such a page; a path that is absent for the reader answers false.
   */
  const opens = async (
    sessionId: SessionId, path: string, signal: AbortSignal, copies?: { readonly account: string | undefined },
  ): Promise<boolean> => {
    let located: Awaited<ReturnType<typeof locate>>
    try {
      located = await locate(sessionId, path, signal, false)
    } catch (error: unknown) {
      if (!isAbsent(error)) throw error
      located = undefined
    }
    if (located?.info.type === 'file') return true
    const { folder, page } = placeOf(path)
    if (located !== undefined) return false
    // A page this Host does not hold opens from the copy a device that holds it kept.
    if (pageCopies !== undefined && copies !== undefined) {
      for (const scope of await copyScopes(sessionId, folder, copies.account)) {
        if (await pageCopies.names(scope, PageCopies.keyOf(sessionId, folder), page)) return true
      }
    }
    return page === 'index.html' && await projectIn(sessionId, folder, signal) !== undefined
  }

  /** Where this Host holds an app with no page file, or undefined for one whose folder has its `index.html`. */
  const heldApp = async (record: SiteRecord, root: string, signal: AbortSignal): Promise<AppPreviewOpened['held']> => {
    const page = await locate(record.sessionId, within(record.folder, 'index.html'), signal, false).catch(() => undefined)
    if (page?.info.type === 'file') return undefined
    const output = await outputOf(record, signal)
    return { folder: root, ...output === undefined ? {} : { page: join(root, output, 'index.html') } }
  }

  /** What the app needs to frame a page of a site: its address, a fresh grant, its name, its published copy and kind. */
  const openedOf = async (record: SiteRecord, page: string, user: User | undefined, signal: AbortSignal): Promise<AppPreviewOpened> => {
    const origin = originOf(record.name)
    const published = publishedOf(record)
    const project = await projectOf(record, signal)
    const app = project !== undefined
    const held = project === undefined || page !== 'index.html' ? undefined : await heldApp(record, project.root, signal)
    const showsBuild = project !== undefined && (config.serveBuilds || await lastBuildOf(record, signal) !== undefined)
    if (showsBuild) installFor(record, project)
    // A folder's index page is its folder's address, which is also the route a dev server's app starts at.
    const at = page === 'index.html' ? '/' : new URL(addressOf(record.name, page)).pathname
    // A request without a credential reads the published copy this Host serves, so only the entry address is sure
    // to show such a site's owner the workspace.
    const copyAnswers = record.published !== undefined && directory === undefined
    return {
      origin,
      url: copyAnswers ? `${origin}${ENTER_PATH}?to=${encodeURIComponent(at)}` : `${origin}${at}`,
      grant: issue({ site: record.name, user, expires: Date.now() + config.grantTtlMs }),
      name: record.name,
      hostSuffix: publicSuffix,
      sharing: directory !== undefined && record.owner !== undefined,
      address: `${publicOf(record.name)}/`,
      app,
      ...project?.kind === 'expo' ? { phone: { devices: phones.available() } } : {},
      ...showsBuild ? { builds: BUILD_OUTPUTS.map(output => `${output}/index.html`) } : {},
      ...held === undefined ? {} : { held },
      ...published === undefined ? {} : { published },
    }
  }

  /**
   * Find the folder a site's project build last wrote: the first of {@link BUILD_OUTPUTS} that holds an `index.html`.
   * Runs as the caller.
   * @returns the folder, relative to the site's folder, or undefined before a build wrote one.
   */
  const outputOf = ({ sessionId, folder }: SiteRecord, signal: AbortSignal): Promise<string | undefined> =>
    readOnce(signal, 'output', sessionId, folder, async () => {
      for (const output of BUILD_OUTPUTS) {
        const index = await locate(sessionId, within(folder, `${output}/index.html`), signal, false).catch(() => undefined)
        if (index?.info.type === 'file') return output
      }
      return undefined
    })

  /** Whether a project's folder holds its packages, without which its dev server does not run. Runs as the caller. */
  const hasPackages = (sessionId: SessionId, folder: string, signal: AbortSignal): Promise<boolean> =>
    readOnce(signal, 'packages', sessionId, folder, async () =>
      await locate(sessionId, within(folder, 'node_modules'), signal, false).catch(() => undefined) !== undefined)

  /**
   * With dev servers, the build an app shows while its folder holds no `node_modules`, such as one another device made.
   * Runs as the caller.
   * @returns the build's folder, relative to the site's folder, or undefined for an app whose dev server runs it.
   */
  const lastBuildOf = async (record: SiteRecord, signal: AbortSignal): Promise<string | undefined> => {
    if (devServers === undefined) return undefined
    return await hasPackages(record.sessionId, record.folder, signal) ? undefined : await outputOf(record, signal)
  }

  /** Issue a grant under a new unguessable token, dropping the grants that have lapsed. */
  const issue = (pass: Pass): string => {
    const now = Date.now()
    for (const [token, held] of grants) {
      if (held.expires <= now) grants.delete(token)
    }
    const token = randomBytes(32).toString('base64url')
    grants.set(token, pass)
    return token
  }

  /**
   * Have the account directory hold a site's name, so no other Host serves another account under it. A name the
   * directory says another site holds is replaced by a newly generated one. A directory that cannot be asked
   * leaves the site as it is, and the next opening asks again.
   * @param record - the site.
   * @returns the site, under the name it now has.
   */
  const held = async (record: SiteRecord): Promise<SiteRecord> => {
    if (directory === undefined || record.owner === undefined || record.claimed === true) return record
    let current = record
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const refused = await directory.claim(record.owner, current.id, current.name)
      if (refused === undefined) return await names.claim(current.name) ?? current
      if (refused !== 'name-taken' && refused !== 'invalid-name') return current
      current = await names.regenerate(current.name) ?? current
    }
    return current
  }

  /**
   * The site of a conversation's folder as the account's devices and shared project record it now, held by the account
   * directory, for a change or a publish of it.
   * @param account - the acting account.
   */
  const siteFor = async (sessionId: SessionId, folder: string, account: string | undefined): Promise<SiteRecord> => {
    const { owner } = await syncSessionSites(sessionId, account)
    return await held(await names.of(sessionId, folder, owner))
  }
  /** Record a site's published copy, or that it has none, under the name the site has by now. */
  const recordPublished = async (record: SiteRecord, published: PublishedSite | undefined): Promise<SiteRecord | undefined> => {
    // What an earlier publish on another device ended with says nothing about the copy there is now.
    if (forwardings.get(record.id)?.outcome !== undefined) forwardings.delete(record.id)
    return await names.publish((names.withId(record.id) ?? record).name, published)
  }

  /** Headers of every response of a site. */
  const siteHeaders: Record<string, string> = {
    'X-Content-Type-Options': 'nosniff',
    'X-Robots-Tag': 'noindex, nofollow',
    'Referrer-Policy': 'no-referrer',
    ...config.frameAncestors.length === 0 ? {} : { 'Content-Security-Policy': `frame-ancestors 'self' ${config.frameAncestors.join(' ')}` },
  }

  const send = (res: ServerResponse, status: number, headers: Record<string, string>, body?: Uint8Array | string): void => {
    res.writeHead(status, { ...siteHeaders, ...headers })
    res.end(body)
  }
  const plain = (res: ServerResponse, status: number, text: string): void => {
    send(res, status, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }, text)
  }
  /** Answer with a file's bytes, or with the part of them a single-range `Range` header asks for. */
  const sendBytes = (req: IncomingMessage, res: ServerResponse, headers: Record<string, string>, bytes: Uint8Array): void => {
    const range = byteRange(req.headers.range, bytes.byteLength)
    if (range === 'unsatisfiable') {
      send(res, 416, { ...headers, 'Accept-Ranges': 'bytes', 'Content-Range': `bytes */${String(bytes.byteLength)}`, 'Content-Length': '0' })
      return
    }
    const body = range === undefined ? bytes : bytes.subarray(range.start, range.end + 1)
    send(res, range === undefined ? 200 : 206, {
      ...headers,
      'Accept-Ranges': 'bytes',
      'Content-Length': String(body.byteLength),
      ...range === undefined ? {} : { 'Content-Range': `bytes ${String(range.start)}-${String(range.end)}/${String(bytes.byteLength)}` },
    }, req.method === 'HEAD' ? undefined : body)
  }
  /** Stream a file on disk, or the part of it a single-range `Range` header asks for, without holding it in memory. */
  const sendFile = async (
    req: IncomingMessage, res: ServerResponse, headers: Record<string, string>, filePath: string, size: number,
  ): Promise<void> => {
    const range = byteRange(req.headers.range, size)
    if (range === 'unsatisfiable') {
      send(res, 416, { ...headers, 'Accept-Ranges': 'bytes', 'Content-Range': `bytes */${String(size)}`, 'Content-Length': '0' })
      return
    }
    const length = range === undefined ? size : range.end - range.start + 1
    const responseHeaders: Record<string, string> = {
      ...siteHeaders,
      ...headers,
      'Accept-Ranges': 'bytes',
      'Content-Length': String(length),
      ...range === undefined ? {} : { 'Content-Range': `bytes ${String(range.start)}-${String(range.end)}/${String(size)}` },
    }
    res.writeHead(range === undefined ? 200 : 206, responseHeaders)
    if (req.method === 'HEAD' || length === 0) {
      res.end()
      return
    }
    const stream = range === undefined
      ? createReadStream(filePath)
      : createReadStream(filePath, { start: range.start, end: range.end })
    await pipeline(stream, res).catch(() => {
      // Client disconnect or read error after headers were sent; pipeline already destroyed both streams.
    })
  }
  /**
   * The answer to any request that carries no valid credential: the same for an unknown name and a known one. A read
   * of an address that names a page gets the entry document even when nothing marks it as a navigation: a service
   * worker that passes a page load on, with a credential the Host no longer holds or with none, may not mark it.
   */
  const refuse = (req: IncomingMessage, res: ServerResponse, url: URL, record?: SiteRecord): void => {
    const page = (req.method === 'GET' || req.method === 'HEAD') && namesPage(url.pathname)
    if (!isNavigation(req) && !page) {
      plain(res, 404, 'not found')
      return
    }
    // A site its owner shared sends a reader without access to the app, which lets an invited one in.
    const document = record?.shared === undefined ? entryDocument() : entryDocument(enterLink(record.shared.app, record.name))
    send(res, 404, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }, req.method === 'HEAD' ? undefined : document)
  }
  /** The app address that lets an invited reader into a site; the page's path follows it. */
  const enterLink = (app: string, site: string): string => `${app}/${SITE_FRAGMENT}${site}&to=`
  const script = (req: IncomingMessage, res: ServerResponse, text: string, extra: Record<string, string> = {}): void => {
    send(res, 200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-cache', ...extra }, req.method === 'HEAD' ? undefined : text)
  }

  /**
   * Resolve a site path to a file the conversation may read: inside its workspace, else at the same path from the
   * filesystem root, which is how a page the conversation opened from outside its workspace is addressed. Both
   * lookups apply the read rule of the `/api/workspace-file` route.
   */
  const locate = async (
    sessionId: SessionId, path: string, signal: AbortSignal, wait: boolean,
  ): ReturnType<typeof ctx.workspaceFiles.locateFile> => {
    let inside: Awaited<ReturnType<typeof ctx.workspaceFiles.locateFile>>
    try {
      inside = await ctx.workspaceFiles.locateFile(sessionId, path, signal, wait)
    } catch (error: unknown) {
      if (!isAbsent(error)) throw error
      inside = undefined
    }
    return inside ?? await ctx.workspaceFiles.locateFile(sessionId, `/${path}`, signal, wait)
  }

  /**
   * Answer with a page too large to hold in memory, read as a stream of text: the page script goes into the first
   * chunk, which holds the page's `<head>` tag in any page a browser renders, and each chunk waits for the socket.
   */
  const streamPage = async (
    req: IncomingMessage, res: ServerResponse, headers: Record<string, string>, target: FsTarget, signal: AbortSignal,
  ): Promise<void> => {
    const chunks = await ctx.fs.streamText(target, signal)
    res.writeHead(200, { ...siteHeaders, ...headers })
    if (req.method === 'HEAD') {
      res.end()
      return
    }
    let first = true
    for await (const chunk of chunks) {
      const text = first ? withPageScript(chunk) : chunk
      first = false
      if (!res.write(text, 'utf8')) {
        await new Promise<void>((resolve) => {
          const onDone = (): void => {
            res.off('drain', onDone)
            res.off('close', onDone)
            resolve()
          }
          res.once('drain', onDone)
          res.once('close', onDone)
        })
      }
      if (signal.aborted) return
    }
    res.end()
  }

  /** A page as the preview serves it; a phone app's draws its phone when a browser opens it outside the app. */
  const previewPage = (html: string, phone: boolean): string => withPageScript(phone ? withPhonePage(html, 'preview') : html)

  /**
   * Serve one file of an app's current build from the disk to a request that carries the site's credential. A page
   * address that names no file loads the build's index page, whose app routes on the client.
   */
  const serveCurrent = async (req: IncomingMessage, res: ServerResponse, url: URL, build: CurrentBuild, phone: boolean): Promise<void> => {
    const inside = workspacePath(url.pathname)
    const find = async (place: string): Promise<{ path: string; place: string; at: number; size: number } | undefined> => {
      const path = join(build.folder, place)
      const info = await stat(path).catch(() => undefined)
      return info?.isFile() === true ? { path, place, at: info.mtimeMs, size: info.size } : undefined
    }
    const file = inside === undefined
      ? undefined
      : await find(inside) ?? (isNavigation(req) ? await find(`${inside}.html`) ?? await find('index.html') : undefined)
    if (file === undefined) {
      plain(res, 404, 'not found')
      return
    }
    const type = mime.lookup(file.path) || 'application/octet-stream'
    const isPage = type === 'text/html'
    const tag = `${String(file.at)}:${String(file.size)}`
    const etag = JSON.stringify(isPage ? `${tag}:current:${build.tag}${phone ? `:${PHONE_PAGE_VERSION}` : ''}` : tag)
    const headers: Record<string, string> = {
      'Content-Type': mime.contentType(type) || type,
      'Cache-Control': HASHED_ASSET.test(file.place) ? `private, ${IMMUTABLE}` : 'private, no-cache',
      ETag: etag,
      ...isPage ? { [PAGE_TAG_HEADER]: etag } : {},
    }
    if (matchesEtag(req.headers['if-none-match'], etag)) {
      send(res, 304, headers)
      return
    }
    if (!isPage) {
      await sendFile(req, res, headers, file.path, file.size)
      return
    }
    const html = await readFile(file.path, 'utf8').catch(() => undefined)
    if (html === undefined) {
      plain(res, 404, 'not found')
      return
    }
    const page = Buffer.from(previewPage(withFollowScript(html, build.tag), phone), 'utf8')
    send(res, 200, { ...headers, 'Content-Length': String(page.byteLength) }, req.method === 'HEAD' ? undefined : page)
  }

  /** Serve one workspace file of a site to a request that carries the site's credential. */
  const serveFile = async (
    req: IncomingMessage, res: ServerResponse, url: URL, record: SiteRecord, user: User | undefined, output?: string,
  ): Promise<void> => {
    const { sessionId } = record
    // The site's root is its folder, or the build output it serves, and an address cannot name anything above it.
    const root = output === undefined ? record.folder : within(record.folder, output)
    const inside = workspacePath(url.pathname)
    const requested = inside === undefined ? undefined : within(root, inside)
    if (requested === undefined) {
      plain(res, 404, 'not found')
      return
    }
    const controller = new AbortController()
    res.once('close', () => { controller.abort() })
    const find = async (at: string): Promise<Awaited<ReturnType<typeof locate>>> => {
      try {
        return await locate(sessionId, at, controller.signal, false)
      } catch (error: unknown) {
        if (isAbsent(error)) return undefined
        throw error
      }
    }
    const read = async (): Promise<void> => {
      let path = requested
      let located = await find(path)
      // A build's app routes on the client, so a page request that names no file of the build loads its index page.
      if (output !== undefined && located?.info.type !== 'file' && isNavigation(req)) {
        path = within(root, 'index.html')
        located = await find(path)
      }
      // A folder this Host does not hold is served from the copy a device that holds it kept.
      const keptAt = (at: string): ReturnType<typeof keptFile> => keptFile(sessionId, record.folder, record.owner, at)
      let served = requested
      let kept = located === undefined ? await keptAt(requested) : undefined
      if (located === undefined && path !== requested && (kept === undefined || kept === 'directory')) {
        const index = await keptAt(path)
        if (index !== undefined) {
          kept = index
          served = path
        }
      }
      const phone = output !== undefined && mime.lookup(path) === 'text/html'
        && (await projectOf(record, controller.signal))?.kind === 'expo'
      const pageTag = phone ? `:page:${PHONE_PAGE_VERSION}` : ':page'
      if (kept !== undefined && kept !== 'directory') {
        const type = mime.lookup(served) || 'application/octet-stream'
        const isPage = type === 'text/html'
        const etag = JSON.stringify(`${kept.tag}${isPage ? pageTag : ''}`)
        const headers: Record<string, string> = {
          'Content-Type': mime.contentType(type) || type, 'Cache-Control': 'private, no-cache', ETag: etag,
          ...isPage ? { [PAGE_TAG_HEADER]: etag } : {},
        }
        if (matchesEtag(req.headers['if-none-match'], etag)) {
          send(res, 304, headers)
          return
        }
        if (isPage) {
          let bytes: Buffer
          try {
            bytes = await readFile(kept.path, { signal: controller.signal })
          } catch (error: unknown) {
            if (controller.signal.aborted) throw error
            plain(res, 404, 'not found')
            return
          }
          if (bytes.byteLength !== kept.size) {
            plain(res, 404, 'not found')
            return
          }
          const page = Buffer.from(previewPage(bytes.toString('utf8'), phone), 'utf8')
          send(res, 200, { ...headers, 'Content-Length': String(page.byteLength) }, req.method === 'HEAD' ? undefined : page)
        } else {
          await sendFile(req, res, headers, kept.path, kept.size)
        }
        return
      }
      if (kept === undefined && (located === undefined || located.info.type === 'other')) {
        plain(res, 404, 'not found')
        return
      }
      if (kept === 'directory' || located?.info.type === 'directory') {
        send(res, 302, { Location: `${url.pathname}/${url.search}`, 'Cache-Control': 'no-store' })
        return
      }
      /* v8 ignore next -- every answer above returned for a path that is not here. */
      if (located === undefined) return
      const { info, target } = located
      const type = mime.lookup(path) || 'application/octet-stream'
      const isPage = type === 'text/html'
      const large = info.size !== undefined && info.size > config.maxFileBytes
      // A page past the byte cap streams instead, so it opens whatever its size; other files that large are refused.
      if (large && !isPage) {
        plain(res, 413, 'file exceeds byte limit')
        return
      }
      // The page script is part of a served page, so a page's tag differs from its file's.
      const etag = JSON.stringify(`${String(info.version)}:${String(info.size ?? '')}${isPage ? pageTag : ''}`)
      // A build's content-named file is kept by the browser, so a page loaded again does not wait for it.
      const named = output !== undefined && path === requested && HASHED_ASSET.test(inside ?? '')
      const headers: Record<string, string> = {
        'Content-Type': mime.contentType(type) || type,
        'Cache-Control': named ? `private, ${IMMUTABLE}` : 'private, no-cache',
        ETag: etag,
        ...isPage ? { [PAGE_TAG_HEADER]: etag } : {},
      }
      if (matchesEtag(req.headers['if-none-match'], etag)) {
        send(res, 304, headers)
        return
      }
      if (large) {
        await streamPage(req, res, headers, target, controller.signal)
        return
      }
      const bytes = await ctx.fs.readBytes(target, controller.signal, config.maxFileBytes)
      if (isPage) {
        const page = Buffer.from(previewPage(Buffer.from(bytes).toString('utf8'), phone), 'utf8')
        send(res, 200, { ...headers, 'Content-Length': String(page.byteLength) }, req.method === 'HEAD' ? undefined : page)
        return
      }
      sendBytes(req, res, headers, bytes)
    }
    try {
      const users = ctx.get('identityUsers')
      await (users === undefined ? read() : users.runAs(user, read))
    } catch (error: unknown) {
      if (res.headersSent) throw error
      // A conversation that is gone, a path the read rule refuses and a file that vanished all read as absent.
      const code = typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : ''
      if (code === 'FS_TOO_LARGE') plain(res, 413, 'file exceeds byte limit')
      else if (code === 'FS_ABORTED' || controller.signal.aborted) res.destroy()
      else if (isAbsent(error)) plain(res, 404, 'not found')
      else throw error
    }
  }

  /**
   * Answer a request without a credential from a site's published copy.
   * @returns false when the copy holds nothing at the address, and nothing was sent.
   */
  const servePublished = async (req: IncomingMessage, res: ServerResponse, url: URL, record: SiteRecord): Promise<boolean> => {
    const published = record.published
    if (published === undefined) return false
    // The root address leads to the page the owner published from, when that page is not the folder's index.
    if (url.pathname === '/' && published.page !== 'index.html') {
      send(res, 302, { Location: addressOf(record.name, published.page), 'Cache-Control': 'no-store' })
      return true
    }
    const path = workspacePath(url.pathname)
    if (path === undefined) return false
    const file = await copies.stat(record.name, path.split('/'), config.maxFileBytes)
    if (file === undefined) return false
    if (file === 'directory') {
      send(res, 302, { Location: `${url.pathname}/${url.search}`, 'Cache-Control': 'no-store' })
      return true
    }
    const type = mime.lookup(path) || 'application/octet-stream'
    const etag = JSON.stringify(file.tag)
    const headers: Record<string, string> = {
      'Content-Type': mime.contentType(type) || type,
      // A cache may keep the file but asks before each use, so a new publish and an unpublish show at once.
      'Cache-Control': 'public, no-cache',
      ETag: etag,
    }
    if (matchesEtag(req.headers['if-none-match'], etag)) {
      send(res, 304, headers)
      return true
    }
    await sendFile(req, res, headers, file.path, file.size)
    return true
  }

  /**
   * Spend a grant, which no later request can then state.
   * @returns the credential it bought, how long that lasts and the grant's pass, or undefined for a grant this Host
   * does not hold, one of another site, and one that lapsed.
   */
  const redeem = (
    grant: string, site: string,
  ): { readonly credential: string; readonly ttlMs: number; readonly granted: Pass } | undefined => {
    const granted = grants.get(grant)
    grants.delete(grant)
    if (granted === undefined || granted.site !== site || granted.expires <= Date.now()) return undefined
    const ttlMs = granted.visitor === undefined ? config.credentialTtlMs : config.visitorCredentialTtlMs
    const credential = credentials.issue({
      site, user: granted.user, ...granted.visitor === undefined ? {} : { visitor: true }, expires: Date.now() + ttlMs,
    })
    return { credential, ttlMs, granted }
  }

  /** Exchange a grant for a credential of the same site. */
  const exchange = async (req: IncomingMessage, res: ServerResponse, site: string): Promise<void> => {
    const text = await bodyText(req, MAX_GRANT_BODY)
    let asked: { readonly grant?: unknown; readonly cookie?: unknown } | null | undefined
    try {
      asked = text === undefined ? undefined : JSON.parse(text) as { grant?: unknown; cookie?: unknown } | null
    } catch {
      // Not JSON: it names no grant, which is refused below.
    }
    const grant = asked?.grant
    const bought = typeof grant === 'string' ? redeem(grant, site) : undefined
    if (bought === undefined) {
      plain(res, 403, 'grant refused')
      return
    }
    const { credential, ttlMs } = bought
    if (asked?.cookie === true) {
      // No script needs the credential then, so none can read it.
      const secure = address.scheme === 'https:' ? '; Secure' : ''
      send(res, 200, {
        'Content-Type': 'application/json', 'Cache-Control': 'no-store',
        'Set-Cookie': `${CREDENTIAL_COOKIE}=${credential}; Path=/; Max-Age=${String(Math.floor(ttlMs / 1000))}; HttpOnly; SameSite=Lax${secure}`,
      }, '{}')
      return
    }
    send(res, 200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }, JSON.stringify({ credential }))
  }

  // A conversation with a published app is not deleted: the address is public, so its owner takes it down first.
  ctx.on('api-session/published-apps', (header) => {
    const published = names.ofSession(header.id).flatMap(record => publishedOf(record)?.url ?? [])
    return published.length === 0 ? undefined : published
  })

  /** The folders of an erased conversation's unpublished sites that no other conversation's site names. */
  const ownFolders = (sessionId: SessionId, records: readonly SiteRecord[]): string[] => records
    .filter(record => record.published === undefined && record.folder !== '')
    .filter(record => record.owner === undefined
      || !names.ownedBy(record.owner).some(other => other.sessionId !== sessionId && other.folder === record.folder))
    .map(record => record.folder)
  /** Each erased conversation's site folders, for the erase listener that asks after this one forgot the sites. */
  const erasedFolders = new Map<SessionId, readonly string[]>()
  ctx.on('working-directory/erased-folders', (header) => {
    const folders = erasedFolders.get(header.id) ?? ownFolders(header.id, names.ofSession(header.id))
    return folders.length === 0 ? undefined : folders
  })

  /**
   * The scopes an erased conversation's sites and kept copies are removed from: its owner's account, and its shared
   * project when the erase was asked here; another device that asked removes them there, and a device that leaves a
   * project erases its chats here alone.
   */
  const erasedScopes = (record: SiteRecord, project: string | undefined, origin: 'local' | 'synced'): string[] => [
    ...project === undefined || origin !== 'local' || leftScopes.has(`project-${project}`) ? [] : [`project-${project}`],
    ...record.owner === undefined ? [] : [record.owner],
  ]
  /** Tell the devices that share a site through these scopes that its folder has none. */
  const forgetShared = async ({ sessionId, folder }: SiteRecord, scopes: readonly string[]): Promise<void> => {
    for (const scope of scopes) await documents.forget(scope, PageCopies.keyOf(sessionId, folder))
  }

  /**
   * Remove an unpublished site with its conversation: its database, its name in the account directory, its record
   * here and what is kept of it for the account's other devices. The device that asked for the erase tells the Aeven
   * API; every device forgets its own record. The database goes before the directory gives the site up, since the
   * API finds a database through its site.
   * @param project - the shared project of the site's conversation.
   */
  const removeSite = async (record: SiteRecord, project: string | undefined, origin: 'local' | 'synced'): Promise<void> => {
    if (origin === 'local' && record.owner !== undefined) {
      await databases?.remove(record.owner, record.id)
      if (record.claimed === true) {
        const refusal = await directory?.release(record.owner, record.id)
        // A site the directory no longer holds is already given up; any other refusal keeps the record to retry.
        if (refusal !== undefined && refusal !== 'not-found') throw new Error(`the account directory answered ${refusal}`)
      }
    }
    await names.remove(record.name)
    const scopes = erasedScopes(record, project, origin)
    await forgetShared(record, scopes)
    for (const scope of scopes) await pageCopies?.forget(scope, PageCopies.keyOf(record.sessionId, record.folder))
  }
  /**
   * Give a moved conversation's sites, and the kept copies of their folders, to the conversation that holds its log
   * under a new id, so its previews open and its published apps show as published there. A site the new conversation
   * already made for one of those folders, such as by opening its preview before this device heard of the move, is
   * removed as a deleted conversation's site is; a published site there stands, and the moved unpublished one goes.
   * Where both are published each stays public with its database: the new conversation's is the folder's, and the moved
   * one keeps its old conversation, as a published site of a deleted one does. The same site recorded for both
   * conversations, as another device that moved it first leaves it, stays as the new conversation has it.
   */
  const moveSites = async ({ id: from, project }: SessionHeader, to: SessionId, origin: 'local' | 'synced'): Promise<void> => {
    const target = (await headerOf(to))?.project
    const staying = new Set<string>()
    for (const record of names.ofSession(from)) {
      const displaced = names.known(to, record.folder)
      if (displaced?.id === record.id) {
        for (const scope of erasedScopes(record, project, origin)) await pageCopies?.forget(scope, PageCopies.keyOf(from, record.folder))
        continue
      }
      if (displaced?.published !== undefined && record.published !== undefined) {
        staying.add(record.id)
        continue
      }
      if (displaced?.published !== undefined && record.published === undefined) {
        await removeSite(record, project, origin)
        continue
      }
      if (displaced !== undefined) await removeSite(displaced, target, origin)
      if (pageCopies === undefined) continue
      const key = PageCopies.keyOf(from, record.folder)
      for (const scope of erasedScopes(record, project, origin)) {
        // A copy stays with its conversation only in a scope the conversation is still in.
        if (scope !== record.owner && project !== target) await pageCopies.forget(scope, key)
        else await sendCopies(scope, await pageCopies.move(scope, key, PageCopies.keyOf(to, record.folder)))
      }
    }
    for (const record of names.ofSession(from)) {
      if (!staying.has(record.id)) await forgetShared(record, erasedScopes(record, project, origin))
    }
    await names.moveSession(from, to)
  }
  // A published site stays public until its owner unpublishes it.
  ctx.on('session-persistence/erased', (header, _events, origin, replacedBy) => {
    storedProjects.delete(header.id)
    if (replacedBy !== undefined) {
      detach(moveSites(header, replacedBy, origin).catch((error: unknown) => {
        ctx.logger.warn(`app-preview: the sites of moved session "${header.id}" were not given to "${replacedBy}": ${String(error)}`)
      }))
      return
    }
    const records = names.ofSession(header.id)
    if (records.length === 0) return
    erasedFolders.set(header.id, ownFolders(header.id, records))
    detach((async () => {
      for (const record of records) {
        if (record.published !== undefined) continue
        await removeSite(record, header.project, origin).catch((error: unknown) => {
          ctx.logger.warn(`app-preview: the site "${record.name}" of erased session "${header.id}" was not removed: ${String(error)}`)
        })
      }
      erasedFolders.delete(header.id)
    })())
  })

  ctx.on('webserver/index-inject', (table, _origin, request) => {
    const users = ctx.get('identityUsers')
    const resolved = request === undefined ? undefined : users?.resolve(request)
    const reader = resolved?.id
    if (users?.enforcing === true && reader === undefined) return
    // The reader's kept page copies are shared and their sites settled as soon as their app loads, so both have
    // arrived on this device by the time a page is opened.
    if (reader !== undefined) detach(syncSites(reader))
    const sessions = ctx.get('sessions')
    const include = users === undefined || !users.enforcing || resolved === undefined
      ? undefined
      : (record: SiteRecord): boolean => {
        if (record.owner === reader) return true
        const header = sessions?.get(record.sessionId)?.header
        return header !== undefined && users.mayReach(header, resolved)
      }
    const filterOwner = users?.enforcing === true ? reader : undefined
    table.push({ kind: 'global', name: PUBLISHED_SITES_GLOBAL, value: names.publishedFolders(filterOwner, include) })
  })

  /**
   * Read about a site as its reader while the reader's request is open.
   * @param read - the read, with a signal that ends with the request.
   * @returns what was read, or undefined once the reader closed the request: what a read that was cut short answers
   * says nothing about the site, so nothing of it is kept and nobody is left to answer.
   */
  const whileOpen = async <T>(
    res: ServerResponse, user: User | undefined, read: (signal: AbortSignal) => Promise<T>,
  ): Promise<T | undefined> => {
    const users = ctx.get('identityUsers')
    const closed = new AbortController()
    const end = (): void => { closed.abort() }
    res.once('close', end)
    if (res.destroyed) end()
    try {
      const found = await (users === undefined ? read(closed.signal) : users.runAs(user, () => read(closed.signal)))
      return closed.signal.aborted ? undefined : found
    } catch (error: unknown) {
      if (closed.signal.aborted) return undefined
      throw error
    } finally {
      res.off('close', end)
    }
  }

  ctx.effect(() => ctx.webServer.registerHost({
    claims: hostname => siteOf(address, hostname) !== undefined,
    handler: async (req, res) => {
      const hostname = (req.headers.host ?? '').replace(/:\d+$/, '').toLowerCase()
      /* v8 ignore next -- the web server routes here only hosts `claims` accepted. */
      const site = siteOf(address, hostname) ?? ''
      /* v8 ignore next -- node:http always sets url on server requests. */
      const url = new URL(req.url ?? '/', 'http://x')
      takeCookie(req)
      if (url.pathname === GRANT_PATH) {
        if (req.method !== 'POST') plain(res, 405, 'method not allowed')
        else await exchange(req, res, site)
        return
      }
      const reads = req.method === 'GET' || req.method === 'HEAD'
      const own = [WORKER_PATH, PAGE_SCRIPT_PATH, FOLLOW_PATH, ENTER_PATH].includes(url.pathname)
      if (own && !reads) {
        plain(res, 405, 'method not allowed')
        return
      }
      if (url.pathname === WORKER_PATH) {
        script(req, res, workerScript(), { 'Service-Worker-Allowed': '/' })
        return
      }
      if (url.pathname === FOLLOW_PATH) {
        script(req, res, followScript())
        return
      }
      if (url.pathname === PAGE_SCRIPT_PATH) {
        // A page names the script with its version, which the browser keeps; an address without it is asked again.
        const current = url.searchParams.get('v') === PAGE_SCRIPT_VERSION
        script(req, res, pageScript(), current ? { 'Cache-Control': `public, ${IMMUTABLE}` } : {})
        return
      }
      if (url.pathname === ENTER_PATH) {
        send(res, 200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }, req.method === 'HEAD' ? undefined : entryDocument())
        return
      }
      if (url.pathname.startsWith(PHONE_APP_PREFIX) && reads) {
        // The address itself is the permission: a phone that scanned it is signed in nowhere.
        const file = servedPhones?.file(url.pathname.slice(PHONE_APP_PREFIX.length).split('/')[0] ?? '')
        if (file === undefined) {
          plain(res, 404, 'not found')
          return
        }
        const headers = {
          'Content-Type': 'application/vnd.android.package-archive', 'Content-Length': String(file.size), 'Cache-Control': 'private, no-store',
          'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(file.name)}.apk`,
        }
        if (req.method === 'HEAD') {
          send(res, 200, headers)
          return
        }
        res.writeHead(200, { ...siteHeaders, ...headers })
        const bytes = createReadStream(file.path)
        bytes.once('error', () => { res.destroy() })
        res.once('close', () => { bytes.destroy() })
        bytes.pipe(res)
        return
      }
      const stated = req.headers[CREDENTIAL_HEADER]
      // A page load that states a grant is answered as its reader's, and the answer names the credential it bought.
      const offered = req.method === 'GET' ? req.headers[GRANT_HEADER] : undefined
      const bought = typeof offered === 'string' ? redeem(offered, site) : undefined
      if (typeof offered === 'string' && bought !== undefined) {
        res.setHeader(CREDENTIAL_HEADER, bought.credential)
        // The worker cannot read a redirect's headers: the grant then stays good for the address the redirect leads to.
        res.once('finish', () => {
          if (res.statusCode < 300 || res.statusCode >= 400 || res.statusCode === 304) return
          credentials.end(bought.credential)
          grants.set(offered, bought.granted)
        })
      }
      const pass = bought !== undefined
        ? credentials.get(bought.credential)
        : typeof stated === 'string' ? credentials.use(stated, config.credentialTtlMs, config.credentialRenewEveryMs) : undefined
      const record = names.find(site)
      if (pass === undefined || record === undefined || pass.site !== site || pass.expires <= Date.now()) {
        // A request that states no credential is a visitor's, and reads the published copy. One that states a
        // credential the Host no longer holds is the owner's, and is sent to the entry document for a new one.
        // With the account directory, the published copy is served from its own server, not from this Host.
        const readsCopy = stated === undefined && offered === undefined && record !== undefined && directory === undefined && reads
        if (!readsCopy || !await servePublished(req, res, url, record)) {
          refuse(req, res, url, record)
        }
        return
      }
      if (devServers !== undefined) {
        // The project is read again whenever a page loads, so a folder that became one, or stopped being one, shows so.
        if (!projects.has(record.id) || isNavigation(req)) {
          const found = await whileOpen(res, pass.user, async (signal) => {
            const project = await projectOf(record, signal)
            const output = project === undefined ? undefined : await lastBuildOf(record, signal)
            const build = project === undefined || output !== undefined ? undefined : await shownBuild(project)
            return { project, output, build }
          })
          if (found === undefined) return
          // The first request after this Host started may come from a page still open, whose files tell what it shows.
          const inside = workspacePath(url.pathname)
          const shows = found.build !== undefined
            && (isNavigation(req) || (inside !== undefined && await exists(join(found.build.folder, inside))))
          if (found.build !== undefined && shows) current.set(record.id, found.build)
          else current.delete(record.id)
          if (found.output === undefined) uninstalled.delete(record.id)
          else uninstalled.set(record.id, found.output)
          projects.set(record.id, found.project)
        }
        const project = projects.get(record.id)
        const runs = project !== undefined && !uninstalled.has(record.id)
        const build = current.get(record.id)
        if (project !== undefined && build !== undefined) {
          if (reads) await serveCurrent(req, res, url, build, project.kind === 'expo')
          else plain(res, 405, 'method not allowed')
          return
        }
        const page = (html: string): string => previewPage(html, project?.kind === 'expo')
        if (runs && await devServers.forward(record.id, project, req, res, page, ownHeaders)) return
      }
      if (!reads) {
        plain(res, 405, 'method not allowed')
        return
      }
      const built = uninstalled.get(record.id)
      if (built !== undefined) {
        await serveFile(req, res, url, record, pass.user, built)
        return
      }
      if (config.serveBuilds) {
        // The build output is found again whenever a page loads, so a first build, or one into another output, shows.
        if (!outputs.has(record.id) || isNavigation(req)) {
          const found = await whileOpen(res, pass.user, async signal => ({
            output: await projectOf(record, signal) === undefined ? undefined : await outputOf(record, signal) ?? BUILD_OUTPUTS[0],
          }))
          if (found === undefined) return
          outputs.set(record.id, found.output)
        }
        await serveFile(req, res, url, record, pass.user, outputs.get(record.id))
        return
      }
      await serveFile(req, res, url, record, pass.user)
    },
    upgrade: async (req, socket, head) => {
      takeCookie(req)
      const hostname = (req.headers.host ?? '').replace(/:\d+$/, '').toLowerCase()
      const site = siteOf(address, hostname)
      const record = site === undefined ? undefined : names.find(site)
      // A live-reload connection states no credential, since a service worker does not see it. Only a page of the
      // site's own origin opens one, and only to a dev server a credentialed request of the site started.
      const own = record !== undefined && req.headers.origin === originOf(record.name)
      const url = new URL(req.url ?? '/', 'http://x')
      if (own && url.pathname === FOLLOW_PATH) {
        // Only a page of a current build, which a credentialed request loaded, has a project to follow.
        const project = projects.get(record.id)
        if (project === undefined) socket.destroy()
        else buildPages.accept(req, socket, project, url.searchParams.get('build'))
        return
      }
      const opened = own && await devServers?.connect(record.id, req, socket, head, ownHeaders) === true
      if (!opened) socket.destroy()
    },
  }), 'app-preview: site host route')

  /** A JSON answer of an API route, never cached. */
  const answer = (status: number, value: unknown): Response => new Response(JSON.stringify(value), {
    status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  })

  /**
   * A page's path as its site is keyed: relative to the conversation's workspace when the file lies inside it, so a
   * caller that names the page by its absolute path reaches the folder's one site. A path outside the workspace, or
   * one the caller may not read, stays as written.
   * @param synced - resolves once the conversation's sites from the account's other devices are known here, which only a
   *   build's page waits for.
   */
  const keyedPath = async (sessionId: SessionId, path: string, signal: AbortSignal, synced?: Promise<unknown>): Promise<string> =>
    await publishedPath(sessionId, await placedPath(sessionId, path, signal, synced), signal)

  /**
   * A keyed page in the folder its published site is recorded under. A site published while the conversation had no
   * workspace holding the folder is recorded by the folder's absolute path; once a workspace holds it, the same page is
   * keyed by its path in there, and without this the app's card and its Publish button would speak of two sites.
   * @param path - the page as {@link placedPath} keys it.
   * @returns the page in the published site's folder, or `path` when its folder has a published site or none has one.
   */
  const publishedPath = async (sessionId: SessionId, path: string, signal: AbortSignal): Promise<string> => {
    const { folder, page } = placeOf(path)
    if (names.known(sessionId, folder)?.published !== undefined) return path
    for (const record of names.ofSession(sessionId)) {
      if (record.published === undefined || record.folder === folder || !record.folder.endsWith(`/${folder}`)) continue
      const own = within(record.folder, page)
      let inside: string | undefined
      try {
        inside = await ctx.workspaceFiles.workspacePath(sessionId, `/${own}`, signal)
      } catch (error: unknown) {
        if (!isAbsent(error)) throw error
      }
      if (inside === path && await opens(sessionId, own, signal, { account: record.owner })) return own
    }
    return path
  }

  /** A page's path by its folder alone, as {@link keyedPath} describes it, whichever folder a published site names. */
  const placedPath = async (sessionId: SessionId, path: string, signal: AbortSignal, synced?: Promise<unknown>): Promise<string> => {
    let resolved = path
    try {
      // A path the caller wrote from the filesystem root lost its leading slash; one relative to the workspace
      // read from that root lies outside the workspace and stays as written.
      resolved = await ctx.workspaceFiles.workspacePath(sessionId, `/${path}`, signal) ?? path
    } catch (error: unknown) {
      if (!isAbsent(error)) throw error
    }
    // A build page (such as `zenwax/dist/index.html`) belongs to its parent app's site (`zenwax`) when the parent is
    // a project or already has a site record, so opening it from Created opens the published app site. Only a project
    // runs under its folder's own address; another app's site has the page it published, whatever its name.
    const { folder, page } = placeOf(resolved)
    const parent = page === 'index.html' ? parentOfBuild(folder) : undefined
    if (parent === undefined) return resolved
    if (await projectIn(sessionId, parent, signal) !== undefined) return within(parent, page)
    await synced
    const site = names.known(sessionId, parent)
    if (site === undefined) return resolved
    const own = within(parent, site.published?.page ?? page)
    return await opens(sessionId, own, signal, { account: site.owner }) ? own : resolved
  }

  /**
   * Start the dev server of an app a person opens, so it starts while the site is settled and the page's frame loads.
   * An app without its packages, and one whose last build is current, show that build instead. Runs as the caller.
   * @param opening - whether a person opens the page now; false starts the server for a page nobody has asked for yet.
   */
  const warm = async (sessionId: SessionId, folder: string, signal: AbortSignal, opening = true): Promise<void> => {
    const project = devServers === undefined ? undefined : await projectIn(sessionId, folder, signal)
    if (project === undefined || !await hasPackages(sessionId, folder, signal)) return
    if (await shownBuild(project) !== undefined) return
    if (opening) devServers?.warm(project)
    else devServers?.ahead(project)
  }

  /**
   * Resolve an open request to its site and page, as the caller: a conversation of another account reads as absent.
   * @param shows - whether the page is about to show, so an app's dev server starts now.
   * @returns the site, page and caller, or the answer that refuses the request.
   */
  const pageOf = async (request: Request, shows = false): Promise<Response | OpenedPage> => {
    let body: Readonly<Record<string, unknown>> | null
    try {
      body = await request.json() as Readonly<Record<string, unknown>> | null
    } catch {
      return answer(400, { error: 'a JSON body is required' })
    }
    const named = typeof body?.path === 'string' ? workspacePath(`/${body.path.split('/').map(encodeURIComponent).join('/')}`) : undefined
    if (body === null || typeof body.sessionId !== 'string' || body.sessionId === '' || named === undefined) {
      return answer(400, { error: 'sessionId and a path are required' })
    }
    const sessionId = brandString<SessionId>(body.sessionId)
    const users = ctx.get('identityUsers')
    const user = users?.actingUser()
    if (users?.enforcing === true && user === undefined) return answer(401, { error: 'not signed in' })
    answering.set(request.signal, new Map())
    // The page is found while the sites other devices stored are settled, so neither waits on the other.
    const syncing = syncSessionSites(sessionId, user?.id)
    const finding = (async () => {
      const path = await keyedPath(sessionId, named, request.signal, syncing)
      if (!await opens(sessionId, path, request.signal, { account: user?.id })) return undefined
      const place = placeOf(path)
      if (shows) detach(warm(sessionId, place.folder, request.signal))
      return place
    })()
    const [place, { owner }] = await Promise.all([finding, syncing])
    if (place === undefined) return answer(404, { error: 'not found' })
    const { folder, page } = place
    keepCopy(sessionId, folder, user?.id)
    const record = await held(await names.of(sessionId, folder, owner))
    return { record, page, user, body }
  }

  ctx.effect(() => ctx.connection.fetch.register({
    path: OPEN_ROUTE,
    methods: ['POST'],
    fetch: async (request) => {
      const found = await pageOf(request, true)
      return found instanceof Response ? found : answer(200, await openedOf(found.record, found.page, found.user, request.signal))
    },
  }), 'app-preview: /api/app-preview')

  // A conversation that opens names the app its reader opened last, whose dev server then runs by the time they open
  // it again. No site is made and no grant given: the page's own opening does both.
  if (devServers !== undefined) ctx.effect(() => ctx.connection.fetch.register({
    path: AHEAD_ROUTE,
    methods: ['POST'],
    fetch: async (request) => {
      const asked = await requested(request)
      if (asked instanceof Response) return asked
      const { sessionId, path } = asked
      const account = ctx.get('identityUsers')?.actingUser()?.id
      if (!await opens(sessionId, path, request.signal, { account })) return answer(404, { error: 'not found' })
      await warm(sessionId, placeOf(path).folder, request.signal, false)
      return answer(200, {})
    },
  }), 'app-preview: /api/app-preview/ahead')

  // The page opens in a browser outside the app, so its address carries the grant in its fragment, which the
  // site's entry document exchanges and removes, as for a tab the app opens.
  if (config.openInApplications) ctx.effect(() => ctx.connection.fetch.register({
    path: OPEN_IN_ROUTE,
    methods: ['POST'],
    fetch: async (request) => {
      const found = await pageOf(request, true)
      if (found instanceof Response) return found
      const application = found.body.application
      if (typeof application !== 'string' || application === '') return answer(400, { error: 'an application is required' })
      const opened = await openedOf(found.record, found.page, found.user, request.signal)
      const url = `${opened.url}${GRANT_FRAGMENT}${opened.grant}`
      return answer(200, { opened: await openNativeUrlApplication(url, application, request.signal) })
    },
  }), 'app-preview: /api/app-preview/open-in')

  ctx.effect(() => ctx.connection.fetch.register({
    path: DEVICE_ROUTE,
    methods: ['POST'],
    fetch: async (request) => {
      const found = await pageOf(request)
      if (found instanceof Response) return found
      const { hostId, deviceId, platform } = found.body
      if (typeof hostId !== 'string' || typeof deviceId !== 'string' || (platform !== 'ios' && platform !== 'android')) {
        return answer(400, { error: 'a device is required' })
      }
      const devices = ctx.get('devices')
      if (devices === undefined) return answer(404, { error: 'unavailable' })
      const { record } = found
      const project = await projectOf(record, request.signal)
      // Before the device shows, so the wait for missing packages is the preview's own rather than an idle home screen.
      const refusal = await phones.prepare(project)
      if (refusal !== undefined) return answer(409, { error: refusal })
      request.signal.throwIfAborted()
      // The dev server starts, and compiles the device's code, while the device does.
      const compiling = new AbortController()
      detach(phones.compile(project, platform, AbortSignal.any([compiling.signal, stopped.signal])))
      let device: DeviceSession
      try {
        // Opening the device shows it beside the conversation, where its own start is drawn.
        device = await devices.open(record.sessionId, {
          hostId: brandString<DeviceHostId>(hostId), deviceId: brandString<DeviceId>(deviceId), platform,
        })
      } catch (error: unknown) {
        compiling.abort()
        return answer(409, { error: error instanceof Error ? error.message : String(error) })
      }
      const opened = await phones.open(device, project, request.signal)
      switch (opened.kind) {
        case 'opened': return answer(200, {})
        case 'refused': return answer(409, { error: opened.reason })
        case 'failed': return answer(409, { error: opened.detail })
        default: return assertNever(opened)
      }
    },
  }), 'app-preview: /api/app-preview/device')

  /**
   * Answer a request about a phone app. What the app's own files, the workspace's rules or Apple's silence stands in
   * the way of is told with a status of its own.
   */
  const phoneAnswer = (respond: (request: Request) => Promise<Response>) => async (request: Request): Promise<Response> => {
    try {
      return await respond(request)
    } catch (error: unknown) {
      const code = refusedWrite(error)
      if (code !== undefined) return answer(403, { error: code })
      if (error instanceof ListingError) return answer(422, { error: error.message })
      if (error instanceof AppStoreUnreachableError) return answer(502, { error: error.message })
      throw error
    }
  }

  /**
   * Tell how an Android build of a phone app stands, or start one.
   * @param account - whose jail builds it, and whose key signs it for Google Play.
   */
  const androidBuild = async (
    record: SiteRecord, project: DevProject | undefined, account: string | undefined, target: 'android' | 'play', start: boolean, signal: AbortSignal,
  ): Promise<PhoneBuildAnswer> => {
    const told = (state: ServedPhoneBuildState, cloud: boolean): PhoneBuildAnswer =>
      state.state === 'elsewhere' ? { refused: 'unavailable' } : { build: state, cloud }
    if (servedPhones !== undefined && project?.kind === 'expo' && target === 'android') {
      return told(start ? servedPhones.start(servedPhoneApp(record, project, account)) : servedPhones.state(record.id), true)
    }
    // A folder another device holds is built there: this Host has no project to build.
    if (project === undefined || phoneBuilds === undefined) return { refused: 'unavailable' }
    if (!start) return told(phoneBuilds.state(project, target), false)
    if (project.kind !== 'expo') return { refused: 'not-phone-app' }
    if (ctx.get('devices')?.androidBuildTools() === undefined) return { refused: 'no-android-tools' }
    let state: ReturnType<PhoneBuilds['start']>
    if (target === 'android') state = phoneBuilds.start(project, basename(project.root), { target })
    else {
      const place = `${record.sessionId}\0${record.folder}`
      await ensureIdentifier(diskFiles(project.root), place)
      const key = await uploadKeyOf(place, account, signal)
      if (key === undefined) return told({ state: 'failed', detail: '' }, false)
      state = phoneBuilds.start(project, basename(project.root), { target, key })
    }
    return typeof state === 'string' ? { refused: state } : told(state, false)
  }

  /** A phone app as its way to Apple takes it, or undefined where this Host sends none. */
  const storeApp = async (
    record: SiteRecord, project: DevProject | undefined, account: string | undefined,
  ): Promise<StoreApp | undefined> =>
    project?.kind !== 'expo' || phoneStore === undefined ? undefined : {
      project, name: (await readListing(diskFiles(project.root))).name, place: `${record.sessionId}\0${record.folder}`, user: account,
    }

  ctx.effect(() => ctx.connection.fetch.register({
    path: PHONE_BUILD_ROUTE,
    methods: ['POST'],
    fetch: phoneAnswer(async (request) => {
      const found = await pageOf(request)
      if (found instanceof Response) return found
      const { record, body, user } = found
      const project = await projectOf(record, request.signal)
      const told = await androidBuild(
        record, project, user?.id, body.target === 'play' ? 'play' : 'android', body.start === true, request.signal,
      )
      if (told.refused !== undefined) return answer(409, { error: told.refused })
      // The page says where the app is built, and that its address is no computer's; a finished file's place is the Host's own.
      return answer(200, { ...told.build.state === 'made' ? { state: 'made' } : told.build, ...told.cloud ? { cloud: true } : {} })
    }),
  }), 'app-preview: /api/app-preview/phone-build')

  ctx.effect(() => ctx.connection.fetch.register({
    path: PHONE_FILE_ROUTE,
    methods: ['POST'],
    fetch: async (request) => {
      const found = await pageOf(request)
      if (found instanceof Response) return found
      const project = await projectOf(found.record, request.signal)
      const build = phoneBuilds?.state(project, 'play')
      if (project === undefined || build?.state !== 'made') return answer(404, { error: 'not found' })
      const size = await stat(build.file).then(file => file.size, () => undefined)
      if (size === undefined) return answer(404, { error: 'not found' })
      const name = encodeURIComponent(basename(project.root))
      return new Response(Readable.toWeb(createReadStream(build.file)) as ReadableStream<Uint8Array>, {
        headers: {
          'Content-Type': 'application/octet-stream',
          'Content-Length': String(size),
          'Content-Disposition': `attachment; filename*=UTF-8''${name}.aab`,
          'Cache-Control': 'private, no-store',
        },
      })
    },
  }), 'app-preview: /api/app-preview/phone-file')

  ctx.effect(() => ctx.connection.fetch.register({
    path: PHONE_STORE_ROUTE,
    methods: ['POST'],
    fetch: phoneAnswer(async (request) => {
      const found = await pageOf(request)
      if (found instanceof Response) return found
      const { record, body, user } = found
      const app = await storeApp(record, await projectOf(record, request.signal), user?.id)
      if (app === undefined || phoneStore === undefined) return answer(409, { error: 'unavailable' })
      const { issuerId, keyId, privateKey } = body
      if (typeof issuerId === 'string' && typeof keyId === 'string' && typeof privateKey === 'string') {
        return answer(200, await phoneStore.enter(app, { issuerId: issuerId.trim(), keyId: keyId.trim(), privateKey }, request.signal))
      }
      return answer(200, await (body.start === true ? phoneStore.start(app, request.signal) : phoneStore.state(app, request.signal)))
    }),
  }), 'app-preview: /api/app-preview/phone-store')

  /**
   * The files an app's store page is kept in. A computer's own Host reads the folder directly, wherever it is. One that
   * serves the builds of several accounts reaches it through the services that keep each of them to files of its own.
   */
  const listingFiles = (record: SiteRecord, project: DevProject, signal: AbortSignal): AppFiles =>
    config.serveBuilds ? servedFiles(record, signal) : diskFiles(project.root)

  ctx.effect(() => ctx.connection.fetch.register({
    path: PHONE_LISTING_ROUTE,
    methods: ['POST'],
    fetch: phoneAnswer(async (request) => {
      const found = await pageOf(request)
      if (found instanceof Response) return found
      const { body } = found
      const project = await projectOf(found.record, request.signal)
      if (project?.kind !== 'expo') return answer(409, { error: 'unavailable' })
      const text = (value: unknown): string | undefined => typeof value === 'string' ? value : undefined
      const bytes = (value: unknown): Uint8Array | undefined => typeof value === 'string' ? Buffer.from(value, 'base64') : undefined
      const change = {
        name: text(body.name)?.trim(), description: text(body.description)?.trim(), icon: bytes(body.icon),
        addScreenshot: bytes(body.addScreenshot), removeScreenshot: text(body.removeScreenshot),
      }
      const files = listingFiles(found.record, project, request.signal)
      await changeListing(files, Object.fromEntries(Object.entries(change).filter(([, value]) => value !== undefined)))
      return answer(200, await readListing(files))
    }),
  }), 'app-preview: /api/app-preview/phone-listing')

  /**
   * The addresses of a site: for an app that runs on its dev server, the routes its source files declare with a
   * literal path, or for an Expo app the places of its route files; else the pages in its folder. Folders whose names
   * start with a dot, the folders {@link Config.leftOutFolders} names and an app's build outputs are not read, nor more
   * than `routeScanFiles` files.
   */
  const addressesOf = async (record: SiteRecord, signal: AbortSignal): Promise<{ app: boolean; routes: string[] }> => {
    const base = await locate(record.sessionId, record.folder === '' ? '.' : record.folder, signal, false)
    if (base?.info.type !== 'directory') return { app: false, routes: [] }
    const kind = (await projectOf(record, signal))?.kind
    const app = kind !== undefined
    const skipped = new Set([...config.leftOutFolders, ...app ? BUILD_OUTPUTS.map(output => output.split('/')[0] as string) : []])
    const found: string[] = []
    let read = 0
    const walk = async (folder: FsTarget, prefix: string): Promise<void> => {
      for (const entry of await ctx.fs.listDir(folder, signal)) {
        if (read >= config.routeScanFiles) return
        if (!belongs(entry.name) || !ctx.fs.contains(base.target, entry.target)) continue
        const place = prefix === '' ? entry.name : `${prefix}/${entry.name}`
        if (entry.type === 'directory') {
          if (!skipped.has(entry.name)) await walk(entry.target, place)
        } else if (entry.type === 'file' && kind === 'expo') {
          read += 1
          const address = expoAddress(place)
          if (address !== undefined) found.push(address)
        } else if (entry.type === 'file' && app && ROUTE_SOURCES.test(entry.name)) {
          read += 1
          if ((entry.size ?? 0) <= config.maxFileBytes) {
            found.push(...routesIn(new TextDecoder().decode(await ctx.fs.readBytes(entry.target, signal, config.maxFileBytes))))
          }
        } else if (entry.type === 'file' && !app && /\.html?$/i.test(entry.name)) {
          read += 1
          found.push(pageAddress(place))
        }
      }
    }
    await walk(base.target, '')
    // An app's root route answers even when no source file names it.
    return { app, routes: sortedAddresses(app ? ['/', ...found] : found) }
  }

  ctx.effect(() => ctx.connection.fetch.register({
    path: ROUTES_ROUTE,
    methods: ['POST'],
    fetch: async (request) => {
      const found = await pageOf(request)
      return found instanceof Response ? found : answer(200, await addressesOf(found.record, request.signal))
    },
  }), 'app-preview: /api/app-preview/routes')

  /**
   * The source files of a site's folder, each with its place in the folder: every file but entries whose names start
   * with a dot, such as `.env`, the folders {@link Config.leftOutFolders} names, an app's build outputs, and anything
   * the folder does not itself contain. With `builds`, the top-level folders of an app's build outputs, `.output`
   * included, are walked too, and their files are marked `build`.
   * @returns the files, or undefined for a folder that is not there.
   * @throws PublishLimitError past `maxPublishFiles` or `maxPublishBytes`, which bound a download as they bound a publish.
   */
  const sourceOf = async (
    record: SiteRecord, signal: AbortSignal, builds = false,
  ): Promise<Array<{ place: string; target: FsTarget; build: boolean }> | undefined> => {
    const base = await locate(record.sessionId, record.folder === '' ? '.' : record.folder, signal, false)
    if (base?.info.type !== 'directory') return undefined
    const outputs = new Set(await projectOf(record, signal) === undefined ? [] : BUILD_OUTPUTS.map(output => output.split('/')[0] as string))
    const skipped = new Set([...config.leftOutFolders, ...builds ? [] : outputs])
    const found: Array<{ place: string; target: FsTarget; build: boolean }> = []
    let bytes = 0
    const walk = async (folder: FsTarget, prefix: string, build: boolean): Promise<void> => {
      for (const entry of await ctx.fs.listDir(folder, signal)) {
        const output = builds && prefix === '' && entry.type === 'directory' && outputs.has(entry.name)
        if (!belongs(entry.name) && !output) continue
        if (!ctx.fs.contains(base.target, entry.target)) continue
        const place = prefix === '' ? entry.name : `${prefix}/${entry.name}`
        if (entry.type === 'directory') {
          if (output || !skipped.has(entry.name)) await walk(entry.target, place, build || output)
        } else if (entry.type === 'file') {
          if (found.length >= config.maxPublishFiles) throw new PublishLimitError('too many files')
          bytes += entry.size ?? (await ctx.fs.stat(entry.target, signal))?.size ?? 0
          if (bytes > config.maxPublishBytes) throw new PublishLimitError('too many bytes')
          found.push({ place, target: entry.target, build })
        }
      }
    }
    await walk(base.target, '', false)
    return found
  }

  ctx.effect(() => ctx.connection.fetch.register({
    path: SOURCE_ROUTE,
    methods: ['POST'],
    fetch: async (request) => {
      const found = await pageOf(request)
      if (found instanceof Response) return found
      let files: Awaited<ReturnType<typeof sourceOf>>
      try {
        files = await sourceOf(found.record, request.signal)
      } catch (error: unknown) {
        if (error instanceof PublishLimitError) return answer(413, { error: 'the folder is too large to download' })
        if (isAbsent(error)) return answer(404, { error: 'not found' })
        throw error
      }
      if (files === undefined) return answer(404, { error: 'not found' })
      // The archive holds one folder named as the site's folder, as a downloaded project usually does.
      const folder = found.record.folder.split('/').filter(part => part !== '').pop() ?? found.record.name
      const entries = files.map(file => ({ name: `${folder}/${file.place}`, file: file.target }))
      const body = zipStream(entries, async (target, signal) => await ctx.fs.readBytes(target, signal, config.maxFileBytes), request.signal)
      const ascii = folder.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_')
      return new Response(body, {
        headers: {
          'Content-Type': 'application/zip',
          'Content-Disposition': `attachment; filename="${ascii}.zip"; filename*=UTF-8''${encodeURIComponent(folder)}.zip`,
          'Cache-Control': 'private, no-store',
        },
      })
    },
  }), 'app-preview: /api/app-preview/source')

  const versions = config.versionsDir === undefined ? undefined : new AppVersions(config.versionsDir, config.maxVersions)
  const scopedVersions = new Map<string, AppVersions>()
  const versionsStoreFor = async (bucket: string | undefined): Promise<AppVersions | undefined> => {
    if (config.versionsDir === undefined) return undefined
    if (bucket === undefined) return versions
    let store = scopedVersions.get(bucket)
    const dir = join(config.versionsDir, bucket)
    if (store === undefined) {
      store = new AppVersions(dir, config.maxVersions)
      scopedVersions.set(bucket, store)
    }
    const fileSync = ctx.get('fileSync')
    if (fileSync !== undefined && !sharedVersionBuckets.has(bucket) && !leftScopes.has(bucket)) {
      sharedVersionBuckets.add(bucket)
      try {
        await mkdir(dir, { recursive: true })
        await fileSync.share({ id: versionsFolderId(bucket), owner: bucket, path: dir })
      } catch (error: unknown) {
        sharedVersionBuckets.delete(bucket)
        ctx.logger.warn(`app-preview: sharing app versions failed: ${String(error)}`)
      }
    }
    return store
  }

  /**
   * A site folder's files as a version keeps them: its source, and on a Host serving builds the build it shows, each
   * with its freshness token and whether it is in a build output.
   * @returns the files, or undefined for a folder that is not there.
   * @throws PublishLimitError past `maxPublishFiles`, `maxPublishBytes` or a file's `maxFileBytes`, which bound a version
   * as they bound a publish.
   */
  const versionFilesOf = async (
    record: SiteRecord, signal: AbortSignal,
  ): Promise<Array<AppVersionFile & { build: boolean }> | undefined> => {
    const files = await sourceOf(record, signal, config.serveBuilds)
    if (files === undefined) return undefined
    const found: Array<AppVersionFile & { build: boolean }> = []
    for (const file of files) {
      const info = await ctx.fs.stat(file.target, signal)
      if (info?.type !== 'file') continue
      if (info.size !== undefined && info.size > config.maxFileBytes) throw new PublishLimitError('too many bytes')
      found.push({
        place: file.place, build: file.build, token: String(info.version),
        read: () => ctx.fs.readBytes(file.target, signal, config.maxFileBytes),
      })
    }
    return found
  }

  if (versions !== undefined) {
    /** Each Session's turn whose sites were last kept, and that keeping, which the turn's tool calls wait for. */
    const turnVersions = new Map<string, { readonly turn: number; readonly kept: Promise<void>; done: boolean }>()
    /** Keep each site of a Session as its turn finds it, read as the Session's owner; a site past the caps keeps none. */
    const keepSites = async (agent: Agent, signal: AbortSignal): Promise<void> => {
      const owner = agent.session.header.owner
      for (const record of names.ofSession(agent.session.id)) {
        const keep = async (): Promise<void> => {
          const files = await versionFilesOf(record, signal)
          if (files === undefined) return
          const store = await versionsStoreFor(await siteBucketFor(record.sessionId, owner)) ?? versions
          await store.keep(record.id, files, 'agent', Date.now())
        }
        const users = ctx.get('identityUsers')
        try {
          await (users === undefined ? keep() : users.runAs(owner === undefined ? undefined : { id: owner }, keep))
        } catch (error: unknown) {
          if (error instanceof PublishLimitError || isAbsent(error) || isTooLarge(error) || signal.aborted) continue
          ctx.logger.warn(`app-preview: keeping a version of ${record.folder} failed: ${String(error)}`)
        }
      }
    }
    // The keeping starts with a turn's first step, while the model answers, so the turn's first tool rarely waits.
    ctx.on('agent/pre-step', async ({ agent, turn, signal }, next): Promise<PreStepDecision> => {
      const id = agent.session.id
      if (turnVersions.get(id)?.turn !== turn) {
        const entry = { turn, kept: keepSites(agent, signal), done: false }
        void entry.kept.then(() => { entry.done = true })
        turnVersions.set(id, entry)
      }
      return await next()
    })
    ctx.on('tools/pre-execute', async (exec, next) => {
      const entry = exec.agent === undefined ? undefined : turnVersions.get(exec.agent.session.id)
      if (entry !== undefined && !entry.done && !exec.signal.aborted) await Promise.race([entry.kept, once(exec.signal, 'abort')])
      return await next()
    })
    ctx.on('agent/disposed', ({ agent }) => { turnVersions.delete(agent.session.id) })
  }

  /**
   * The files of a site's folder now, for a reader's request about its versions.
   * @returns the files, or the answer for a folder that is not there or is past the publish caps.
   */
  const filesNow = async (record: SiteRecord, signal: AbortSignal): Promise<Array<AppVersionFile & { build: boolean }> | Response> => {
    try {
      return await versionFilesOf(record, signal) ?? answer(404, { error: 'not found' })
    } catch (error: unknown) {
      if (error instanceof PublishLimitError) return answer(413, { error: 'the folder is too large to keep versions of' })
      if (isAbsent(error)) return answer(404, { error: 'not found' })
      throw error
    }
  }
  /** Whether a place of a site's folder is in an app's build output, which a reader neither compares nor hears of. */
  const buildPlaces = async (record: SiteRecord, signal: AbortSignal): Promise<(place: string) => boolean> => {
    const outputs = new Set(await projectOf(record, signal) === undefined ? [] : BUILD_OUTPUTS.map(output => output.split('/')[0] as string))
    return place => outputs.has(place.split('/')[0] as string)
  }
  /** The version a request names, or undefined for a body without one. */
  const versionIn = (body: Readonly<Record<string, unknown>> | null): AppVersionId | undefined =>
    typeof body?.version === 'string' && /^[0-9a-f]{64}$/.test(body.version) ? body.version as AppVersionId : undefined
  /** Text a reader can compare, or undefined for content that is not UTF-8 text. */
  const textOf = (bytes: Uint8Array): string | undefined => {
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    } catch {
      // TypeError: the content is not UTF-8, so there is no text to compare.
      return undefined
    }
  }

  ctx.effect(() => ctx.connection.fetch.register({
    path: VERSIONS_ROUTE,
    methods: ['POST'],
    fetch: async (request) => {
      const found = await pageOf(request)
      if (found instanceof Response) return found
      if (versions === undefined) return answer(200, { available: false, entries: [] })
      const files = await filesNow(found.record, request.signal)
      if (files instanceof Response) return files
      const bucket = await siteBucketFor(found.record.sessionId, found.record.owner ?? found.user?.id)
      const store = await versionsStoreFor(bucket) ?? versions
      // The folder as it is now is no earlier version, even when a turn kept it.
      const { hashes } = await store.hashes(found.record.id, files)
      const build = await buildPlaces(found.record, request.signal)
      const primaryEntries = await store.list(found.record.id)
      const entries = primaryEntries.length > 0 || store === versions ? primaryEntries : await versions.list(found.record.id)
      const holder = entries === primaryEntries ? store : versions
      // Hosts that serve builds keep the build with the source, so one source is several versions; only it is compared.
      const sourceOnly = (listed: Readonly<Record<string, string>>): string =>
        JSON.stringify(Object.entries(listed).filter(([place]) => !build(place)).sort(([left], [right]) => (left < right ? -1 : 1)))
      const now = sourceOnly(hashes)
      const current = new Set<AppVersionId>()
      await mapBounded(entries, FILE_CONCURRENCY, async ({ version }) => {
        const listed = await holder.listed(found.record.id, version)
        if (listed === undefined || sourceOnly(listed) === now) current.add(version)
      })
      const earlier = entries.filter(entry => !current.has(entry.version))
      return answer(200, { available: true, entries: earlier })
    },
  }), 'app-preview: /api/app-preview/versions')

  /** A kept content, or undefined while it has yet to arrive from the device that kept it. */
  const arrived = async (content: Promise<Uint8Array>): Promise<Uint8Array | undefined> => {
    try {
      return await content
    } catch (error: unknown) {
      if (error instanceof VersionContentMissingError) return undefined
      throw error
    }
  }

  ctx.effect(() => ctx.connection.fetch.register({
    path: VERSION_CHANGES_ROUTE,
    methods: ['POST'],
    fetch: async (request) => {
      const found = await pageOf(request)
      if (found instanceof Response) return found
      const version = versionIn(found.body)
      if (version === undefined) return answer(400, { error: 'a version is required' })
      const bucket = await siteBucketFor(found.record.sessionId, found.record.owner ?? found.user?.id)
      const primaryStore = await versionsStoreFor(bucket)
      let store = primaryStore ?? versions
      let kept = await store?.files(found.record.id, version)
      if (kept === undefined && versions !== undefined && store !== versions) {
        store = versions
        kept = await versions.files(found.record.id, version)
      }
      if (store === undefined || kept === undefined) return answer(404, { error: 'not found' })
      const files = await filesNow(found.record, request.signal)
      if (files instanceof Response) return files
      const { hashes } = await store.hashes(found.record.id, files)
      const build = await buildPlaces(found.record, request.signal)
      const byPlace = new Map(files.map(file => [file.place, file]))
      const changes: Array<{ place: string; before: string | null; now: string | null }> = []
      for (const place of [...new Set([...Object.keys(kept), ...Object.keys(hashes)])].sort()) {
        if (kept[place] === hashes[place] || build(place)) continue
        const was = kept[place]
        const file = byPlace.get(place)
        const earlier = was === undefined ? null : await arrived(store.content(found.record.id, was))
        if (earlier === undefined) return answer(404, { error: 'not found' })
        const before = earlier === null ? null : textOf(earlier)
        const now = file === undefined ? null : textOf(await file.read())
        // A file that is not text on either side is put back by a restore but has no text to compare.
        if (before !== undefined && now !== undefined) changes.push({ place, before, now })
      }
      return answer(200, { files: changes })
    },
  }), 'app-preview: /api/app-preview/versions/changes')

  ctx.effect(() => ctx.connection.fetch.register({
    path: VERSION_RESTORE_ROUTE,
    methods: ['POST'],
    fetch: async (request) => {
      const found = await pageOf(request)
      if (found instanceof Response) return found
      const version = versionIn(found.body)
      if (version === undefined) return answer(400, { error: 'a version is required' })
      const site = found.record.id
      const bucket = await siteBucketFor(found.record.sessionId, found.record.owner ?? found.user?.id)
      const primaryStore = await versionsStoreFor(bucket)
      let store = primaryStore ?? versions
      let kept = await store?.files(site, version)
      if (kept === undefined && versions !== undefined && store !== versions) {
        store = versions
        kept = await versions.files(site, version)
      }
      if (store === undefined || kept === undefined) return answer(404, { error: 'not found' })
      const files = await filesNow(found.record, request.signal)
      if (files instanceof Response) return files
      const { hashes } = await store.hashes(site, files)
      const build = await buildPlaces(found.record, request.signal)
      const written: Array<{ place: string; bytes: Uint8Array; reported: boolean }> = []
      for (const [place, hash] of Object.entries(kept)) {
        if (hashes[place] === hash) continue
        const bytes = await arrived(store.content(site, hash))
        if (bytes === undefined) return answer(404, { error: 'not found' })
        written.push({ place, bytes, reported: !build(place) })
      }
      // The folder as the restore finds it stays an earlier version, so the restore itself can be undone. Keeping it can
      // drop the oldest version, which may be the one restored, so its contents are read before.
      await (primaryStore ?? store).keep(site, files, 'editor', Date.now())
      // A version a computer kept lists no build, since a computer builds on its own; the build here then stays.
      const listsBuild = Object.keys(kept).some(build)
      const removed = Object.keys(hashes).filter(place => kept[place] === undefined && (listsBuild || !build(place)))
        .map(place => ({ place, reported: !build(place) }))
      try {
        await ctx.workspaceFiles.restoreFiles(found.record.sessionId, found.record.folder, written, removed, request.signal)
      } catch (error: unknown) {
        const code = refusedWrite(error)
        if (code !== undefined) return answer(403, { error: code })
        throw error
      }
      return answer(200, { restored: true })
    },
  }), 'app-preview: /api/app-preview/versions/restore')

  /**
   * Copy a workspace folder into a published copy's folder: the files {@link listFolder} lists.
   * @param phone - whether the folder is a phone app's build, whose pages draw the phone on a computer.
   * @throws PublishLimitError when the folder passes the byte or file cap.
   * @throws PublishCredentialError before anything is written, when a file holds a credential.
   */
  const copyFolder = async (base: FsTarget, to: string, signal: AbortSignal, phone: boolean): Promise<void> => {
    const files = await listFolder(base, signal)
    await refuseCredentials(files, signal)
    await mapBounded(files, COPY_CONCURRENCY, async (file) => {
      const content = await file.read(signal)
      const path = join(to, ...file.path.split('/'))
      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, phone && path.endsWith('.html') ? withPhonePage(Buffer.from(content).toString('utf8'), 'online') : content)
    })
  }

  const leftOut = new Set(config.leftOutFolders)
  /** What a page, script or stylesheet names: its references as written, and the import maps of a page. */
  interface Named { readonly references: readonly string[]; readonly imports: ReturnType<typeof importMapsIn> | undefined }
  /** One file as a folder's last listing read it, under the freshness token the file had then. */
  interface ListedHash { readonly version: string; readonly hash: string; readonly size: number; readonly named?: Named }
  /** Each folder's files as its last listing hashed them, by place, so a file that has not changed is not read again. */
  const listedHashes = new Map<string, ReadonlyMap<string, ListedHash>>()

  /**
   * List a folder for a publish, each file with its place in the site, its hash and its size: every file it contains
   * outside the folders {@link Config.leftOutFolders} names, and those folders' files the others reference, found by
   * following the references of pages, scripts and stylesheets. Entries whose names start with a dot are left out, as
   * is anything the folder does not itself contain.
   * @param beside - the folder's kept copy: a referenced file of a left-out folder that is not here, since file sync
   * carries no `node_modules`, is taken from it, as the preview serves it.
   * @throws PublishLimitError for a folder past `maxPublishFiles` or `maxPublishBytes`.
   */
  const listFolder = async (base: FsTarget, signal: AbortSignal, beside?: KeptListing): Promise<ListedFile[]> => {
    const files: ListedFile[] = []
    const placed = new Set<string>()
    // The files whose references are followed, until they are.
    let pending: Array<{ readonly place: string; readonly named: Named }> = []
    const namedIn = (place: string, content: Uint8Array): Named | undefined => {
      if (leftOut.size === 0 || !TRACED.test(place)) return undefined
      const text = new TextDecoder().decode(content)
      return { references: [...new Set(referencesIn(text))], imports: /\.html?$/i.test(place) ? importMapsIn(text, place) : undefined }
    }
    let bytes = 0
    const known = listedHashes.get(base.targetKey)
    // Stored before the walk, so a listing a cap stops still spares the next one the files it read.
    const hashes = new Map<string, ListedHash>()
    listedHashes.set(base.targetKey, hashes)
    const push = (place: string, hash: string, size: number, read: ListedFile['read']): void => {
      if (files.length >= config.maxPublishFiles) throw new PublishLimitError('too many files')
      bytes += size
      if (bytes > config.maxPublishBytes) throw new PublishLimitError('too many bytes')
      files.push({ path: place, hash, size, read })
      placed.add(place)
    }
    const readerOf = (target: FsTarget): ListedFile['read'] => reading => ctx.fs.readBytes(target, reading, config.maxFileBytes)
    /** A file's hash, and its references where they are followed, read again only when the file changed. */
    const hashOf = async (place: string, target: FsTarget, version: string | undefined): Promise<Omit<ListedHash, 'version'>> => {
      const before = version === undefined ? undefined : known?.get(place)
      if (before !== undefined && before.version === version) {
        hashes.set(place, before)
        return before
      }
      const content = await ctx.fs.readBytes(target, signal, config.maxFileBytes)
      const named = namedIn(place, content)
      const found = {
        hash: createHash('sha256').update(content).digest('hex'), size: content.byteLength, ...named === undefined ? {} : { named },
      }
      if (version !== undefined) hashes.set(place, { version, ...found })
      return found
    }
    const found: Array<{ readonly place: string; readonly target: FsTarget; readonly version: string | undefined }> = []
    const walk = async (folder: FsTarget, prefix: string): Promise<void> => {
      for (const entry of await ctx.fs.listDir(folder, signal)) {
        if (!belongs(entry.name)) continue
        if (!ctx.fs.contains(base, entry.target)) continue
        const place = prefix === '' ? entry.name : `${prefix}/${entry.name}`
        if (entry.type === 'directory') {
          if (!leftOut.has(entry.name)) await walk(entry.target, place)
        } else if (entry.type === 'file') {
          if (found.length >= config.maxPublishFiles) throw new PublishLimitError('too many files')
          found.push({ place, target: entry.target, version: entry.version === undefined ? undefined : String(entry.version) })
        }
      }
    }
    await walk(base, '')
    const read = new Map<string, Omit<ListedHash, 'version'>>()
    let reading = 0
    await mapBounded(found, COPY_CONCURRENCY, async ({ place, target, version }) => {
      const file = await hashOf(place, target, version)
      reading += file.size
      if (reading > config.maxPublishBytes) throw new PublishLimitError('too many bytes')
      read.set(place, file)
    })
    const maps = new Map<string, string>()
    for (const { place, target } of found) {
      const file = read.get(place) as Omit<ListedHash, 'version'>
      push(place, file.hash, file.size, readerOf(target))
      if (file.named === undefined) continue
      pending.push({ place, named: file.named })
      for (const [key, value] of file.named.imports ?? []) maps.set(key, value)
    }
    const root = ctx.fs.processPath(base)
    const tried = new Set<string>()
    /**
     * The places a reference may name. A rooted one in a project's build output also counts from that output, which is
     * the root the build is served from: Expo writes package images and icon fonts to `dist/assets/node_modules`.
     */
    const placesOf = (place: string, reference: string): string[] => {
      const named = resolveReference(place, reference, maps)
      const places = named === undefined ? [] : [named]
      if (!reference.startsWith('/')) return places
      for (const output of BUILD_OUTPUTS) {
        const inside = place.startsWith(`${output}/`) ? resolveReference(place.slice(output.length + 1), reference, maps) : undefined
        if (inside !== undefined) places.push(`${output}/${inside}`)
      }
      return places
    }
    while (pending.length > 0) {
      const wanted = pending.flatMap(({ place, named }) => named.references.flatMap(reference => placesOf(place, reference)))
      pending = []
      const fresh = [...new Set(wanted)].filter(place => !placed.has(place) && !tried.has(place) && isLeftOut(place, leftOut))
      for (const place of fresh) tried.add(place)
      await mapBounded(fresh.filter(place => !place.split('/').some(segment => segment.startsWith('.'))), COPY_CONCURRENCY, async (place) => {
        const target = await ctx.fs.resolve(join(root, ...place.split('/')), { signal }).catch(() => undefined)
        const info = target === undefined || !ctx.fs.contains(base, target) ? undefined : await ctx.fs.stat(target, signal)
        if (target !== undefined && info?.type === 'file') {
          const file = await hashOf(place, target, String(info.version))
          push(place, file.hash, file.size, readerOf(target))
          if (file.named !== undefined) pending.push({ place, named: file.named })
          return
        }
        const kept = beside?.get(place)
        // Bytes that have yet to arrive leave the file out, as it is left out without a copy.
        const content = await kept?.read(signal).catch(() => undefined)
        if (kept === undefined || content === undefined) return
        push(place, kept.hash, kept.size, kept.read)
        const named = namedIn(place, content)
        if (named !== undefined) pending.push({ place, named })
      })
    }
    return files
  }

  /**
   * The digest a publish records of a folder's files, which `PublishedSite.digest` describes.
   * @param files - the folder's files, as {@link listFolder} lists them.
   * @returns the SHA-256 of their places and hashes, in place order, as hex.
   */
  const digestOf = (files: readonly PublishFile[]): string => {
    const hash = createHash('sha256')
    for (const file of [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))) hash.update(`${file.path}\0${file.hash}\n`)
    return hash.digest('hex')
  }

  /**
   * The digest that shows whether a site changed since its publish. A project is compared by its source, without its
   * build and its packages, so a device that builds it and one that serves its last build answer the same; any other
   * site by the files a publish sends.
   * @param source - the site's folder.
   * @returns the digest, or undefined for a folder past the publish caps.
   */
  const siteDigest = async (record: SiteRecord, source: FsTarget, signal: AbortSignal): Promise<string | undefined> => {
    try {
      const files = await listFolder(source, signal)
      if (await projectOf(record, signal) === undefined) return digestOf(files)
      const outputs = new Set(BUILD_OUTPUTS.map(output => output.split('/')[0] as string))
      return digestOf(files.filter(file => !isLeftOut(file.path, leftOut) && !outputs.has(file.path.split('/')[0] as string)))
    } catch (error: unknown) {
      if (error instanceof PublishLimitError) return undefined
      throw error
    }
  }

  /**
   * Where a folder sits in its owner's Aeven folder, which file sync copies to the Aeven API's machine: the folder
   * itself when it is inside, else its synced copy, such as a folder of the former chats folder, which file sync keeps
   * in the Aeven folder's `chats/`.
   * @returns the path inside the Aeven folder with `/` separators, empty for the Aeven folder itself; undefined for a
   * folder with no synced copy, or on a Host without an Aeven folder.
   */
  const syncedPlace = async (owner: string, base: FsTarget): Promise<string | undefined> => {
    const folder = ctx.get('aevenFolder')
    const root = await folder?.folderOf(owner).catch(() => undefined)
    if (folder === undefined || root === undefined) return undefined
    const insideOf = (path: string): string | undefined => {
      const inside = relative(root, path)
      return inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside) ? undefined : inside.split(sep).join('/')
    }
    const path = ctx.fs.processPath(base)
    const own = insideOf(path)
    if (own !== undefined) return own
    const copy = await folder.localPath(owner, path).catch(() => undefined)
    return copy === undefined ? undefined : insideOf(copy)
  }

  /**
   * Where each file of a project's build sits in the project folder, for the directory to take from the owner's
   * synced copy of it: `public/<path>` for a file the build copied from the project's `public/` folder, which a
   * file of that size there is taken to be, else its place in the build output. The directory checks every hash, so
   * a wrong guess only leaves the file to be uploaded.
   * @param origin - the project folder and its build output's path inside it.
   * @param files - the build's files, by their place in the site.
   * @returns each file with where it sits; a place the directory would refuse, inside a dot folder, is left out.
   */
  const placedInProject = async (
    origin: BuildOrigin, files: readonly PublishFile[], signal: AbortSignal,
  ): Promise<PreparedFile[]> => {
    const root = ctx.fs.processPath(origin.root)
    const visible = (place: string): boolean => !place.split('/').some(segment => segment.startsWith('.'))
    return await Promise.all(files.map(async (file): Promise<PreparedFile> => {
      const copied = `public/${file.path}`
      const target = await ctx.fs.resolve(join(root, ...copied.split('/')), { signal }).catch(() => undefined)
      const info = target !== undefined && ctx.fs.contains(origin.root, target)
        ? await ctx.fs.stat(target, signal).catch(() => undefined)
        : undefined
      if (info?.type === 'file' && info.size === file.size) return { ...file, from: copied }
      const built = `${origin.output}/${file.path}`
      return visible(built) ? { ...file, from: built } : file
    }))
  }

  /** Hashes of text files found without a credential, so a file that has not changed is not read again for the next publish. */
  const withoutCredential = new Set<string>()

  /**
   * Refuse files everyone is about to read while one of them holds a credential.
   * @param files - the files of a publish.
   * @throws PublishCredentialError naming the first such file.
   */
  const refuseCredentials = async (files: readonly ListedFile[], signal: AbortSignal): Promise<void> => {
    const unread = files.filter(file => holdsText(file.path) && !withoutCredential.has(file.hash))
    await mapBounded(unread, COPY_CONCURRENCY, async (file) => {
      const credential = credentialIn(Buffer.from(await file.read(signal)).toString('utf8'))
      if (credential !== undefined) throw new PublishCredentialError(file.path, credential)
      withoutCredential.add(file.hash)
    })
  }

  /**
   * List a folder and send the account directory the files it does not hold yet: what the owner's synced folder
   * holds the directory takes there, the rest is uploaded a few files at a time. A kept copy is not in the synced
   * folder, so the directory takes none of its files there.
   * @param source - the folder, or the kept copy's files.
   * @param origin - for a project's build, the project folder and the build output's path inside it: the directory
   * then takes from the synced copy of the project, where most of a build's bytes already are as `public/` files.
   * @param listing - the folder's listing when it is already being read; absent, the folder is listed here.
   * @returns the folder's files, all held by the directory once sent, or why the directory refused.
   * @throws PublishCredentialError before anything is sent, when a file holds a credential.
   */
  const sendFolder = async (
    record: SiteRecord, owner: string, source: PublishSource, signal: AbortSignal, origin?: BuildOrigin, listing?: Promise<ListedFile[]>,
  ): Promise<PublishFile[] | DirectoryRefusal> => {
    /* v8 ignore next -- called only where the directory exists. */
    if (directory === undefined) return 'unavailable'
    transfers.set(record.id, { sent: 0, total: undefined })
    const listed = 'kept' in source ? source.kept : await (listing ?? listFolder(source.folder, signal, source.beside))
    await refuseCredentials(listed, signal)
    const files: PublishFile[] = listed.map(({ path, hash, size }) => ({ path, hash, size }))
    const byHash = new Map(listed.map(file => [file.hash, file]))
    const missing = origin === undefined
      ? await directory.prepare(owner, record.id, files, 'kept' in source ? undefined : await syncedPlace(owner, source.folder))
      : await directory.prepare(owner, record.id, await placedInProject(origin, files, signal), await syncedPlace(owner, origin.root))
    if (typeof missing === 'string') return missing
    const wanted = [...new Set(missing)]
    const moving = { sent: 0, total: wanted.reduce((sum, hash) => sum + (byHash.get(hash)?.size ?? 0), 0) }
    transfers.set(record.id, moving)
    let next = 0
    let refused: DirectoryRefusal | undefined
    // A few lanes, each taking the next file when its last one is sent: the connection stays full and little is held.
    const lane = async (): Promise<void> => {
      while (refused === undefined && next < wanted.length) {
        const file = byHash.get(wanted[next++] as string)
        /* v8 ignore next -- the directory names only hashes it was given. */
        if (file === undefined) { refused = 'invalid-files'; return }
        const bytes = await file.read(signal)
        const result = await directory.upload(owner, record.id, file.hash, bytes, file.path)
        if (result !== undefined) refused ??= result
        moving.sent += file.size
      }
    }
    await Promise.all(Array.from({ length: Math.min(config.uploadConcurrency, wanted.length) }, lane))
    return refused ?? files
  }

  /**
   * Each site's latest transfer of files to the account directory: bytes sent so far of those it lacked, with the
   * total undefined while the folder is still listed. It reads how far a publish has come.
   */
  const transfers = new Map<string, { sent: number; total: number | undefined }>()
  /** Each site's publish while it runs, and whether it is building the project, sending files or making them live. */
  const publishing = new Map<string, 'building' | 'sending' | 'committing'>()

  /**
   * How far a site's publish has come: the first tenth while the project is built and the folder is listed, up to
   * nine tenths as its files are sent, then the rest while they are made live.
   * @returns the fraction done, or undefined when no publish of the site runs.
   */
  const progressOf = (id: string): number | undefined => {
    const phase = publishing.get(id)
    if (phase === undefined) return undefined
    if (phase === 'committing') return 0.95
    if (phase === 'building') return 0.02
    const moving = transfers.get(id)
    if (moving?.total === undefined) return 0.05
    return 0.1 + 0.8 * (moving.total === 0 ? 1 : Math.min(1, moving.sent / moving.total))
  }

  /**
   * Each site's transfer started ahead of a publish, while it runs, with its listing of the folder: undefined for a
   * folder that could not be listed.
   */
  const staging = new Map<string, { readonly running: Promise<unknown>; readonly listed: Promise<ListedFile[] | undefined> }>()
  /** Aborts the transfers started ahead of a publish when the plugin stops. */
  const stopped = new AbortController()
  // Disposal ends only once the work it aborts has settled, so no copy, record, or answer is written after it.
  ctx.effect(() => async () => {
    stopped.abort()
    while (detached.size > 0) await Promise.all(detached)
  }, 'app-preview: work no caller waits on')

  /** Each folder whose copy is being kept, by its copy's name, and whether a change asked for another keeping once it ends. */
  const keeping = new Map<string, { again: boolean }>()
  /** The stamp each folder's copy was last kept under, by its copy's name. */
  const keptUnder = new Map<string, string>()
  /** Folders whose last keeping a publish cap stopped, by their copy's name. */
  const tooLarge = new Set<string>()
  /**
   * Keep a copy of a page folder this Host holds, as the acting user; see {@link AppProjects.keepCopy}. A request made
   * while the folder's copy is being kept, other than one under the stamp that keeping runs under, keeps it again
   * once that ends, so a change made meanwhile reaches the copy.
   * A shared conversation's copy is kept for its project, and for its creator too, whose devices of an earlier version
   * read it there.
   * @param folder - the folder as its site names it, empty for the workspace root.
   * @param account - the account the copy is kept for.
   */
  function keepCopy(sessionId: SessionId, folder: string, account: string | undefined, stamp?: string): void {
    if (!config.keepCopies || pageCopies === undefined) return
    if (account === undefined && ctx.get('sessions')?.get(sessionId)?.header.project === undefined) return
    const key = PageCopies.keyOf(sessionId, folder)
    if (stamp !== undefined && keptUnder.get(key) === stamp) return
    const running = keeping.get(key)
    if (running !== undefined) {
      running.again = true
      return
    }
    const entry = { again: false }
    keeping.set(key, entry)
    const signal = stopped.signal
    const run = async (): Promise<void> => {
      const header = await headerOf(sessionId)
      const scopes = header?.project === undefined ? [account] : [`project-${header.project}`, account === header.owner ? account : undefined]
      // A turn runs as the conversation's creator, who may be no member of this device.
      const members = header?.project === undefined ? [] : ctx.get('sync')?.projectMembers(header.project) ?? []
      const device = [account, ...members].map(one => one === undefined ? undefined : deviceOf(one)).find(one => one !== undefined)
      const base = await locate(sessionId, folder === '' ? '.' : folder, signal, false).catch(() => undefined)
      if (base?.info.type !== 'directory') return
      // A folder file sync brought here lacks its package files; the copy the device that has them kept stays whole.
      const files = await listFolder(base.target, signal, await keptListing(sessionId, folder, account))
      const byPath = new Map(files.map(file => [file.path, file]))
      for (const scope of scopes) {
        if (scope === undefined) continue
        await shareCopies(scope)
        const changed = await pageCopies.keep(scope, key, files.map(({ path, hash, size }) => ({ path, hash, size })), async (file) => {
          const listed = byPath.get(file.path)
          /* v8 ignore next -- the copy asks only for files of the list it was given. */
          if (listed === undefined) throw new Error(`no file at ${file.path}`)
          return await listed.read(signal)
        }, device)
        await sendCopies(scope, changed)
      }
    }
    detach(run()
      .then(() => { tooLarge.delete(key) })
      .catch((error: unknown) => {
        // A folder past the caps is reported once; it is tried again on every later request, in case it shrank.
        const repeated = error instanceof PublishLimitError && tooLarge.has(key)
        if (error instanceof PublishLimitError) tooLarge.add(key)
        if (!signal.aborted && !repeated) ctx.logger.warn(`app-preview: keeping a copy of "${folder}" failed: ${String(error)}`)
      })
      .finally(() => {
        keeping.delete(key)
        // A folder that could not be kept, such as one past the caps, is not read again until it changes.
        if (stamp !== undefined && !signal.aborted) keptUnder.set(key, stamp)
        if (entry.again && !signal.aborted) keepCopy(sessionId, folder, account)
      }))
  }

  /**
   * Keep the copies of a conversation's sites whose folders hold a path, read as the conversation's owner: every
   * site of the conversation when no path is given.
   * @param path - a changed path as its conversation's sites name folders: workspace-relative, or absolute without
   * its leading `/`.
   */
  const keepSessionCopies = (sessionId: SessionId, owner: string | undefined, path?: string): void => {
    if (!config.keepCopies || owner === undefined) return
    const keep = (): void => {
      for (const record of names.ofSession(sessionId)) {
        const inside = path === undefined || record.folder === '' || path === record.folder || path.startsWith(`${record.folder}/`)
        if (inside) keepCopy(sessionId, record.folder, owner)
      }
    }
    const users = ctx.get('identityUsers')
    if (users === undefined) keep()
    else users.runAs({ id: owner }, keep)
  }

  if (config.keepCopies) {
    // A turn's commands change files without announcing them, so each site of the conversation is kept again when it ends.
    ctx.on('agent/status', ({ agent, status }) => {
      if (status === 'idle') keepSessionCopies(agent.session.id, agent.session.header.owner)
    })
    ctx.on('workspace-files/changed', (sessionId, path) => {
      const owner = ctx.get('sessions')?.get(sessionId)?.header.owner ?? ctx.get('identityUsers')?.actingUser()?.id
      keepSessionCopies(sessionId, owner, path.replace(/^\/+/, ''))
    })
  }

  /**
   * Send a folder's files ahead of a publish, such as while its owner reads the publish dialog, so the publish itself
   * finds them held. A site has one such transfer at a time; a failed one only leaves its files for the publish to send.
   * @param source - the folder, or the kept copy's files.
   * @returns the transfer's listing of the folder, or undefined for a folder that could not be listed.
   */
  const stage = (record: SiteRecord, owner: string, source: PublishSource): Promise<ListedFile[] | undefined> => {
    const known = staging.get(record.id)
    if (known !== undefined) return known.listed
    const listing = 'kept' in source ? Promise.resolve([...source.kept]) : listFolder(source.folder, stopped.signal, source.beside)
    // A listing that fails, such as for a folder past the caps, leaves the transfer and the comparison without one.
    const listed = listing.catch(() => undefined)
    // The directory files the transfer under the site, so the site's name is claimed there first.
    const running = held(record)
      .then(current => sendFolder(current, owner, source, stopped.signal, undefined, listing))
      .catch(() => undefined)
    staging.set(record.id, { running, listed })
    detach(running.finally(() => {
      staging.delete(record.id)
      if (!publishing.has(record.id)) transfers.delete(record.id)
    }))
    return listed
  }

  /**
   * Publish a folder to the account directory, which serves it at the site's public address: list and hash its
   * files, send only those the directory does not hold yet, then make the publish live there.
   * @param source - the folder, or the kept copy's files.
   * @returns the published page's address and time with the digest of the files sent, or why the directory refused.
   */
  const publishLive = async (
    record: SiteRecord, owner: string, source: PublishSource, page: string, signal: AbortSignal, origin?: BuildOrigin,
  ): Promise<{ url: string; at: number; digest: string } | DirectoryRefusal> => {
    /* v8 ignore next -- called only where the directory exists. */
    if (directory === undefined) return 'unavailable'
    publishing.set(record.id, 'sending')
    try {
      // A transfer started ahead of this publish finishes first, so no file is sent twice; its progress counts.
      await staging.get(record.id)?.running
      const files = await sendFolder(record, owner, source, signal, origin)
      if (typeof files === 'string') return files
      publishing.set(record.id, 'committing')
      const done = await directory.commit(owner, record.id, files, page)
      // A file the API held when asked can be gone by the commit; one more round sends it.
      if (done !== 'missing-files') return typeof done === 'string' ? done : { ...done, digest: digestOf(files) }
      publishing.set(record.id, 'sending')
      const resent = await sendFolder(record, owner, source, signal, origin)
      if (typeof resent === 'string') return resent
      publishing.set(record.id, 'committing')
      const again = await directory.commit(owner, record.id, resent, page)
      return typeof again === 'string' ? again : { ...again, digest: digestOf(resent) }
    } finally {
      publishing.delete(record.id)
      transfers.delete(record.id)
    }
  }

  /**
   * Build a site's project, when its folder is one the preview runs through a dev server, and find the site the build
   * wrote: the first of {@link BUILD_OUTPUTS} that holds an `index.html`. With served builds, the project's last build
   * is published as it is, without building. Runs as the caller.
   * @returns the folder the build wrote and its path inside the project folder, `failed` for a build that failed or
   * wrote no page, or undefined for a folder published as it is.
   */
  const builtOf = async (
    record: SiteRecord, signal: AbortSignal,
  ): Promise<{ base: { target: FsTarget }; output: string } | 'failed' | undefined> => {
    const project = await projectOf(record, signal)
    if (config.serveBuilds && project !== undefined) {
      const output = await outputOf(record, signal)
      const base = output === undefined ? undefined : await locate(record.sessionId, within(record.folder, output), signal, false)
      return output !== undefined && base?.info.type === 'directory' ? { base, output } : 'failed'
    }
    if (devServers === undefined || project?.builds !== true) return undefined
    publishing.set(record.id, 'building')
    try {
      // An app made on another device arrives without its packages, which its build needs.
      if (!await devServers.install(project) || !await devServers.build(project, signal)) return 'failed'
      for (const output of BUILD_OUTPUTS) {
        const index = await locate(record.sessionId, within(record.folder, `${output}/index.html`), signal, false).catch(() => undefined)
        if (index?.info.type !== 'file') continue
        const base = await locate(record.sessionId, within(record.folder, output), signal, false)
        if (base?.info.type === 'directory') return { base, output }
      }
      ctx.logger.warn(`app-preview: the build of ${project.root} wrote no index.html in ${BUILD_OUTPUTS.join(', ')}`)
      return 'failed'
    } finally {
      if (publishing.get(record.id) === 'building') publishing.delete(record.id)
    }
  }

  /**
   * Whether a served project's last build is missing or older than its source, so publishing it would put an earlier
   * version online. File sync keeps the files' own times. Runs as the caller.
   */
  const buildIsOld = async (record: SiteRecord, signal: AbortSignal): Promise<boolean> => {
    if (!config.serveBuilds || await projectOf(record, signal) === undefined) return false
    if (await outputOf(record, signal) === undefined) return true
    const changed = { source: 0, build: 0 }
    const files = await sourceOf(record, signal, true) ?? []
    for (const file of files) {
      const at = (await stat(ctx.fs.processPath(file.target)).catch(() => undefined))?.mtimeMs ?? 0
      const kind = file.build ? 'build' : 'source'
      changed[kind] = Math.max(changed[kind], at)
    }
    return changed.source > changed.build + BUILD_AGE_MS
  }

  /** The conversation and page a publish or unpublish request names, or the refusal to answer with. */
  const requested = async (request: Request): Promise<{ sessionId: SessionId; path: string } | Response> => {
    let body: { sessionId?: unknown; path?: unknown } | null
    try {
      body = await request.json() as { sessionId?: unknown; path?: unknown } | null
    } catch {
      return answer(400, { error: 'a JSON body is required' })
    }
    const named = typeof body?.path === 'string'
      ? workspacePath(`/${body.path.split('/').map(encodeURIComponent).join('/')}`)
      : undefined
    if (typeof body?.sessionId !== 'string' || body.sessionId === '' || named === undefined) {
      return answer(400, { error: 'sessionId and a path are required' })
    }
    const users = ctx.get('identityUsers')
    if (users?.enforcing === true && users.actingUser() === undefined) return answer(401, { error: 'not signed in' })
    const sessionId = brandString<SessionId>(body.sessionId)
    return { sessionId, path: await keyedPath(sessionId, named, request.signal) }
  }

  /**
   * The folder of a site as this Host holds it, as the caller.
   * @param folder - the folder as its site names it, empty for the workspace root.
   * @returns the folder's entry, or undefined when this Host does not hold it.
   */
  const heldFolder = async (sessionId: SessionId, folder: string, signal: AbortSignal): Promise<Awaited<ReturnType<typeof locate>>> => {
    try {
      return await locate(sessionId, folder === '' ? '.' : folder, signal, false)
    } catch (error: unknown) {
      if (isAbsent(error)) return undefined
      throw error
    }
  }

  /** The files of the copy of a folder that was kept last; see {@link copyScopes}. */
  const keptFiles = async (sessionId: SessionId, folder: string, account: string | undefined): ReturnType<PageCopies['files']> => {
    const [scope] = await copyScopes(sessionId, folder, account)
    return scope === undefined ? undefined : await pageCopies?.files(scope, PageCopies.keyOf(sessionId, folder))
  }

  /**
   * The files of a folder's kept copy, for a caller who may reach the conversation: the shared project's copy for a
   * conversation of one, else the account's own.
   * @param folder - the folder as its site names it.
   * @param account - the caller's account.
   * @returns the files by place, or undefined when no copy is kept, this Host reads none, or the conversation is not
   * the caller's.
   */
  const keptListing = async (sessionId: SessionId, folder: string, account: string | undefined): Promise<KeptListing | undefined> => {
    if (pageCopies === undefined || account === undefined) return undefined
    const header = await headerOf(sessionId)
    if (header !== undefined && ctx.get('identityUsers')?.mayReach(header) === false) return undefined
    const files = await keptFiles(sessionId, folder, account)
    return files === undefined ? undefined : new Map(files.map(file => [file.path, { ...file, read: () => file.read() }]))
  }

  /**
   * The files of the copy another device of `account` or of the conversation's shared project kept of a page's folder,
   * which this Host does not hold, for the account directory to publish. A project the preview runs is published from
   * its build, which the kept copy lacks.
   * @param path - the page, keyed as {@link keyedPath} keys it.
   * @returns the kept files, `project` for a project's folder, or undefined when no copy of the page is kept for
   * `account` or this Host publishes to no account directory.
   */
  const keptSource = async (
    sessionId: SessionId, path: string, signal: AbortSignal, account: string | undefined,
  ): Promise<{ readonly kept: readonly ListedFile[] } | 'project' | undefined> => {
    if (directory === undefined || account === undefined) return undefined
    if (!await opens(sessionId, path, signal, { account })) return undefined
    const files = await keptFiles(sessionId, placeOf(path).folder, account)
    if (files === undefined) return undefined
    const manifest = files.find(file => file.path === 'package.json')
    if (manifest !== undefined && devProjectOf(Buffer.from(await manifest.read()).toString('utf8'), undefined) !== undefined) return 'project'
    return { kept: files.map(({ path: place, hash, size, read }) => ({ path: place, hash, size, read: () => read() })) }
  }

  /**
   * Publish a page's folder that another device of the account holds, from the copy that device kept, so the site's
   * owner can update or publish it while working on any device.
   * @param path - the page, keyed as {@link keyedPath} keys it.
   * @param account - the caller, who owns the kept copy.
   * @returns the published copy's address and time, or the status and error to refuse with.
   */
  const publishKept = async (
    sessionId: SessionId, path: string, signal: AbortSignal, account: string | undefined,
  ): Promise<{ readonly published: AppPreviewPublished } | { readonly status: number; readonly error: string }> => {
    const kept = await keptSource(sessionId, path, signal, account)
    if (kept === 'project') return { status: 422, error: 'the project did not build' }
    if (kept === undefined || account === undefined) return { status: 404, error: 'not found' }
    const { folder, page } = placeOf(path)
    const record = await siteFor(sessionId, folder, account)
    /* v8 ignore next -- a site named for an account has that account as its owner. */
    if (record.owner === undefined) return { status: 404, error: 'not found' }
    let done = await publishLive(record, record.owner, kept, page, signal)
    if (done === 'signed-out' && account !== record.owner) {
      done = await publishLive(record, account, kept, page, signal)
    }
    if (typeof done === 'string') return { status: refusalStatus(done), error: done }
    const live = await recordPublished(record, { page, at: done.at, url: done.url, digest: done.digest })
    const published = live === undefined ? undefined : publishedOf(live)
    /* v8 ignore next -- the record was read from the registry just above, and a publish records its copy. */
    return published === undefined ? { status: 404, error: 'not found' } : { published }
  }

  /** Why a publish of a page another device holds was refused, with that device's name when it is known. */
  type ElsewhereRefusal = { readonly status: number; readonly error: string; readonly device?: string }
  /** A publish this Host asked the device that holds a page's folder to make. */
  interface Forwarding {
    readonly request: PublishRequest
    readonly owner: string
    /** The folder's name in the copies, from {@link PageCopies.keyOf}. */
    readonly key: string
    /** The holding device's name. */
    readonly device: string
    /** Whether the folder is a project, whose publish needs its build, which no copy holds. */
    readonly project: boolean
    /** Set once the device started the publish. */
    started: boolean
    /** The publish's outcome, once known. */
    outcome?: { readonly published: AppPreviewPublished } | ElsewhereRefusal
  }
  /** Each site's publish forwarded from this Host, by site id: while it runs, then its outcome until another replaces it. */
  const forwardings = new Map<string, Forwarding>()

  /**
   * Take what the conversation's other devices have sent, up to `receiveMs`: one of them may have said a moment ago
   * that it changed the page, and that reaches this device later than the other knows it to be sent.
   */
  const receiveSent = async (sessionId: SessionId, account: string | undefined, signal: AbortSignal): Promise<void> => {
    const sync = ctx.get('sync')
    if (sync === undefined) return
    const scopes = new Set([await siteBucketFor(sessionId, account), account].filter(scope => scope !== undefined))
    const ended = AbortSignal.any([signal, AbortSignal.timeout(config.receiveMs)])
    const over = Promise.withResolvers<void>()
    const end = (): void => { over.resolve() }
    ended.addEventListener('abort', end, { once: true })
    const received = Promise.all([...scopes].map(scope => sync.receive(scope))).catch((error: unknown) => {
      ctx.logger.debug(`app-preview: publishing without asking for newer changes: ${String(error)}`)
    })
    await Promise.race([received, over.promise])
    ended.removeEventListener('abort', end)
  }

  /**
   * The device whose changes to a conversation's files have yet to arrive here, after a wait for them, or undefined
   * when all are here. Publishing without them would put the version before them online.
   */
  const filesMissing = async (sessionId: SessionId, signal: AbortSignal) =>
    await ctx.serial('workspace/session-files-missing', sessionId, signal)
  /** Why a publish here is refused while files are missing; undefined when none is. */
  const filesRefusal = (missing: Awaited<ReturnType<typeof filesMissing>>): ElsewhereRefusal | undefined => {
    if (missing === undefined) return undefined
    return missing.connected || missing.device === undefined
      ? { status: 504, error: 'timeout' }
      : { status: 409, error: 'desktop-offline', device: missing.device }
  }

  /**
   * Wait for the device a publish was forwarded to, as the site's owner: a device that has not started it within
   * `forwardAckMs`, or has not ended it within `forwardTimeoutMs`, loses the request. A page published as files is
   * then published from its kept copy; a project's publish fails.
   */
  const awaitForwarded = async (record: SiteRecord, forwarding: Forwarding): Promise<void> => {
    const { request, owner, key } = forwarding
    /* v8 ignore next -- a publish is forwarded only where copies are kept. */
    if (pageCopies === undefined) return
    const current = (): boolean => forwardings.get(record.id) === forwarding && !stopped.signal.aborted
    while (current()) {
      const result = await pageCopies.resultOf(owner, key)
      if (result?.id === request.id && result.state === 'started') forwarding.started = true
      if (result?.id === request.id && result.state !== 'started') {
        if (result.state === 'published') {
          const { url, at, digest } = result.published
          // The device stores the same record for the account's devices; this Host shows it at once, under the name the
          // site has by now, and leaves one that arrived with its publish as it is.
          await syncSessionSites(record.sessionId, owner)
          if (names.withId(record.id)?.published?.at !== at) {
            await recordPublished(record, { page: request.page, at, url, ...digest === undefined ? {} : { digest } })
          }
          forwarding.outcome = { published: { url, at } }
        } else {
          forwarding.outcome = { status: result.status, error: result.error, device: forwarding.device }
        }
        await sendCopies(owner, [await pageCopies.withdraw(owner, key, request.id)])
        return
      }
      if (accountNow() > request.at + (forwarding.started ? config.forwardTimeoutMs : config.forwardAckMs)) {
        await sendCopies(owner, [await pageCopies.withdraw(owner, key, request.id)])
        if (!current()) return
        if (forwarding.started || forwarding.project) {
          forwarding.outcome = forwarding.started
            ? { status: 504, error: 'timeout' }
            : { status: 504, error: 'desktop-unreachable', device: forwarding.device }
          return
        }
        const users = ctx.get('identityUsers')
        const fallback = async (): Promise<Awaited<ReturnType<typeof publishKept>> | ElsewhereRefusal> =>
          filesRefusal(await filesMissing(record.sessionId, stopped.signal))
            ?? await publishKept(record.sessionId, within(record.folder, request.page), stopped.signal, owner)
        const done = await (users === undefined ? fallback() : users.runAs({ id: owner }, fallback))
        if (current()) forwarding.outcome = 'published' in done ? { published: done.published } : done
        return
      }
      await sleep(config.forwardPollMs, undefined, { signal: stopped.signal }).catch(() => undefined)
    }
  }

  /** Another desktop of the account that keeps a folder's copy, a present one first, or undefined when none is known. */
  const holderOf = async (sessionId: SessionId, folder: string, account: string) => {
    const desktops = ctx.get('sessionHandoff')?.devicesOf(account)?.desktops ?? []
    const found: Array<typeof desktops[number]> = []
    for (const scope of await copyScopes(sessionId, folder, account)) {
      const holder = await pageCopies?.holder(scope, PageCopies.keyOf(sessionId, folder))
      if (holder === deviceOf(account)) continue
      found.push(...desktops.filter(one => one.device === holder))
    }
    return found.find(one => one.present) ?? found[0]
  }
  /** Whether a desktop that keeps a folder's copy is there to be asked to publish it. */
  const holderPresent = async (sessionId: SessionId, folder: string, account: string | undefined): Promise<boolean> =>
    account !== undefined && (await holderOf(sessionId, folder, account))?.present === true

  /**
   * Publish a page whose folder this Host does not hold, for the caller who owns its kept copy. When the device that
   * holds the folder is present, it is asked to publish the folder itself, from its files as they are now and, for a
   * project, from a fresh build; the answer comes back through the copies. Otherwise a page published as files is
   * published from its copy, and a project's publish is refused.
   * @param path - the page, keyed as {@link keyedPath} keys it.
   * @param account - the caller.
   * @returns the published copy, the device the publish was forwarded to, or the status and error to refuse with.
   */
  const publishElsewhere = async (
    sessionId: SessionId, path: string, signal: AbortSignal, account: string | undefined,
  ): Promise<{ readonly published: AppPreviewPublished } | { readonly forwarded: string } | ElsewhereRefusal> => {
    const kept = await keptSource(sessionId, path, signal, account)
    if (kept === undefined || account === undefined || pageCopies === undefined) return { status: 404, error: 'not found' }
    const { folder, page } = placeOf(path)
    const key = PageCopies.keyOf(sessionId, folder)
    const desktop = await holderOf(sessionId, folder, account)
    if (desktop?.present === true) {
      const record = await siteFor(sessionId, folder, account)
      const running = forwardings.get(record.id)
      if (running !== undefined && running.outcome === undefined) return { forwarded: running.device }
      // The request goes through the account's own copies, so only a device signed in to the account publishes for it.
      const request: PublishRequest = {
        id: randomBytes(16).toString('hex'), site: record.id, sessionId, folder, page, at: accountNow(), device: desktop.device,
      }
      const forwarding: Forwarding = { request, owner: account, key, device: desktop.name, project: kept === 'project', started: false }
      forwardings.set(record.id, forwarding)
      await sendCopies(account, [await pageCopies.request(account, key, request)])
      detach(awaitForwarded(record, forwarding).catch((error: unknown) => {
        if (forwardings.get(record.id) === forwarding) forwarding.outcome = { status: 500, error: 'failed' }
        ctx.logger.warn(`app-preview: waiting for the publish of "${folder}" on ${desktop.name} failed: ${String(error)}`)
      }))
      return { forwarded: desktop.name }
    }
    if (kept === 'project') return { status: 409, error: 'desktop-offline', ...desktop === undefined ? {} : { device: desktop.name } }
    return await publishKept(sessionId, path, signal, account)
  }

  /** Log a failed look for publish requests; the next look tries again. */
  const servingFailed = (error: unknown): void => { ctx.logger.warn(`app-preview: reading publish requests failed: ${String(error)}`) }
  /** Request ids of the publish requests this Host is serving. */
  const serving = new Set<string>()
  /**
   * Publish the folders other devices of an account asked this Host to publish: each request for a folder whose kept
   * copy this device wrote and still holds, not yet answered and younger than `forwardTimeoutMs`. Runs as the account.
   */
  const serveRequests = async (owner: string): Promise<void> => {
    if (!config.keepCopies || pageCopies === undefined) return
    const device = deviceOf(owner)
    for (const { key, request } of await pageCopies.requests(owner)) {
      if (serving.has(request.id) || accountNow() > request.at + config.forwardTimeoutMs) continue
      if ((await pageCopies.resultOf(owner, key))?.id === request.id) continue
      // A request names the device that wrote the folder's copy; another device that holds a folder of the same name leaves it.
      if (device === undefined || (request.device ?? await pageCopies.holder(owner, key)) !== device) continue
      serving.add(request.id)
      const users = ctx.get('identityUsers')
      const serve = (): Promise<void> => serveRequest(owner, key, request)
      detach((users === undefined ? serve() : users.runAs({ id: owner }, serve))
        .catch((error: unknown) => { ctx.logger.warn(`app-preview: publishing "${request.folder}" for another device failed: ${String(error)}`) })
        .finally(() => { serving.delete(request.id) }))
    }
  }
  /** Publish one requested folder this Host holds and answer the request: started, then published or failed. */
  const serveRequest = async (owner: string, key: string, request: PublishRequest): Promise<void> => {
    /* v8 ignore next -- requests are served only where copies are kept. */
    if (pageCopies === undefined) return
    const sessionId = brandString<SessionId>(request.sessionId)
    const signal = stopped.signal
    if (await heldFolder(sessionId, request.folder, signal) === undefined) return
    await sendCopies(owner, [await pageCopies.answer(owner, key, { id: request.id, state: 'started' })])
    let done: Awaited<ReturnType<typeof publishSite>>
    try {
      done = await publishSite(sessionId, within(request.folder, request.page), signal, owner)
    } catch (error: unknown) {
      ctx.logger.warn(`app-preview: publishing "${request.folder}" for another device failed: ${String(error)}`)
      done = { status: 500, error: 'failed' }
    }
    const digest = names.known(sessionId, request.folder)?.published?.digest
    const answered = await pageCopies.answer(owner, key, 'published' in done
      ? { id: request.id, state: 'published', published: { ...done.published, ...digest === undefined ? {} : { digest } } }
      : { id: request.id, state: 'failed', status: done.status, error: done.error })
    await sendCopies(owner, [answered, await pageCopies.withdraw(owner, key, request.id)])
  }
  if (config.keepCopies && pageCopies !== undefined) {
    // File sync announces a copies folder whose files changed; a timer also looks, for a change it announced to no one.
    ctx.on('file-sync/folder', (folder) => {
      const owner = copiesOwners.get(folder)
      if (owner !== undefined) detach(serveRequests(owner).catch(servingFailed))
    })
    ctx.effect(() => {
      const timer = setInterval(() => {
        for (const owner of sharedCopies) detach(serveRequests(owner).catch(servingFailed))
      }, config.requestPollMs)
      timer.unref()
      return () => { clearInterval(timer) }
    }, 'app-preview: publish requests of other devices')
  }

  /** The digest a publish records of a folder; none for one whose last build is older than its source, so it shows as changed. */
  const builtDigest = async (record: SiteRecord, source: FsTarget, signal: AbortSignal): Promise<string | undefined> =>
    await buildIsOld(record, signal) ? undefined : await siteDigest(record, source, signal)

  /**
   * Publish the folder of a page, or replace its published copy: a project the preview runs through its dev server
   * publishes what its build writes. The lookups run as the caller, so a conversation of another account reads as
   * absent. Both the publish route and the `publish_app` tool publish through this.
   * @param sessionId - the conversation.
   * @param path - the page, keyed as {@link keyedPath} keys it.
   * @param signal - aborts the publish.
   * @param account - the account the site is claimed for, the caller's.
   * @returns the published copy's address and time, or the status and error to refuse with, and where the error's name
   * does not say it all, `reason` for the agent.
   */
  const publishSite = async (
    sessionId: SessionId, path: string, signal: AbortSignal, account: string | undefined,
  ): Promise<
    { readonly published: AppPreviewPublished } | { readonly status: number; readonly error: string; readonly reason?: string }
  > => {
    const { folder, page } = placeOf(path)
    try {
      const source = await heldFolder(sessionId, folder, signal)
      if (source === undefined) return await publishKept(sessionId, path, signal, account)
      if (!await opens(sessionId, path, signal) || source.info.type !== 'directory') return { status: 404, error: 'not found' }
      const record = await siteFor(sessionId, folder, account)
      const built = await builtOf(record, signal)
      if (built === 'failed') return { status: 422, error: 'the project did not build' }
      const base = built?.base ?? source
      const inside = built === undefined ? page : 'index.html'
      let live: SiteRecord | undefined
      const primary = record.owner ?? account
      if (directory !== undefined && primary !== undefined) {
        const origin = built === undefined ? undefined : { root: source.target, output: built.output }
        const reader = account ?? primary
        const sent: PublishSource = built === undefined
          ? { folder: base.target, beside: await keptListing(sessionId, folder, reader) }
          : await buildSource(record, base.target, built.output, reader, signal)
        let done = await publishLive(record, primary, sent, inside, signal, origin)
        // If another member of a shared project publishes while the original creator has no live token here, retry as the acting member.
        if (done === 'signed-out' && account !== undefined && account !== primary) {
          done = await publishLive(record, account, sent, inside, signal, origin)
        }
        if (typeof done === 'string') return { status: refusalStatus(done), error: done }
        const digest = built === undefined ? done.digest : await builtDigest(record, source.target, signal)
        live = await recordPublished(record, { page: inside, at: done.at, url: done.url, ...digest === undefined ? {} : { digest } })
      } else {
        const phone = built !== undefined && (await projectOf(record, signal))?.kind === 'expo'
        await copies.replace(record.name, root => copyFolder(base.target, root, signal, phone))
        const digest = await builtDigest(record, source.target, signal)
        live = await recordPublished(record, { page: inside, at: accountNow(), ...digest === undefined ? {} : { digest } })
      }
      const published = live === undefined ? undefined : publishedOf(live)
      /* v8 ignore next -- the record was read from the registry just above, and a publish records its copy. */
      return published === undefined ? { status: 404, error: 'not found' } : { published }
    } catch (error: unknown) {
      if (error instanceof PublishCredentialError) return { status: 422, error: 'holds-credential', reason: error.message }
      if (error instanceof PublishLimitError) {
        return { status: 413, error: error.message === 'too many files' ? 'too-many-files' : 'publish-too-large' }
      }
      if (isTooLarge(error)) return { status: 413, error: 'file-too-large' }
      if (isAbsent(error)) return { status: 404, error: 'not found' }
      throw error
    }
  }

  /**
   * Publish a page for the caller wherever its current files can be published: on the device that holds its folder
   * when this Host does not, or holds only an older build than that device can make, else here.
   */
  const publishAnywhere = async (
    sessionId: SessionId, path: string, signal: AbortSignal, account: string | undefined,
  ): ReturnType<typeof publishElsewhere> => {
    const { folder } = placeOf(path)
    await receiveSent(sessionId, account, signal)
    // The device that holds the folder publishes its files as they are now, so nothing waits for them to arrive here.
    if (await heldFolder(sessionId, folder, signal) === undefined && await holderPresent(sessionId, folder, account)) {
      return await publishElsewhere(sessionId, path, signal, account)
    }
    const missing = await filesMissing(sessionId, signal)
    const refusal = filesRefusal(missing)
    if (refusal !== undefined) {
      const holder = account === undefined ? undefined : await holderOf(sessionId, folder, account)
      if (missing?.connected === true && holder?.present === true && holder.name === missing.device) {
        const asked = await publishElsewhere(sessionId, path, signal, account)
        if ('forwarded' in asked) return asked
      }
      return refusal
    }
    if (await heldFolder(sessionId, folder, signal) === undefined) return await publishElsewhere(sessionId, path, signal, account)
    const record = names.known(sessionId, folder)
    if (record !== undefined && await buildIsOld(record, signal).catch(() => false) && await holderPresent(sessionId, folder, account)) {
      const asked = await publishElsewhere(sessionId, path, signal, account)
      if ('forwarded' in asked) return asked
    }
    return await publishSite(sessionId, path, signal, account)
  }

  /**
   * The kept copy's files of a project's build, by their place in it: file sync carries no `node_modules`, and Expo
   * writes package images and icon fonts to `assets/node_modules` in its build.
   */
  const besideBuild = async (record: SiteRecord, output: string, account: string | undefined): Promise<KeptListing | undefined> => {
    const kept = await keptListing(record.sessionId, record.folder, account)
    return kept === undefined ? undefined : new Map([...kept]
      .filter(([place]) => place.startsWith(`${output}/`))
      .map(([place, file]) => [place.slice(output.length + 1), file]))
  }

  /** What a share link's site is sent from, its entry page, and for a project built here where the build sits. */
  interface ShareSource { readonly source: PublishSource; readonly page: string; readonly origin?: BuildOrigin }
  /**
   * A phone app's build as it goes online: its pages draw the phone on a computer, as {@link withPhonePage} states.
   * @returns the build's files, the pages among them changed and hashed again.
   */
  const phoneBuild = async (files: readonly ListedFile[], signal: AbortSignal): Promise<PublishSource> => ({
    kept: await Promise.all(files.map(async (file) => {
      if (!file.path.endsWith('.html')) return file
      const bytes = Buffer.from(withPhonePage(Buffer.from(await file.read(signal)).toString('utf8'), 'online'))
      return { path: file.path, hash: createHash('sha256').update(bytes).digest('hex'), size: bytes.byteLength, read: () => Promise.resolve(bytes) }
    })),
  })
  /** What a project's build is sent from: its folder, with its kept copy's package files, and for a phone app the phone. */
  const buildSource = async (
    record: SiteRecord, built: FsTarget, output: string, account: string | undefined, signal: AbortSignal,
  ): Promise<PublishSource> => {
    const beside = await besideBuild(record, output, account)
    return (await projectOf(record, signal))?.kind === 'expo'
      ? await phoneBuild(await listFolder(built, signal, beside), signal)
      : { folder: built, beside }
  }
  /**
   * What a share link's site is sent from for a page whose folder this Host holds: its project's build, else the
   * folder with the package files its kept copy adds. Runs as the caller.
   * @param folder - the page's folder on this Host.
   * @returns the files and the site's entry page, or `build-failed`.
   */
  const heldShare = async (
    record: SiteRecord, folder: FsTarget, page: string, account: string, signal: AbortSignal,
  ): Promise<ShareSource | 'build-failed'> => {
    const built = await builtOf(record, signal)
    if (built === 'failed') return 'build-failed'
    if (built !== undefined) {
      return {
        source: await buildSource(record, built.base.target, built.output, account, signal),
        page: 'index.html',
        origin: { root: folder, output: built.output },
      }
    }
    return { source: { folder, beside: await keptListing(record.sessionId, record.folder, account) }, page }
  }
  /**
   * What a share link's site is sent from for a page whose folder this Host does not hold: the folder's kept copy, or
   * for a project the build that copy holds, as {@link Config.serveBuilds} publishes a held project's last build.
   * @param path - the page, keyed as {@link keyedPath} keys it.
   * @returns the files and the site's entry page, or why there is nothing to send.
   */
  const keptShare = async (
    sessionId: SessionId, path: string, account: string, signal: AbortSignal,
  ): Promise<ShareSource | 'not-found' | 'build-failed'> => {
    const { folder, page } = placeOf(path)
    const kept = await keptListing(sessionId, folder, account)
    if (kept === undefined) return 'not-found'
    const manifest = await kept.get('package.json')?.read(signal)
    const project = manifest === undefined ? undefined : devProjectOf(Buffer.from(manifest).toString('utf8'), undefined)
    if (project === undefined) return kept.has(page) ? { source: { kept: [...kept.values()] }, page } : 'not-found'
    const output = BUILD_OUTPUTS.find(place => kept.has(`${place}/index.html`))
    if (output === undefined) return 'build-failed'
    const built = [...kept.values()].filter(file => file.path.startsWith(`${output}/`))
      .map(file => ({ ...file, path: file.path.slice(output.length + 1) }))
    return { source: project.kind === 'expo' ? await phoneBuild(built, signal) : { kept: built }, page: 'index.html' }
  }

  /**
   * Build and send a page's app under the site of a share link: {@link AppProjects.shareSite}.
   * @returns the app's address, or why it was not put online.
   */
  const shareSite = async (sessionId: SessionId, path: string, account: string, signal: AbortSignal): Promise<SharedSiteResult> => {
    if (directory === undefined) return { refused: 'unavailable' }
    const named = workspacePath(`/${path.split('/').map(encodeURIComponent).join('/')}`)
    if (named === undefined) return { refused: 'not-found' }
    // A build page is keyed by its app's site, which another device may have recorded.
    await syncSessionSites(sessionId, account)
    const keyed = await keyedPath(sessionId, named, signal)
    const { folder, page } = placeOf(keyed)
    try {
      const source = await heldFolder(sessionId, folder, signal)
      const kept = source === undefined ? await keptShare(sessionId, keyed, account, signal) : undefined
      if (typeof kept === 'string') return { refused: kept }
      if (kept === undefined && (source?.info.type !== 'directory' || !await opens(sessionId, keyed, signal))) return { refused: 'not-found' }
      // The directory files a site under a 32-hex id and serves it under one DNS label; both follow from the account,
      // conversation, and folder, so the same app shared again replaces its copy and nothing needs to be stored here.
      const seed = createHash('sha256').update(`share-site\n${account}\n${sessionId}\n${folder}`).digest('hex')
      const record: SiteRecord = { name: `s${seed.slice(32, 63)}`, id: seed.slice(0, 32), sessionId, folder, owner: account, createdAt: Date.now() }
      const claimed = await directory.claim(account, record.id, record.name)
      if (claimed !== undefined) return { refused: claimed === 'signed-out' ? 'signed-out' : 'unavailable' }
      const sent = kept ?? (source === undefined ? 'not-found' : await heldShare(record, source.target, page, account, signal))
      if (typeof sent === 'string') return { refused: sent }
      const done = await publishLive(record, account, sent.source, sent.page, signal, sent.origin)
      if (typeof done !== 'string') return { url: done.url }
      if (done === 'signed-out') return { refused: 'signed-out' }
      return { refused: done === 'publish-too-large' || done === 'too-many-files' || done === 'file-too-large' || done === 'too-large' ? 'too-large' : 'unavailable' }
    } catch (error: unknown) {
      if (error instanceof PublishLimitError || isTooLarge(error)) return { refused: 'too-large' }
      if (error instanceof PublishCredentialError) return { refused: 'holds-credential' }
      if (isAbsent(error)) return { refused: 'not-found' }
      throw error
    }
  }

  ctx.effect(() => ctx.connection.fetch.register({
    path: PUBLISH_ROUTE,
    methods: ['POST'],
    fetch: async (request) => {
      const asked = await requested(request)
      if (asked instanceof Response) return asked
      const account = ctx.get('identityUsers')?.actingUser()?.id
      const done = await publishAnywhere(asked.sessionId, asked.path, request.signal, account)
      if ('published' in done) return answer(200, done.published)
      // The device that holds the folder publishes it; the progress route answers how that publish ended.
      if ('forwarded' in done) return answer(202, { forwarded: true, device: done.forwarded })
      return answer(done.status, { error: done.error, ...'device' in done ? { device: done.device } : {} })
    },
  }), 'app-preview: /api/app-preview/publish')

  /**
   * Send the files of the copy another device of the caller kept of a page's folder ahead of its publish, and answer
   * whether they differ from the site's published copy.
   * @param path - the page, keyed as {@link keyedPath} keys it.
   * @returns the stage route's answer.
   */
  const stageKept = async (sessionId: SessionId, path: string, signal: AbortSignal): Promise<Response> => {
    const caller = ctx.get('identityUsers')?.actingUser()?.id
    // The site is the one the device that holds the folder recorded.
    await syncSessionSites(sessionId, caller)
    const kept = await keptSource(sessionId, path, signal, caller)
    if (kept === undefined || caller === undefined) return answer(404, { error: 'not found' })
    if (kept === 'project') return answer(200, { staged: false, changed: null })
    const record = names.known(sessionId, placeOf(path).folder)
    if (record?.owner === undefined) return answer(200, { staged: false, changed: null })
    void stage(record, record.owner, kept)
    const recorded = record.published?.digest
    return answer(202, { staged: true, changed: recorded === undefined ? null : digestOf(kept.kept) !== recorded })
  }

  ctx.effect(() => ctx.connection.fetch.register({
    path: STAGE_ROUTE,
    methods: ['POST'],
    fetch: async (request) => {
      const asked = await requested(request)
      if (asked instanceof Response) return asked
      const { sessionId, path } = asked
      const { folder } = placeOf(path)
      try {
        const base = await heldFolder(sessionId, folder, request.signal)
        if (base === undefined) return await stageKept(sessionId, path, request.signal)
        if (!await opens(sessionId, path, request.signal) || base.info.type !== 'directory') return answer(404, { error: 'not found' })
        await syncSessionSites(sessionId, ctx.get('identityUsers')?.actingUser()?.id)
        const record = names.known(sessionId, folder)
        const recorded = record?.published?.digest
        const account = ctx.get('identityUsers')?.actingUser()?.id ?? record?.owner
        // Only a site the account directory serves publishes by transfer; a Host's own copy is taken at publish time.
        // A project's publish sends what its build writes, which only the publish itself runs.
        const listing = directory === undefined || record?.owner === undefined || await projectOf(record, request.signal) !== undefined
          ? undefined
          : stage(record, record.owner, { folder: base.target, beside: await keptListing(sessionId, folder, account) })
        const status = listing === undefined ? 200 : 202
        const staged = listing !== undefined
        if (record === undefined || recorded === undefined) return answer(status, { staged, changed: null })
        // The transfer's listing is the folder's current files, so the folder is read once.
        const listed = await listing
        const digest = listed !== undefined
          ? digestOf(listed)
          : listing === undefined ? await siteDigest(record, base.target, request.signal) : undefined
        return answer(status, { staged, changed: digest === undefined ? null : digest !== recorded })
      } catch (error: unknown) {
        if (isTooLarge(error)) return answer(413, { error: 'file-too-large' })
        if (isAbsent(error)) return answer(404, { error: 'not found' })
        throw error
      }
    },
  }), 'app-preview: /api/app-preview/stage')

  ctx.effect(() => ctx.connection.fetch.register({
    path: PROGRESS_ROUTE,
    methods: ['POST'],
    fetch: async (request) => {
      const asked = await requested(request)
      if (asked instanceof Response) return asked
      const record = names.known(asked.sessionId, placeOf(asked.path).folder)
      const users = ctx.get('identityUsers')
      const caller = users?.actingUser()?.id
      if (record === undefined) return answer(200, { progress: null })
      if (record.owner !== undefined && record.owner !== caller) {
        const header = ctx.get('sessions')?.get(asked.sessionId)?.header
          ?? (await ctx.get('sessionPersistence')?.snapshot(asked.sessionId).catch(() => undefined))?.header
        if (header === undefined || users?.mayReach(header) !== true) return answer(200, { progress: null })
      }
      const progress = progressOf(record.id)
      const forwarding = forwardings.get(record.id)
      if (progress !== undefined || forwarding === undefined) return answer(200, { progress: progress ?? null })
      // A publish forwarded to the device that holds the folder: its phase, then how it ended.
      const { outcome } = forwarding
      if (outcome === undefined) return answer(200, { progress: forwarding.started ? 0.5 : 0.05, forwarded: { state: 'running' } })
      return answer(200, {
        progress: null,
        forwarded: 'published' in outcome
          ? { state: 'published', published: outcome.published }
          : { state: 'failed', error: outcome.error, ...outcome.device === undefined ? {} : { device: outcome.device } },
      })
    },
  }), 'app-preview: /api/app-preview/progress')

  /**
   * Look a requested page up as the caller, including the copy the caller's other device kept of a page this Host
   * does not hold.
   * @returns the `404` to answer when the caller cannot open it as a page, or undefined when it can.
   */
  const notOwnPage = async (asked: { sessionId: SessionId; path: string }, signal: AbortSignal): Promise<Response | undefined> => {
    const caller = ctx.get('identityUsers')?.actingUser()?.id
    return await opens(asked.sessionId, asked.path, signal, { account: caller }) ? undefined : answer(404, { error: 'not found' })
  }

  ctx.effect(() => ctx.connection.fetch.register({
    path: RENAME_ROUTE,
    methods: ['POST'],
    fetch: async (request) => {
      const body = await request.clone().json().catch(() => null) as { name?: unknown } | null
      const asked = await requested(request)
      if (asked instanceof Response) return asked
      if (typeof body?.name !== 'string') return answer(400, { error: 'a name is required' })
      // The lookup runs as the caller, so only the conversation's owner renames its site.
      const missing = await notOwnPage(asked, request.signal)
      if (missing !== undefined) return missing
      const user = ctx.get('identityUsers')?.actingUser()
      const place = placeOf(asked.path)
      const { owner } = await syncSessionSites(asked.sessionId, user?.id)
      const current = await names.of(asked.sessionId, place.folder, owner)
      const chosen = body.name.trim().toLowerCase()
      if (chosen !== current.name) {
        const refusal = names.refusal(chosen)
        if (refusal !== undefined) return answer(409, { error: refusal })
        // The directory holds the new name before this Host serves under it.
        const primary = current.owner ?? user?.id
        let refused = directory === undefined || primary === undefined
          ? undefined
          : await directory.claim(primary, current.id, chosen)
        if (refused === 'signed-out' && directory !== undefined && user?.id !== undefined && user.id !== primary) {
          refused = await directory.claim(user.id, current.id, chosen)
        }
        if (refused === 'invalid-name') return answer(409, { error: 'invalid' })
        if (refused === 'name-taken') return answer(409, { error: 'taken' })
        if (refused !== undefined) return answer(503, { error: refused })
      }
      const named = names.withId(current.id) ?? current
      const renamed = await names.rename(named.name, chosen, directory !== undefined && named.owner !== undefined)
      /* v8 ignore next -- the record was read from the registry just above. */
      if (renamed === undefined) return answer(404, { error: 'not found' })
      if (renamed === 'invalid' || renamed === 'taken') return answer(409, { error: renamed })
      if (renamed.name !== named.name && directory === undefined) await copies.move(named.name, renamed.name)
      return answer(200, await openedOf(renamed, place.page, user, request.signal))
    },
  }), 'app-preview: /api/app-preview/rename')

  /** Read the address an invitation route's body names. */
  const emailOf = async (request: Request): Promise<string | undefined> => {
    const body = await request.clone().json().catch(() => null) as { email?: unknown } | null
    return typeof body?.email === 'string' && body.email.trim() !== '' ? body.email.trim() : undefined
  }

  /**
   * The owner's site for an invitation route: the caller's own conversation, on a Host that can invite.
   * @returns the site and the origin of the app that asked, or the response that refuses the request.
   */
  const shareable = async (request: Request): Promise<{ record: SiteRecord; owner: string; page: string; app: string } | Response> => {
    const asked = await requested(request)
    if (asked instanceof Response) return asked
    // The lookup runs as the caller, so only the conversation's owner invites to its site.
    const missing = await notOwnPage(asked, request.signal)
    if (missing !== undefined) return missing
    const owner = ctx.get('identityUsers')?.actingUser()?.id
    if (directory === undefined || owner === undefined) return answer(404, { error: 'not found' })
    const { folder, page } = placeOf(asked.path)
    // The folder's copy and site record go to the account's other devices, so an invited reader opens the file on the
    // app while this Host is off, as an opened page's do.
    keepCopy(asked.sessionId, folder, owner)
    const record = await siteFor(asked.sessionId, folder, owner)
    return { record, owner: record.owner ?? owner, page, app: appOf(request) }
  }

  /** The origin of the app an invited reader signs in to; see {@link Config.appUrl}. */
  const appOf = (request: Request): string =>
    config.appUrl ?? request.headers.get('origin') ?? new URL(request.url).origin

  /** What an invitation route answers: the list, and the link that leads an invited reader to this page. */
  const invitesOf = (shared: { record: SiteRecord; page: string; app: string }, invites: readonly SiteInvite[]): AppPreviewInvites => ({
    invites,
    link: `${enterLink(shared.app, shared.record.name)}${encodeURIComponent(new URL(addressOf(shared.record.name, shared.page)).pathname)}`,
  })

  /** The status a directory refusal is answered with: the caller's mistake, a limit, or a directory that cannot be asked. */
  const refusalStatus = (refusal: DirectoryRefusal): number => {
    switch (refusal) {
      case 'unavailable':
      case 'signed-out':
      case 'not-found':
      case 'missing-files':
        return 503
      case 'invite-limit':
      case 'mail-limit':
        return 409
      case 'file-too-large':
      case 'publish-too-large':
      case 'too-many-files':
      case 'too-large':
        return 413
      case 'invalid-name':
      case 'name-taken':
      case 'invalid-email':
      case 'own-email':
      case 'invalid-link':
      case 'invalid-files':
      case 'invalid-page':
      case 'hash-mismatch':
        return 400
      default:
        return assertNever(refusal)
    }
  }

  ctx.effect(() => ctx.connection.fetch.register({
    path: INVITES_ROUTE,
    methods: ['POST'],
    fetch: async (request) => {
      const shared = await shareable(request)
      if (shared instanceof Response) return shared
      const invites = await directory?.invites(shared.owner, shared.record.id) ?? 'unavailable'
      return typeof invites === 'string' ? answer(refusalStatus(invites), { error: invites }) : answer(200, invitesOf(shared, invites))
    },
  }), 'app-preview: /api/app-preview/invites')

  ctx.effect(() => ctx.connection.fetch.register({
    path: INVITE_ROUTE,
    methods: ['POST'],
    fetch: async (request) => {
      const email = await emailOf(request)
      const shared = await shareable(request)
      if (shared instanceof Response) return shared
      if (email === undefined) return answer(400, { error: 'invalid-email' })
      const link = invitesOf(shared, []).link
      const invites = await directory?.invite(shared.owner, shared.record.id, email, link) ?? 'unavailable'
      if (typeof invites === 'string') return answer(refusalStatus(invites), { error: invites })
      const record = await names.share(shared.record.name, { app: shared.app }) ?? shared.record
      return answer(200, invitesOf({ ...shared, record }, invites))
    },
  }), 'app-preview: /api/app-preview/invite')

  ctx.effect(() => ctx.connection.fetch.register({
    path: UNINVITE_ROUTE,
    methods: ['POST'],
    fetch: async (request) => {
      const email = await emailOf(request)
      const shared = await shareable(request)
      if (shared instanceof Response) return shared
      if (email === undefined) return answer(400, { error: 'invalid-email' })
      const invites = await directory?.uninvite(shared.owner, shared.record.id, email) ?? 'unavailable'
      if (typeof invites === 'string') return answer(refusalStatus(invites), { error: invites })
      // Every invited reader's credential ends, so the one withdrawn is out at once; the others are let in again.
      credentials.endWhere(pass => pass.site === shared.record.name && pass.visitor === true)
      // So does a grant nobody has exchanged yet, which would give a credential.
      for (const [token, pass] of grants) {
        if (pass.site === shared.record.name && pass.visitor === true) grants.delete(token)
      }
      if (invites.length === 0) await names.share(shared.record.name, undefined)
      return answer(200, invitesOf(shared, invites))
    },
  }), 'app-preview: /api/app-preview/uninvite')

  /**
   * Whether the account the directory names as a site's holder is the one this Host's record of the site speaks for:
   * its owner, or a member of the shared project its conversation is in, any of whom may hold a project's site.
   */
  const holdsSite = async (record: SiteRecord, siteOwner: string): Promise<boolean> => {
    if (record.owner === siteOwner) return true
    const project = record.owner?.startsWith('project-') === true
      ? record.owner.slice('project-'.length)
      : (await headerOf(record.sessionId))?.project
    if (project === undefined) return false
    if (ctx.get('sync')?.projectMembers(project).has(siteOwner) === true) return true
    const users = ctx.get('identityUsers')
    return users?.enforcing === true && users.mayReach({ owner: record.owner, project }, { id: siteOwner })
  }

  ctx.effect(() => ctx.connection.fetch.register({
    path: ENTER_ROUTE,
    methods: ['POST'],
    fetch: async (request) => {
      const body = await request.json().catch(() => null) as { site?: unknown; to?: unknown } | null
      const reader = ctx.get('identityUsers')?.actingUser()
      const site = typeof body?.site === 'string' ? body.site : undefined
      const path = typeof body?.to === 'string' ? workspacePath(body.to) : undefined
      // A site nobody is invited to, one the reader is not invited to, and a name never assigned answer alike. The
      // account directory decides who is invited, so a site adopted from the device its owner invited on opens too.
      if (directory === undefined || reader === undefined || site === undefined || path === undefined) {
        return answer(404, { error: 'not found' })
      }
      const admitted = await directory.admits(reader.id, site)
      if (admitted === undefined) return answer(404, { error: 'not found' })
      // A site this Host has not read yet comes with its owner's kept copies, which another device of the owner wrote.
      let record = names.find(site)
      if (record === undefined || !await holdsSite(record, admitted.siteOwner)) {
        await syncSites(admitted.siteOwner)
        record = names.find(site)
      }
      // A record this Host kept of a site whose name another account holds by now opens nothing of the account before.
      if (record?.owner === undefined || !await holdsSite(record, admitted.siteOwner)) return answer(404, { error: 'not found' })
      const origin = originOf(record.name)
      // The files are read as the owner, who alone may read the workspace; the site opens its folder and nothing above it.
      const pass: Pass = reader.id === record.owner
        ? { site: record.name, user: reader, expires: Date.now() + config.grantTtlMs }
        : { site: record.name, user: { id: record.owner }, visitor: true, expires: Date.now() + config.grantTtlMs }
      return answer(200, {
        url: `${origin}${ENTER_PATH}?to=${encodeURIComponent(new URL(addressOf(record.name, path)).pathname)}`,
        grant: issue(pass),
      })
    },
  }), 'app-preview: /api/app-preview/enter')

  /**
   * Take a site's published copy down. A publish forwarded to another device is withdrawn first; one that device has
   * started would publish after this, so it refuses the unpublish.
   * @param record - the site.
   * @param account - the caller, asked as when its owner has no live session here, such as a member of the site's
   *   shared project.
   * @returns the refusal to answer with, or undefined once the site has no published copy.
   */
  const takeDown = async (record: SiteRecord, account: string | undefined): Promise<Response | undefined> => {
    const forwarding = forwardings.get(record.id)
    if (forwarding !== undefined && forwarding.outcome === undefined) {
      if (forwarding.started) return answer(409, { error: 'publishing' })
      forwardings.delete(record.id)
      await sendCopies(forwarding.owner, [await pageCopies?.withdraw(forwarding.owner, forwarding.key, forwarding.request.id)])
    }
    if (record.published === undefined) return undefined
    if (directory !== undefined && record.owner !== undefined) {
      let refused = await directory.unpublish(record.owner, record.id)
      if (refused === 'signed-out' && account !== undefined && account !== record.owner) refused = await directory.unpublish(account, record.id)
      if (refused !== undefined) return answer(refusalStatus(refused), { error: refused })
      await recordPublished(record, undefined)
      return undefined
    }
    // The registry stops naming the copy before its files go, so no request reads a half-removed copy.
    await names.publish(record.name, undefined)
    await copies.remove(record.name)
    return undefined
  }

  ctx.effect(() => ctx.connection.fetch.register({
    path: UNPUBLISH_ROUTE,
    methods: ['POST'],
    fetch: async (request) => {
      const asked = await requested(request)
      if (asked instanceof Response) return asked
      // The lookups run as the caller, so only the conversation's owner removes its copy.
      let page: Awaited<ReturnType<typeof locate>>
      try {
        page = await locate(asked.sessionId, asked.path, request.signal, false)
      } catch (error: unknown) {
        if (!isAbsent(error)) throw error
        page = undefined
      }
      const caller = ctx.get('identityUsers')?.actingUser()?.id
      // A page another device holds opens from its kept copy.
      if (page === undefined && !await opens(asked.sessionId, asked.path, request.signal, { account: caller })) return answer(404, { error: 'not found' })
      // The site as another device published or renamed it since is the one taken down.
      await syncSessionSites(asked.sessionId, caller)
      const record = names.known(asked.sessionId, placeOf(asked.path).folder)
      return (record === undefined ? undefined : await takeDown(record, caller)) ?? answer(200, { published: false })
    },
  }), 'app-preview: /api/app-preview/unpublish')

  // A conversation's published sites block its delete, so the dialog that says so takes them all down at once.
  ctx.effect(() => ctx.connection.fetch.register({
    path: UNPUBLISH_SESSION_ROUTE,
    methods: ['POST'],
    fetch: async (request) => {
      let body: { sessionId?: unknown } | null
      try {
        body = await request.json() as { sessionId?: unknown } | null
      } catch {
        return answer(400, { error: 'a JSON body is required' })
      }
      if (typeof body?.sessionId !== 'string' || body.sessionId === '') return answer(400, { error: 'sessionId is required' })
      const users = ctx.get('identityUsers')
      const caller = users?.actingUser()?.id
      if (users?.enforcing === true && caller === undefined) return answer(401, { error: 'not signed in' })
      // Another device of the caller may have published, renamed or unpublished one of the sites since this Host heard.
      const sessionId = brandString<SessionId>(body.sessionId)
      await syncSessionSites(sessionId, caller)
      const header = ctx.get('sessions')?.get(sessionId)?.header
        ?? (await ctx.get('sessionPersistence')?.snapshot(sessionId).catch(() => undefined))?.header
      const canReach = header !== undefined && users?.mayReach(header) === true
      // Allow the site's owner or a member who can reach the shared-project session to take down its sites.
      const owned = names.ofSession(sessionId).filter(record => record.owner === caller || canReach)
      for (const record of owned) {
        const refused = await takeDown(record, caller)
        if (refused !== undefined) return refused
      }
      return answer(200, { published: false })
    },
  }), 'app-preview: /api/app-preview/unpublish-session')

  /** A directory a session's tools act in, or undefined when the session has none on this device. */
  const directoryOf = (read: () => string | undefined): string | undefined => {
    try {
      return read()
    } catch {
      // WorkingDirectoryUnavailableError: the workspace has no folder here, so only the logged directory places paths.
      return undefined
    }
  }
  /** An app folder the model names, as a site's folder is stated. */
  const folderOf = (session: Session, app: string): string => {
    const root = directoryOf(() => sessionWorkspaceRoot(ctx, session))
    const cwd = directoryOf(() => sessionDirectory(ctx, session)) ?? session.header.cwd
    return appFolder(app, { cwd, roots: [root, session.header.cwd] })
  }

  ctx.inject(['tools'], (scope) => {
    registerAppPublishTool(scope, {
      update: async (session: Session, app: string, signal: AbortSignal) => {
        const folder = folderOf(session, app)
        const record = await siteFor(session.id, folder, session.header.owner)
        // The first publish gives the app a public address, which only the person chooses to do.
        if (record.published === undefined) return { kind: 'not-published' }
        const done = await publishSite(session.id, within(folder, record.published.page), signal, session.header.owner)
        return 'published' in done ? { kind: 'updated', url: done.published.url } : { kind: 'refused', reason: done.reason ?? done.error }
      },
      publishedHosts: sessionId => names.ofSession(sessionId).flatMap((record) => {
        const url = publishedOf(record)?.url
        return url === undefined ? [] : [new URL(url).host]
      }),
    })
    registerPhoneAppTool(scope, {
      find: async (agent, app, signal) => {
        const { session } = agent
        const record = await siteFor(session.id, folderOf(session, app), session.header.owner)
        const project = await projectOf(record, signal)
        if (project?.kind !== 'expo') return undefined
        const account = session.header.owner
        return {
          missing: (await readListing(listingFiles(record, project, signal))).missing,
          android: async (target, start) => await androidBuild(record, project, account, target, start, signal),
          apple: async (start) => {
            const sent = await storeApp(record, project, account)
            if (sent === undefined || phoneStore === undefined) return undefined
            return await (start ? phoneStore.start(sent, signal) : phoneStore.state(sent, signal))
          },
          show: async (sheet, platform) => {
            const page = join(project.root, 'index.html')
            const path = await ctx.workspaceFiles.workspacePath(session.id, page, signal) ?? page
            return await ctx.workspaceFiles.showPhoneApp(agent, { path, sheet, platform }, signal)
          },
        }
      },
    })
  })

  // App databases live in the Aeven API, under the site the account directory files a folder's app under.
  if (databases !== undefined) {
    ctx.inject(['tools', 'approval'], (scope) => {
      const appSiteOf = (record: SiteRecord): AppSite => ({
        siteId: record.id, name: record.name, owner: record.owner,
        address: publishedOf(record)?.url ?? `${publicOf(record.name)}/`, published: record.published !== undefined,
      })
      registerAppDatabaseTool(scope, {
        databases,
        siteOf: async (session: Session, app: string) =>
          appSiteOf(await siteFor(session.id, folderOf(session, app), session.header.owner)),
        adoptSite: async (session: Session, app: string, site: AppTransferredSite) => {
          const owner = session.header.owner
          if (owner === undefined) return undefined
          const now = accountNow()
          const record = await names.transferIn({
            name: site.name, id: site.siteId, sessionId: session.id, folder: folderOf(session, app), createdAt: now,
            claimed: true, changedAt: now, ...site.published === null ? {} : { published: site.published },
          }, owner)
          return record === undefined ? undefined : appSiteOf(record)
        },
        hasFolder: async (session: Session, app: string, signal: AbortSignal) => {
          const found = await locate(session.id, folderOf(session, app), signal, false)
          return found?.info.type === 'directory'
        },
        readAppFile: async (session: Session, app: string, inside: string, signal: AbortSignal) => {
          const found = await locate(session.id, within(folderOf(session, app), inside), signal, false)
          if (found?.info.type !== 'file') return undefined
          return new TextDecoder().decode(await ctx.fs.readBytes(found.target, signal, config.maxFileBytes))
        },
      })
    })
  }

  // Sync may have started serving an account before this plugin loaded; its other accounts join on their status.
  for (const owner of new Set(names.all().map(record => record.owner))) if (owner !== undefined) joinScope(owner)
}
