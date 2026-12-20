/**
 * Client of the Aeven API's `/api/sites` routes: the account directory that holds site names across Hosts and
 * knows who an owner invited. Every call carries one signed-in account's own Aeven access token.
 * @module
 */
import { promisify } from 'node:util'
import { gzip } from 'node:zlib'

const gzipped = promisify(gzip)

/** Files sent compressed: text, which gzip shrinks several times over. */
const COMPRESSIBLE = /\.(?:html?|css|m?js|json|svg|txt|xml|map|wasm|webmanifest|csv|md)$/i

/** Smallest file worth compressing before it is sent. */
const MIN_COMPRESS_BYTES = 1024

/** One invited address, and whether a verified account holds it. */
export interface SiteInvite {
  readonly email: string
  readonly member: boolean
}

/** Why the directory refused a call, or could not be asked. */
export type DirectoryRefusal =
  | 'signed-out' | 'unavailable' | 'invalid-name' | 'name-taken' | 'invalid-email' | 'own-email' | 'invalid-link'
  | 'invite-limit' | 'mail-limit' | 'not-found' | 'invalid-files' | 'invalid-page' | 'missing-files' | 'hash-mismatch'
  | 'file-too-large' | 'publish-too-large' | 'too-many-files' | 'too-large'

/** The refusals the API states by name; anything else reads as `unavailable`. */
const STATED: ReadonlySet<string> = new Set<DirectoryRefusal>([
  'invalid-name', 'name-taken', 'invalid-email', 'own-email', 'invalid-link', 'invite-limit', 'mail-limit', 'not-found',
  'invalid-files', 'invalid-page', 'missing-files', 'hash-mismatch', 'file-too-large', 'publish-too-large',
  'too-many-files', 'too-large',
])

/** One file of a publish: its place in the site, its SHA-256 as hex, and its byte length. */
export interface PublishFile {
  readonly path: string
  readonly hash: string
  readonly size: number
}

/** One file of a publish as the directory is asked whether it holds it. */
export interface PreparedFile extends PublishFile {
  /**
   * Where the file's bytes sit in the publish's synced source folder when that is not `path`, such as a built site's
   * file that the build copied from the project's `public/` folder. The directory checks the hash of what it finds.
   */
  readonly from?: string
}

/** A publish everyone can read now: the address of its page and when it went live. */
export interface DirectoryPublished {
  readonly url: string
  readonly at: number
}

/** Settings for one {@link SiteDirectory}. */
export interface SiteDirectoryOptions {
  /** Aeven API origin, such as `http://localhost:9000`. */
  readonly apiUrl: string
  /** Budget for one call, in milliseconds. */
  readonly timeoutMs: number
  /** Budget for sending one file of a publish, in milliseconds. */
  readonly uploadTimeoutMs: number
  /** The account's current Aeven access token, or undefined when that account has no live session. */
  readonly sessionToken: (account: string) => Promise<string | undefined>
}

/**
 * Read a list of invitations from an API answer.
 * @param value - the parsed answer.
 * @returns the invitations, or undefined when the answer holds no such list.
 */
function invitesOf(value: unknown): SiteInvite[] | undefined {
  const list = (value as { invites?: unknown } | null)?.invites
  if (!Array.isArray(list)) return undefined
  const invites: SiteInvite[] = []
  for (const entry of list as unknown[]) {
    const invite = entry as { email?: unknown; member?: unknown } | null
    if (typeof invite?.email !== 'string') return undefined
    invites.push({ email: invite.email, member: invite.member === true })
  }
  return invites
}

/** Calls `/api/sites` as one signed-in account. */
export class SiteDirectory {
  /** @param options - API origin, call budget, and the per-account token source. */
  constructor(private readonly options: SiteDirectoryOptions) {}

  /**
   * Hold a name for a site, in place of any name it held.
   * @param account - the site's owner.
   * @param siteId - the site's identifier.
   * @param name - the name.
   * @returns undefined when the directory holds it, else why not.
   */
  async claim(account: string, siteId: string, name: string): Promise<DirectoryRefusal | undefined> {
    const answer = await this.call(account, 'PUT', `/api/sites/${encodeURIComponent(siteId)}`, { name })
    return typeof answer === 'string' ? answer : undefined
  }

  /**
   * The addresses invited to a site.
   * @param account - the site's owner.
   * @param siteId - the site's identifier.
   * @returns the invitations, oldest first, or why they could not be read.
   */
  async invites(account: string, siteId: string): Promise<SiteInvite[] | DirectoryRefusal> {
    const answer = await this.call(account, 'GET', `/api/sites/${encodeURIComponent(siteId)}/invites`)
    return typeof answer === 'string' ? answer : invitesOf(answer) ?? 'unavailable'
  }

  /**
   * Invite an address, which the API mails the link.
   * @param account - the site's owner.
   * @param siteId - the site's identifier.
   * @param email - the invited address.
   * @param url - the link the mail carries.
   * @returns the invitations after the change, or why the address was not invited.
   */
  async invite(account: string, siteId: string, email: string, url: string): Promise<SiteInvite[] | DirectoryRefusal> {
    const answer = await this.call(account, 'POST', `/api/sites/${encodeURIComponent(siteId)}/invites`, { email, url })
    return typeof answer === 'string' ? answer : invitesOf(answer) ?? 'unavailable'
  }

  /**
   * Withdraw an invitation.
   * @param account - the site's owner.
   * @param siteId - the site's identifier.
   * @param email - the invited address.
   * @returns the invitations after the change, or why it could not be withdrawn.
   */
  async uninvite(account: string, siteId: string, email: string): Promise<SiteInvite[] | DirectoryRefusal> {
    const path = `/api/sites/${encodeURIComponent(siteId)}/invites/${encodeURIComponent(email)}`
    const answer = await this.call(account, 'DELETE', path)
    return typeof answer === 'string' ? answer : invitesOf(answer) ?? 'unavailable'
  }

  /**
   * Say which files of a publish the directory does not hold yet.
   * @param account - the site's owner.
   * @param siteId - the site's identifier.
   * @param files - every file of the publish.
   * @param source - the folder's path inside the owner's Aeven folder, which file sync copies to the directory's
   * machine; the directory takes the files it finds there, at each file's `from` when it names one, else at its
   * `path`, with the stated hash. Undefined for a folder outside it.
   * @returns the hashes to send, or why the publish is refused.
   */
  async prepare(
    account: string, siteId: string, files: readonly PreparedFile[], source: string | undefined,
  ): Promise<string[] | DirectoryRefusal> {
    const path = `/api/sites/${encodeURIComponent(siteId)}/publish/prepare`
    const answer = await this.call(account, 'POST', path, source === undefined ? { files } : { files, source })
    if (typeof answer === 'string') return answer
    const missing = answer?.missing
    return Array.isArray(missing) && missing.every((hash): hash is string => typeof hash === 'string') ? missing : 'unavailable'
  }

  /**
   * Send one file of a publish.
   * @param account - the site's owner.
   * @param siteId - the site's identifier.
   * @param hash - the file's SHA-256 as hex.
   * @param bytes - the file.
   * @param place - the file's path inside the site; a text file of 1 KiB or more travels gzip-compressed, and the
   * directory checks the hash of the bytes it unpacks.
   * @returns undefined once the directory holds it, else why not.
   */
  async upload(account: string, siteId: string, hash: string, bytes: Uint8Array, place: string): Promise<DirectoryRefusal | undefined> {
    const path = `/api/sites/${encodeURIComponent(siteId)}/publish/files/${encodeURIComponent(hash)}`
    const packed = COMPRESSIBLE.test(place) && bytes.byteLength >= MIN_COMPRESS_BYTES ? await gzipped(bytes, { level: 6 }) : undefined
    const answer = packed !== undefined && packed.byteLength < bytes.byteLength
      ? await this.call(account, 'PUT', path, new Uint8Array(packed), this.options.uploadTimeoutMs, 'gzip')
      : await this.call(account, 'PUT', path, bytes, this.options.uploadTimeoutMs)
    return typeof answer === 'string' ? answer : undefined
  }

  /**
   * Make a publish live at the site's public address.
   * @param account - the site's owner.
   * @param siteId - the site's identifier.
   * @param files - every file of the publish, all sent.
   * @param page - the page published from.
   * @returns the published page's address and time, or why the publish is refused.
   */
  async commit(
    account: string, siteId: string, files: readonly PublishFile[], page: string,
  ): Promise<DirectoryPublished | DirectoryRefusal> {
    const answer = await this.call(account, 'POST', `/api/sites/${encodeURIComponent(siteId)}/publish`, { files, page })
    if (typeof answer === 'string') return answer
    return typeof answer?.url === 'string' && typeof answer.at === 'number' ? { url: answer.url, at: answer.at } : 'unavailable'
  }

  /**
   * Take a site's published copy down.
   * @param account - the site's owner.
   * @param siteId - the site's identifier.
   * @returns undefined once the address answers nothing, else why not.
   */
  async unpublish(account: string, siteId: string): Promise<DirectoryRefusal | undefined> {
    const answer = await this.call(account, 'DELETE', `/api/sites/${encodeURIComponent(siteId)}/publish`)
    return typeof answer === 'string' ? answer : undefined
  }

  /**
   * Give a site up, as when its conversation is deleted: the directory withdraws its invitations and holds its
   * name, which is never assigned again. The directory refuses a site with a published copy.
   * @param account - the site's owner.
   * @param siteId - the site's identifier.
   * @returns undefined once the directory gave the site up, else why not.
   */
  async release(account: string, siteId: string): Promise<DirectoryRefusal | undefined> {
    const answer = await this.call(account, 'DELETE', `/api/sites/${encodeURIComponent(siteId)}`)
    return typeof answer === 'string' ? answer : undefined
  }

  /**
   * Whether an account may open a site: its owner, or an account whose verified address the owner invited.
   * @param account - the signed-in reader.
   * @param name - the site's name.
   * @returns the account that holds the site when the directory admits the reader, else undefined; a directory that
   * cannot be asked admits nobody.
   */
  async admits(account: string, name: string): Promise<{ readonly siteOwner: string } | undefined> {
    const answer = await this.call(account, 'GET', `/api/sites/access/${encodeURIComponent(name)}`)
    return typeof answer === 'string' || answer?.allowed !== true || typeof answer.siteOwner !== 'string'
      ? undefined
      : { siteOwner: answer.siteOwner }
  }

  /** Send one request with the account's token; a byte body goes as it is, anything else as JSON. */
  private async call(
    account: string, method: string, path: string, body?: unknown, timeoutMs = this.options.timeoutMs, encoding?: 'gzip',
  ): Promise<DirectoryRefusal | Readonly<Record<string, unknown>> | null> {
    const token = await this.options.sessionToken(account)
    if (token === undefined || token === '') return 'signed-out'
    const headers: Record<string, string> = { Authorization: `Bearer ${token}`, Accept: 'application/json' }
    const init: RequestInit = { method, headers, signal: AbortSignal.timeout(timeoutMs), redirect: 'error' }
    if (body instanceof Uint8Array) {
      headers['Content-Type'] = 'application/octet-stream'
      if (encoding !== undefined) headers['Content-Encoding'] = encoding
      // A copy backed by its own ArrayBuffer, which is what fetch takes as a body.
      init.body = new Uint8Array(body)
    } else if (body !== undefined) {
      headers['Content-Type'] = 'application/json'
      init.body = JSON.stringify(body)
    }
    try {
      const response = await fetch(`${this.options.apiUrl.replace(/\/+$/, '')}${path}`, init)
      const parsed = await response.json().catch((error: unknown) => {
        if (!(error instanceof SyntaxError)) throw error
        // A page a proxy answered with states nothing but its status.
        return undefined
      }) as Readonly<Record<string, unknown>> | null | undefined
      if (response.status === 401) return 'signed-out'
      if (response.ok) return parsed === undefined ? 'unavailable' : parsed
      if (response.status === 413 && parsed?.error === undefined) return 'too-large'
      return typeof parsed?.error === 'string' && STATED.has(parsed.error) ? parsed.error as DirectoryRefusal : 'unavailable'
    } catch {
      // A network failure or a timeout: the directory cannot be asked now.
      return 'unavailable'
    }
  }
}
