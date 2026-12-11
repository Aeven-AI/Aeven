/**
 * Sending a copy of a project to another person, or transferring it.
 *
 * The `projectOffer` Remote sends a copy of one of the signed-in account's folder workspaces to an email address, or
 * offers the workspace itself as a transfer, lists the account's notifications, and accepts or declines an offer
 * addressed to it. A transfer also moves the app sites and databases of the apps in the folder to the recipient's
 * account once the recipient accepts, and the sender's workspace then goes to the Trash. The project is encrypted on
 * this device with a random content key; the Aeven API stores only ciphertext. The content key is kept in the
 * account's own synced document, so whichever of the sender's devices is on seals it to the recipient's public key
 * once the recipient has one; each account's key pair is derived from its account key, the same on all its devices.
 * @module @aeven/host-project-offer
 */

import type {} from '@aeven/identity-user'
import type {} from '@aeven/sync'
import type {} from '@aeven/aeven-folder-sync'
import type { WorkspaceId } from '@aeven/workspace/types'
import { randomBytes, createHash } from 'node:crypto'
import { mkdtemp, mkdir, readFile, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { Context, Service } from '@deepseek-ai/cordis'
import s from '@deepseek-ai/schemastery'
import { credentialRef, type CredentialRef } from '@aeven/credentials'
import { avnHomePath } from '@aeven/home-paths'
import { fromBase64Url, keyPairFromSeed, openSealed, sealToKey, toBase64Url, type HostKeyPair } from '@aeven/sync-vault'
import { TypertRemoteService, Remote } from '@aeven/typert-protocol'
import { OfferApi, OfferApiError, type SealedKey } from './api.ts'
import { BundleTooLargeError, buildBundle, filesUnder, importBundle, openBlob, readManifest } from './bundle.ts'
import { copyFiles, databaseReference, namesDatabase, transferFiles, withoutDatabase } from './app-copy.ts'
import type {
  ProjectNotificationId,
  ProjectNotificationsValue,
  ProjectOfferAcceptValue,
  ProjectOfferAnswerRequest,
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
} from './types.ts'

export type * from './types.ts'

/** Purpose of an account's key pair, as the label of the secret it is derived from. */
const KEY_PAIR_LABEL = 'project-offer/x25519'
/** Purpose a content key is sealed for, so it never opens as anything else sealed to the same key. */
const SEAL_LABEL = 'aeven-offer/content-key'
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
  })

  private readonly api: OfferApi
  private readonly ref: CredentialRef
  private readonly appUrl: string
  /** The public key each account was last seen to have published, so it is not published again on every call. */
  private readonly published = new Map<string, string>()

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

  /** Nothing to open: offers live on the Aeven API. */
  protected [Service.init](): void {}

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
   * folder as a workspace. A refused answer removes the folder again.
   * @param request - the offer.
   * @returns the new workspace, or why it was refused.
   */
  @Remote('accept')
  async accept(request: ProjectOfferAnswerRequest): Promise<ProjectOfferResult<ProjectOfferAcceptValue>> {
    return await this.settle(async (owner) => {
      const keys = this.keyPair(owner)
      await this.publish(owner, keys)
      const offer = await this.api.received(owner, request.offerId)
      if (offer.key === null) throw new OfferRefusal('waiting-for-sender')
      const contentKey = openSealed(fromBase64Url(offer.key), keys, SEAL_LABEL)
      const folder = await this.ctx.get('aevenFolder')?.folderOf(owner)
      if (folder === undefined) throw new OfferRefusal('unavailable')
      const blob = async (hash: string): Promise<Uint8Array> =>
        openBlob(hash, await this.api.download(owner, offer.offerId, hash), contentKey)
      const manifest = readManifest(await blob(offer.manifest))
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
