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
 * file-sync peer id on the project, and a device of a member who may write keeps the project's `project/members` and
 * `file-sync/peers` documents in step with the members and devices the Aeven API lists, since the relay refuses a
 * viewer's writes. The account's `workspace/shared-projects` document links the project to the owner's workspace, and
 * to a new folder workspace under the Aeven folder that accepting an invitation makes, which the members' files then
 * fill.
 * @module @aeven/host-project-offer
 */

import type { PersonProfile, ProjectRole } from '@aeven/identity-user'
import type { SyncDocument, SyncProjectAccess } from '@aeven/sync'
import type {} from '@aeven/aeven-folder-sync'
import type {} from '@aeven/file-sync'
import type { WorkspaceId } from '@aeven/workspace/types'
import {
  PROJECT_MEMBERS_DOCUMENT, PROJECT_MEMBERS_MAP, PROJECT_PEERS_DOCUMENT, PROJECT_PEERS_MAP, SHARED_WORKSPACES_DOCUMENT,
  SHARED_WORKSPACES_MAP,
  type ProjectPeer, type SharedProjectRole, type SharedWorkspace,
} from '@aeven/workspace'
import { randomBytes, createHash } from 'node:crypto'
import { mkdtemp, mkdir, readFile, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { Context, Service } from '@deepseek-ai/cordis'
import s from '@deepseek-ai/schemastery'
import { credentialRef, type CredentialRef } from '@aeven/credentials'
import { avnHomePath } from '@aeven/home-paths'
import { fromBase64Url, keyIdOf, keyPairFromSeed, openSealed, sealToKey, toBase64Url, type HostKeyPair } from '@aeven/sync-vault'
import { TypertRemoteService, Remote } from '@aeven/typert-protocol'
import { OfferApi, OfferApiError, type ApiProject, type SealedKey } from './api.ts'
import { BundleTooLargeError, buildBundle, filesUnder, importBundle, openBlob, readManifest } from './bundle.ts'
import { copyFiles, databaseReference, namesDatabase, transferFiles, withoutDatabase } from './app-copy.ts'
import type {
  ProjectNotificationId,
  ProjectNotificationsValue,
  ProjectOfferAcceptValue,
  ProjectOfferAnswerRequest,
  ProjectGrantedRole,
  ProjectInviteRequest,
  ProjectInviteValue,
  ProjectListValue,
  ProjectMemberId,
  ProjectOfferDeclineValue,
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
  ProjectRemoveMemberRequest,
  ProjectSetRoleRequest,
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
const GRANTED_ROLES: ReadonlySet<string> = new Set<ProjectGrantedRole>(['admin', 'edit', 'view'])
/**
 * The account document that keeps the content key of each offer the account sent, in its `keys` map, and the transfers
 * whose workspace went to the Trash once accepted, in its `retired` map, so a workspace the sender restores stays.
 */
const KEYS_DOCUMENT = 'project-offer/keys'
/** The names of the files an app's pages read their environment from, such as `.env` and `.env.local`. */
const ENV_FILE = /^\.env(?:\.[\w-]+)?$/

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
  /** Folder the encrypted blobs are written to while a copy is sent. */
  readonly scratchPath: string
  /**
   * Shortest time between two scans of a shared project's folder for the account's app sites to link to the project,
   * in milliseconds; sharing the workspace scans at once.
   */
  readonly siteLinkIntervalMs: number
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    projectOffer: ProjectOfferService
  }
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
 * A path under `parent` that does not exist yet: `name`, else `name 2`, `name 3`, and so on.
 * @param parent - the folder.
 * @param name - the preferred name.
 * @returns the path.
 */
async function freePath(parent: string, name: string): Promise<string> {
  for (let n = 1; ; n++) {
    const candidate = join(parent, n === 1 ? name : `${name} ${n}`)
    if (await stat(candidate).then(() => false, () => true)) return candidate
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
      '.aeven-projects', '.DS_Store', 'Thumbs.db',
    ]),
    chunkBytes: s.natural().min(1).default(32 * 1024 * 1024),
    maxBytes: s.natural().min(1).default(2 * 1024 * 1024 * 1024),
    folder: s.string().default('Projects'),
    scratchPath: s.string().default(avnHomePath('project-offer', 'scratch')),
    siteLinkIntervalMs: s.natural().min(1).default(10 * 60_000),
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
  /** How each member of a project listed on this device presents itself, from the last list that named it. */
  private readonly profiles = new Map<string, PersonProfile>()
  /** The project each account's linked workspaces belong to, by account and then workspace id. */
  private readonly linked = new Map<string, Map<string, string>>()

  /**
   * @param ctx - Host context carrying credentials, identity, workspaces, and account sync.
   * @param config - validated deployment settings.
   */
  constructor(ctx: Context, private readonly config: Config) {
    super(ctx, 'projectOffer')
    this.ref = credentialRef(config.credentialRef)
    this.appUrl = endpoint(config.appUrl, 'appUrl')
    if (folderName(config.folder) !== config.folder) throw new Error(`project-offer: folder "${config.folder}" must be a plain folder name`)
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
  protected [Service.init](): void {
    this.ctx.on('sync/project-status', (scope) => { void this.mirrorLogged(scope) })
    this.ctx.effect(() => this.ctx.identityUsers.registerProjectRoles({
      role: (projectId, userId) => this.roles.get(projectId)?.get(userId),
    }), 'project-offer roles')
    this.ctx.effect(() => this.ctx.identityUsers.registerProfiles({
      profile: userId => this.profiles.get(userId),
    }), 'project-offer profiles')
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
    return await this.settle(async (owner) => {
      const workspace = this.ctx.workspaceRegistry.get(request.workspaceId)
      if (workspace === undefined || workspace.owner !== owner || workspace.kind !== 'folder' || workspace.path === undefined) {
        throw new OfferRefusal('workspace-not-found')
      }
      const keys = this.keyPair(owner)
      await this.publish(owner, keys)
      const existing = (await this.api.projects(owner)).find(project => project.role === 'owner' && project.workspaceId === workspace.id)
      if (existing !== undefined) return { projectId: existing.projectId as SharedProjectId }
      const projectKey = new Uint8Array(randomBytes(32))
      const projectId = await this.api.createProject(owner, {
        title: workspace.title,
        workspaceId: workspace.id,
        keyId: keyIdOf(projectKey),
        key: this.sealProjectKey(toBase64Url(keys.publicKey), projectKey),
      })
      const scope = this.joinProject(owner, projectId, projectKey, 'write')
      this.roles.set(projectId, new Map([[owner, 'owner']]))
      // While the account's documents are not ready here, the next read of the projects links the workspace.
      await this.link(owner, workspace.id, { projectId, scope }).then(
        () => { this.linked.set(owner, new Map([...this.linked.get(owner) ?? [], [workspace.id, projectId]])) },
        () => undefined,
      )
      await this.linkSitesLogged(owner, { projectId, role: 'owner', sites: [] }, workspace.path, true)
      return { projectId: projectId as SharedProjectId }
    })
  }

  /**
   * Invite an email address to a shared project; the Aeven API mails both people. The owner invites with any role, an
   * admin people who edit or view.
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
   * The caller's shared projects. Reading them also seals each project's key to members who lack it, joins the sync
   * scope of each project whose key this device holds, and leaves those the caller is no longer a member of.
   * @returns the projects, or why they could not be read.
   */
  @Remote('projects')
  async projects(): Promise<ProjectOfferResult<ProjectListValue>> {
    return await this.settle(async owner => ({ projects: await this.syncProjects(owner) }))
  }

  /**
   * Change a member's role: the owner changes any member's but its own, an admin those of members who edit or view.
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
   * @param request - the workspace and the address.
   * @returns the offer, or why it was refused.
   */
  @Remote('transfer')
  async transfer(request: ProjectOfferTransferRequest): Promise<ProjectOfferResult<ProjectOfferTransferValue>> {
    return await this.offer('transfer', request)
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
      const workspace = this.ctx.workspaceRegistry.get(request.workspaceId)
      if (workspace === undefined || workspace.owner !== owner || workspace.kind !== 'folder' || workspace.path === undefined) {
        throw new OfferRefusal('workspace-not-found')
      }
      const email = request.email.trim().toLowerCase()
      if (!EMAIL.test(email)) throw new OfferRefusal('invalid-email')
      this.keyPair(owner)
      await mkdir(this.config.scratchPath, { recursive: true })
      const scratch = await mkdtemp(join(this.config.scratchPath, 'send-'))
      const contentKey = new Uint8Array(randomBytes(32))
      try {
        const apps = kind === 'copy' ? { replaced: await this.appCopies(owner, workspace.path), sites: [] } : await this.appTransfers(owner, workspace.path)
        const bundle = await buildBundle(workspace.path, {
          excludes: this.config.excludes,
          chunkBytes: this.config.chunkBytes,
          maxBytes: this.config.maxBytes,
          contentKey,
          scratch,
          replaced: apps.replaced,
        }).catch((error: unknown) => {
          throw error instanceof BundleTooLargeError ? new OfferRefusal('too-large') : error
        })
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
          for (const blob of bundle.blobs) {
            if (missing.has(blob.hash)) await this.api.upload(owner, created.offerId, blob.hash, await readFile(blob.path))
          }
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
   * The files a copy carries for the apps in a project folder, in place of or beside the folder's own: each `.env`
   * that names an Æven database without those lines, and, for a database of the sender's, the copy files next to it
   * (see `app-copy.ts`).
   * @param owner - the sender.
   * @param root - the project folder.
   * @returns the files, by relative path.
   */
  private async appCopies(owner: string, root: string): Promise<Map<string, Uint8Array>> {
    const encoder = new TextEncoder()
    const replaced = new Map<string, Uint8Array>()
    const copied = new Set<string>()
    for (const path of await filesUnder(root, new Set(this.config.excludes))) {
      const at = path.lastIndexOf('/')
      if (!ENV_FILE.test(path.slice(at + 1))) continue
      const env = await readFile(join(root, ...path.split('/')), 'utf8')
      if (!namesDatabase(env)) continue
      replaced.set(path, encoder.encode(withoutDatabase(env)))
      const folder = at < 0 ? '' : path.slice(0, at)
      const ref = databaseReference(env)
      if (ref === undefined || copied.has(folder)) continue
      const source = await this.api.appCopy(owner, ref)
      if (source === undefined) continue
      copied.add(folder)
      for (const [file, text] of copyFiles(folder, source)) replaced.set(file, encoder.encode(text))
    }
    return replaced
  }

  /**
   * The files a transfer carries for the apps in a project folder, and the sites it moves: each app whose `.env` names
   * a database of the sender's keeps that `.env` and gets the transfer file next to it (see `app-copy.ts`); an `.env`
   * that names any other database loses those lines, as in a copy.
   * @param owner - the sender.
   * @param root - the project folder.
   * @returns the files by relative path, and the sites' identifiers.
   */
  private async appTransfers(owner: string, root: string): Promise<{ replaced: Map<string, Uint8Array>; sites: string[] }> {
    const encoder = new TextEncoder()
    const replaced = new Map<string, Uint8Array>()
    const sites = new Set<string>()
    const moved = new Set<string>()
    for (const path of await filesUnder(root, new Set(this.config.excludes))) {
      const at = path.lastIndexOf('/')
      if (!ENV_FILE.test(path.slice(at + 1))) continue
      const env = await readFile(join(root, ...path.split('/')), 'utf8')
      if (!namesDatabase(env)) continue
      const folder = at < 0 ? '' : path.slice(0, at)
      const ref = databaseReference(env)
      const site = ref === undefined ? undefined : await this.api.appSite(owner, ref)
      if (site === undefined) {
        replaced.set(path, encoder.encode(withoutDatabase(env)))
        continue
      }
      sites.add(site.siteId)
      if (moved.has(folder)) continue
      moved.add(folder)
      for (const [file, text] of transferFiles(folder, site)) replaced.set(file, encoder.encode(text))
    }
    return { replaced, sites: [...sites] }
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
   * Accept a project offered to the caller: download and decrypt it into a new folder in the caller's Aeven folder,
   * tell the Aeven API, which moves a transfer's sites to the caller and removes the offer's blobs, then register the
   * folder as a workspace. A refused answer removes the folder again. Accepting an invitation makes the caller a
   * member of the shared project, which syncs here once a member's device sealed the project key to the caller.
   * @param request - the offer.
   * @returns the new workspace, or why it was refused.
   */
  @Remote('accept')
  async accept(request: ProjectOfferAnswerRequest): Promise<ProjectOfferResult<ProjectOfferAcceptValue>> {
    return await this.settle(async (owner) => {
      const keys = this.keyPair(owner)
      await this.publish(owner, keys)
      const offer = await this.api.received(owner, request.offerId)
      if (offer.kind === 'invite' && offer.projectId !== null) {
        const { projectId } = offer
        // The link needs the account's documents; checking them first keeps an accepted invitation from lacking a folder.
        await this.links(owner).then((handle) => { handle.close() }, () => { throw new OfferRefusal('unavailable') })
        const parent = join(await this.aevenFolder(owner), this.config.folder)
        await this.api.answer(owner, offer.offerId, true)
        await mkdir(parent, { recursive: true })
        const target = await freePath(parent, folderName(offer.title))
        await mkdir(target)
        const workspace = await this.ctx.workspaceRegistry.create(target, offer.title, owner)
        await this.link(owner, workspace.id, { projectId })
        await this.syncProjects(owner)
        return { projectId: projectId as SharedProjectId }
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
      const target = await freePath(parent, folderName(offer.title))
      try {
        await importBundle(target, manifest, blob)
        await this.api.answer(owner, offer.offerId, true)
      } catch (error) {
        await rm(target, { recursive: true, force: true })
        throw error
      }
      const workspace = await this.ctx.workspaceRegistry.create(target, offer.title, owner)
      return { workspaceId: workspace.id }
    })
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
   * Runs only while this device holds the account key, which the document needs.
   * @param owner - the sender.
   * @param list - the caller's notifications.
   */
  private async retire(owner: string, list: Awaited<ReturnType<OfferApi['notifications']>>): Promise<void> {
    const accepted = list.items.filter(item => item.kind === 'accepted' && item.offerKind === 'transfer' && item.workspaceId !== undefined)
    if (accepted.length === 0) return
    const document = await this.ctx.sync.openDocument(owner, KEYS_DOCUMENT)
    try {
      const retired = document.doc.getMap<number>('retired')
      for (const item of accepted) {
        if (retired.has(item.offerId)) continue
        const workspace = this.ctx.workspaceRegistry.get(item.workspaceId as WorkspaceId)
        if (workspace !== undefined && workspace.owner === owner) await this.ctx.workspaceRegistry.trashWorkspace(workspace.id)
        retired.set(item.offerId, Date.now())
      }
    } finally {
      document.close()
    }
  }

  /**
   * Read the caller's shared projects and act on them: seal each project key this device holds to members who lack it,
   * join the sync scope of each such project, and leave the scopes of projects the caller is no longer a member of.
   * While this device cannot read the account key it only lists them.
   * @param owner - the caller.
   * @returns the projects as the Remote gives them.
   */
  private async syncProjects(owner: string): Promise<SharedProject[]> {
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
    const projects: SharedProject[] = []
    for (const project of listed) {
      this.roles.set(project.projectId, new Map(project.members.map(member => [member.userId, member.role])))
      for (const member of project.members) {
        this.profiles.set(member.userId, { displayName: member.name, ...member.image === null ? {} : { avatarUrl: member.image } })
      }
      const key = keys === undefined ? undefined : this.openProjectKey(project, keys)
      if (key !== undefined) {
        const scope = this.joinProject(owner, project.projectId, key, project.role === 'view' ? 'read' : 'write')
        this.listed.set(scope, { owner, project: await this.listPeer(owner, project) })
        scopes.set(project.projectId, scope)
        joined.add(project.projectId)
        await this.mirrorLogged(scope)
        for (const member of project.unsealed) {
          const seal = { userId: member.userId, keyId: project.keyId, key: this.sealProjectKey(member.publicKey, key) }
          // A member who replaced their key since the list was read is sealed to on the next read.
          await this.api.sealProject(owner, project.projectId, seal).catch(() => undefined)
        }
      }
      projects.push({
        projectId: project.projectId as SharedProjectId,
        title: project.title,
        workspaceId: project.workspaceId,
        role: project.role,
        self: owner as ProjectMemberId,
        members: project.members.map(member => ({
          userId: member.userId as ProjectMemberId, name: member.name, image: member.image, role: member.role,
        })),
        syncing: key !== undefined,
      })
    }
    const listedIds = new Set(listed.map(project => project.projectId))
    for (const id of this.joined.get(owner) ?? []) {
      if (!listedIds.has(id)) await this.ctx.sync.leaveProject(id, owner)
      else if (!joined.has(id)) joined.add(id)
    }
    this.joined.set(owner, joined)
    for (const [scope, entry] of this.listed) {
      if (entry.owner === owner && !listedIds.has(entry.project.projectId)) this.listed.delete(scope)
    }
    // A project the account no longer lists no longer counts it as a member, whatever another member's list said.
    for (const [projectId, members] of this.roles) {
      if (!listedIds.has(projectId)) members.delete(owner)
    }
    const workspaces = await this.relink(owner, listed, scopes)
    this.linked.set(owner, new Map([...workspaces].map(([projectId, workspaceId]) => [workspaceId, projectId])))
    for (const project of listed) {
      const workspaceId = workspaces.get(project.projectId)
      const workspace = workspaceId === undefined ? undefined : this.ctx.workspaceRegistry.get(workspaceId as WorkspaceId)
      if (workspace?.kind !== 'folder' || workspace.path === undefined || workspace.owner !== owner) continue
      await this.linkSitesLogged(owner, project, workspace.path, false)
    }
    return projects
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
   * folder is scanned at most once per `siteLinkIntervalMs` unless `force`; a viewer's sites are not linked.
   * @param owner - the account.
   * @param project - the project as the account lists it.
   * @param root - the account's folder of the project on this device.
   * @param force - whether to scan though the folder was scanned recently.
   */
  private async linkSites(owner: string, project: Pick<ApiProject, 'projectId' | 'role' | 'sites'>, root: string, force: boolean): Promise<void> {
    if (project.role === 'view') return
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

  /**
   * Bring the account's workspace links in step with its projects: drop the links of projects it is no longer in, so
   * their folders sync between its own devices again; give links the scope a device joined; and link an owner's project
   * to the workspace it was made from. Skipped while account sync is not ready on this device.
   * @param owner - the account.
   * @param listed - its projects.
   * @param scopes - the scope of each project this device joined.
   * @returns the workspace each listed project is linked to, by project id.
   */
  private async relink(
    owner: string, listed: readonly ApiProject[], scopes: ReadonlyMap<string, string>,
  ): Promise<Map<string, string>> {
    const workspaces = new Map<string, string>()
    const handle = await this.links(owner).catch(() => undefined)
    if (handle === undefined) return workspaces
    try {
      const links = handle.doc.getMap<SharedWorkspace>(SHARED_WORKSPACES_MAP)
      const ids = new Set(listed.map(project => project.projectId))
      handle.doc.transact(() => {
        for (const [workspaceId, link] of [...links.entries()]) {
          const scope = scopes.get(link.projectId)
          if (!ids.has(link.projectId)) links.delete(workspaceId)
          else if (scope !== undefined && link.scope !== scope) links.set(workspaceId, { projectId: link.projectId, scope })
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
   * `file-sync/peers` documents, from a device of a member who may write, once the scope holds the project key here.
   * Devices of members no longer listed are dropped; devices a member's own Host added stay.
   * @param scope - the project's scope.
   */
  private async mirror(scope: string): Promise<void> {
    const entry = this.listed.get(scope)
    if (entry === undefined || entry.project.role === 'view') return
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
   * Join a project's sync scope on this device for one of its members, with what its role lets it do.
   * @returns the scope.
   */
  private joinProject(owner: string, projectId: string, key: Uint8Array, access: SyncProjectAccess): string {
    const scope = this.ctx.sync.joinProject(projectId, owner, key, access)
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
      items: list.items.map(item => ({
        id: item.id as ProjectNotificationId,
        kind: item.kind,
        at: item.at === null ? 0 : Date.parse(item.at),
        read: item.read,
        from: item.from.name,
        title: item.title,
        offerId: item.offerId as ProjectOfferId,
        offerKind: item.offerKind,
      })),
    }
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
