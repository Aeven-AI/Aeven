/**
 * Public links to shared assistant messages and files.
 *
 * The `messageShare` Remote publishes one finalized assistant message, and the text of the
 * person's message that led to it while the account's `includePrompt` setting is on, or one
 * file of a conversation's workspace, to the Aeven API, which serves it at a public URL; lists the
 * signed-in account's links; and deletes them. The snapshot is built here from the
 * persisted Session log, never from text a browser sends, and every API call carries the
 * signed-in user's own Aeven access token, so links are filed per account.
 * @module @aeven/host-message-share
 */

import type {} from '@aeven/api-workspace-files'
import type { KeptPage } from '@aeven/host-app-preview'
import type {} from '@aeven/host-artifact-previews'
import type { AttachmentId } from '@aeven/attachment'
import { brandString } from '@aeven/brand'
import type {} from '@aeven/identity-user'
import type {} from '@aeven/settings'
import type {} from '@aeven/workspace'
import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import mime from 'mime-types'
import { Context, Service } from '@deepseek-ai/cordis'
import s from '@deepseek-ai/schemastery'
import { credentialRef, type CredentialRef } from '@aeven/credentials'
import type { MessageId } from '@aeven/llm/brand'
import type { SessionInspection } from '@aeven/session-persistence'
import type { SessionId } from '@aeven/session/types'
import { readableEvents, type SessionEvent } from '@aeven/session'
import { TypertRemoteService, Remote } from '@aeven/typert-protocol'
import { assertNever } from '@aeven/util-values'
import { ShareApi, ShareApiError } from './api.ts'
import { buildSnapshot, findShareTarget, responseText, type ShareTarget } from './snapshot.ts'
import type {
  MessageShareCreateRequest,
  MessageShareDeleteAllValue,
  MessageShareDeleteRequest,
  MessageShareDeleteValue,
  MessageShareFailureCode,
  MessageShareFileLink,
  MessageShareFileLinksRequest,
  MessageShareFileLinksValue,
  MessageShareMessageLinkValue,
  MessageShareFileRequest,
  MessageShareLink,
  MessageShareListRequest,
  MessageShareListValue,
  MessageSharePreview,
  MessageShareRejected,
  MessageShareResult,
  MessageShareSettings,
  MessageShareSettingsNamespace,
} from './types.ts'

export type * from './types.ts'

/** Deployment settings. */
export interface Config {
  /** Aeven API origin that stores and serves share links, such as `https://api.aeven.io`. */
  readonly apiUrl: string
  /** Credential holding each user's Aeven access token. */
  readonly credentialRef: string
  /** Budget for one API call, in milliseconds. */
  readonly timeoutMs: number
  /** Path prefix of the workspace-files route, so a Markdown image served from it is published; absent when that route is not mounted. */
  readonly workspaceMount?: string
  /** Images one share carries at most; the Aeven API's own ceiling must be at least this. */
  readonly maxImages: number
  /** Largest image one share carries, in bytes; the Aeven API's own ceiling must be at least this. */
  readonly maxImageBytes: number
  /** Pixel budget an image content block is scaled down to before it is sent. */
  readonly imageMaxPixels: number
  /** Encoded size an image content block is compressed toward before it is sent, in bytes. */
  readonly imageTargetBytes: number
  /** Largest file one file link carries, in bytes; the Aeven API's `shares.maxFileBytes` must be at least this. */
  readonly maxFileBytes: number
  /** Files one lookup call to the Aeven API names; the API's `shares.maxLookupFiles` must be at least this. */
  readonly maxLookupFiles: number
  /** Budget for building and sending a shared web page's app, in milliseconds. */
  readonly siteTimeoutMs: number
}

/** One workspace file read for a file link. */
interface SharedFile {
  /** Stable key of the file within its Session: the same file shares under the same link again. */
  readonly key: string
  readonly name: string
  readonly mediaType: string
  readonly bytes: Uint8Array
  /** Set when the bytes are the Session's stored copy, since the workspace holds no file at the path. */
  readonly copied?: true | undefined
}

/**
 * Whether a Session log cites a stored copy in a tool result, as the Created list finds it there.
 * @param events - the events the acting user may read.
 * @param copy - the copy's attachment id.
 * @returns true when some result, or a file added to one, names it.
 */
function citesCopy(events: readonly SessionEvent[], copy: string): boolean {
  return events.some((event) => {
    // A film's video is added to its call after the result, by an event this package's event map does not declare.
    const added = event as { readonly type: string; readonly data?: { readonly file?: { readonly attachmentId?: unknown } } }
    if (added.type === 'tool/result-file') return added.data?.file?.attachmentId === copy
    return event.type === 'tool/result' && JSON.stringify([event.data.meta ?? null, event.data.message.content]).includes(copy)
  })
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    messageShare: MessageShareService
  }
}

/** Settings namespace of each account's share preferences; Settings › Appearance writes it. */
export const MESSAGE_SHARE_SETTINGS_NAMESPACE: MessageShareSettingsNamespace = 'message-share'

const MessageShareSettingsSchema: s<MessageShareSettings> = s.object({
  includePrompt: s.boolean().default(true),
})

/** Key of a workspace file's link: the same file shares under the same link again. */
function fileKey(workspacePath: string): string {
  return `file:${createHash('sha256').update(workspacePath).digest('hex').slice(0, 40)}`
}

/** Whether a path names a web page, whose link shows the page's app running. */
function isPage(path: string): boolean {
  return /\.html?$/i.test(path)
}

/** Build a frozen refusal. */
function rejected(code: MessageShareFailureCode): MessageShareRejected {
  return Object.freeze({ ok: false, error: Object.freeze({ code }) })
}

/** Reject a non-HTTPS origin outside loopback and an origin with embedded credentials. */
function endpoint(value: string): string {
  const url = new URL(value)
  if (url.username || url.password || url.hash
    || (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))) {
    throw new Error('message-share: apiUrl requires HTTPS, or HTTP on loopback, without embedded credentials')
  }
  return url.href
}

/** Validate the workspace-files prefix: absolute, without a trailing slash. */
function mountPath(value: string | undefined): string | undefined {
  if (value === undefined) return undefined
  if (!value.startsWith('/') || value.endsWith('/')) {
    throw new Error(`message-share: workspaceMount "${value}" must start with "/" and must not end with "/"`)
  }
  return value
}

/**
 * Remote service behind the share button and the link manager. It reads persisted
 * Session history and never creates or resumes an Agent or Session.
 */
export class MessageShareService extends TypertRemoteService {
  static inject = ['sessionPersistence', 'sessions', 'credentials', 'identityUsers']

  /** Loader validation for the deployment settings. */
  static Config: s<Config> = s.object({
    apiUrl: s.string().required(),
    credentialRef: s.string().default('AEVEN_TOKEN'),
    timeoutMs: s.natural().min(1).default(60_000),
    workspaceMount: s.string(),
    maxImages: s.natural().default(8),
    maxImageBytes: s.natural().min(1).default(4 * 1024 * 1024),
    imageMaxPixels: s.natural().min(1).default(1600 * 1600),
    imageTargetBytes: s.natural().min(1).default(400 * 1024),
    maxFileBytes: s.natural().min(1).default(64 * 1024 * 1024),
    maxLookupFiles: s.natural().min(1).default(500),
    siteTimeoutMs: s.natural().min(1).default(10 * 60_000),
  })

  private readonly api: ShareApi
  private readonly ref: CredentialRef
  private readonly workspaceMount: string | undefined

  /**
   * @param ctx - Host context carrying Session persistence, credentials, and identity.
   * @param config - validated deployment settings.
   */
  constructor(ctx: Context, private readonly config: Config) {
    super(ctx, 'messageShare')
    this.ref = credentialRef(config.credentialRef)
    this.workspaceMount = mountPath(config.workspaceMount)
    ctx.inject(['settings'], (settingsCtx) => {
      settingsCtx.settings.register(MESSAGE_SHARE_SETTINGS_NAMESPACE, MessageShareSettingsSchema, { perAccount: true })
    })
    this.api = new ShareApi({
      apiUrl: endpoint(config.apiUrl),
      timeoutMs: config.timeoutMs,
      sessionToken: async owner => (await this.ctx.credentials.resolve(this.ref, owner).catch(() => undefined))?.value,
    })
  }

  /**
   * Whether the account publishes the question with a reply; on where no settings provider is mounted, as the
   * setting's default is.
   * @param owner - the signed-in account.
   * @returns the account's choice.
   */
  private async includesPrompt(owner: string): Promise<boolean> {
    const settings = this.ctx.get('settings')
    if (settings === undefined) return true
    const value = await settings.valueFor(MESSAGE_SHARE_SETTINGS_NAMESPACE, owner) as MessageShareSettings | undefined
    return value?.includePrompt !== false
  }

  /** Nothing to open: links live on the Aeven API. */
  protected [Service.init](): void {}

  /**
   * Publish one finalized assistant message, or refresh the snapshot behind the link the
   * message already has.
   * @param request - Session and message to share.
   * @returns the link, or why it was refused.
   */
  @Remote('create')
  async create(request: MessageShareCreateRequest): Promise<MessageShareResult<MessageShareLink>> {
    const located = await this.locate(request)
    if ('ok' in located) return located
    const { owner, inspection, target } = located
    const attachments = this.ctx.get('attachments')
    // A picture is embedded only from the sharing account's own workspaces, as a workspace is reachable only by its owner.
    const own = (this.ctx.get('workspaceRegistry')?.list() ?? []).filter(workspace => workspace.owner === owner)
    const snapshot = await buildSnapshot(target, {
      cwd: inspection.meta.cwd,
      workspaceRoots: own.map(workspace => workspace.path).filter((path): path is string => path !== undefined),
      workspaceMount: this.workspaceMount,
      workspaceRoot: id => own.find(workspace => workspace.id === id)?.path,
      readAttachment: async (ref) => {
        if (attachments === undefined) return undefined
        // The share-size copy keeps the request small; a store that cannot derive one sends the stored image.
        const budget = { maxPixels: this.config.imageMaxPixels, maxBytes: this.config.imageTargetBytes }
        const scaled = await attachments.readImageRequest(ref, budget).catch(() => undefined)
        if (scaled !== undefined) return { mediaType: scaled.mediaType, data: scaled.data }
        return { mediaType: ref.mediaType, data: (await attachments.readImage(ref)).data }
      },
      maxImages: this.config.maxImages,
      maxImageBytes: this.config.maxImageBytes,
    }, await this.includesPrompt(owner))
    if (snapshot.response.trim() === '') return rejected('target-not-found')
    return await this.settle(() => this.api.create(owner, request, snapshot))
  }

  /**
   * Draw the card the message's link unfurls with, before any link exists; nothing is stored.
   * @param request - Session and message to preview.
   * @returns the PNG, or why it was refused.
   */
  @Remote('preview')
  async preview(request: MessageShareCreateRequest): Promise<MessageShareResult<MessageSharePreview>> {
    const located = await this.locate(request)
    if ('ok' in located) return located
    const text = responseText(located.target)
    if (text.trim() === '') return rejected('target-not-found')
    return await this.settle(async () => Object.freeze({
      mediaType: 'image/png' as const,
      data: Buffer.from(await this.api.card(located.owner, request, text)).toString('base64'),
    }))
  }

  /**
   * Find the link one assistant message already has, so the share dialog opens on it.
   * @param request - Session and message.
   * @returns the message's link, or null when it has none, or why the lookup was refused.
   */
  @Remote('messageLink')
  async messageLink(request: MessageShareCreateRequest): Promise<MessageShareResult<MessageShareMessageLinkValue>> {
    const located = await this.locate(request)
    if ('ok' in located) return located
    return await this.settle(async () => {
      const [link] = await this.api.lookupMessages(located.owner, [{ sessionId: request.sessionId, messageId: request.messageId }])
      return Object.freeze({ link: link ?? null })
    })
  }

  /**
   * Publish one file of a conversation's workspace, or refresh the snapshot behind the link the file already has.
   * The file is read as the acting user, under the read rule of the workspace-file route.
   * @param request - Session and path of the file.
   * @returns the link, or why it was refused.
   */
  @Remote('createFile')
  async createFile(request: MessageShareFileRequest): Promise<MessageShareResult<MessageShareLink>> {
    const owner = this.owner()
    if (owner === undefined) return rejected('signed-out')
    // Read after the app is put online: a page with no file of its own, such as a phone app's, is read from its build.
    const found = await this.readFile(request, owner, false)
    if ('ok' in found) return found
    const site = await this.siteOf(request, owner)
    if (site !== undefined && 'ok' in site) return site
    const file = await this.readFile(request, owner, true)
    if ('ok' in file) return file
    const target = { sessionId: request.sessionId, key: file.key, name: file.name, mediaType: file.mediaType, ...site }
    const picture = await this.pictureOf(request, file.copied === true)
    return await this.settle(() => this.api.createFile(owner, target, file.bytes, picture))
  }

  /**
   * Draw the card a file's link unfurls with, before any link exists; nothing is stored.
   * @param request - Session and path of the file.
   * @returns the PNG, or why it was refused.
   */
  @Remote('previewFile')
  async previewFile(request: MessageShareFileRequest): Promise<MessageShareResult<MessageSharePreview>> {
    const owner = this.owner()
    if (owner === undefined) return rejected('signed-out')
    const file = await this.readFile(request, owner, false)
    if ('ok' in file) return file
    const picture = await this.pictureOf(request, file.copied === true)
    const target = { sessionId: request.sessionId, key: file.key, name: file.name }
    return await this.settle(async () => Object.freeze({
      mediaType: 'image/png' as const,
      data: Buffer.from(await this.api.fileCard(owner, target, picture)).toString('base64'),
    }))
  }

  /**
   * Find which workspace files already have a link, so a list of files can mark them.
   * A file whose Session or path the acting user cannot read is left out.
   * @param request - the files, each by Session and path.
   * @returns the files' links, or why the lookup was refused.
   */
  @Remote('fileLinks')
  async fileLinks(request: MessageShareFileLinksRequest): Promise<MessageShareResult<MessageShareFileLinksValue>> {
    const owner = this.owner()
    if (owner === undefined) return rejected('signed-out')
    const files = this.ctx.get('workspaceFiles')
    if (files === undefined) return rejected('unavailable')
    const signal = AbortSignal.timeout(this.config.timeoutMs)
    // A file is looked up under its workspace key and, with a stored copy, under the copy's key too: createFile keys a
    // link by the copy when the workspace held no file.
    const keyed = (await Promise.all(request.files.map(async (file) => {
      const copy = file.copy === undefined ? [] : [{ file, key: fileKey(`copy:${file.copy}`) }]
      try {
        return [{ file, key: fileKey(await files.workspacePath(file.sessionId, file.path, signal) ?? file.path) }, ...copy]
      } catch {
        // An absent or foreign Session, or a refused path, has no workspace key. A page only another device holds is
        // keyed as readFile keys it; for anything else the lookup still asks for its stored copy.
        const page = await this.keptPage(file, owner, signal).catch(() => undefined)
        return page === undefined ? copy : [{ file, key: fileKey(file.path) }, ...copy]
      }
    }))).flat()
    return await this.settle(async () => {
      const links: MessageShareFileLink[] = []
      for (let start = 0; start < keyed.length; start += this.config.maxLookupFiles) {
        const batch = keyed.slice(start, start + this.config.maxLookupFiles)
        const found = await this.api.lookupFiles(owner, batch.map(({ file, key }) => ({ sessionId: file.sessionId, key })))
        const byKey = new Map(found.map(link => [`${link.sessionId}\n${link.messageId}`, link]))
        for (const { file, key } of batch) {
          const link = byKey.get(`${file.sessionId}\n${key}`)
          if (link !== undefined && !links.some(known => known.sessionId === file.sessionId && known.path === file.path)) {
            links.push(Object.freeze({ sessionId: file.sessionId, path: file.path, link }))
          }
        }
      }
      return Object.freeze({ links: Object.freeze(links) })
    })
  }

  /**
   * Read one page of the signed-in account's links, newest first.
   * @param request - the previous page's cursor, if any.
   * @returns the page, or why it was refused.
   */
  @Remote('list')
  async list(request: MessageShareListRequest): Promise<MessageShareResult<MessageShareListValue>> {
    const owner = this.owner()
    if (owner === undefined) return rejected('signed-out')
    return await this.settle(() => this.api.list(owner, request.cursor))
  }

  /**
   * Delete one of the signed-in account's links; its public page then says the link no longer exists.
   * @param request - the link to delete.
   * @returns the removal, or why it was refused.
   */
  @Remote('delete')
  async delete(request: MessageShareDeleteRequest): Promise<MessageShareResult<MessageShareDeleteValue>> {
    const owner = this.owner()
    if (owner === undefined) return rejected('signed-out')
    return await this.settle(async () => {
      await this.api.remove(owner, request.shareId)
      return Object.freeze({ removed: true as const })
    })
  }

  /**
   * Delete every link of the signed-in account.
   * @returns how many links were deleted, or why it was refused.
   */
  @Remote('deleteAll')
  async deleteAll(): Promise<MessageShareResult<MessageShareDeleteAllValue>> {
    const owner = this.owner()
    if (owner === undefined) return rejected('signed-out')
    return await this.settle(async () => Object.freeze({ removed: await this.api.removeAll(owner) }))
  }

  /**
   * The acting account, the Session it may read, and the finalized message in it.
   * @returns them, or the refusal when one is missing.
   */
  private async locate(request: MessageShareCreateRequest): Promise<
    { readonly owner: string; readonly inspection: SessionInspection; readonly target: ShareTarget } | MessageShareRejected
  > {
    const owner = this.owner()
    if (owner === undefined) return rejected('signed-out')
    const inspection = await this.inspectSession(request.sessionId)
    if (inspection === undefined) return rejected('session-not-found')
    const target = await this.findTarget(inspection, request.messageId)
    if (target === undefined) return rejected('target-not-found')
    return { owner, inspection, target }
  }

  /**
   * Find one file of a Session's workspace as the acting user, and read it when asked.
   * @param request - Session and path of the file.
   * @param owner - the signed-in account.
   * @param read - whether to read its bytes; a preview needs only its name and key.
   * @returns the file, or the refusal when the workspace route is absent, the path holds no file, or it is too large.
   */
  private async readFile(request: MessageShareFileRequest, owner: string, read: boolean): Promise<SharedFile | MessageShareRejected> {
    const files = this.ctx.get('workspaceFiles')
    const fs = this.ctx.get('fs')
    if (files === undefined || fs === undefined) return rejected('unavailable')
    const signal = AbortSignal.timeout(this.config.timeoutMs)
    let located: Awaited<ReturnType<typeof files.locateFile>>
    let keyed: string | undefined
    let absent: MessageShareFailureCode = 'target-not-found'
    try {
      located = await files.locateFile(request.sessionId, request.path, signal, false)
      keyed = await files.workspacePath(request.sessionId, request.path, signal)
    } catch (error) {
      const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined
      if (code === 'session/not-found') absent = 'session-not-found'
      located = undefined
    }
    const name = request.path.split('/').filter(part => part !== '').pop() ?? request.path
    const lookup = mime.lookup(name)
    const mediaType = lookup === false ? 'application/octet-stream' : lookup
    if (located?.info.type !== 'file') {
      // A page of a folder only another device holds shares from the copy that device kept, and an app with no page
      // file from its build, as their previews open here.
      const page = located === undefined ? await this.keptPage(request, owner, signal) : undefined
      if (page !== undefined) {
        if (page.size > this.config.maxFileBytes) return rejected('too-large')
        const key = fileKey(keyed ?? request.path)
        if (!read) return { key, name, mediaType, bytes: new Uint8Array() }
        // The copy's list can arrive before its bytes; the caller shares the page again once they have.
        const bytes = await page.read().catch(() => undefined)
        return bytes === undefined ? rejected('unavailable') : { key, name, mediaType, bytes }
      }
      if (request.copy === undefined || absent === 'session-not-found') return rejected(absent)
      const copied = await this.readCopy(request.sessionId, request.copy, read, signal)
      if (copied === 'not-found' || copied === 'too-large') return rejected(copied === 'not-found' ? 'target-not-found' : 'too-large')
      // A stored copy never changes, so its content address keys the link wherever the Session named the file.
      return { key: fileKey(`copy:${request.copy}`), name, mediaType, bytes: copied, copied: true }
    }
    if ((located.info.size ?? 0) > this.config.maxFileBytes) return rejected('too-large')
    let bytes: Uint8Array = new Uint8Array()
    try {
      if (read) bytes = await fs.readBytes(located.target, signal, this.config.maxFileBytes)
    } catch {
      // The file changed or went away between the stat and the read; the caller shares it again.
      return rejected('target-not-found')
    }
    return {
      // The workspace names a file one way however the caller spelled its path, so sharing it again refreshes one link.
      key: fileKey(keyed ?? request.path),
      name,
      mediaType,
      bytes,
    }
  }

  /**
   * Find a web page with no file at its own path, where `appProjects` finds one: in the copy another device of the
   * account kept of its folder, or in the build of an app with no page file, such as a phone app.
   * @param request - Session and path of the page.
   * @param owner - the signed-in account.
   * @param signal - aborts the lookup.
   * @returns the page, or undefined for a file of another kind or one found in neither.
   */
  private async keptPage(request: MessageShareFileRequest, owner: string, signal: AbortSignal): Promise<KeptPage | undefined> {
    return isPage(request.path) ? await this.ctx.get('appProjects')?.keptPage(request.sessionId, request.path, owner, signal) : undefined
  }

  /**
   * Read a stored copy the Session's log cites, as the acting user: the copy a Created card shows for a file the
   * workspace does not hold.
   * @param sessionId - the Session whose log must cite the copy.
   * @param copy - the copy's attachment id.
   * @param read - whether to read its bytes; a preview needs only to know it is there.
   * @param signal - aborts the read.
   * @returns the bytes, empty when not read, or why the copy cannot be shared.
   */
  private async readCopy(sessionId: SessionId, copy: string, read: boolean, signal: AbortSignal): Promise<Uint8Array | 'not-found' | 'too-large'> {
    const attachments = this.ctx.get('attachments')
    const inspection = await this.inspectSession(sessionId)
    if (attachments === undefined || inspection === undefined || !citesCopy(inspection.events, copy)) return 'not-found'
    const id = brandString<AttachmentId>(copy)
    const size = await attachments.objectBytes(id)
    if (size !== undefined && size > this.config.maxFileBytes) return 'too-large'
    if (!read) return new Uint8Array()
    try {
      // A copy another device of the account stored is fetched as the store fetches any object a read lacks.
      const bytes = await attachments.readObject(id, signal)
      return bytes.byteLength > this.config.maxFileBytes ? 'too-large' : bytes
    } catch (error) {
      // The store answers a copy neither this Host nor a device of the account holds with ATTACHMENT_NOT_FOUND.
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ATTACHMENT_NOT_FOUND') return 'not-found'
      throw error
    }
  }

  /**
   * The running app of a web page, put online where `appProjects` runs, so the link's page shows the app itself.
   * @param request - Session and path of the file.
   * @param owner - the signed-in account.
   * @returns the app's address, undefined for a file that is not a web page or a Host without apps, or the refusal.
   */
  private async siteOf(
    request: MessageShareFileRequest, owner: string,
  ): Promise<{ readonly site: string } | MessageShareRejected | undefined> {
    const apps = this.ctx.get('appProjects')
    if (apps === undefined || !isPage(request.path)) return undefined
    const online = await apps.shareSite(request.sessionId, request.path, owner, AbortSignal.timeout(this.config.siteTimeoutMs))
    if ('url' in online) return { site: online.url }
    switch (online.refused) {
      case 'signed-out':
        return rejected('signed-out')
      case 'not-found':
        return rejected('target-not-found')
      case 'too-large':
        return rejected('too-large')
      case 'holds-credential':
      case 'build-failed':
      case 'unavailable':
        return rejected('unavailable')
      default:
        return assertNever(online.refused)
    }
  }

  /**
   * The picture the Artifacts page draws of a file, which its link's card and page show; absent where no plugin draws
   * pictures or the file has none.
   * @param request - Session and path of the file.
   * @returns the WebP bytes, or undefined.
   */
  private async pictureOf(request: MessageShareFileRequest, copied: boolean): Promise<Uint8Array | undefined> {
    const thumbs = this.ctx.get('artifactThumbs')
    const files = this.ctx.get('workspaceFiles')
    if (thumbs === undefined || files === undefined) return undefined
    if (copied && request.copy !== undefined) return await thumbs.pictureOfCopy(request.sessionId, request.path, request.copy)
    const signal = AbortSignal.timeout(this.config.timeoutMs)
    return await thumbs.picture(request.sessionId, request.path, async (path) => {
      try {
        return await files.locateFile(request.sessionId, path, signal, false)
      } catch {
        // A path the workspace refuses or cannot find has no picture; the file itself was found by readFile.
        return undefined
      }
    })
  }

  /** The signed-in account acting on this call. */
  private owner(): string | undefined {
    return this.ctx.identityUsers.actingUser()?.id
  }

  /** Run one API call, mapping its refusal into the result union. */
  private async settle<T>(call: () => Promise<T>): Promise<MessageShareResult<T>> {
    try {
      return Object.freeze({ ok: true, value: await call() })
    } catch (error) {
      if (error instanceof ShareApiError) return rejected(error.code)
      this.ctx.logger('message-share').warn(`share call failed: ${error instanceof Error ? error.message : String(error)}`)
      return rejected('unavailable')
    }
  }

  /**
   * Inspect a persisted Session the acting user may read, with the events they may read.
   * @returns the inspection, or undefined when the Session is absent or another account's.
   */
  private async inspectSession(sessionId: SessionId): Promise<SessionInspection | undefined> {
    if (this.ctx.sessions.get(sessionId) === undefined && await this.ctx.sessionPersistence.snapshot(sessionId) === undefined) {
      return undefined
    }
    const inspection = await this.ctx.sessionPersistence.inspect(sessionId)
    if (!this.ctx.identityUsers.mayReach(inspection.meta)) return undefined
    // A member who joined a chat that hides its earlier history shares nothing logged before they joined.
    return { ...inspection, events: readableEvents(inspection.events, this.ctx.identityUsers.historyStart(inspection.meta)) }
  }

  /**
   * Find the message in the persisted log; a live Session is flushed first when the
   * message has not reached storage yet.
   */
  private async findTarget(inspection: SessionInspection, messageId: MessageId): Promise<ShareTarget | undefined> {
    const found = findShareTarget(inspection.events, messageId)
    if (found !== undefined) return found
    const live = this.ctx.sessions.get(inspection.meta.id)
    if (live === undefined || !(await this.ctx.sessions.flush(live))) return undefined
    // Read again as the caller may read it, so the flushed log is bounded as the first read was.
    const flushed = await this.inspectSession(inspection.meta.id)
    return flushed === undefined ? undefined : findShareTarget(flushed.events, messageId)
  }
}

export default MessageShareService
