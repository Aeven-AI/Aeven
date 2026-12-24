/**
 * The credentials of preview sites, which outlast a Host restart when the Host is given a file to keep them in: a
 * reader whose browser holds one then opens a site after a restart with the page's request alone. The file holds each
 * credential under the SHA-256 of its token, never the token, so what it holds opens no site.
 * @module
 */
import { createHash, randomBytes } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { User } from '@aeven/identity-user'

/** What a grant or a credential lets its holder do. */
export interface Pass {
  readonly site: string
  readonly user: User | undefined
  readonly expires: number
  /** Present on an invited reader's pass, which lasts a shorter time and ends when an invitation is withdrawn. */
  readonly visitor?: true
}

/** The file's format; a file of another format is started over, which costs each reader one entry document. */
const FORMAT = 1

const keyOf = (token: string): string => createHash('sha256').update(token).digest('base64url')

/** Read one kept pass, or undefined for an entry this build did not write. */
function passIn(value: unknown): Pass | undefined {
  const entry = value as Partial<{ site: unknown; user: unknown; expires: unknown; visitor: unknown }> | null
  if (entry === null || typeof entry !== 'object' || typeof entry.site !== 'string' || typeof entry.expires !== 'number') return undefined
  const user = entry.user as Partial<User> | null | undefined
  if (user !== undefined && (user === null || typeof user !== 'object' || typeof user.id !== 'string')) return undefined
  return { site: entry.site, user: user as User | undefined, expires: entry.expires, ...entry.visitor === true ? { visitor: true } : {} }
}

/** The credentials a Host holds, by the hash of their tokens. */
export class KeptCredentials {
  private readonly passes = new Map<string, Pass>()
  private writing: Promise<void> | undefined
  /** Counts the changes, so a write knows whether one arrived while it ran. */
  private changes = 0

  /**
   * @param file - absolute path of the file that keeps them, or undefined for a Host that holds them in memory alone.
   * @param report - told why the file could not be read or written.
   */
  constructor(private readonly file: string | undefined, private readonly report: (message: string) => void) {}

  /** Read the kept credentials that have not lapsed. A missing file holds none; an unreadable one is reported and started over. */
  async load(): Promise<void> {
    if (this.file === undefined) return
    let text: string
    try {
      text = await readFile(this.file, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') this.report(`app-preview: the kept credentials could not be read: ${String(error)}`)
      return
    }
    let kept: Partial<{ format: unknown; credentials: unknown }> | null
    try {
      kept = JSON.parse(text) as Partial<{ format: unknown; credentials: unknown }> | null
    } catch {
      // A file cut short by a crash: every reader passes the entry document once.
      return
    }
    if (kept?.format !== FORMAT || kept.credentials === null || typeof kept.credentials !== 'object') return
    const now = Date.now()
    for (const [key, value] of Object.entries(kept.credentials)) {
      const pass = passIn(value)
      if (pass !== undefined && pass.expires > now) this.passes.set(key, pass)
    }
  }

  /**
   * The pass a token holds.
   * @param token - the credential a request states.
   * @returns the pass, lapsed or not, or undefined for a token this Host did not issue or has ended.
   */
  get(token: string): Pass | undefined {
    return this.passes.get(keyOf(token))
  }

  /**
   * The pass a token holds, as a request that states the token finds it. Use renews a credential that has not lapsed
   * for a whole life from now, so a reader who keeps opening a site is never sent through the entry document, while
   * one who stayed away for a whole life is. An invited reader's is not renewed: its life bounds how long a withdrawn
   * reader stays in.
   * @param token - the credential a request states.
   * @param ttlMs - how long a renewed credential lasts.
   * @param everyMs - the least time between two renewals of one credential, which bounds how often the file is written.
   * @returns the pass, lapsed or not, or undefined for a token this Host did not issue or has ended.
   */
  use(token: string, ttlMs: number, everyMs: number): Pass | undefined {
    const key = keyOf(token)
    const pass = this.passes.get(key)
    const now = Date.now()
    if (pass === undefined || pass.visitor === true || pass.expires <= now || now + ttlMs - pass.expires < everyMs) return pass
    const renewed = { ...pass, expires: now + ttlMs }
    this.passes.set(key, renewed)
    this.keep()
    return renewed
  }

  /**
   * Issue a credential, dropping the ones that have lapsed.
   * @param pass - what it lets its holder do.
   * @returns its token, which only the reader's browser keeps.
   */
  issue(pass: Pass): string {
    const now = Date.now()
    for (const [key, held] of this.passes) if (held.expires <= now) this.passes.delete(key)
    const token = randomBytes(32).toString('base64url')
    this.passes.set(keyOf(token), pass)
    this.keep()
    return token
  }

  /**
   * End one credential.
   * @param token - its token.
   */
  end(token: string): void {
    if (this.passes.delete(keyOf(token))) this.keep()
  }

  /**
   * End every credential a test picks, such as a site's invited readers'.
   * @param ends - whether a pass ends.
   */
  endWhere(ends: (pass: Pass) => boolean): void {
    let ended = false
    for (const [key, pass] of this.passes) if (ends(pass)) ended = this.passes.delete(key) || ended
    if (ended) this.keep()
  }

  /** Resolves once the file holds every change made so far. */
  async settled(): Promise<void> {
    while (this.writing !== undefined) await this.writing
  }

  /** Write the file, once more after a write a change arrived during. */
  private keep(): void {
    this.changes += 1
    if (this.file === undefined || this.writing !== undefined) return
    const file = this.file
    this.writing = (async () => {
      let written: number
      do {
        written = this.changes
        try {
          await mkdir(dirname(file), { recursive: true, mode: 0o700 })
          const temporary = `${file}.${randomBytes(6).toString('hex')}.tmp`
          await writeFile(temporary, `${JSON.stringify({ format: FORMAT, credentials: Object.fromEntries(this.passes) })}\n`, { mode: 0o600, flag: 'wx' })
          await rename(temporary, file)
        } catch (error) {
          this.report(`app-preview: the credentials could not be kept: ${String(error)}`)
        }
      } while (written !== this.changes)
      this.writing = undefined
    })()
  }
}
