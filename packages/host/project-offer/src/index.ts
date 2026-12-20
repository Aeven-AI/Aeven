/**
 * Sending a copy of a project to another person, transferring it, or working on it together.
 *
 * The `projectOffer` Remote sends a copy of one of the signed-in account's folder workspaces to an email address, or
 * offers the workspace itself as a transfer, lists the account's notifications, and accepts or declines an offer
 * addressed to it. A transfer also moves the app sites and databases of the apps in the folder to the recipient's
 * account once the recipient accepts, and the sender's workspace then goes to the Trash. The project is encrypted on
 * this device with a random content key; the Aeven API stores only ciphertext. The content key is kept in the
 * account's own synced document, so whichever of the sender's devices is on seals it to the recipient's public key
 * once the recipient has one; each account's key pair is derived from its account key, the same on all its devices.
 *
 * Working together shares a workspace as a project on the Aeven API, which keeps its members and roles. The project's
 * documents sync under a random project key that the server stores only sealed to each member's public key; any
 * member's device that holds it seals it to members who lack it, and every member's device joins the project's sync
 * scope with it (`ctx.sync.joinProject`) and leaves the scope once the member is no longer listed. Each device lists its
 * file-sync peer id on the project, and each member's device keeps the project's `project/members` and
 * `file-sync/peers` documents in step with the members and devices the Aeven API lists. The account's `workspace/shared-projects`
 * document links the project to the owner's workspace, and
 * to a new folder workspace under the Aeven folder that accepting an invitation makes, which the members' files then
 * fill.
 *
 * Sharing one chat outside a shared workspace makes a project of kind `chat`: the owner's Host makes a hidden folder
 * workspace for the chat under the Aeven folder's `Shared chats` folder, links it to the new project, and moves the chat
 * into it as the project's chat; accepting an invitation to such a project makes the member a hidden folder workspace
 * there too. No workspace list shows these folders; the members' Chats workspace lists the chat.
 * @module @aeven/host-project-offer
 */

import type { PersonProfile, ProjectRole } from '@aeven/identity-user'
import { caughtUp, type SyncDocument } from '@aeven/sync'
import type {} from '@aeven/aeven-folder-sync'
import type {} from '@aeven/agent'
import type { AttachmentId } from '@aeven/attachment/types'
import { boundContextSummary, createUserMessage } from '@aeven/llm'
import type {} from '@aeven/session-persistence'
import type {} from '@aeven/api-session-controller'
import type {} from '@aeven/file-sync'
import { readableEvents } from '@aeven/session/group'
import type { SessionId } from '@aeven/session/types'
import type { Session, SessionEvent } from '@aeven/session'
import type {} from '@aeven/session-title'
import type { WorkspaceId } from '@aeven/workspace/types'
import {
  MANAGED_SHARED_PROJECTS_FOLDER, PROJECT_MEMBERS_DOCUMENT, PROJECT_MEMBERS_MAP, PROJECT_PEERS_DOCUMENT, PROJECT_PEERS_MAP,
  SHARED_WORKSPACES_DOCUMENT,
  SHARED_WORKSPACES_MAP,
  type ProjectPeer, type SharedProjectRole, type SharedWorkspace, type Workspace,
} from '@aeven/workspace'
import { randomBytes, randomUUID, createHash } from 'node:crypto'
import { mkdtemp, mkdir, readFile, readdir, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { Context, Service } from '@deepseek-ai/cordis'
import s from '@deepseek-ai/schemastery'
import { credentialRef, type CredentialRef } from '@aeven/credentials'
import { mapConcurrent } from '@aeven/concurrency'
import { accountDirectoryName, avnHomePath } from '@aeven/home-paths'
import { fromBase64Url, keyIdOf, keyPairFromSeed, openSealed, sealToKey, toBase64Url, type HostKeyPair } from '@aeven/sync-vault'
import { RemoteError, TypertRemoteService, Remote } from '@aeven/typert-protocol'
import { OfferApi, OfferApiError, type ApiProject, type ReceivedOffer, type SealedKey } from './api.ts'
import { mentionedMembers } from './mentions.ts'
import { BRIEF_FILE, writeBrief } from './brief.ts'
import { briefSource, chatLines, transcriptOf } from './chats.ts'
import { BundleTooLargeError, buildBundle, filesUnder, importBundle, openBlob, readManifest } from './bundle.ts'
import { buildFolderOf, copyFiles, databaseReference, namesDatabase, transferFiles, withoutDatabase } from './app-copy.ts'
import type {
  ProjectChatMembersRequest,
  ProjectChatMembersValue,
  ProjectNotification,
  ProjectNotificationId,
  ProjectNotificationsValue,
  ProjectOfferAcceptValue,
  ProjectOfferAnswerRequest,
  ProjectGrantedRole,
  ProjectChatSharingRequest,
  ProjectChatSharingValue,
  ProjectInviteRequest,
  ProjectInviteValue,
  ProjectKind,
  ProjectListValue,
  ProjectMemberId,
  ProjectOfferDeclineValue,
  ProjectHandOverRequest,
  ProjectOfferFailureCode,
  ProjectOfferId,
  ProjectOfferKind,
  ProjectOfferMarkReadRequest,
  ProjectOfferRejected,
  ProjectOfferResult,
  ProjectOfferSendCopyRequest,
  ProjectOfferSendCopyValue,
  ProjectOfferTransferRequest,
  ProjectOfferTransferValue,
  ProjectCancelInviteRequest,
  ProjectRemoveMemberRequest,
  ProjectSetRoleRequest,
  ProjectShareChatRequest,
  ProjectShareChatValue,
  ProjectShareRequest,
  ProjectShareValue,
  SharedProject,
  SharedProjectId,
} from './types.ts'

export type * from './types.ts'

/** Purpose of an account's key pair, as the label of the secret it is derived from. */
const KEY_PAIR_LABEL = 'project-offer/x25519'
/** Purpose a content key is sealed for, so it never opens as anything else sealed to the same key. */
const SEAL_LABEL = 'aeven-offer/content-key'
/** Purpose a shared project's key is sealed for. */
const PROJECT_SEAL_LABEL = 'aeven-project/key'
/** The roles an invitation or a role change can give. */
const GRANTED_ROLES: ReadonlySet<string> = new Set<ProjectGrantedRole>(['admin', 'member'])
/**
 * The account document that keeps the content key of each offer the account sent, in its `keys` map, and the transfers
 * whose workspace went to the Trash once accepted, in its `retired` map, so a workspace the sender restores stays.
 */
const KEYS_DOCUMENT = 'project-offer/keys'
/** The names of the files an app's pages read their environment from, such as `.env` and `.env.local`. */
const ENV_FILE = /^\.env(?:\.[\w-]+)*$/i

/** Characters a folder name never holds on any of the systems a project lands on. */
const UNSAFE_NAME = /[/\\:*?"<>|\u0000-\u001f]/g
const EMAIL = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/

/** Deployment settings. */
export interface Config {
  /** Aeven API origin that stores offers, such as `https://api.aeven.io`. */
  readonly apiUrl: string
  /** The app's address the offer mail links to; the Aeven API must list its origin in `offers.linkOrigins`. */
  readonly appUrl: string
  /** Credential holding each user's Aeven access token. */
  readonly credentialRef: string
  /** Budget for one API call that carries no blob, in milliseconds. */
  readonly timeoutMs: number
  /** Budget for one blob upload or download, in milliseconds. */
  readonly blobTimeoutMs: number
  /** File and folder names a copy leaves out wherever they appear. */
  readonly excludes: string[]
  /** Largest plaintext chunk of one blob, in bytes; with its encryption overhead it must fit the Aeven API's `offers.maxBlobBytes`. */
  readonly chunkBytes: number
  /** Largest project a copy carries, in bytes; at most the Aeven API's `offers.maxBundleBytes`. */
  readonly maxBytes: number
  /** Folder under the recipient's Aeven folder that accepted copies are placed in. */
  readonly folder: string
  /** Folder under the Aeven folder that holds the folder of each chat shared on its own, for its owner and members. */
  readonly chatFolder: string
  /** Folder the encrypted blobs are written to while a copy is sent. */
  readonly scratchPath: string
  /**
   * Folder holding, per account, the members and roles of its shared projects as this Host last read them, so a
   * restarted Host lets members reach their projects' chats before it reads the projects again.
   */
  readonly knownPath: string
  /**
   * Shortest time between two scans of a shared project's folder for the account's app sites to link to the project,
   * in milliseconds; sharing the workspace scans at once.
   */
  readonly siteLinkIntervalMs: number
  /**
   * Most shared projects one read of an account's projects works on at once, listing this device, mirroring members
   * and sealing the project key; also the most members of one project the key is sealed to at once.
   */
  readonly projectConcurrency: number
  /** Most UTF-8 bytes of chat text a project brief is written from; the newest chats and messages are kept. */
  readonly briefInputBytes: number
  /** Most tokens the model writes for one project brief. */
  readonly briefMaxTokens: number
  /** Budget for writing one project brief, in milliseconds; past it the copy goes with the brief its folder holds. */
  readonly briefTimeoutMs: number
  /**
   * Model route a project brief is written with, as `provider` and `model` together; absent, the route of the
   * project's newest chat that made a model request.
   */
  readonly briefRoute?: {
    /** Provider id of the route, such as `deepseek`. */
    readonly provider: string
    /** Model id of the route at that provider. */
    readonly model: string
  } | undefined
}

/** One chat of a project folder, as a copy reads it. */
interface ProjectChat {
  readonly id: SessionId
  readonly title: string
  readonly events: readonly SessionEvent[]
}

/** File extensions of the documents a received copy lists in Created, beside its app pages. */
const DOCUMENTS = /\.(?:pdf|docx?|pptx?|xlsx?|odt|odp|ods|key|pages|numbers|rtf)$/iu

/**
 * The documents and app pages of a received copy: each `index.html` beside a `package.json` or at the folder's top,
 * and each document outside build output, dependencies and the chat transcripts.
 * @param paths - the copy's file paths, relative to its folder.
 * @param transcripts - the folder holding the chat transcripts, if the copy carries any.
 * @returns the paths, in the copy's order.
 */
export function receivedFiles(paths: readonly string[], transcripts: string | undefined): string[] {
  const projects = new Set(paths.filter(path => path === 'package.json' || path.endsWith('/package.json'))
    .map(path => path.slice(0, -'package.json'.length)))
  return paths.filter((path) => {
    if (transcripts !== undefined && path.startsWith(`${transcripts}/`)) return false
    if (path === 'index.html' || (path.endsWith('/index.html') && projects.has(path.slice(0, -'index.html'.length)))) return true
    return DOCUMENTS.test(path) && !/(?:^|\/)(?:dist|build|out|public|node_modules)\//u.test(path)
  })
}

/**
 * What the chat that opens a received copy tells the model.
 * @param from - who sent the copy, or an empty string when unknown.
 * @param title - the project's title.
 * @param brief - whether the copy carries {@link BRIEF_FILE}.
 * @param transcripts - the folder holding the chat transcripts, if the copy carries any.
 * @param app - whether the copy holds an app.
 * @returns the message text.
 */
export function openingText(from: string, title: string, brief: boolean, transcripts: string | undefined, app: boolean): string {
  return [
    `${from === '' ? 'Someone' : from} sent the person a copy of the project "${title}"; its files are this chat's folder.`,
    ...brief ? [`Read ${BRIEF_FILE} first: it says what the project is and how it was made.`] : [],
    ...transcripts === undefined ? [] : [`The folder "${transcripts}" holds transcripts of chats the project was made in.`],
    'Introduce the project to the person in a few sentences.',
    ...app
      ? ['Then offer to set up their own copy of its app: its database, which starts with empty tables, and its preview. Publishing it stays theirs to decide.']
      : [],
  ].join(' ')
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    projectOffer: ProjectOfferService
  }
}

/** One account's shared projects with their members, as {@link Config.knownPath} keeps them between Host starts. */
interface KnownProjects {
  /** Departed memberships awaiting local cleanup. These never confer access. */
  readonly pendingRemoval?: readonly { workspaceId: string; projectId: string }[]
  readonly owner: string
  /** When the account's projects were read, in milliseconds since the Unix epoch. */
  readonly at: number
  readonly projects: readonly {
    readonly projectId: string
    readonly kind: ProjectKind
    /** The account's workspace on this Host linked to the project, or null while it has none. */
    readonly workspaceId: string | null
    readonly members: readonly {
      readonly userId: string
      readonly role: ProjectRole
      readonly name: string
      readonly image: string | null
      /** When the member joined, in milliseconds since the Unix epoch, or null when the Aeven API did not say. */
      readonly joinedAt: number | null
    }[]
  }[]
}

/** A linked workspace's project and its members' roles at one moment. */
interface WorkspaceSharing {
  readonly projectId: string
  readonly roles: ReadonlyMap<string, ProjectRole>
}

/**
 * The accounts whose reach into a workspace differs between two moments: every member of either project when the link
 * changed, otherwise each member whose role was given, changed or taken away.
 * @param was - the workspace's sharing before, if it was linked.
 * @param now - its sharing after, if it is linked.
 * @returns the account ids.
 */
function reachChanged(was: WorkspaceSharing | undefined, now: WorkspaceSharing | undefined): string[] {
  const relinked = was?.projectId !== now?.projectId
  const members = new Set([...was?.roles.keys() ?? [], ...now?.roles.keys() ?? []])
  return [...members].filter(id => relinked || was?.roles.get(id) !== now?.roles.get(id))
}

/** The roles a kept member list may name. */
const KNOWN_ROLES: ReadonlySet<string> = new Set<ProjectRole>(['owner', 'admin', 'member'])

/**
 * Read a kept member list, which crosses a file boundary.
 * @param text - the file's text.
 * @returns the list, or undefined when the file does not hold one.
 */
function knownProjectsOf(text: string): KnownProjects | undefined {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    // A file cut short by a crash holds nothing to keep; the next read of the projects writes it again.
    return undefined
  }
  const value = parsed as Partial<KnownProjects> | null
  if (typeof value !== 'object' || value === null || typeof value.owner !== 'string' || typeof value.at !== 'number'
    || !Array.isArray(value.projects)) return undefined
  if (value.pendingRemoval !== undefined && (!Array.isArray(value.pendingRemoval)
    || !value.pendingRemoval.every((item: Partial<{ workspaceId: unknown; projectId: unknown }> | null) =>
      typeof item?.workspaceId === 'string' && typeof item.projectId === 'string'))) return undefined
  const valid = value.projects.every((project: Partial<KnownProjects['projects'][number]> | undefined) => typeof project?.projectId === 'string'
    && (project.kind === 'workspace' || project.kind === 'chat')
    && (project.workspaceId === null || typeof project.workspaceId === 'string') && Array.isArray(project.members)
    && project.members.every((member: Partial<KnownProjects['projects'][number]['members'][number]> | undefined) => typeof member?.userId === 'string' && KNOWN_ROLES.has(member.role ?? '')
      && typeof member.name === 'string' && (member.image === null || typeof member.image === 'string')
      && (member.joinedAt === null || typeof member.joinedAt === 'number')))
  return valid ? value as KnownProjects : undefined
}

/** An account's running read of its shared projects, and the one read queued to follow it. */
interface ProjectSync {
  /** Settles, never rejecting, when the running read does. */
  readonly done: Promise<void>
  /** The read that starts once the running one settles, shared by every caller that arrived meanwhile. */
  next?: Promise<SharedProject[]>
}

/** Build a frozen refusal. */
function rejected(code: ProjectOfferFailureCode): ProjectOfferRejected {
  return Object.freeze({ ok: false, error: Object.freeze({ code }) })
}

/** A refusal raised inside a call, mapped into the result union by {@link ProjectOfferService.settle}. */
class OfferRefusal extends Error {
  /** @param code - the failure code. */
  constructor(readonly code: ProjectOfferFailureCode) {
    super(`project offer: ${code}`)
    this.name = 'OfferRefusal'
  }
}

/** Reject a non-HTTPS origin outside loopback and an origin with embedded credentials. */
function endpoint(value: string, field: string): string {
  const url = new URL(value)
  if (url.username || url.password || url.hash
    || (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))) {
    throw new Error(`project-offer: ${field} requires HTTPS, or HTTP on loopback, without embedded credentials`)
  }
  return url.href
}

/**
 * A folder name for a project title.
 * @param title - the title the sender's workspace has.
 * @returns the title without characters a folder name cannot hold, or `Project` when nothing is left.
 */
function folderName(title: string): string {
  const name = title.replace(UNSAFE_NAME, ' ').replace(/\s+/g, ' ').trim().replace(/^\.+/, '').slice(0, 100).trim()
  return name === '' ? 'Project' : name
}

/**
 * The folder of a copy that holds the transcripts of the chats its sender picked.
 * @param sender - the sender's display name, if their profile has one.
 * @returns the folder name.
 */
function transcriptsFolder(sender: string | undefined): string {
  return folderName(sender === undefined ? 'Chats' : `Chats from ${sender}`)
}

/**
 * The model route of the newest chat that made a model request.
 * @param chats - the chats, newest first.
 * @returns the route, or `undefined` when no chat made a request.
 */
function routeOf(chats: readonly ProjectChat[]): { provider: string; model: string } | undefined {
  for (const chat of chats) {
    for (let index = chat.events.length - 1; index >= 0; index--) {
      const event = chat.events[index]
      if (event?.type === 'request/header') return { provider: event.data.header.config.provider, model: event.data.header.config.model }
    }
  }
  return undefined
}

/**
 * Reserve a new directory under `parent`: `name`, else `name 2`, `name 3`, and so on.
 * @param parent - the folder.
 * @param name - the preferred name.
 * @returns the path.
 */
async function reserveFolder(parent: string, name: string): Promise<string> {
  for (let n = 1; ; n++) {
    const candidate = join(parent, n === 1 ? name : `${name} ${n}`)
    try {
      await mkdir(candidate)
      return candidate
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
  }
}

/**
 * Remote service behind Send a copy and Transfer in the workspace menu and the Notifications list in the avatar menu.
 */
export class ProjectOfferService extends TypertRemoteService {
  static inject = ['credentials', 'identityUsers', 'workspaceRegistry', 'sync']

  /** Loader validation for the deployment settings. */
  static Config: s<Config> = s.object({
    apiUrl: s.string().required(),
    appUrl: s.string().required(),
    credentialRef: s.string().default('AEVEN_TOKEN'),
    timeoutMs: s.natural().min(1).default(60_000),
    blobTimeoutMs: s.natural().min(1).default(10 * 60_000),
    excludes: s.array(s.string()).default([
      '.git', 'node_modules', '.venv', 'venv', '__pycache__', 'target', '.next', '.turbo', '.cache', '.npm', '.local',
      '.aeven-projects', '.DS_Store', 'Thumbs.db', '.stfolder', '.stversions', '.stignore',
    ]),
    chunkBytes: s.natural().min(1).default(32 * 1024 * 1024),
    maxBytes: s.natural().min(1).default(2 * 1024 * 1024 * 1024),
    folder: s.string().default('Projects'),
    chatFolder: s.string().default('Shared chats'),
    scratchPath: s.string().default(avnHomePath('project-offer', 'scratch')),
    knownPath: s.string().default(avnHomePath('project-offer', 'projects')),
    siteLinkIntervalMs: s.natural().min(1).default(10 * 60_000),
    projectConcurrency: s.natural().min(1).default(4),
    briefInputBytes: s.natural().min(1).default(60_000),
    briefMaxTokens: s.natural().min(1).default(2_000),
    briefTimeoutMs: s.natural().min(1).default(120_000),
    briefRoute: s.union([s.object({ provider: s.string().required(), model: s.string().required() }), s.const(undefined)]),
  })

  private readonly api: OfferApi
  private readonly ref: CredentialRef
  private readonly appUrl: string
  /** The public key each account was last seen to have published, so it is not published again on every call. */
  private readonly published = new Map<string, string>()
  /** The shared projects each account joined the sync scope of on this device. */
  private readonly joined = new Map<string, Set<string>>()
  /** When each account last scanned each shared project's folder for its app sites, by `owner/projectId`. */
  private readonly siteScans = new Map<string, number>()
  /** Each joined project's scope, with the member account and the project as its last list read gave them. */
  private readonly listed = new Map<string, { owner: string; project: ApiProject }>()
  /** Each shared project's members and their roles, as the last list read of any member on this device gave them. */
  private readonly roles = new Map<string, Map<string, ProjectRole>>()
  /**
   * The role each account held in each of its projects at its own last list read, by account then project. Another
   * member's read never changes it, so an account removed by an owner whose read came first still finds the project it
   * left, and with what role, which {@link roles} no longer holds.
   */
  private readonly heldRoles = new Map<string, Map<string, ProjectRole>>()
  /**
   * The copies of projects each account left that still wait to be removed, by account then workspace id to project
   * id; {@link Config.knownPath} keeps them, so a removal that failed is retried after a restart.
   */
  private readonly pendingRemoval = new Map<string, Map<string, string>>()
  /** The accept running for each account and offer, which a second accept of the same offer awaits instead of importing twice. */
  private readonly accepting = new Map<string, Promise<ProjectOfferResult<ProjectOfferAcceptValue>>>()
  /** When each listed member joined each shared project, from the same reads as {@link roles}. */
  private readonly joinTimes = new Map<string, Map<string, number>>()
  /** Accounts whose shared projects this Host read once their sync came online since it started. */
  private readonly started = new Set<string>()
  /** The last read notifications of each account with accepted transfers that wait for the account's history. */
  private readonly unretired = new Map<string, Awaited<ReturnType<OfferApi['notifications']>>>()
  /** Each account's running read of its shared projects, and the read queued after it. */
  private readonly syncs = new Map<string, ProjectSync>()
  /** Each account's last read of its projects or change of its links, settled; the next one starts after it. */
  private readonly turns = new Map<string, Promise<void>>()
  /** How each member of a project listed on this device presents itself, from the last list that named it. */
  private readonly profiles = new Map<string, PersonProfile>()
  /** The project each account's linked workspaces belong to, by account and then workspace id. */
  private readonly linked = new Map<string, Map<string, string>>()
  /** What each shared project listed on this device shares, from the same reads as {@link roles}. */
  private readonly kinds = new Map<string, ProjectKind>()

  /**
   * @param ctx - Host context carrying credentials, identity, workspaces, and account sync.
   * @param config - validated deployment settings.
   */
  constructor(ctx: Context, private readonly config: Config) {
    super(ctx, 'projectOffer')
    this.ref = credentialRef(config.credentialRef)
    this.appUrl = endpoint(config.appUrl, 'appUrl')
    for (const folder of [config.folder, config.chatFolder]) {
      if (folderName(folder) !== folder) throw new Error(`project-offer: folder "${folder}" must be a plain folder name`)
    }
    this.api = new OfferApi({
      apiUrl: endpoint(config.apiUrl, 'apiUrl'),
      timeoutMs: config.timeoutMs,
      blobTimeoutMs: config.blobTimeoutMs,
      sessionToken: async owner => (await this.ctx.credentials.resolve(this.ref, owner).catch(() => undefined))?.value,
    })
  }

  /**
   * Offers and projects live on the Aeven API; a project's sync scope is joined when its member's list is read, and its
   * members and devices reach the project's documents once the scope holds the key.
   */
  protected async [Service.init](): Promise<void> {
    await this.loadKnown()
    this.ctx.on('sync/project-status', (scope) => { void this.mirrorLogged(scope) })
    this.ctx.on('sync/status', (owner) => {
      this.startProjects(owner)
      const list = this.unretired.get(owner)
      if (list !== undefined) {
        this.retire(owner, list).catch((error: unknown) => {
          this.ctx.logger('project-offer').warn(`an accepted transfer was not retired: ${error instanceof Error ? error.message : String(error)}`)
        })
      }
    })
    this.ctx.on('sync/projects', (owner) => { this.syncProjectsLogged(owner) })
    // A restarted Host holds no access token until one of the account's pages publishes it, which may follow the
    // account's sync coming online.
    this.ctx.on('credentials/session-updated', (ref, owner) => { if (ref === this.ref) this.startProjects(owner) })
    this.ctx.effect(() => this.ctx.identityUsers.registerProjectRoles({
      role: (projectId, userId) => this.roles.get(projectId)?.get(userId),
      joinedAt: (projectId, userId) => this.joinTimes.get(projectId)?.get(userId),
      members: projectId => [...this.roles.get(projectId)?.keys() ?? []],
    }), 'project-offer roles')
    this.ctx.effect(() => this.ctx.identityUsers.registerProfiles({
      profile: userId => this.profiles.get(userId),
    }), 'project-offer profiles')
    this.ctx.on('session/event', (session, event) => { this.reportMentions(session, event) })
    this.ctx.on('workspace/shared-project', (workspaceId) => {
      for (const workspaces of this.linked.values()) {
        const projectId = workspaces.get(workspaceId)
        if (projectId !== undefined) return projectId
      }
      return undefined
    })
  }

  /**
   * Share one of the caller's folder workspaces as a project to work on together, with a new project key sealed to the
   * caller, and start syncing its documents. A workspace the caller already shared answers its existing project.
   * @param request - the workspace.
   * @returns the project, or why it was refused.
   */
  @Remote('share')
  async share(request: ProjectShareRequest): Promise<ProjectOfferResult<ProjectShareValue>> {
    const before = this.sharing()
    return await this.settle(async (owner) => {
      const workspace = this.ownFolder(owner, request.workspaceId)
      // File sync leaves a Git work tree to Git sync, which reaches only the account's own devices: members would
      // receive the chats without the files.
      if (await stat(join(workspace.path, '.git')).then(() => true, (error: unknown) => {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
        throw error
      })) throw new OfferRefusal('not-allowed')
      const keys = this.keyPair(owner)
      await this.publish(owner, keys)
      // A workspace linked to a project, as the copy of a member or of an owner who handed the project over, is shared.
      const linked = this.linked.get(owner)?.get(workspace.id)
      if (linked !== undefined) return { projectId: linked as SharedProjectId }
      const existing = (await this.api.projects(owner)).find(project => project.role === 'owner' && project.workspaceId === workspace.id)
      if (existing !== undefined) return { projectId: existing.projectId as SharedProjectId }
      const { projectId, projectKey } = await this.createProject(owner, keys, workspace.title, workspace.id, 'workspace')
      const scope = this.startProject(owner, projectId, projectKey, 'workspace')
      // While the account's documents are not ready here, the next read of the projects links the workspace.
      await this.link(owner, workspace.id, { projectId, scope }).then(
        () => { this.linked.set(owner, new Map([...this.linked.get(owner) ?? [], [workspace.id, projectId]])) },
        () => undefined,
      )
      this.announceSharing(before)
      await this.linkSitesLogged(owner, { projectId, role: 'owner', sites: [] }, workspace.path, true)
      return { projectId: projectId as SharedProjectId }
    })
  }

  /**
   * Share one of the caller's own chats with other people. A chat in a shared workspace becomes a chat of that
   * workspace's project in place, with its whole log, under a new id. Any other chat gets a folder of its own under the
   * Aeven folder's `Shared chats` folder as a hidden workspace, a project of kind `chat` linked to it, and moves into it
   * as the project's chat, under a new id. A chat of a project the caller is a member of answers that project and
   * keeps its id. A step that fails takes back the ones before it, the project included, so a failed share leaves the
   * chat as it was.
   * @param request - the chat and its title.
   * @returns the project and the shared chat, or why it was refused.
   */
  @Remote('shareChat')
  async shareChat(request: ProjectShareChatRequest): Promise<ProjectOfferResult<ProjectShareChatValue>> {
    const before = this.sharing()
    return await this.settle(async (owner) => {
      const sharing = this.chatSharingOf(owner, request.sessionId)
      if (!sharing.shareable) throw new OfferRefusal('session-not-found')
      if (sharing.projectId !== null) return { projectId: sharing.projectId, sessionId: request.sessionId }
      const controller = this.ctx.get('sessionController')
      if (controller === undefined) throw new OfferRefusal('unavailable')
      const home = this.ctx.workspaceRegistry.sessionWorkspace(request.sessionId)
      const homeProject = home === undefined ? undefined : this.ctx.bail('workspace/shared-project', home.id)
      if (home !== undefined && homeProject !== undefined) {
        try {
          const moved = await controller.move({ sessionId: request.sessionId, workspaceId: home.id, shared: true })
          return { projectId: homeProject as SharedProjectId, sessionId: moved.sessionId }
        } catch (error) {
          if (error instanceof RemoteError) {
            throw new OfferRefusal(error.code === 'session/agent-busy' ? 'busy' : 'session-not-found')
          }
          throw error
        }
      }
      const keys = this.keyPair(owner)
      await this.publish(owner, keys)
      const title = request.title.trim().slice(0, 100) || folderName(request.title)
      const parent = join(await this.aevenFolder(owner), this.config.chatFolder)
      await mkdir(parent, { recursive: true })
      const target = await reserveFolder(parent, folderName(title))
      const registry = this.ctx.workspaceRegistry
      const workspace = await registry.createHidden(target, owner)
      let projectId: string | undefined
      let linked = false
      try {
        const created = await this.createProject(owner, keys, title, workspace.id, 'chat')
        projectId = created.projectId
        const scope = this.startProject(owner, projectId, created.projectKey, 'chat')
        // The move files the chat in the project only through this link, so it waits for the account's documents.
        await this.turn(owner, () => this.link(owner, workspace.id, { projectId: projectId as string, scope }))
        linked = true
        this.linked.set(owner, new Map([...this.linked.get(owner) ?? [], [workspace.id, projectId]]))
        this.announceSharing(before)
        const moved = await controller.move({ sessionId: request.sessionId, workspaceId: workspace.id, shared: true })
        return { projectId: projectId as SharedProjectId, sessionId: moved.sessionId }
      } catch (error) {
        await this.takeBackChat(owner, workspace.id, target, projectId, linked)
        if (error instanceof RemoteError) {
          throw new OfferRefusal(error.code === 'session/agent-busy' ? 'busy' : 'session-not-found')
        }
        throw error
      }
    })
  }

  /**
   * The members of a shared project's chat, for the `@` menu that mentions them.
   * @param request - the chat.
   * @returns the members with their names and the caller's member id; none for a chat of no shared project the caller
   *   is in.
   */
  @Remote('chatMembers')
  async chatMembers(request: ProjectChatMembersRequest): Promise<ProjectOfferResult<ProjectChatMembersValue>> {
    return await this.settle((owner): Promise<ProjectChatMembersValue> => {
      const projectId = this.ctx.workspaceRegistry.sessionProject(request.sessionId)
      const roles = projectId === undefined ? undefined : this.roles.get(projectId)
      if (roles?.get(owner) === undefined) return Promise.resolve({ self: null, members: [] })
      return Promise.resolve({
        self: owner as ProjectMemberId,
        members: [...roles.keys()].map(userId => ({ userId: userId as ProjectMemberId, name: this.profiles.get(userId)?.displayName ?? '' })),
      })
    })
  }

  /**
   * Whether one chat can be shared on its own, and its project when it is shared already, for the chat's ⋯ menu.
   * @param request - the chat.
   * @returns the answer, or why it could not be given.
   */
  @Remote('chatSharing')
  async chatSharing(request: ProjectChatSharingRequest): Promise<ProjectOfferResult<ProjectChatSharingValue>> {
    return await this.settle(owner => Promise.resolve(this.chatSharingOf(owner, request.sessionId)))
  }

  /**
   * Whether an account may open one chat's sharing: a chat of a shared project it is a member of, whose project it
   * answers; or a chat of its own outside every shared project and outside workspaces a plugin manages, while this
   * Host moves chats. A chat of its own in a shared workspace that is not the project's yet is shared with that
   * workspace's project; any other is shared on its own.
   * @param owner - the account.
   * @param sessionId - the chat.
   * @returns the answer.
   */
  private chatSharingOf(owner: string, sessionId: SessionId): ProjectChatSharingValue {
    const registry = this.ctx.workspaceRegistry
    const held = registry.sessionProject(sessionId)
    if (held !== undefined) {
      const member = this.roles.get(held)?.get(owner) !== undefined
      return { shareable: member, projectId: member ? held as SharedProjectId : null }
    }
    const workspace = registry.sessionWorkspace(sessionId)
    const shareable = registry.sessionOwner(sessionId) === owner
      && this.ctx.get('sessionController') !== undefined
      && (workspace === undefined || !(workspace.isBuiltIn && !workspace.isDefault))
    return { shareable, projectId: null }
  }

  /**
   * Take back what a failed share of a chat made: the link, the project and its sync scope, the hidden workspace and its
   * folder. A step that fails is reported; the next read of the projects drops a link whose project is gone.
   * @param owner - the account.
   * @param workspaceId - the hidden workspace made for the chat.
   * @param folder - its folder.
   * @param projectId - the project, once made.
   * @param linked - whether the workspace was linked to the project.
   */
  private async takeBackChat(
    owner: string, workspaceId: string, folder: string, projectId: string | undefined, linked: boolean,
  ): Promise<void> {
    const report = (step: string) => (error: unknown): void => {
      this.ctx.logger('project-offer').warn(`taking back a failed chat share: ${step} failed: ${error instanceof Error ? error.message : String(error)}`)
    }
    if (linked) {
      const before = this.sharing()
      this.linked.get(owner)?.delete(workspaceId)
      this.announceSharing(before)
      await this.turn(owner, () => this.unlink(owner, workspaceId)).catch(report('unlinking'))
    }
    if (projectId !== undefined) {
      await this.ctx.sync.leaveProject(projectId, owner).catch(report('leaving the project'))
      this.joined.get(owner)?.delete(projectId)
      this.roles.delete(projectId)
      this.kinds.delete(projectId)
      await this.api.discardProject(owner, projectId).catch(report('discarding the project'))
    }
    await this.ctx.workspaceRegistry.delete(workspaceId as WorkspaceId).catch(report('removing the workspace'))
    await rm(folder, { recursive: true, force: true }).catch(report('removing the folder'))
  }

  /**
   * Invite an email address to a shared project; the Aeven API mails both people. The owner invites with any role, an
   * admin members. Inviting an address again that has not answered sends its open invitation once more.
   * @param request - the project, the address and the role.
   * @returns the invitation, or why it was refused.
   */
  @Remote('invite')
  async invite(request: ProjectInviteRequest): Promise<ProjectOfferResult<ProjectInviteValue>> {
    return await this.settle(async (owner) => {
      const email = request.email.trim().toLowerCase()
      if (!EMAIL.test(email)) throw new OfferRefusal('invalid-email')
      if (!GRANTED_ROLES.has(request.role)) throw new OfferRefusal('not-allowed')
      const invited = await this.api.invite(owner, { projectId: request.projectId, email, role: request.role, url: this.appUrl })
      return { offerId: invited.offerId as ProjectOfferId, mailed: invited.mailed }
    })
  }

  /**
   * The caller's shared projects. Reading them also seals each project's key to members who lack it and
   * to the accounts the caller's open invitations are for, so a project opens there on accept, joins the sync
   * scope of each project whose key this device holds, and leaves those the caller is no longer a member of.
   * @returns the projects, or why they could not be read.
   */
  @Remote('projects')
  async projects(): Promise<ProjectOfferResult<ProjectListValue>> {
    return await this.settle(async owner => ({ projects: await this.syncProjects(owner) }))
  }

  /**
   * Change a member's role: the owner changes any member's but its own, an admin those of members.
   * @param request - the project, the member and the role.
   * @returns the projects after the change, or why it was refused.
   */
  @Remote('setRole')
  async setRole(request: ProjectSetRoleRequest): Promise<ProjectOfferResult<ProjectListValue>> {
    return await this.settle(async (owner) => {
      if (!GRANTED_ROLES.has(request.role)) throw new OfferRefusal('not-allowed')
      await this.api.setRole(owner, request.projectId, request.userId, request.role)
      return { projects: await this.syncProjects(owner) }
    })
  }

  /**
   * Cancel an invitation to a shared project that its recipient has not answered yet, as its owner or an admin.
   * @param request - the project and the invitation.
   * @returns the caller's projects after the change, or why it was refused.
   */
  @Remote('cancelInvite')
  async cancelInvite(request: ProjectCancelInviteRequest): Promise<ProjectOfferResult<ProjectListValue>> {
    return await this.settle(async (owner) => {
      // The Aeven API lets the project's owner cancel any of its invitations, an admin a member's, and the sender its own.
      await this.api.cancel(owner, request.offerId)
      return { projects: await this.syncProjects(owner) }
    })
  }

  /**
   * Remove a member from a shared project, or leave it by naming the caller; the owner cannot leave. A member who
   * leaves stops syncing the project on this device at once, and its other devices when they next read the list.
   * @param request - the project and the member.
   * @returns the projects after the change, or why it was refused.
   */
  @Remote('removeMember')
  async removeMember(request: ProjectRemoveMemberRequest): Promise<ProjectOfferResult<ProjectListValue>> {
    return await this.settle(async (owner) => {
      await this.api.removeMember(owner, request.projectId, request.userId)
      return { projects: await this.syncProjects(owner) }
    })
  }

  /**
   * Send a copy of one of the caller's folder workspaces to an email address.
   * @param request - the workspace and the address.
   * @returns the offer, or why it was refused.
   */
  @Remote('sendCopy')
  async sendCopy(request: ProjectOfferSendCopyRequest): Promise<ProjectOfferResult<ProjectOfferSendCopyValue>> {
    return await this.offer('copy', request)
  }

  /**
   * Offer one of the caller's folder workspaces, with the app sites and databases of the apps in it, to an email
   * address. The sites move when the recipient accepts; the workspace goes to the Trash on the caller's devices then.
   * A request that names a member offers a shared workspace the caller owns to that member instead ({@link handOver}).
   * @param request - the workspace and the address or the member.
   * @returns the offer, or why it was refused.
   */
  @Remote('transfer')
  async transfer(request: ProjectOfferTransferRequest): Promise<ProjectOfferResult<ProjectOfferTransferValue>> {
    if ('memberId' in request) return await this.handOver(request)
    return await this.offer('transfer', request)
  }

  /**
   * Offer a shared workspace the caller owns to another of its members. Nothing is uploaded, since every member holds
   * the project already; on accept the member owns the project and the caller's apps linked to it, with their secrets,
   * and the caller stays in it as an admin, keeping the workspace.
   * @param request - the workspace and the member.
   * @returns the offer, or why it was refused.
   */
  private async handOver(request: ProjectHandOverRequest): Promise<ProjectOfferResult<ProjectOfferTransferValue>> {
    return await this.settle(async (owner) => {
      const workspace = this.ctx.workspaceRegistry.get(request.workspaceId)
      if (workspace === undefined || workspace.owner !== owner) throw new OfferRefusal('workspace-not-found')
      const projectId = this.linked.get(owner)?.get(workspace.id)
      if (projectId === undefined) throw new OfferRefusal('project-not-found')
      if (this.roles.get(projectId)?.get(owner) !== 'owner') throw new OfferRefusal('not-allowed')
      const sent = await this.api.handOver(owner, { projectId, memberId: request.memberId, url: this.appUrl })
      return { offerId: sent.offerId as ProjectOfferId, mailed: sent.mailed }
    })
  }

  /**
   * Encrypt and upload a folder workspace, then send the offer.
   * @param kind - what the offer gives.
   * @param request - the workspace and the address.
   * @returns the offer, or why it was refused.
   */
  private async offer(
    kind: ProjectOfferKind, request: ProjectOfferSendCopyRequest,
  ): Promise<ProjectOfferResult<ProjectOfferSendCopyValue>> {
    return await this.settle(async (owner) => {
      const workspace = this.ownFolder(owner, request.workspaceId)
      // A shared project's apps and folder belong to all its members, so no one member's account may give them away.
      if (kind === 'transfer' && this.ctx.bail('workspace/shared-project', workspace.id) !== undefined) {
        throw new OfferRefusal('not-allowed')
      }
      const email = request.email.trim().toLowerCase()
      if (!EMAIL.test(email)) throw new OfferRefusal('invalid-email')
      this.keyPair(owner)
      const registry = this.ctx.workspaceRegistry
      const root = workspace.path
      const ready = (): void => {
        const current = registry.get(request.workspaceId)
        if (current?.path !== root || current.owner !== owner || registry.filesPaused(owner)
          || registry.fileStatus(workspace.id) !== undefined) throw new OfferRefusal('unavailable')
        if (kind === 'transfer' && this.ctx.bail('workspace/shared-project', workspace.id) !== undefined) {
          throw new OfferRefusal('not-allowed')
        }
      }
      ready()
      const chats = await this.chatsOf(workspace.sessionIds)
      const transcripts = await this.transcripts(owner, chats, request.chats ?? [])
      await this.updateBrief(owner, root, chats)
      ready()
      await mkdir(this.config.scratchPath, { recursive: true })
      const scratch = await mkdtemp(join(this.config.scratchPath, 'send-'))
      const contentKey = new Uint8Array(randomBytes(32))
      try {
        const apps = kind === 'copy' ? { ...await this.appCopies(owner, workspace.path), sites: [] } : await this.appTransfers(owner, workspace.path)
        const bundle = await buildBundle(workspace.path, {
          excludes: this.config.excludes,
          chunkBytes: this.config.chunkBytes,
          maxBytes: this.config.maxBytes,
          contentKey,
          scratch,
          replaced: new Map([...apps.replaced, ...transcripts]),
          leftOut: apps.leftOut,
        }).catch((error: unknown) => {
          throw error instanceof BundleTooLargeError ? new OfferRefusal('too-large') : error
        })
        ready()
        const created = await this.api.create(owner, {
          kind,
          email,
          title: workspace.title,
          workspaceId: workspace.id,
          sites: apps.sites,
          url: this.appUrl,
          manifest: bundle.manifest,
          blobs: bundle.blobs.map(blob => ({ hash: blob.hash, size: blob.size })),
        })
        try {
          // Kept before the offer is sent, so any of the sender's devices can seal it once the recipient has a key.
          await this.rememberKey(owner, created.offerId, contentKey)
          const missing = new Set(created.missing)
          const toUpload = bundle.blobs.filter(blob => missing.has(blob.hash))
          await mapConcurrent(toUpload, 6, async (blob) => {
            await this.api.upload(owner, created.offerId, blob.hash, await readFile(blob.path))
          })
          ready()
          const mailed = await this.api.send(owner, created.offerId, this.sealedFor(created.recipientKey, contentKey))
          return { offerId: created.offerId as ProjectOfferId, mailed }
        } catch (error) {
          await this.api.cancel(owner, created.offerId).catch(() => undefined)
          await this.forgetKey(owner, created.offerId)
          throw error
        }
      } finally {
        await rm(scratch, { recursive: true, force: true })
      }
    })
  }

  /**
   * The chats of a project folder the caller may read, newest first. A chat whose log this Host cannot read is left
   * out.
   * @param sessionIds - the folder workspace's chats.
   * @returns the chats with their titles and logs.
   */
  private async chatsOf(sessionIds: readonly SessionId[]): Promise<ProjectChat[]> {
    const persistence = this.ctx.get('sessionPersistence')
    if (persistence === undefined) return []
    const chats: { readonly chat: ProjectChat; readonly at: number }[] = []
    for (const id of sessionIds) {
      const inspection = await persistence.inspect(id).catch((error: unknown) => {
        this.ctx.logger('project-offer').debug(`chat ${id} not read for a copy: ${error instanceof Error ? error.message : String(error)}`)
        return undefined
      })
      if (inspection === undefined || inspection.meta.origin === 'subagent' || !this.ctx.identityUsers.mayReach(inspection.meta)) continue
      const events = readableEvents(inspection.events, this.ctx.identityUsers.historyStart(inspection.meta))
      const titles = events.filter(event => (event.type as string) === 'session/title')
      const title = (titles.at(-1)?.data as { title?: string } | undefined)?.title ?? ''
      chats.push({ chat: { id, title: title === '' ? 'Chat' : title, events }, at: events.at(-1)?.time ?? inspection.meta.createdAt })
    }
    return chats.sort((a, b) => b.at - a.at).map(entry => entry.chat)
  }

  /**
   * The transcripts of the chats the sender picked, with their images, as files of the copy under `Chats from <name>`.
   * @param owner - the sender.
   * @param chats - the folder's chats.
   * @param picked - the chats to carry.
   * @returns each file's path in the copy and its bytes.
   * @throws {OfferRefusal} `session-not-found` for a picked chat that is not one of the folder's chats.
   */
  private async transcripts(owner: string, chats: readonly ProjectChat[], picked: readonly SessionId[]): Promise<Map<string, Uint8Array>> {
    const files = new Map<string, Uint8Array>()
    if (picked.length === 0) return files
    const name = this.ctx.identityUsers.profileOf(owner)?.displayName
    const root = transcriptsFolder(name)
    const used = new Set<string>()
    const encoder = new TextEncoder()
    for (const id of new Set(picked)) {
      const chat = chats.find(candidate => candidate.id === id)
      if (chat === undefined) throw new OfferRefusal('session-not-found')
      let folder = folderName(chat.title)
      for (let n = 2; used.has(folder.toLowerCase()); n++) folder = `${folderName(chat.title)} ${String(n)}`
      used.add(folder.toLowerCase())
      const lines = chatLines(chat.events, name ?? 'Owner')
      // An image the attachment store no longer holds leaves the transcript without it, so no line links a missing file.
      const stored = new Map<string, Uint8Array>()
      for (const image of lines.flatMap(line => line.images)) {
        if (stored.has(image.attachmentId)) continue
        const bytes = await this.ctx.get('attachments')?.readObject(image.attachmentId as AttachmentId).catch(() => undefined)
        if (bytes !== undefined) stored.set(image.attachmentId, bytes)
      }
      const kept = lines.flatMap((line) => {
        const images = line.images.filter(image => stored.has(image.attachmentId))
        return line.text === '' && images.length === 0 ? [] : [{ ...line, images }]
      })
      const transcript = transcriptOf(chat.title, kept, `${root}/${folder}`)
      files.set(transcript.path, encoder.encode(transcript.text))
      for (const [attachmentId, path] of transcript.images) {
        const bytes = stored.get(attachmentId)
        if (bytes !== undefined) files.set(path, bytes)
      }
    }
    return files
  }

  /**
   * Write {@link BRIEF_FILE} into a project folder from the messages the sender reads in its chats, before the folder is
   * copied. Nothing is written for a folder without chats or without a model route; a call that fails leaves the
   * folder's brief as it was, and the copy goes all the same. The brief replaces the file whole, so a copy never
   * carries a partly written one.
   * @param owner - the sender, whose model writes the brief.
   * @param folder - the project folder.
   * @param chats - its chats, newest first.
   */
  private async updateBrief(owner: string, folder: string, chats: readonly ProjectChat[]): Promise<void> {
    const llm = this.ctx.get('llm')
    const newest = chats[0]
    const route = this.config.briefRoute ?? routeOf(chats)
    if (llm === undefined || newest === undefined || route === undefined) return
    const self = this.ctx.identityUsers.profileOf(owner)?.displayName ?? 'Owner'
    const source = briefSource(chats.map(chat => ({ title: chat.title, lines: chatLines(chat.events, self) })), this.config.briefInputBytes)
    if (source === '') return
    try {
      const text = await writeBrief(llm, {
        ...route,
        source,
        sessionId: newest.id,
        maxTokens: this.config.briefMaxTokens,
        signal: AbortSignal.timeout(this.config.briefTimeoutMs),
      })
      const written = join(folder, `.${BRIEF_FILE}.${randomUUID()}`)
      try {
        await writeFile(written, text)
        await rename(written, join(folder, BRIEF_FILE))
      } finally {
        await rm(written, { force: true })
      }
    } catch (error) {
      this.ctx.logger('project-offer').warn(`the project brief was not written: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  /**
   * The files a copy carries for the apps in a project folder, in place of or beside the folder's own: each `.env`
   * that names an Æven database without those lines, and, for a database of the sender's, the copy files next to it
   * (see `app-copy.ts`). The build folder next to each such `.env` stays behind, since its build names that database.
   * @param owner - the sender.
   * @param root - the project folder.
   * @returns the files by relative path, and the folders left out.
   */
  private async appCopies(owner: string, root: string): Promise<{ replaced: Map<string, Uint8Array>; leftOut: Set<string> }> {
    const encoder = new TextEncoder()
    const replaced = new Map<string, Uint8Array>()
    const leftOut = new Set<string>()
    const copied = new Set<string>()
    for (const { path, folder, env } of await this.databaseEnvs(root)) {
      replaced.set(path, encoder.encode(withoutDatabase(env)))
      leftOut.add(buildFolderOf(folder))
      const ref = databaseReference(env)
      if (ref === undefined || copied.has(folder)) continue
      const source = await this.api.appCopy(owner, ref)
      if (source === undefined) continue
      copied.add(folder)
      for (const [file, text] of copyFiles(folder, source)) replaced.set(file, encoder.encode(text))
    }
    return { replaced, leftOut }
  }

  /**
   * The `.env` files in a project folder that name a database, outside the configured excluded folders.
   * @param root - the project folder.
   * @returns each file's relative path, the folder that holds it (`''` at the root) and its text.
   */
  private async databaseEnvs(root: string): Promise<Array<{ path: string; folder: string; env: string }>> {
    const envs: Array<{ path: string; folder: string; env: string }> = []
    for (const path of await filesUnder(root, new Set(this.config.excludes))) {
      const at = path.lastIndexOf('/')
      if (!ENV_FILE.test(path.slice(at + 1))) continue
      const env = await readFile(join(root, ...path.split('/')), 'utf8')
      if (namesDatabase(env)) envs.push({ path, folder: at < 0 ? '' : path.slice(0, at), env })
    }
    return envs
  }

  /**
   * The files a transfer carries for the apps in a project folder, and the sites it moves: each app whose `.env` names
   * a database of the sender's keeps that `.env` and gets the transfer file next to it (see `app-copy.ts`); an `.env`
   * that names any other database loses those lines and its build folder, as in a copy.
   * @param owner - the sender.
   * @param root - the project folder.
   * @returns the files by relative path, the folders left out, and the sites' identifiers.
   */
  private async appTransfers(
    owner: string, root: string,
  ): Promise<{ replaced: Map<string, Uint8Array>; leftOut: Set<string>; sites: string[] }> {
    const encoder = new TextEncoder()
    const replaced = new Map<string, Uint8Array>()
    const leftOut = new Set<string>()
    const sites = new Set<string>()
    const moved = new Set<string>()
    for (const { path, folder, env } of await this.databaseEnvs(root)) {
      const ref = databaseReference(env)
      const site = ref === undefined ? undefined : await this.api.appSite(owner, ref)
      if (site === undefined) {
        replaced.set(path, encoder.encode(withoutDatabase(env)))
        leftOut.add(buildFolderOf(folder))
        continue
      }
      sites.add(site.siteId)
      if (moved.has(folder)) continue
      moved.add(folder)
      for (const [file, text] of transferFiles(folder, site)) replaced.set(file, encoder.encode(text))
    }
    return { replaced, leftOut, sites: [...sites] }
  }

  /**
   * The caller's notifications. Reading them also publishes the caller's public key when the Aeven API lacks it, and
   * seals the caller's own offers to recipients who published a key since they were sent.
   * @returns the notifications, or why they could not be read.
   */
  @Remote('notifications')
  async notifications(): Promise<ProjectOfferResult<ProjectNotificationsValue>> {
    return await this.settle(async (owner) => {
      const unlocked = await this.maintain(owner)
      const list = await this.api.notifications(owner)
      if (unlocked) await this.retire(owner, list)
      // The avatar menu reads notifications on every Host start and sign-in, which keeps project keys sealed and
      // project scopes joined; a project that cannot be read now does not hide the notifications.
      await this.syncProjects(owner).catch((error: unknown) => {
        this.ctx.logger('project-offer').warn(`shared projects could not be read: ${error instanceof Error ? error.message : String(error)}`)
      })
      return this.view(list)
    })
  }

  /**
   * Mark notifications read.
   * @param request - their ids.
   * @returns the notifications after marking, or why it was refused.
   */
  @Remote('markRead')
  async markRead(request: ProjectOfferMarkReadRequest): Promise<ProjectOfferResult<ProjectNotificationsValue>> {
    return await this.settle(async owner => this.view(await this.api.markRead(owner, request.ids)))
  }

  /**
   * Make and link the folder an accepted invitation fills, then answer the invitation. The folder is linked here before
   * the Aeven API lists the account as a member, so no read of the project, by this account or another member, finds
   * the member without the folder that shows the project's chats. A failed answer takes the link and the folder back.
   * @param owner - the account accepting.
   * @param offerId - the invitation.
   * @param projectId - its project.
   * @param title - the project's title, which names the folder.
   * @param kind - what the project shares: a chat gets a hidden folder workspace under the chat folder, which the
   * Chats workspace lists the chat of.
   */
  private async joinInvited(owner: string, offerId: string, projectId: string, title: string, kind: ProjectKind): Promise<void> {
    // The link needs the account's documents; checking them first keeps an accepted invitation from lacking a folder.
    await this.links(owner).then((handle) => { handle.close() }, (error: unknown) => {
      this.ctx.logger('project-offer').warn(`account documents unavailable: ${error instanceof Error ? error.message : String(error)}`)
      throw new OfferRefusal('unavailable')
    })
    const parent = join(await this.aevenFolder(owner), kind === 'chat' ? this.config.chatFolder : this.config.folder)
    await mkdir(parent, { recursive: true })
    const { path: target, made } = await this.joinFolder(owner, parent, folderName(title))
    const registry = this.ctx.workspaceRegistry
    let joined: WorkspaceId | undefined
    // Linked before file sync sees the workspace, which would otherwise sync the folder as one of the account's own.
    const link = async (workspace: WorkspaceId): Promise<void> => {
      joined = workspace
      await this.link(owner, workspace, { projectId })
    }
    try {
      const workspace = kind === 'chat'
        ? await registry.createHidden(target, owner, link)
        : await registry.create(target, title, owner, link)
      this.kinds.set(projectId, kind)
      const unlinked = this.sharing()
      this.linked.set(owner, new Map([...this.linked.get(owner) ?? [], [workspace.id, projectId]]))
      this.announceSharing(unlinked)
      await this.api.answer(owner, offerId, true)
    } catch (error) {
      if (joined !== undefined) {
        const linked = this.sharing()
        this.linked.get(owner)?.delete(joined)
        this.announceSharing(linked)
        await this.unlink(owner, joined).catch((cause: unknown) => {
          this.ctx.logger('project-offer').warn(`taking back an unanswered link failed; the next read takes it: ${String(cause)}`)
        })
        await registry.delete(joined)
      }
      if (made) await rm(target, { recursive: true, force: true })
      throw error
    }
  }

  /**
   * The folder an accepted invitation fills: the first folder named `name`, `name 2`, and so on under `parent` that is
   * either missing, and is made, or empty and held by no workspace of the account, such as one an earlier membership of
   * the project left, which a rejoin takes again instead of adding a folder beside it.
   * @param owner - the account accepting.
   * @param parent - the folder of the account's shared projects or shared chats.
   * @param name - the folder name the project's title gives.
   * @returns the folder, and whether it was made here.
   */
  private async joinFolder(owner: string, parent: string, name: string): Promise<{ path: string; made: boolean }> {
    for (let n = 1; ; n++) {
      const candidate = join(parent, n === 1 ? name : `${name} ${n}`)
      const entries = await readdir(candidate).catch((error: unknown) => {
        // ENOENT: nothing at this name yet; any other failure, such as a file of this name, skips the name.
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
        return null
      })
      if (entries === undefined) {
        await mkdir(candidate)
        return { path: candidate, made: true }
      }
      if (entries !== null && entries.every(entry => entry === '.DS_Store')
        && await this.ctx.workspaceRegistry.resolveByPath(candidate, owner) === undefined) {
        return { path: candidate, made: false }
      }
    }
  }

  /**
   * Accept a project offered to the caller: download and decrypt it into a new folder in the caller's Aeven folder,
   * tell the Aeven API, which moves a transfer's sites to the caller and removes the offer's blobs, then register the
   * folder as a workspace. A refused answer removes the folder again. Accepting an invitation makes the caller a
   * member of the shared project, which syncs here once a member's device sealed the project key to the caller.
   * Accepting a transfer of a shared project the caller is a member of makes the caller its owner; its workspace here
   * stays the one it already syncs.
   * @param request - the offer.
   * @returns the new workspace, or why it was refused.
   */
  @Remote('accept')
  async accept(request: ProjectOfferAnswerRequest): Promise<ProjectOfferResult<ProjectOfferAcceptValue>> {
    const account = this.ctx.identityUsers.actingUser()?.id
    if (account === undefined) return rejected('signed-out')
    const key = JSON.stringify([account, request.offerId])
    const pending = this.accepting.get(key)
    if (pending !== undefined) return await pending
    const accepting = this.settle<ProjectOfferAcceptValue>(async (owner) => {
      const keys = this.keyPair(owner)
      await this.publish(owner, keys)
      const offer = await this.api.received(owner, request.offerId)
      if (offer.kind === 'invite' && offer.projectId !== null) {
        const { projectId } = offer
        // In the account's turn: a read of its projects in between would take the link of a project it is not in yet.
        const kind = offer.projectKind ?? 'workspace'
        await this.turn(owner, () => this.joinInvited(owner, offer.offerId, projectId, offer.title, kind))
        await this.syncProjects(owner)
        return { projectId: projectId as SharedProjectId }
      }
      if (offer.kind === 'transfer' && offer.projectId !== null) {
        await this.api.answer(owner, offer.offerId, true)
        await this.syncProjects(owner)
        return { projectId: offer.projectId as SharedProjectId }
      }
      if (offer.key === null) throw new OfferRefusal('waiting-for-sender')
      if (offer.manifest === null) throw new OfferRefusal('unavailable')
      const { manifest: manifestHash } = offer
      const contentKey = openSealed(fromBase64Url(offer.key), keys, SEAL_LABEL)
      const folder = await this.aevenFolder(owner)
      const blob = async (hash: string): Promise<Uint8Array> =>
        openBlob(hash, await this.api.download(owner, offer.offerId, hash), contentKey)
      const manifest = readManifest(await blob(manifestHash))
      const parent = join(folder, this.config.folder)
      await mkdir(parent, { recursive: true })
      const from = await this.senderName(owner, offer.offerId)
      const target = await reserveFolder(parent, folderName(offer.title))
      const registry = this.ctx.workspaceRegistry
      let workspace: Workspace
      try {
        await importBundle(target, manifest, blob)
        workspace = await registry.create(target, offer.title, owner)
      } catch (error) {
        await rm(target, { recursive: true, force: true })
        throw error
      }
      try {
        await this.api.answer(owner, offer.offerId, true)
      } catch (error) {
        // A lost response can follow a committed transfer. Keep the registered files in that case.
        if (error instanceof OfferApiError && error.code !== 'unavailable' && await registry.delete(workspace.id)) {
          await rm(target, { recursive: true, force: true })
        }
        throw error
      }
      const sessionId = await this.openChat(workspace.id, offer, from, manifest.files.map(file => file.path))
      return sessionId === undefined ? { workspaceId: workspace.id } : { workspaceId: workspace.id, sessionId }
    })
    this.accepting.set(key, accepting)
    try {
      return await accepting
    } finally {
      this.accepting.delete(key)
    }
  }

  /**
   * The name the caller's notifications give the sender of an offer.
   * @param owner - the recipient.
   * @param offerId - the offer.
   * @returns the name, or an empty string when the list cannot be read or does not hold the offer.
   */
  private async senderName(owner: string, offerId: string): Promise<string> {
    const list = await this.api.notifications(owner).catch((error: unknown) => {
      this.ctx.logger('project-offer').debug(`the sender of offer ${offerId} was not read: ${String(error)}`)
      return undefined
    })
    return list?.items.find(item => item.kind !== 'mention' && item.offerId === offerId)?.from.name ?? ''
  }

  /**
   * Start the first chat of a received copy: the chat lists the copy's documents and app pages in Created, takes the
   * project's title, and Æven introduces the project in it, on the recipient's credit. A chat that cannot start leaves
   * the accepted copy as it is.
   * @param workspaceId - the copy's new workspace.
   * @param offer - the accepted offer.
   * @param from - who sent it, or an empty string when unknown.
   * @param paths - the copy's file paths.
   * @returns the chat, or `undefined` when none started.
   */
  private async openChat(
    workspaceId: WorkspaceId, offer: ReceivedOffer, from: string, paths: readonly string[],
  ): Promise<SessionId | undefined> {
    const controller = this.ctx.get('sessionController')
    if (controller === undefined) return undefined
    try {
      const transcripts = paths.find(path => /^Chats(?: from [^/]+)?\/[^/]+\/transcript\.md$/u.test(path))?.split('/')[0]
      const { sessionId } = await controller.create({ workspaceId })
      const agent = this.ctx.get('agents')?.get(sessionId)
      if (agent === undefined) return sessionId
      agent.session.append('project-offer/received', { from, title: offer.title, files: receivedFiles(paths, transcripts) })
      const named = this.ctx.get('sessionTitle')
      if (named !== undefined) named.rename(agent.session, offer.title)
      const app = paths.some(path => path === 'package.json' || path.endsWith('/package.json'))
      const text = openingText(from, offer.title, paths.includes(BRIEF_FILE), transcripts, app)
      const summary = from === '' ? `A copy of ${offer.title}` : `${from} sent you a copy of ${offer.title}`
      agent.followup(createUserMessage({
        content: [{ type: 'text', text }],
        source: { kind: 'plugin', plugin: 'project-offer', form: 'notice', summary: boundContextSummary(summary) },
      }))
      return sessionId
    } catch (error) {
      this.ctx.logger('project-offer').warn(`the first chat of a received copy did not start: ${error instanceof Error ? error.message : String(error)}`)
      return undefined
    }
  }

  /**
   * Decline an offer addressed to the caller; the Aeven API removes its blobs.
   * @param request - the offer.
   * @returns the outcome, or why it was refused.
   */
  @Remote('decline')
  async decline(request: ProjectOfferAnswerRequest): Promise<ProjectOfferResult<ProjectOfferDeclineValue>> {
    return await this.settle(async (owner) => {
      await this.api.answer(owner, request.offerId, false)
      return { declined: true as const }
    })
  }

  /**
   * The caller's own folder workspace.
   * @param owner - the caller.
   * @param workspaceId - the workspace.
   * @returns the workspace with its folder.
   * @throws {OfferRefusal} `workspace-not-found` for a workspace that is missing, another account's, or not a folder.
   */
  private ownFolder(owner: string, workspaceId: WorkspaceId): Workspace & { readonly path: string } {
    const workspace = this.ctx.workspaceRegistry.get(workspaceId)
    if (workspace === undefined || workspace.owner !== owner || workspace.kind !== 'folder' || workspace.path === undefined) {
      throw new OfferRefusal('workspace-not-found')
    }
    return workspace as Workspace & { readonly path: string }
  }

  /**
   * The account's key pair, derived from its account key.
   * @param owner - an account whose key this device holds.
   * @returns the key pair.
   * @throws {OfferRefusal} `locked` when this device cannot read the account key.
   */
  private keyPair(owner: string): HostKeyPair {
    let secret: string
    try {
      secret = this.ctx.sync.secret(owner, KEY_PAIR_LABEL)
    } catch {
      // Only a key this device does not hold makes the derivation fail; the account has to be unlocked here first.
      throw new OfferRefusal('locked')
    }
    return keyPairFromSeed(new Uint8Array(createHash('sha256').update(secret).digest()))
  }

  /** Publish the account's public key when the Aeven API lacks it. */
  private async publish(owner: string, keys: HostKeyPair): Promise<void> {
    const publicKey = toBase64Url(keys.publicKey)
    if (this.published.get(owner) === publicKey) return
    if (await this.api.publicKey(owner) !== publicKey) await this.api.publishKey(owner, publicKey)
    this.published.set(owner, publicKey)
  }

  /**
   * Publish the account's key and seal its offers to recipients who have a key now. Skipped while this device cannot
   * read the account key; a seal the Aeven API refuses, such as for a recipient who replaced their key meanwhile, is
   * tried again on the next read.
   * @returns whether this device holds the account key.
   */
  private async maintain(owner: string): Promise<boolean> {
    let keys: HostKeyPair
    try {
      keys = this.keyPair(owner)
    } catch {
      // A locked account still lists its notifications; its key is published and its offers sealed once it unlocks here.
      return false
    }
    await this.publish(owner, keys)
    const waiting = (await this.api.sent(owner)).filter(offer => offer.status === 'pending' && !offer.sealed && offer.recipientKey !== null)
    if (waiting.length === 0) return true
    const stored = await this.storedKeys(owner, waiting.map(offer => offer.offerId))
    for (const offer of waiting) {
      const contentKey = stored.get(offer.offerId)
      const key = contentKey === undefined ? null : this.sealedFor(offer.recipientKey, contentKey)
      if (key !== null) await this.api.seal(owner, offer.offerId, key).catch(() => undefined)
    }
    return true
  }

  /**
   * Move to the Trash the workspace of each of the caller's transfers that its recipient accepted, once: a transfer is
   * recorded as retired in the account's synced document, so a workspace the caller restores from the Trash stays.
   * Runs only while this device holds the account key, which the document needs. While the account's history still
   * arrives, that record may be missing here, so the list is kept and the next `sync/status` tries again; a device whose
   * user turned sync off receives no history and acts on what it holds.
   * @param owner - the sender.
   * @param list - the caller's notifications.
   */
  private async retire(owner: string, list: Awaited<ReturnType<OfferApi['notifications']>>): Promise<void> {
    const accepted = list.items.flatMap(item =>
      item.kind === 'accepted' && item.offerKind === 'transfer' && item.workspaceId !== undefined ? [item] : [])
    this.unretired.delete(owner)
    if (accepted.length === 0) return
    const status = this.ctx.sync.status(owner)
    if (status.state !== 'disabled' && !caughtUp(status)) {
      this.unretired.set(owner, list)
      return
    }
    const document = await this.ctx.sync.openDocument(owner, KEYS_DOCUMENT)
    try {
      const retired = document.doc.getMap<number>('retired')
      for (const item of accepted) {
        if (retired.has(item.offerId)) continue
        const workspace = this.ctx.workspaceRegistry.get(item.workspaceId as WorkspaceId)
        if (workspace === undefined || workspace.owner !== owner) continue
        await this.ctx.workspaceRegistry.trashWorkspace(workspace.id)
        retired.set(item.offerId, Date.now())
      }
    } finally {
      document.close()
    }
  }

  /**
   * Read the caller's shared projects and act on them, one read per account at a time. A call made while a read runs
   * waits for one more read after it, which every call made meanwhile shares: the running read may have fetched the
   * projects before the change that prompted the call.
   * @param owner - the caller.
   * @returns the projects as the Remote gives them.
   */
  private syncProjects(owner: string): Promise<SharedProject[]> {
    const running = this.syncs.get(owner)
    if (running === undefined) return this.startSync(owner)
    running.next ??= running.done.then(() => this.startSync(owner))
    return running.next
  }

  /**
   * Start a read of the caller's shared projects and record it as the account's running read until it settles.
   * @param owner - the caller.
   * @returns the read.
   */
  /**
   * Run work on an account's projects or links once the account's earlier such work settled, so a read, which takes the
   * links of projects the account is not in, never runs between a link and the answer that makes the account a member.
   * @param owner - the account.
   * @param work - the work.
   * @returns what the work returns.
   */
  private turn<T>(owner: string, work: () => Promise<T>): Promise<T> {
    const run = (this.turns.get(owner) ?? Promise.resolve()).then(work)
    const settled = run.then(() => undefined, () => undefined)
    this.turns.set(owner, settled)
    void settled.then(() => { if (this.turns.get(owner) === settled) this.turns.delete(owner) })
    return run
  }

  private startSync(owner: string): Promise<SharedProject[]> {
    const run = this.turn(owner, () => this.readProjects(owner))
    const entry: ProjectSync = { done: run.then(() => undefined, () => undefined) }
    this.syncs.set(owner, entry)
    // Registered before any follow-up, so a queued read replaces this entry rather than finding it gone.
    void entry.done.then(() => { if (this.syncs.get(owner) === entry && entry.next === undefined) this.syncs.delete(owner) })
    return run
  }

  /**
   * Read the caller's shared projects and act on them: seal each project key this device holds to members who lack it,
   * join the sync scope of each such project, and leave the scopes of projects the caller is no longer a member of.
   * While this device cannot read the account key it only lists them.
   * @param owner - the caller.
   * @returns the projects as the Remote gives them.
   */
  private async readProjects(owner: string): Promise<SharedProject[]> {
    const before = this.sharing()
    let keys: HostKeyPair | undefined
    try {
      keys = this.keyPair(owner)
      await this.publish(owner, keys)
    } catch (error) {
      if (!(error instanceof OfferRefusal)) throw error
      // `locked`: the projects are listed without their keys until the account unlocks on this device.
      keys = undefined
    }
    const listed = await this.api.projects(owner)
    const joined = new Set<string>()
    const scopes = new Map<string, string>()
    // Each project's requests are its own, so a read works on several projects at once.
    const projects = await mapConcurrent(listed, this.config.projectConcurrency, async (project): Promise<Omit<SharedProject, 'linkedWorkspaceId' | 'sessionId'>> => {
      this.learnProject(project)
      const key = keys === undefined ? undefined : this.openProjectKey(project, keys)
      if (key !== undefined) {
        const scope = this.joinProject(owner, project.projectId, key)
        this.listed.set(scope, { owner, project: await this.listPeer(owner, project) })
        scopes.set(project.projectId, scope)
        joined.add(project.projectId)
        await this.mirrorLogged(scope)
        await mapConcurrent(project.unsealed, this.config.projectConcurrency, async (member) => {
          const seal = { userId: member.userId, keyId: project.keyId, key: this.sealProjectKey(member.publicKey, key) }
          // A member who replaced their key since the list was read is sealed to on the next read.
          await this.api.sealProject(owner, project.projectId, seal).catch(() => undefined)
        })
        await mapConcurrent(project.invites, this.config.projectConcurrency, async (invite) => {
          if (invite.publicKey === null) return
          const seal = { keyId: project.keyId, key: this.sealProjectKey(invite.publicKey, key) }
          // An invitation answered or cancelled since the list was read needs no key; any other is sealed on the next read.
          await this.api.sealInvite(owner, invite.offerId, seal).catch(() => undefined)
        })
      }
      return {
        projectId: project.projectId as SharedProjectId,
        title: project.title,
        workspaceId: project.workspaceId,
        kind: project.kind,
        role: project.role,
        self: owner as ProjectMemberId,
        members: project.members.map(member => ({
          userId: member.userId as ProjectMemberId, name: member.name, image: member.image, role: member.role,
        })),
        invites: project.invites.map(invite => ({ offerId: invite.offerId as ProjectOfferId, email: invite.email, role: invite.role })),
        syncing: key !== undefined,
      }
    })
    const listedIds = new Set(listed.map(project => project.projectId))
    for (const id of this.joined.get(owner) ?? []) {
      if (!listedIds.has(id)) await this.ctx.sync.leaveProject(id, owner)
      else if (!joined.has(id)) joined.add(id)
    }
    this.joined.set(owner, joined)
    for (const [scope, entry] of this.listed) {
      if (entry.owner === owner && !listedIds.has(entry.project.projectId)) this.listed.delete(scope)
    }
    // The projects the account left or was removed from, with the role it held, which decides what of its copy goes.
    const left = new Map([...this.heldRoles.get(owner) ?? []].filter(([projectId]) => !listedIds.has(projectId)))
    this.heldRoles.set(owner, new Map(listed.map(project => [project.projectId, project.role])))
    // A project the account no longer lists no longer counts it as a member, whatever another member's list said.
    for (const [projectId, members] of this.roles) {
      if (!listedIds.has(projectId)) members.delete(owner)
    }
    for (const [projectId, times] of this.joinTimes) {
      if (!listedIds.has(projectId)) times.delete(owner)
    }
    const dropped = new Map([...this.linked.get(owner) ?? []].filter(([, projectId]) => !listedIds.has(projectId)))
    // While the account's documents cannot be opened, the projects still listed keep the workspaces they were linked to.
    const workspaces = await this.relink(owner, listed, scopes, dropped) ?? new Map([...this.linked.get(owner) ?? []]
      .filter(([, projectId]) => listedIds.has(projectId))
      .map(([workspaceId, projectId]) => [projectId, workspaceId]))
    this.linked.set(owner, new Map([...workspaces].map(([projectId, workspaceId]) => [workspaceId, projectId])))
    this.announceSharing(before)
    const pending = this.pendingRemoval.get(owner) ?? new Map<string, string>()
    this.pendingRemoval.set(owner, pending)
    for (const [workspaceId, projectId] of dropped) {
      const role = left.get(projectId)
      if (role !== undefined && role !== 'owner') pending.set(workspaceId, projectId)
    }
    for (const [workspaceId, projectId] of pending) {
      if (!listedIds.has(projectId) && !this.linked.get(owner)?.has(workspaceId)) {
        try {
          await this.removeCopy(owner, workspaceId, projectId)
        } catch (error) {
          this.ctx.logger('project-offer').warn(`the copy of a project the account left stayed: ${error instanceof Error ? error.message : String(error)}`)
          continue
        }
      }
      pending.delete(workspaceId)
    }
    await this.keepKnown(owner, listed, workspaces).catch((error: unknown) => {
      this.ctx.logger('project-offer').warn(`shared projects could not be kept: ${error instanceof Error ? error.message : String(error)}`)
    })
    for (const project of listed) {
      const workspaceId = workspaces.get(project.projectId)
      const workspace = workspaceId === undefined ? undefined : this.ctx.workspaceRegistry.get(workspaceId as WorkspaceId)
      if (workspace?.kind !== 'folder' || workspace.path === undefined || workspace.owner !== owner) continue
      await this.linkSitesLogged(owner, project, workspace.path, false)
    }
    return projects.map((project) => {
      const linkedWorkspaceId = (workspaces.get(project.projectId) ?? null) as WorkspaceId | null
      const workspace = project.kind === 'chat' && linkedWorkspaceId !== null ? this.ctx.workspaceRegistry.get(linkedWorkspaceId) : undefined
      return { ...project, linkedWorkspaceId, sessionId: workspace?.sessionIds[0] ?? null }
    })
  }

  /** {@link linkSites}, reporting a failure instead of throwing it. */
  private async linkSitesLogged(
    owner: string, project: Pick<ApiProject, 'projectId' | 'role' | 'sites'>, root: string, force: boolean,
  ): Promise<void> {
    await this.linkSites(owner, project, root, force).catch((error: unknown) => {
      this.ctx.logger('project-offer').warn(`project-offer: linking a project's app sites failed; the next scan links them: ${String(error)}`)
    })
  }

  /**
   * Link the account's app sites in a shared project's folder to the project, so its owner, admins and members who
   * edit work on them as the account does. An app is found by the database reference its folder's `.env` holds. A
   * folder is scanned at most once per `siteLinkIntervalMs` unless `force`.
   * @param owner - the account.
   * @param project - the project as the account lists it.
   * @param root - the account's folder of the project on this device.
   * @param force - whether to scan though the folder was scanned recently.
   */
  private async linkSites(owner: string, project: Pick<ApiProject, 'projectId' | 'role' | 'sites'>, root: string, force: boolean): Promise<void> {
    const key = `${owner}/${project.projectId}`
    const now = Date.now()
    const last = this.siteScans.get(key)
    if (!force && last !== undefined && now - last < this.config.siteLinkIntervalMs) return
    this.siteScans.set(key, now)
    const linked = new Set(project.sites)
    for (const ref of await this.databaseRefs(root)) {
      const site = await this.api.appSite(owner, ref)
      if (site === undefined || linked.has(site.siteId)) continue
      linked.add(site.siteId)
      await this.api.linkSite(owner, project.projectId, site.siteId).catch((error: unknown) => {
        // The Aeven API refuses a site the account works on as another member's; that member's Host links it.
        if (!(error instanceof OfferApiError)) throw error
      })
    }
  }

  /** The database references that the `.env` files of a folder's apps hold. */
  private async databaseRefs(root: string): Promise<Set<string>> {
    const refs = new Set<string>()
    for (const path of await filesUnder(root, new Set(this.config.excludes))) {
      if (!ENV_FILE.test(path.slice(path.lastIndexOf('/') + 1))) continue
      const ref = databaseReference(await readFile(join(root, ...path.split('/')), 'utf8'))
      if (ref !== undefined) refs.add(ref)
    }
    return refs
  }

  /** The Aeven folder of an account on this Host, where accepted projects get their folders. */
  private async aevenFolder(owner: string): Promise<string> {
    const folder = await this.ctx.get('aevenFolder')?.folderOf(owner)
    if (folder === undefined) throw new OfferRefusal('unavailable')
    return folder
  }

  /**
   * Read an account's shared projects the first time its sync is online and its access token is here after this Host
   * started, so the projects' roles, links, scopes and chats are in place before any member opens the app here. A failed
   * read is tried again at the account's next status change or token.
   */
  private startProjects(owner: string): void {
    if (this.started.has(owner) || this.ctx.sync.status(owner).state !== 'online') return
    this.started.add(owner)
    this.syncProjectsLogged(owner, () => { this.started.delete(owner) })
  }

  /**
   * Read an account's shared projects in the background, reporting a failure instead of throwing it.
   * @param owner - the account.
   * @param failed - told that the read failed.
   */
  private syncProjectsLogged(owner: string, failed?: () => void): void {
    this.syncProjects(owner).catch((error: unknown) => {
      failed?.()
      // An account without a credential on this Host has no projects to read here.
      if (error instanceof OfferApiError && error.code === 'signed-out') return
      this.ctx.logger('project-offer').warn(`shared projects could not be read: ${error instanceof Error ? error.message : String(error)}`)
    })
  }

  /** Each linked workspace's project and its members' roles, by workspace id, as the members' workspace views read them. */
  private sharing(): Map<string, WorkspaceSharing> {
    const sharing = new Map<string, WorkspaceSharing>()
    for (const workspaces of this.linked.values()) {
      for (const [workspaceId, projectId] of workspaces) {
        sharing.set(workspaceId, { projectId, roles: new Map(this.roles.get(projectId)) })
      }
    }
    return sharing
  }

  /**
   * Take the members, roles and workspace links every account's last read of its projects gave, so members reach their
   * projects' chats, filed in their linked workspaces, from the moment the Host starts; each account's next read replaces
   * them. The reads are taken oldest first, as they were made: the newest read listing a project names its members, and
   * an account's read that no longer lists a project drops that account from it, as a live read does. A file that cannot
   * be read is skipped.
   */
  private async loadKnown(): Promise<void> {
    const names = await readdir(this.config.knownPath).catch(() => [] as string[])
    const kept: KnownProjects[] = []
    for (const name of names.filter(entry => entry.endsWith('.json'))) {
      const known = knownProjectsOf(await readFile(join(this.config.knownPath, name), 'utf8').catch(() => ''))
      if (known !== undefined && `${accountDirectoryName(known.owner)}.json` === name) kept.push(known)
    }
    for (const known of kept.sort((a, b) => a.at - b.at)) {
      this.pendingRemoval.set(known.owner, new Map(known.pendingRemoval?.map(item => [item.workspaceId, item.projectId])))
      this.linked.set(known.owner, new Map(known.projects.flatMap(project =>
        project.workspaceId === null ? [] : [[project.workspaceId, project.projectId] as const])))
      this.heldRoles.set(known.owner, new Map(known.projects.flatMap(project =>
        project.members.filter(member => member.userId === known.owner).map(member => [project.projectId, member.role] as const))))
      const listedIds = new Set(known.projects.map(project => project.projectId))
      for (const [projectId, members] of this.roles) if (!listedIds.has(projectId)) members.delete(known.owner)
      for (const [projectId, times] of this.joinTimes) if (!listedIds.has(projectId)) times.delete(known.owner)
      for (const project of known.projects) this.learnProject(project)
    }
  }

  /**
   * Take a project's kind, members and the members' names and pictures, as one read gave them.
   * @param project - the project and its members.
   */
  private learnProject(project: KnownProjects['projects'][number]): void {
    this.takeMembers(project)
    this.kinds.set(project.projectId, project.kind)
    for (const member of project.members) {
      this.profiles.set(member.userId, { displayName: member.name, ...member.image === null ? {} : { avatarUrl: member.image } })
    }
  }

  /**
   * Take a project's members, their roles and when they joined, as one read gave them, in place of what an earlier read
   * gave.
   * @param project - the project and its members.
   */
  private takeMembers(project: KnownProjects['projects'][number]): void {
    this.roles.set(project.projectId, new Map(project.members.map(member => [member.userId, member.role])))
    this.joinTimes.set(project.projectId, new Map(project.members.flatMap(member =>
      member.joinedAt === null ? [] : [[member.userId, member.joinedAt] as const])))
  }

  /**
   * Keep the members and roles of an account's projects and the workspace linked to each as its read just gave them,
   * replacing the file whole so a crash leaves the earlier list rather than half of one.
   * @param owner - the account.
   * @param listed - its projects.
   * @param workspaces - the account's workspace linked to each project, by project id.
   */
  private async keepKnown(owner: string, listed: readonly ApiProject[], workspaces: ReadonlyMap<string, string>): Promise<void> {
    const known: KnownProjects = {
      owner,
      at: Date.now(),
      pendingRemoval: [...this.pendingRemoval.get(owner) ?? []].map(([workspaceId, projectId]) => ({ workspaceId, projectId })),
      projects: listed.map(project => ({
        projectId: project.projectId,
        kind: project.kind,
        workspaceId: workspaces.get(project.projectId) ?? null,
        members: project.members.map(member => ({
          userId: member.userId, role: member.role, name: member.name, image: member.image, joinedAt: member.joinedAt,
        })),
      })),
    }
    const file = join(this.config.knownPath, `${accountDirectoryName(owner)}.json`)
    await mkdir(this.config.knownPath, { recursive: true })
    await writeFile(`${file}.tmp`, JSON.stringify(known))
    await rename(`${file}.tmp`, file)
  }

  /**
   * Announce each workspace whose link or project roles differ from `before`, with the accounts whose reach changed, so
   * its views and those accounts' lists are read again.
   */
  private announceSharing(before: ReadonlyMap<string, WorkspaceSharing>): void {
    const after = this.sharing()
    for (const workspaceId of new Set([...before.keys(), ...after.keys()])) {
      const was = before.get(workspaceId)
      const now = after.get(workspaceId)
      const accounts = reachChanged(was, now)
      if (was?.projectId !== now?.projectId || accounts.length > 0) {
        this.ctx.emit('workspace/sharing', workspaceId as WorkspaceId, accounts)
      }
    }
  }

  /** The account's `workspace/shared-projects` document; the caller closes it. Rejects while account sync is not ready. */
  private async links(owner: string): Promise<SyncDocument> {
    return await this.ctx.sync.openDocument(owner, SHARED_WORKSPACES_DOCUMENT)
  }

  /** Link one of the account's workspaces to a shared project. */
  private async link(owner: string, workspaceId: string, link: SharedWorkspace): Promise<void> {
    const handle = await this.links(owner)
    try {
      handle.doc.getMap<SharedWorkspace>(SHARED_WORKSPACES_MAP).set(workspaceId, link)
    } finally {
      handle.close()
    }
  }

  /** Take one of the account's workspaces out of its project. */
  private async unlink(owner: string, workspaceId: string): Promise<void> {
    const handle = await this.links(owner)
    try {
      handle.doc.getMap<SharedWorkspace>(SHARED_WORKSPACES_MAP).delete(workspaceId)
    } finally {
      handle.close()
    }
  }

  /**
   * Remove a member's copy of a project it left or was removed from, as the plan's leaving rule says: its workspace goes,
   * and so does the folder accepting the invitation made in its Aeven folder. The project's chats filed there are taken
   * out first, since they stay the other members' and deleting a workspace archives what it files; the member's private
   * chats there move to its Chats on the device that writes them. A workspace whose
   * folder lies elsewhere, such as one the account shared itself and later gave the ownership of, stays as its own.
   * @param owner - the account.
   * @param workspaceId - its workspace that was linked to the project.
   * @param projectId - the project.
   */
  private async removeCopy(owner: string, workspaceId: string, projectId: string): Promise<void> {
    const registry = this.ctx.workspaceRegistry
    const workspace = registry.get(workspaceId as WorkspaceId)
    if (workspace === undefined || workspace.owner !== owner || workspace.kind !== 'folder' || workspace.path === undefined) return
    // The registry keeps a folder's real path, so the Aeven folder is compared by its real path too.
    const managed = basename(dirname(workspace.path)) === MANAGED_SHARED_PROJECTS_FOLDER && basename(workspace.path) === projectId
    const folder = managed ? undefined : await this.aevenFolder(owner)
    const parents = folder === undefined ? [] : await Promise.all([this.config.folder, this.config.chatFolder].map(name =>
      realpath(join(folder, name)).catch((error: unknown) => {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
        return undefined
      })))
    const joinedHere = parents.includes(dirname(workspace.path))
    if (!joinedHere && !managed) return
    const controller = this.ctx.get('sessionController')
    const chats = registry.defaultWorkspaceId
    for (const sessionId of [...workspace.sessionIds]) {
      if (registry.sessionProject(sessionId) === projectId) {
        await workspace.detachSession(sessionId)
        continue
      }
      // The member's private chat stays theirs: it continues under their Chats, without the project's folder. Only the
      // device writing the chat moves it, so two devices never make two copies; on the others, and for a chat the move
      // refuses, such as one running a turn, the chat is archived with the workspace below.
      if (controller === undefined || chats === undefined) continue
      if (this.ctx.get('sessionHandoff')?.runnerOf(owner, sessionId) !== undefined) continue
      await this.ctx.identityUsers.runAs({ id: owner }, () => controller.move({ sessionId, workspaceId: chats }))
        .catch((error: unknown) => {
          this.ctx.logger('project-offer').warn(`a private chat of a project the account left stayed in its workspace: ${String(error)}`)
        })
    }
    await registry.delete(workspace.id)
    // The one copy a Host keeps for every member stays for the members still in the project.
    if (joinedHere) await rm(workspace.path, { recursive: true, force: true })
  }

  /**
   * Bring the account's workspace links in step with its projects: drop the links of projects it is no longer in, so
   * their folders sync between its own devices again; give links the scope a device joined; and link an owner's project
   * to the workspace it was made from. Skipped while account sync is not ready on this device.
   * @param owner - the account.
   * @param listed - its projects.
   * @param scopes - the scope of each project this device joined.
   * @param dropped - receives each dropped link, as workspace id to project id.
   * @returns the workspace each listed project is linked to, by project id, or undefined while the account's documents
   * cannot be opened.
   */
  private async relink(
    owner: string, listed: readonly ApiProject[], scopes: ReadonlyMap<string, string>, dropped: Map<string, string>,
  ): Promise<Map<string, string> | undefined> {
    const workspaces = new Map<string, string>()
    const handle = await this.links(owner).catch(() => undefined)
    if (handle === undefined) return undefined
    try {
      const links = handle.doc.getMap<SharedWorkspace>(SHARED_WORKSPACES_MAP)
      const ids = new Set(listed.map(project => project.projectId))
      handle.doc.transact(() => {
        for (const [workspaceId, link] of [...links.entries()]) {
          const scope = scopes.get(link.projectId)
          if (!ids.has(link.projectId)) {
            links.delete(workspaceId)
            dropped.set(workspaceId, link.projectId)
          } else if (scope !== undefined && link.scope !== scope) links.set(workspaceId, { projectId: link.projectId, scope })
        }
        for (const project of listed) {
          const scope = scopes.get(project.projectId)
          if (project.role !== 'owner' || scope === undefined || links.has(project.workspaceId)) continue
          if (this.ctx.workspaceRegistry.get(project.workspaceId as WorkspaceId)?.owner !== owner) continue
          links.set(project.workspaceId, { projectId: project.projectId, scope })
        }
      })
      for (const [workspaceId, link] of links.entries()) workspaces.set(link.projectId, workspaceId)
    } finally {
      handle.close()
    }
    return workspaces
  }

  /**
   * List this device's file-sync peer id on a project, unless the Aeven API lists it already or the Host has no file sync.
   * @returns the project, with this device among its devices once listed.
   */
  private async listPeer(owner: string, project: ApiProject): Promise<ApiProject> {
    const fileSync = this.ctx.get('fileSync')
    if (fileSync === undefined) return project
    const peer: string = await fileSync.peerId()
    if (project.peers.some(entry => entry.peer === peer)) return project
    try {
      await this.api.setPeer(owner, project.projectId, peer)
    } catch (error) {
      this.ctx.logger('project-offer').warn(`project-offer: listing this device on a project failed; the next read lists it: ${String(error)}`)
      return project
    }
    return { ...project, peers: [...project.peers, { userId: owner, peer }] }
  }

  /** {@link mirror}, reporting a failure instead of throwing it. */
  private async mirrorLogged(scope: string): Promise<void> {
    await this.mirror(scope).catch((error: unknown) => {
      this.ctx.logger('project-offer').warn(`project-offer: updating a project's members failed; the next read updates them: ${String(error)}`)
    })
  }

  /**
   * Write the members and member devices the last list read gave into the project's `project/members` and
   * `file-sync/peers` documents, from a member's device, once the scope holds the project key here.
   * Devices of members no longer listed are dropped; devices a member's own Host added stay.
   * @param scope - the project's scope.
   */
  private async mirror(scope: string): Promise<void> {
    const entry = this.listed.get(scope)
    if (entry === undefined) return
    const status = this.ctx.sync.status(scope)
    if (status.state === 'disabled' || status.state === 'starting' || status.device === undefined) return
    const { project } = entry
    const [members, peers] = await Promise.all([
      this.ctx.sync.openDocument(scope, PROJECT_MEMBERS_DOCUMENT),
      this.ctx.sync.openDocument(scope, PROJECT_PEERS_DOCUMENT),
    ])
    try {
      const current = new Map<string, SharedProjectRole>(project.members.map(member => [member.userId, member.role]))
      const roles = members.doc.getMap<SharedProjectRole>(PROJECT_MEMBERS_MAP)
      members.doc.transact(() => {
        for (const id of [...roles.keys()]) if (!current.has(id)) roles.delete(id)
        for (const [id, role] of current) if (roles.get(id) !== role) roles.set(id, role)
      })
      const devices = peers.doc.getMap<ProjectPeer>(PROJECT_PEERS_MAP)
      peers.doc.transact(() => {
        for (const [peer, device] of [...devices.entries()]) if (!current.has(device.member)) devices.delete(peer)
        for (const { userId, peer } of project.peers) {
          if (current.has(userId) && devices.get(peer)?.member !== userId) devices.set(peer, { member: userId })
        }
      })
    } finally {
      members.close()
      peers.close()
    }
  }

  /**
   * The project key sealed to the caller, when it opens and matches the project's key id.
   * @param project - the project as the caller lists it.
   * @param keys - the caller's key pair.
   * @returns the key, or undefined while no member's device sealed it to the caller's current key.
   */
  private openProjectKey(project: ApiProject, keys: HostKeyPair): Uint8Array | undefined {
    if (project.key === null) return undefined
    let key: Uint8Array
    try {
      key = openSealed(fromBase64Url(project.key), keys, PROJECT_SEAL_LABEL)
    } catch {
      // A sealed key another member's device wrote that does not open for this key pair; that member seals it again
      // once the server lists the caller as lacking it.
      return undefined
    }
    return keyIdOf(key) === project.keyId ? key : undefined
  }

  /**
   * Create a project on the Aeven API with a new project key sealed to its owner.
   * @param owner - the account that owns the project.
   * @param keys - the owner's key pair.
   * @param title - the project's title.
   * @param workspaceId - the workspace the project shares.
   * @param kind - whether the project shares a workspace or one chat.
   * @returns the project's id and its key.
   */
  private async createProject(
    owner: string,
    keys: HostKeyPair,
    title: string,
    workspaceId: string,
    kind: ProjectKind,
  ): Promise<{ projectId: string; projectKey: Uint8Array }> {
    const projectKey = new Uint8Array(randomBytes(32))
    const projectId = await this.api.createProject(owner, {
      title,
      workspaceId,
      kind,
      keyId: keyIdOf(projectKey),
      key: this.sealProjectKey(toBase64Url(keys.publicKey), projectKey),
    })
    return { projectId, projectKey }
  }

  /**
   * Join a project its owner just created, and record the owner as its only member.
   * @returns the project's sync scope.
   */
  private startProject(owner: string, projectId: string, projectKey: Uint8Array, kind: ProjectKind): string {
    const scope = this.joinProject(owner, projectId, projectKey)
    this.roles.set(projectId, new Map([[owner, 'owner']]))
    this.kinds.set(projectId, kind)
    return scope
  }

  /**
   * Join a project's sync scope on this device for one of its members, with what its role lets it do.
   * @returns the scope.
   */
  private joinProject(owner: string, projectId: string, key: Uint8Array): string {
    const scope = this.ctx.sync.joinProject(projectId, owner, key)
    let joined = this.joined.get(owner)
    if (joined === undefined) this.joined.set(owner, joined = new Set())
    joined.add(projectId)
    return scope
  }

  /** A project key sealed to a member's public key. */
  private sealProjectKey(publicKey: string, projectKey: Uint8Array): SealedKey {
    return { publicKey, sealed: toBase64Url(sealToKey(fromBase64Url(publicKey, 32), projectKey, PROJECT_SEAL_LABEL)) }
  }

  /** The content key sealed to a recipient's public key, or null when the recipient has none. */
  private sealedFor(recipientKey: string | null, contentKey: Uint8Array): SealedKey | null {
    if (recipientKey === null) return null
    return { publicKey: recipientKey, sealed: toBase64Url(sealToKey(fromBase64Url(recipientKey, 32), contentKey, SEAL_LABEL)) }
  }

  /** Keep an offer's content key in the account's synced document. */
  private async rememberKey(owner: string, offerId: string, contentKey: Uint8Array): Promise<void> {
    const document = await this.ctx.sync.openDocument(owner, KEYS_DOCUMENT)
    try {
      document.doc.getMap<string>('keys').set(offerId, toBase64Url(contentKey))
    } finally {
      document.close()
    }
  }

  /** Drop the content key of an offer that was never sent. */
  private async forgetKey(owner: string, offerId: string): Promise<void> {
    const document = await this.ctx.sync.openDocument(owner, KEYS_DOCUMENT)
    try {
      document.doc.getMap<string>('keys').delete(offerId)
    } finally {
      document.close()
    }
  }

  /** The stored content keys of some offers. */
  private async storedKeys(owner: string, offerIds: readonly string[]): Promise<Map<string, Uint8Array>> {
    const document = await this.ctx.sync.openDocument(owner, KEYS_DOCUMENT)
    try {
      const keys = document.doc.getMap<string>('keys')
      const found = new Map<string, Uint8Array>()
      for (const id of offerIds) {
        const value = keys.get(id)
        if (value !== undefined) found.set(id, fromBase64Url(value, 32))
      }
      return found
    } finally {
      document.close()
    }
  }

  /** The notifications as the Remote gives them. */
  private view(list: Awaited<ReturnType<OfferApi['notifications']>>): ProjectNotificationsValue {
    return {
      unread: list.unread,
      items: list.items.map((item): ProjectNotification => {
        const notice = {
          id: item.id as ProjectNotificationId,
          at: item.at === null ? 0 : Date.parse(item.at),
          read: item.read,
          from: item.from.name,
          title: item.title,
        }
        return item.kind === 'mention'
          ? { ...notice, kind: item.kind, sessionId: item.sessionId as SessionId, projectId: item.projectId as SharedProjectId }
          : {
            ...notice, kind: item.kind, offerId: item.offerId as ProjectOfferId, offerKind: item.offerKind, projectKind: item.projectKind,
          }
      }),
    }
  }

  /**
   * Tell the Aeven API which members a message mentions, once the device that writes a shared project's chat logs a
   * message a member wrote: a call to Æven or a message to the other members. A resent message was reported when it
   * was first sent.
   * @param session - the chat.
   * @param event - the event just logged.
   */
  private reportMentions(session: Session, event: SessionEvent): void {
    const projectId = session.header.project
    if (projectId === undefined || session.header.replica === true) return
    if (event.type !== 'group/message' && event.type !== 'user/message') return
    const source = event.data.source
    if (source.kind !== 'user' && source.kind !== 'group') return
    if ('resent' in source) return
    // A copy of a member's message that a step puts in model history was reported when it was logged.
    if (event.type === 'user/message' && source.kind === 'group') return
    // `messageSender` of @aeven/llm reads the same field; this package does not depend on it.
    const sender = (source as { sender?: { account?: string } }).sender?.account
    const roles = this.roles.get(projectId)
    if (sender === undefined || roles === undefined) return
    const text = event.data.content.flatMap(part => part.type === 'text' ? [part.text] : []).join('\n')
    const names = new Map([...roles.keys()].map(userId => [userId, this.profiles.get(userId)?.displayName ?? '']))
    const userIds = mentionedMembers(text, names, sender)
    if (userIds.length === 0) return
    const title = this.ctx.get('sessionTitle')?.get(session)?.title ?? ''
    this.api.mention(sender, projectId, { sessionId: session.id, title, userIds }).catch((error: unknown) => {
      this.ctx.logger('project-offer').warn(`a mention was not reported: ${error instanceof Error ? error.message : String(error)}`)
    })
  }

  /** Run one call as the acting account, mapping its refusal into the result union. */
  private async settle<T>(call: (owner: string) => Promise<T>): Promise<ProjectOfferResult<T>> {
    const owner = this.ctx.identityUsers.actingUser()?.id
    if (owner === undefined) return rejected('signed-out')
    try {
      return Object.freeze({ ok: true, value: await call(owner) })
    } catch (error) {
      if (error instanceof OfferRefusal || error instanceof OfferApiError) return rejected(error.code)
      this.ctx.logger('project-offer').warn(`offer call failed: ${error instanceof Error ? error.message : String(error)}`)
      return rejected('unavailable')
    }
  }
}

export default ProjectOfferService
