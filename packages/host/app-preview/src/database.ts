/**
 * The model-facing `app_database` tool: an app's own PostgreSQL database in Aeven Cloud, through the Aeven API's
 * `/api/app-databases` routes, with Aeven sign-in for the app's readers, its server functions and their secrets.
 *
 * A database belongs to one app site: the folder's site in the conversation, filed in the account directory under the
 * site's id. Turning it on answers the public values the app's pages use with supabase-js: the database address, the
 * key, which is the database's public reference, and the sign-in page. SQL runs as the database's owner role in one
 * transaction; a statement that can delete data waits for the user's approval first. A server function is deployed
 * from the bundle the web-apps skill's `bundle-function.mjs` writes to `<app>/.aeven/functions/<name>.mjs`; a secret's
 * value goes to the API once and is never answered back. Every call carries the conversation owner's own Aeven access
 * token. An app is named by its folder, or by its database's public key from a conversation that does not hold the
 * folder, such as a bot's; the key opens nothing by itself, since the API answers only for databases of the caller.
 * @module
 */
import type { Context } from '@deepseek-ai/cordis'
import type { Session } from '@aeven/session'
import { defineTool } from '@aeven/tools'
import type {} from '@aeven/automations'
import type {} from '@aeven/user-approval'
import { assertNever } from '@aeven/util-values'
import { credentialIn } from './credentials.ts'

/** What the API answers for a database. */
export interface AppDatabase {
  /** The database's public reference, which is also its key and sign-in client id. */
  readonly ref: string
  /** The app's name, as the sign-in page shows it. */
  readonly name: string
  /** The address supabase-js is created with. */
  readonly url: string
  /** The key supabase-js is created with. */
  readonly key: string
  /** The page the app sends a reader to for signing in with their Aeven account. */
  readonly signInUrl: string
  /** The app's owner as its policies see them; another account than the caller's in a shared project. */
  readonly ownerId: string
}

/** A refusal the API stated, with PostgreSQL's own message for SQL it could not run. */
export class AppDatabaseError extends Error {
  /**
   * @param code - the API's error code, such as `sql-error` or `no-database`.
   * @param message - what went wrong, in words the model can act on.
   */
  constructor(readonly code: string, message: string) {
    super(message)
    this.name = 'AppDatabaseError'
  }
}

/** Settings for one {@link AppDatabases} client. */
export interface AppDatabasesOptions {
  /** Aeven API origin, such as `https://aeven.io/api`. */
  readonly apiUrl: string
  /** Budget for one call, in milliseconds; it covers the longest migration the API lets run. */
  readonly timeoutMs: number
  /** The account's current Aeven access token, or undefined when that account has no live session. */
  readonly sessionToken: (account: string) => Promise<string | undefined>
}

/** A deployed server function, as the API lists it. */
export interface AppFunction {
  readonly name: string
  /** The address pages, webhooks and other services call it at. */
  readonly url: string
  /** The bundle's size in bytes. */
  readonly size: number
  /** The times it runs by itself; null when only a call runs it, absent from an API that predates timed functions. */
  readonly schedule?: AppFunctionSchedule | null
}

/** When a server function runs by itself. */
export interface AppFunctionSchedule {
  /** Five cron fields: minute, hour, day of month, month, day of week. */
  readonly cron: string
  /** The IANA time zone the fields are read in. */
  readonly timeZone: string
  /** The next run, as an ISO time. */
  readonly nextRunAt: string
}

/** How many questions and pictures an app may ask Aeven's models in a day, and how many it asked today. */
export interface AppAiUsage {
  readonly limits: { readonly questions: number; readonly pictures: number }
  readonly today: { readonly questions: number; readonly pictures: number }
}

/** An app's server functions and the names of its secrets. */
export interface AppFunctionList {
  readonly functions: readonly AppFunction[]
  readonly secrets: readonly string[]
}

/** A site moved to the account by a transfer, as {@link AppDatabases.siteOf} finds it by its database reference. */
export interface AppTransferredSite {
  /** The site's identifier in the account directory. */
  readonly siteId: string
  /** The site's name. */
  readonly name: string
  /** The site's published copy: the page it was published from and when, in milliseconds since the epoch. */
  readonly published: { readonly page: string; readonly at: number } | null
  /** The names of the secrets its functions read; a transfer clears their values. */
  readonly secrets: readonly string[]
  /** The app's owner as its policies see them. */
  readonly ownerId: string
}

/** One call of a server function, newest first in {@link AppDatabases.functionCalls}. */
export interface AppFunctionCall {
  readonly at: string
  readonly method: string
  readonly status: number
  readonly durationMs: number
  readonly error: string | null
  /** What the function printed with `console`, cut to its last 8000 characters. */
  readonly logs: string
}

/** Explanations for the refusals the API states by name without a message of its own. */
const REFUSALS: Readonly<Record<string, string>> = {
  'signed-out': 'The user is not signed in to Aeven on this device, so the database cannot be reached.',
  'not-found': 'This app has no site in the account; open its preview once, then try again.',
  'no-database': 'This app has no database yet; turn it on with action "enable" first.',
  'invalid-name': 'The app name must be 1 to 80 characters.',
  'too-many-databases': 'The account holds as many app databases as it may.',
  'app-databases-unavailable': 'App databases are not available right now.',
  'invalid-sql': 'Send the SQL as a non-empty string.',
  'sql-too-large': 'The SQL is too large for one call; split it into several migrations.',
  'no-bundle': 'The function has no bundle yet; run the skill\'s bundle-function.mjs for it first.',
  'no-reference': 'The app\'s .env names no database (no VITE_AEVEN_DB_KEY or EXPO_PUBLIC_AEVEN_DB_KEY line), so there is no site to take over.',
  'not-transferred': 'No site of this account has the database the app\'s .env names; only an app transferred to the person can be taken over.',
  'not-your-app': 'No app of this account has this database key. Check the key, or name the app by its folder.',
  'needs-folder': 'This action reads the app\'s folder, so name the app by its folder, in the conversation that holds it.',
  'site-name-taken': 'Another app folder on this device holds the site\'s name, so the site cannot be taken over here.',
}

/** Calls `/api/app-databases` as one signed-in account. */
export class AppDatabases {
  /** @param options - API origin, call budget, and the per-account token source. */
  constructor(private readonly options: AppDatabasesOptions) {}

  /**
   * Turn on the site's database, or answer the one it has.
   * @param account - the site's owner.
   * @param siteId - the site's identifier.
   * @param name - the app's name.
   * @returns the database.
   */
  async enable(account: string, siteId: string, name: string): Promise<AppDatabase> {
    return await this.call(account, 'PUT', `/${encodeURIComponent(siteId)}`, { name }) as unknown as AppDatabase
  }

  /**
   * The site's database.
   * @param account - the site's owner.
   * @param siteId - the site's identifier.
   * @returns the database.
   */
  async get(account: string, siteId: string): Promise<AppDatabase> {
    return await this.call(account, 'GET', `/${encodeURIComponent(siteId)}`) as unknown as AppDatabase
  }

  /**
   * Run SQL as the database's owner, all statements in one transaction.
   * @param account - the site's owner.
   * @param siteId - the site's identifier.
   * @param sql - one or more statements.
   * @returns the last statement's command, row count, columns and at most 200 rows.
   */
  async sql(account: string, siteId: string, sql: string): Promise<Readonly<Record<string, unknown>>> {
    return await this.call(account, 'POST', `/${encodeURIComponent(siteId)}/sql`, { sql })
  }

  /**
   * The database's tables with their columns and row-level security, its policies and its functions.
   * @param account - the site's owner.
   * @param siteId - the site's identifier.
   * @returns the `public` schema.
   */
  async schema(account: string, siteId: string): Promise<Readonly<Record<string, unknown>>> {
    return await this.call(account, 'GET', `/${encodeURIComponent(siteId)}/schema`)
  }

  /**
   * The site's server functions and the names of its secrets.
   * @param account - the site's owner.
   * @param siteId - the site's identifier.
   * @returns the functions and the secret names.
   */
  async functions(account: string, siteId: string): Promise<AppFunctionList> {
    return await this.call(account, 'GET', `/${encodeURIComponent(siteId)}/functions`) as unknown as AppFunctionList
  }

  /**
   * Deploy or replace a server function.
   * @param account - the site's owner.
   * @param siteId - the site's identifier.
   * @param name - the function's name.
   * @param code - the bundled ES module.
   * @returns the deployed function.
   */
  async deployFunction(account: string, siteId: string, name: string, code: string): Promise<AppFunction> {
    const path = `/${encodeURIComponent(siteId)}/functions/${encodeURIComponent(name)}`
    return await this.call(account, 'PUT', path, { code }) as unknown as AppFunction
  }

  /**
   * Remove a server function.
   * @param account - the site's owner.
   * @param siteId - the site's identifier.
   * @param name - the function's name.
   * @returns whether a function was removed.
   */
  async removeFunction(account: string, siteId: string, name: string): Promise<boolean> {
    return (await this.call(account, 'DELETE', `/${encodeURIComponent(siteId)}/functions/${encodeURIComponent(name)}`)).removed === true
  }

  /**
   * A server function's 20 most recent calls.
   * @param account - the site's owner.
   * @param siteId - the site's identifier.
   * @param name - the function's name.
   * @returns the calls, newest first.
   */
  async functionCalls(account: string, siteId: string, name: string): Promise<readonly AppFunctionCall[]> {
    const answer = await this.call(account, 'GET', `/${encodeURIComponent(siteId)}/functions/${encodeURIComponent(name)}/calls`)
    return answer.calls as AppFunctionCall[]
  }

  /**
   * Run a server function at set times.
   * @param account - the site's owner.
   * @param siteId - the site's identifier.
   * @param name - the function's name.
   * @param cron - five cron fields.
   * @param timeZone - the IANA time zone they are read in.
   * @returns the schedule with its next run.
   */
  async schedule(account: string, siteId: string, name: string, cron: string, timeZone: string): Promise<AppFunctionSchedule> {
    const path = `/${encodeURIComponent(siteId)}/functions/${encodeURIComponent(name)}/schedule`
    return (await this.call(account, 'PUT', path, { cron, timeZone })).schedule as AppFunctionSchedule
  }

  /**
   * Stop a server function from running by itself; calls still run it.
   * @param account - the site's owner.
   * @param siteId - the site's identifier.
   * @param name - the function's name.
   * @returns whether it ran at set times.
   */
  async unschedule(account: string, siteId: string, name: string): Promise<boolean> {
    const path = `/${encodeURIComponent(siteId)}/functions/${encodeURIComponent(name)}/schedule`
    return (await this.call(account, 'DELETE', path)).removed === true
  }

  /**
   * The app's daily AI limits and what it used today, after setting the limits that are given.
   * @param account - the site's owner.
   * @param siteId - the site's identifier.
   * @param limits - the new limits; empty to read them only, and one left out stays.
   * @returns the limits and today's counts.
   */
  async aiUsage(account: string, siteId: string, limits: { readonly questions?: number; readonly pictures?: number }): Promise<AppAiUsage> {
    const set = Object.keys(limits).length > 0
    return await this.call(account, set ? 'PATCH' : 'GET', `/${encodeURIComponent(siteId)}/ai`, set ? limits : undefined) as unknown as AppAiUsage
  }

  /**
   * Set a secret the site's server functions read from their environment.
   * @param account - the site's owner.
   * @param siteId - the site's identifier.
   * @param name - the environment variable's name.
   * @param value - its value; the API stores it encrypted and never answers it back.
   */
  async setSecret(account: string, siteId: string, name: string, value: string): Promise<void> {
    await this.call(account, 'PUT', `/${encodeURIComponent(siteId)}/secrets/${encodeURIComponent(name)}`, { value })
  }

  /**
   * Remove a secret.
   * @param account - the site's owner.
   * @param siteId - the site's identifier.
   * @param name - the secret's name.
   * @returns whether a secret was removed.
   */
  async removeSecret(account: string, siteId: string, name: string): Promise<boolean> {
    return (await this.call(account, 'DELETE', `/${encodeURIComponent(siteId)}/secrets/${encodeURIComponent(name)}`)).removed === true
  }

  /**
   * The account's site that holds a database, by the database's public reference, as a transfer leaves it.
   * @param account - the account.
   * @param ref - the database's public reference, from an app's `.env`.
   * @returns the site, or undefined when no site of the account holds that database.
   */
  async siteOf(account: string, ref: string): Promise<AppTransferredSite | undefined> {
    let answer: Readonly<Record<string, unknown>>
    try {
      answer = await this.call(account, 'GET', `/sites/${encodeURIComponent(ref)}`)
    } catch (error: unknown) {
      if (error instanceof AppDatabaseError && error.code === 'not-found') return undefined
      throw error
    }
    const published = answer.published as { page: string; at: string } | null
    return {
      siteId: String(answer.siteId),
      name: String(answer.name),
      published: published === null ? null : { page: published.page, at: Date.parse(published.at) },
      secrets: answer.secrets as string[],
      ownerId: String(answer.ownerId),
    }
  }

  /**
   * Remove a site's database and everything in it, as when its conversation is deleted.
   * @param account - the site's owner.
   * @param siteId - the site's identifier.
   * @returns whether a database was removed; false for a site that had none.
   * @throws {AppDatabaseError} for any other refusal.
   */
  async remove(account: string, siteId: string): Promise<boolean> {
    try {
      return (await this.call(account, 'DELETE', `/${encodeURIComponent(siteId)}`)).removed === true
    } catch (error: unknown) {
      if (error instanceof AppDatabaseError && (error.code === 'no-database' || error.code === 'not-found')) return false
      throw error
    }
  }

  /** Send one JSON request with the account's token; throws {@link AppDatabaseError} for a refusal. */
  private async call(account: string, method: string, path: string, body?: unknown): Promise<Readonly<Record<string, unknown>>> {
    const token = await this.options.sessionToken(account)
    if (token === undefined || token === '') throw refusal('signed-out')
    const json = body === undefined ? {} : { 'Content-Type': 'application/json' }
    const response = await fetch(`${this.options.apiUrl.replace(/\/+$/, '')}/api/app-databases${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', ...json },
      ...body === undefined ? {} : { body: JSON.stringify(body) },
      signal: AbortSignal.timeout(this.options.timeoutMs),
      redirect: 'error',
    })
    let parsed: Readonly<Record<string, unknown>> | null
    try {
      parsed = await response.json() as Readonly<Record<string, unknown>> | null
    } catch {
      // An answer that is not JSON states no reason; the status is all there is.
      parsed = null
    }
    if (response.ok && parsed !== null) return parsed
    if (response.status === 401) throw refusal('signed-out')
    const code = typeof parsed?.error === 'string' ? parsed.error : 'unavailable'
    if (code === 'sql-error') throw new AppDatabaseError(code, sqlErrorText(parsed ?? {}))
    if (typeof parsed?.message === 'string') throw new AppDatabaseError(code, `${parsed.message}.`)
    throw refusal(code)
  }
}

/** The refusal for an API error code. */
function refusal(code: string): AppDatabaseError {
  return new AppDatabaseError(code, REFUSALS[code] ?? `The Aeven API refused the call (${code}).`)
}

/** PostgreSQL's error for a migration, with its position, detail and hint when it gave them. */
function sqlErrorText(answer: Readonly<Record<string, unknown>>): string {
  const parts = [`PostgreSQL error: ${typeof answer.message === 'string' ? answer.message : 'unknown'}`]
  if (typeof answer.sqlState === 'string') parts.push(`SQLSTATE ${answer.sqlState}`)
  if (typeof answer.position === 'number') parts.push(`at character ${String(answer.position)}`)
  if (typeof answer.detail === 'string') parts.push(`detail: ${answer.detail}`)
  if (typeof answer.hint === 'string') parts.push(`hint: ${answer.hint}`)
  return `${parts.join('; ')}. Nothing in this call was applied.`
}

/**
 * One piece of SQL as PostgreSQL reads it: a line comment, the start of a block comment, an escape string, a string, a
 * quoted name, the start of a dollar-quoted string, a word or number, or any other character.
 */
const SQL_PIECE = new RegExp([
  String.raw`--[^\n]*`, String.raw`\/\*`,
  String.raw`[eE]'[^'\\]*(?:(?:\\[\s\S]|'')[^'\\]*)*'`, String.raw`'[^']*(?:''[^']*)*'`, String.raw`"[^"]*(?:""[^"]*)*"`,
  String.raw`\$(?:[A-Za-z_\u0080-\uffff][\w\u0080-\uffff]*)?\$`,
  String.raw`[\w\u0080-\uffff][\w$\u0080-\uffff]*`, String.raw`[\s\S]`,
].join('|'), 'gy')

/** What stands before a quoted text that is itself code: the body of a `do` block or of a function. */
const BODY_FOLLOWS = /\b(?:as|do(?:\s+language\s+\w+)?)\s*$/i

/** SQL taken apart by {@link readSql}. */
interface SqlParts {
  /** The code, with comments and every quoted text and name left out. */
  readonly code: string
  /** The bodies of `do` blocks and functions. */
  readonly bodies: readonly string[]
  /** Every other quoted text. */
  readonly texts: readonly string[]
}

/** Tell the code of SQL from its comments, strings, quoted names and bodies. */
function readSql(sql: string): SqlParts {
  let code = ''
  const bodies: string[] = []
  const texts: string[] = []
  const quoted = (text: string): void => {
    (BODY_FOLLOWS.test(code.slice(-80)) ? bodies : texts).push(text)
    code += " '' "
  }
  let at = 0
  while (at < sql.length) {
    SQL_PIECE.lastIndex = at
    const piece = SQL_PIECE.exec(sql)?.[0] ?? sql.charAt(at)
    const start = at
    at += piece.length
    if (piece.startsWith('--')) code += ' '
    else if (piece === '/*') {
      // Block comments nest.
      for (let depth = 1; depth > 0 && at < sql.length;) {
        if (sql.startsWith('/*', at)) depth += 1
        else if (sql.startsWith('*/', at)) depth -= 1
        else {
          at += 1
          continue
        }
        at += 2
      }
      code += ' '
    } else if (piece.length > 1 && piece.startsWith('$')) {
      const end = sql.indexOf(piece, at)
      quoted(sql.slice(at, end < 0 ? sql.length : end))
      at = end < 0 ? sql.length : end + piece.length
    } else if (piece.length > 1 && /^[eE]?'/.test(piece)) {
      quoted(sql.slice(start, at).replace(/^[eE]?'|'$/g, '').replaceAll("''", "'"))
    } else code += piece.length > 1 && piece.startsWith('"') ? ' "" ' : piece
  }
  return { code, bodies, texts }
}

/**
 * Whether SQL can delete data wholesale or take access away: a statement that drops, truncates or revokes, or a
 * `delete` that no `where` of its own follows, inside the parentheses it stands in. A `delete` that names its rows with
 * `where`, such as one removing the rows a test just inserted, does not count. SQL is read as PostgreSQL reads it, so a
 * word inside a comment, a string or a quoted name does not count, while the body of a `do` block or a function does,
 * with the texts a body hands to `execute`. The places where `delete` names an operation without running one do not
 * count: a foreign key's `on delete` action, a policy's `for delete`, and the privileges of a `grant`.
 * @param sql - the statements.
 * @returns true when the user approves the call before it runs.
 */
export function deletesData(sql: string): boolean {
  const { code, bodies } = readSql(sql)
  // With this setting off a backslash escapes a quote, so where strings end cannot be told from the text.
  if (/\bstandard_conforming_strings\b/i.test(code)) return true
  if (bodies.some(body => deletesData(body) || (/\bexecute\b/i.test(body) && readSql(body).texts.some(deletesData)))) return true
  // For each open parenthesis, whether a `delete` inside it still lacks its `where`.
  let open = [false]
  let granting = false
  let before = ''
  for (const [token] of code.matchAll(/[A-Za-z_][\w$]*|[();]/g)) {
    const word = token.toLowerCase()
    switch (word) {
      case '(':
        open.push(false)
        break
      case ')':
        if (open.length > 1 && open.pop() === true) return true
        break
      case ';':
        if (open.includes(true)) return true
        open = [false]
        granting = false
        break
      case 'grant':
        granting = true
        break
      case 'drop':
      case 'truncate':
      case 'revoke':
        if (!granting) return true
        break
      case 'delete':
        if (granting || before === 'on' || before === 'for') break
        if (open.at(-1) === true) return true
        open[open.length - 1] = true
        break
      case 'where':
        open[open.length - 1] = false
        break
    }
    before = word
  }
  return open.includes(true)
}

/** Where a conversation's relative paths start, and the roots its sites' folders are stated against. */
export interface FolderBases {
  /** The directory a relative path the model writes starts from. */
  readonly cwd: string | undefined
  /** The conversation's workspace root, then any other absolute root its paths may begin with. */
  readonly roots: readonly (string | undefined)[]
}

/** A drive at the start of a Windows path with forward slashes, such as `C:/apps` or `C:` for the drive itself. */
const DRIVE = /^[A-Za-z]:(?:\/|$)/

/**
 * An app folder the model names, as a site's folder is stated: inside the conversation's workspace, relative to it;
 * else from the filesystem root, without the leading slash, as the preview addresses a page outside the workspace.
 * @param app - the folder as the model wrote it, absolute or relative to its working directory.
 * @param bases - the working directory and the roots.
 * @returns the folder, empty for the workspace root.
 * @throws {Error} for a path that climbs above the filesystem root.
 */
export function appFolder(app: string, bases: FolderBases): string {
  const forward = (path: string): string => path.replaceAll('\\', '/').replace(/\/+$/, '')
  const named = forward(app.trim())
  const absolute = named.startsWith('/') || DRIVE.test(named)
  const joined = absolute || bases.cwd === undefined ? named : `${forward(bases.cwd)}/${named}`
  const parts: string[] = []
  // A Windows path's first part is its drive, which `..` never leaves.
  const fixed = DRIVE.test(joined) ? 1 : 0
  for (const part of joined.split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..') {
      if (parts.length <= fixed) throw new Error(`the app folder "${app}" climbs above the filesystem root`)
      parts.pop()
      continue
    }
    parts.push(part)
  }
  const full = `${joined.startsWith('/') ? '/' : ''}${parts.join('/')}`
  for (const root of bases.roots) {
    if (root === undefined) continue
    const base = forward(root)
    if (full === base) return ''
    if (full.startsWith(`${base}/`)) return full.slice(base.length + 1)
  }
  return full.replace(/^\/+/, '')
}

/** What the tool needs from the plugin that registers it. */
export interface AppDatabaseToolDeps {
  readonly databases: AppDatabases
  /**
   * The site of an app folder the model names, claimed in the account directory.
   * @param session - the calling conversation.
   * @param app - the folder as the model wrote it.
   * @returns the site's id and name, and the account that owns it.
   */
  readonly siteOf: (session: Session, app: string) => Promise<AppSite>
  /**
   * Whether the conversation's workspace holds a folder.
   * @param session - the calling conversation.
   * @param app - the folder as the model wrote it.
   * @param signal - aborts the lookup.
   * @returns true for a folder that is there.
   */
  readonly hasFolder: (session: Session, app: string, signal: AbortSignal) => Promise<boolean>
  /**
   * A text file inside an app folder, read through the workspace's file access.
   * @param session - the calling conversation.
   * @param app - the folder as the model wrote it.
   * @param inside - the file's path inside the folder.
   * @param signal - aborts the read.
   * @returns the file's text, or undefined when there is no such file.
   */
  readonly readAppFile: (session: Session, app: string, inside: string, signal: AbortSignal) => Promise<string | undefined>
  /**
   * Make a site transferred to the account the site of an app folder the model names, in place of any site the folder
   * had in the conversation.
   * @param session - the calling conversation.
   * @param app - the folder as the model wrote it.
   * @param site - the transferred site, as the account directory holds it for the conversation's owner.
   * @returns the folder's site, or undefined when another folder on this Host holds the site's name.
   */
  readonly adoptSite: (session: Session, app: string, site: AppTransferredSite) => Promise<AppSite | undefined>
}

/** An app folder's site: its id in the account directory, its name, its address, and the account that owns it. */
export interface AppSite {
  readonly siteId: string
  readonly name: string
  readonly owner: string | undefined
  /** The address everyone reads the site's published copy at. */
  readonly address: string
  /** Whether the site has a published copy. */
  readonly published: boolean
}

/** The actions the tool takes. */
const ACTIONS = [
  'enable', 'status', 'schema', 'sql', 'call_for_sender', 'adopt',
  'functions', 'deploy_function', 'delete_function', 'function_logs', 'schedule_function', 'unschedule_function',
  'set_secret', 'delete_secret', 'ai_limits',
] as const

/** An app's database key, which names the app where its folder is not at hand. */
const KEY = /^[a-z0-9]{16}$/

/** The database reference in an `.env`'s key line: a web app's, or a phone app's. */
const KEY_LINE = /^\s*(?:export\s+)?(?:VITE|EXPO_PUBLIC)_AEVEN_DB_KEY\s*=\s*["']?([a-z0-9]+)["']?\s*$/m

/** A server function's name, as its address carries it. */
const FUNCTION_NAME = /^[a-z][a-z0-9-]{0,62}$/

/**
 * The environment lines an app's pages read its database from.
 * @param database - the database.
 * @returns the `.env` lines.
 */
function envLines(database: AppDatabase): string {
  return [
    `VITE_AEVEN_DB_URL=${database.url}`,
    `VITE_AEVEN_DB_KEY=${database.key}`,
    `VITE_AEVEN_SIGN_IN_URL=${database.signInUrl}`,
  ].join('\n')
}

/**
 * An account id as the app's policies see it.
 * @param account - the account, 32 hex digits.
 * @returns the id as `auth.uid()` writes it, or undefined for an id of another form.
 */
function userIdOf(account: string): string | undefined {
  const parts = /^([0-9a-f]{8})([0-9a-f]{4})([0-9a-f]{4})([0-9a-f]{4})([0-9a-f]{12})$/i.exec(account)
  return parts?.slice(1).join('-').toLowerCase()
}

/**
 * The line naming the owner's id as the app's policies see it, so owner-only screens can be built, and the caller's own
 * when they work on somebody else's app in a shared project.
 * @param ownerId - the owner's id.
 * @param account - the account the conversation acts for.
 * @returns the line, starting with a newline.
 */
function ownerLine(ownerId: string, account: string): string {
  const caller = userIdOf(account)
  return `\nThe app's owner has auth.uid() '${ownerId}': use it in policies for screens only the owner may see.`
    + (caller === undefined || caller === ownerId
      ? ''
      : ` The person you are working for is not the owner, but builds the app with them in a shared project; their own auth.uid() is '${caller}'.`
        + ' Add them to those screens only through the staff table the web-apps guide describes.')
}

/**
 * The lines telling where the app is on the web, so the model can name the address and say when visitors see a change.
 * @param site - the app's site.
 * @returns the lines, starting with a newline.
 */
function addressLines(site: AppSite): string {
  return site.published
    ? `\nThe app is published at ${site.address} Visitors see the version last published there until publish_app updates it, which you call when the person asks to publish. Check your changes in the preview, never on the live site.`
    : '\nThe app is not published: only the person sees it, in the preview beside the conversation. It has no public address until they publish it from that preview; never make one up.'
}

/**
 * Take over the site of an app transferred to the conversation's owner: the folder's `.env` names the database, and
 * the account directory answers the site that holds it only once the transfer moved it to the owner.
 * @param deps - the tool's dependencies.
 * @param session - the calling conversation.
 * @param app - the folder as the model wrote it.
 * @param signal - aborts the read of the `.env`.
 * @returns what the model is told.
 */
async function adopt(deps: AppDatabaseToolDeps, session: Session, app: string, signal: AbortSignal): Promise<string> {
  const owner = session.header.owner
  if (owner === undefined) throw refusal('signed-out')
  const env = await deps.readAppFile(session, app, '.env', signal)
  const ref = env === undefined ? undefined : KEY_LINE.exec(env)?.[1]
  if (ref === undefined) throw refusal('no-reference')
  const transferred = await deps.databases.siteOf(owner, ref)
  if (transferred === undefined) throw refusal('not-transferred')
  const site = await deps.adoptSite(session, app, transferred)
  if (site === undefined) throw refusal('site-name-taken')
  const secrets = transferred.secrets.length === 0
    ? ''
    : `\nIts functions read these secrets, whose values the transfer cleared: ${transferred.secrets.join(', ')}. Ask the person for each value and store it with set_secret.`
  return `The app's site "${site.name}" is now the person's, with its database, data, stored files and functions; the .env lines stay as they are.${ownerLine(transferred.ownerId, owner)}`
    + `${addressLines(site)}${secrets}`
}

/** The app a call is about: its database's site, the account that owns it, and its folder's site where the call named a folder. */
interface NamedApp {
  readonly siteId: string
  readonly owner: string
  readonly name: string
  /** The app folder's site; undefined for an app named by its database key. */
  readonly site: AppSite | undefined
}

/**
 * The app a call names: by its folder, or by its database key when the conversation holds no such folder.
 * @param deps - the tool's dependencies.
 * @param session - the calling conversation.
 * @param app - the `app` argument.
 * @param signal - aborts looking for the folder.
 * @returns the app; the API answers for a key only when the conversation's owner holds that database.
 */
async function appOf(deps: AppDatabaseToolDeps, session: Session, app: string, signal: AbortSignal): Promise<NamedApp> {
  const key = app.trim()
  if (KEY.test(key) && !await deps.hasFolder(session, key, signal)) {
    const owner = session.header.owner
    if (owner === undefined) throw refusal('signed-out')
    const found = await deps.databases.siteOf(owner, key)
    if (found === undefined) throw refusal('not-your-app')
    return { siteId: found.siteId, owner, name: found.name, site: undefined }
  }
  const site = await deps.siteOf(session, app)
  if (site.owner === undefined) throw refusal('signed-out')
  return { siteId: site.siteId, owner: site.owner, name: lastSegment(app), site }
}

/**
 * A daily limit the model gave.
 * @param value - the argument.
 * @returns the argument as `{ [name]: number }`, empty when it was left out.
 */
function limitOf(name: 'questions' | 'pictures', value: unknown): { readonly questions?: number; readonly pictures?: number } {
  return typeof value === 'number' ? { [name]: value } : {}
}

/** When a function runs by itself, as the model reads it. */
function scheduleText(schedule: AppFunctionSchedule): string {
  return `runs by itself at "${schedule.cron}" (${schedule.timeZone}), next at ${schedule.nextRunAt}`
}

/**
 * Register the `app_database` tool.
 * @param ctx - a context holding the tool registry and the approval service.
 * @param deps - the API client and the folder-to-site lookup.
 */
export function registerAppDatabaseTool(ctx: Context, deps: AppDatabaseToolDeps): void {
  ctx.tools.register(defineTool({
    name: 'app_database',
    description: 'Manage the cloud database of an app made in this conversation: one PostgreSQL database per app, '
      + 'which the app\'s pages read and write with supabase-js, and Aeven sign-in for the app\'s users. '
      + '"enable" turns it on (or returns the one it has) and answers the three values to put in the app\'s .env file; '
      + '"sql" runs migrations and queries as the database owner in one transaction, from `sql` or from a file in the '
      + 'app\'s folder; "schema" lists tables, columns, '
      + 'row-level security and policies; "status" answers the values again. Every new table starts with row-level '
      + 'security on and no policy, so pages can read or write it only after a policy allows it: open only what the '
      + 'person wants others to see. `openToEveryone` in an answer names what everyone can read or change; close '
      + 'whatever they did not ask to open. SQL that lets pages read a credential is refused. SQL that drops, '
      + 'truncates, deletes or revokes asks the user first. '
      + '"call_for_sender" is for a bot somebody woke by writing on WhatsApp: it calls a database function that takes '
      + 'their number as `sender`, which Æven fills in, and answers its rows. '
      + 'Server functions run code with secrets on the server: "deploy_function" uploads the bundle at '
      + '<app>/.aeven/functions/<function>.mjs and answers its address; "functions" lists functions and secret names; '
      + '"function_logs" shows a function\'s recent calls with what it printed; "delete_function" removes one; '
      + '"schedule_function" runs one by itself at set times and "unschedule_function" stops that. '
      + '"set_secret" stores a secret (an API key the person gave you) that functions read as an environment '
      + 'variable; its value is never shown again. "delete_secret" removes one. '
      + '"ai_limits" answers how often the app asked Aeven\'s AI today, which its owner pays for, and sets the most '
      + 'questions and pictures it may ask in a day. '
      + '"adopt" takes over the site and database of an app someone transferred to the person, by the database its '
      + '.env names, keeping its address, published copy and data.',
    parameters: {
      action: {
        type: 'string' as const,
        required: true,
        enum: [...ACTIONS],
        description: 'What to do: "enable", "status", "schema", "sql", "call_for_sender", "adopt", "functions", "deploy_function", '
          + '"delete_function", "function_logs", "schedule_function", "unschedule_function", "set_secret", '
          + '"delete_secret", or "ai_limits".',
      },
      app: {
        type: 'string' as const,
        required: true,
        description: 'The app\'s folder: the folder holding its package.json or index.html. From a conversation or bot '
          + 'without the folder, the app\'s database key: the 16 characters after AEVEN_DB_KEY= in its .env.',
      },
      name: {
        type: 'string' as const,
        description: 'For "enable": the app\'s name, shown to users on the sign-in page. Defaults to the folder name.',
      },
      sql: {
        type: 'string' as const,
        description: 'For "sql": one or more PostgreSQL statements, run together in one transaction.',
      },
      file: {
        type: 'string' as const,
        description: 'For "sql", instead of `sql`: a file inside the app\'s folder holding the statements, such as '
          + '".aeven/copy/structure.sql".',
      },
      function: {
        type: 'string' as const,
        description: 'For the function actions: the function\'s name, lowercase letters, digits and -, such as "book-slot". '
          + 'For "call_for_sender": the database function\'s name, such as "whatsapp_visits".',
      },
      values: {
        type: 'object' as const,
        additionalProperties: true,
        description: 'For "call_for_sender": the function\'s other arguments by name, such as {"starts_at": "2027-01-12T14:00:00+01:00"}.',
      },
      cron: {
        type: 'string' as const,
        description: 'For "schedule_function": the times as five cron fields (minute, hour, day of month, month, day of '
          + 'week), such as "0 9 * * 1-5", at least 5 minutes apart.',
      },
      timeZone: {
        type: 'string' as const,
        description: 'For "schedule_function": the time zone the times are in, such as "Europe/Amsterdam".',
      },
      questions: {
        type: 'number' as const,
        description: 'For "ai_limits": the most questions the app may ask AI in a day; 0 turns them off.',
      },
      pictures: {
        type: 'number' as const,
        description: 'For "ai_limits": the most pictures the app may have made in a day; 0 turns them off.',
      },
      secret: {
        type: 'string' as const,
        description: 'For "set_secret" and "delete_secret": the environment variable\'s name, such as "STRIPE_SECRET_KEY".',
      },
      value: {
        type: 'string' as const,
        description: 'For "set_secret": the secret\'s value, exactly as the person gave it.',
      },
    },
    output: {
      schema: { type: 'string' },
      render: (_args: unknown, value: string) => [{ type: 'text' as const, text: value }],
    },
    async execute(args, { agent, name: toolName, callId, signal }) {
      if (agent === undefined) throw new Error('app_database needs a conversation to act for')
      // A transferred app's folder takes over its site, so it must not be given a new one first.
      if (args.action === 'adopt') return await adopt(deps, agent.session, args.app, signal)
      const { siteId, owner, name: appName, site } = await appOf(deps, agent.session, args.app, signal)
      const address = site === undefined ? '' : addressLines(site)
      /** A text file inside the app's folder; an app named by its key has none here. */
      const read = async (path: string): Promise<string | undefined> => {
        if (site === undefined) throw refusal('needs-folder')
        return await deps.readAppFile(agent.session, args.app, path, signal)
      }
      switch (args.action) {
        case 'enable': {
          const name = typeof args.name === 'string' && args.name.trim() !== '' ? args.name : appName
          const database = await deps.databases.enable(owner, siteId, name)
          return `The database is on. Put these lines in the app's .env file (they are public values, safe to ship):\n${envLines(database)}${ownerLine(database.ownerId, owner)}${address}`
        }
        case 'status': {
          const database = await deps.databases.get(owner, siteId)
          return `The database of "${database.name}" is on. The app's .env lines:\n${envLines(database)}${ownerLine(database.ownerId, owner)}${address}`
        }
        case 'schema':
          return JSON.stringify(await deps.databases.schema(owner, siteId), null, 2)
        case 'sql': {
          const sql = await sqlOf(args, read)
          if (deletesData(sql)) {
            const outcome = await ctx.approval.request({
              agent,
              toolName,
              callId,
              signal,
              reason: `Run SQL that can delete data in the database of the app "${appName}"`,
            })
            if (outcome !== 'allowed-once') throw new Error(`the user did not approve this SQL (${outcome}); nothing was run`)
          }
          return JSON.stringify(await deps.databases.sql(owner, siteId, sql), null, 2)
        }
        case 'call_for_sender': {
          const phone = ctx.get('automations')?.visitorOf(agent.session.id)?.phone
          if (phone === undefined) throw new Error('only a bot woken by a WhatsApp message from a number can call a function for its sender; WhatsApp may have withheld the number')
          return JSON.stringify(await deps.databases.sql(owner, siteId, senderCall(args.function, args.values, phone)), null, 2)
        }
        case 'functions': {
          const listed = await deps.databases.functions(owner, siteId)
          const functions = listed.functions
            .map(fn => `- ${fn.name}: ${fn.url}${fn.schedule == null ? '' : `; ${scheduleText(fn.schedule)}`}`)
            .join('\n') || '(none)'
          const secrets = listed.secrets.join(', ') || '(none)'
          return `Functions:\n${functions}\nSecrets: ${secrets}`
        }
        case 'deploy_function': {
          const name = functionName(args.function)
          const code = await read(`.aeven/functions/${name}.mjs`)
          if (code === undefined) throw refusal('no-bundle')
          const credential = credentialIn(code)
          if (credential !== undefined) {
            throw new Error(`the function "${name}" holds ${credential} in its code, which a copy of the app would carry along; `
              + 'store it with set_secret and read it from process.env')
          }
          const deployed = await deps.databases.deployFunction(owner, siteId, name, code)
          return `The function "${deployed.name}" is live at ${deployed.url} (${String(deployed.size)} bytes). `
            + `Pages call it with db.functions.invoke('${deployed.name}', { body }); other services, such as a `
            + 'payment provider\'s webhook, call that address directly.'
        }
        case 'delete_function': {
          const name = functionName(args.function)
          const removed = await deps.databases.removeFunction(owner, siteId, name)
          return removed ? `The function "${name}" is removed.` : `The app has no function "${name}".`
        }
        case 'function_logs': {
          const calls = await deps.databases.functionCalls(owner, siteId, functionName(args.function))
          return calls.length === 0 ? 'The function has not been called in the last 7 days.' : JSON.stringify(calls, null, 2)
        }
        case 'schedule_function': {
          const name = functionName(args.function)
          const schedule = await deps.databases.schedule(owner, siteId, name, args.cron ?? '', args.timeZone ?? '')
          return `The function "${name}" now ${scheduleText(schedule)}, with every computer off. See its runs with function_logs.`
        }
        case 'unschedule_function': {
          const name = functionName(args.function)
          const removed = await deps.databases.unschedule(owner, siteId, name)
          return removed ? `The function "${name}" no longer runs by itself; calls still run it.` : `The function "${name}" does not run by itself.`
        }
        case 'ai_limits': {
          const limits = { ...limitOf('questions', args.questions), ...limitOf('pictures', args.pictures) }
          const { limits: most, today } = await deps.databases.aiUsage(owner, siteId, limits)
          return `In a day the app may ask ${String(most.questions)} questions and have ${String(most.pictures)} pictures made, paid by its owner. `
            + `Today it asked ${String(today.questions)} and had ${String(today.pictures)} made.`
        }
        case 'set_secret': {
          const secret = typeof args.secret === 'string' ? args.secret.trim() : ''
          if (typeof args.value !== 'string' || args.value === '') throw new Error('set_secret needs the secret\'s value')
          await deps.databases.setSecret(owner, siteId, secret, args.value)
          return `The secret ${secret} is stored. The app's functions read it as process.env.${secret}; its value is not shown again.`
        }
        case 'delete_secret': {
          const secret = typeof args.secret === 'string' ? args.secret.trim() : ''
          const removed = await deps.databases.removeSecret(owner, siteId, secret)
          return removed ? `The secret ${secret} is removed.` : `The app has no secret ${secret}.`
        }
        default:
          return assertNever(args.action)
      }
    },
  }))
}

/**
 * The SQL that calls a database function for the person who wrote. The person's number goes into the function's
 * `sender` argument, so a function without one cannot be called this way, and nothing the model gives can change it.
 * @param name - the function's name.
 * @param values - the other arguments by name.
 * @param phone - the person's number.
 * @returns one statement.
 * @throws {Error} for a malformed name, a value that is not text, a number, a boolean or null, or a given `sender`.
 */
export function senderCall(name: unknown, values: unknown, phone: string): string {
  const plain = /^[a-z_][a-z0-9_]{0,62}$/
  if (typeof name !== 'string' || !plain.test(name)) throw new Error('name the database function with lowercase letters, digits and _, such as "whatsapp_visits"')
  const quoted = (value: string): string => `'${value.replaceAll("'", "''")}'`
  const given = typeof values === 'object' && values !== null ? Object.entries(values) : []
  const passed = given.map(([argument, value]: [string, unknown]) => {
    if (!plain.test(argument) || argument === 'sender') throw new Error(`"${argument}" is not an argument you can give; Æven fills in sender`)
    if (value === null) return `"${argument}" => null`
    if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') throw new Error(`give "${argument}" as text, a number, true, false or null`)
    return `"${argument}" => ${quoted(String(value))}`
  })
  return `select * from public."${name}"(${[`"sender" => ${quoted(phone)}`, ...passed].join(', ')})`
}

/**
 * The SQL an `sql` call runs: its `sql` argument, or the text of the file its `file` argument names inside the app's
 * folder.
 * @param args - the call's `sql` and `file` arguments.
 * @param read - reads a file inside the app's folder; undefined when it holds none.
 * @returns the statements.
 * @throws {Error} for both or neither argument, a path that leaves the folder, a missing file, or empty SQL.
 */
async function sqlOf(
  args: { readonly sql?: unknown; readonly file?: unknown },
  read: (path: string) => Promise<string | undefined>,
): Promise<string> {
  const file = typeof args.file === 'string' ? args.file.trim() : ''
  if (file === '') {
    if (typeof args.sql !== 'string' || args.sql.trim() === '') throw refusal('invalid-sql')
    return args.sql
  }
  if (typeof args.sql === 'string' && args.sql.trim() !== '') throw new Error('give the statements in `sql` or in `file`, not both')
  const parts = file.replaceAll('\\', '/').split('/')
  if (file.startsWith('/') || /^[a-z]:/i.test(file) || parts.some(part => part === '..')) {
    throw new Error('name the file by its path inside the app\'s folder, such as ".aeven/copy/structure.sql"')
  }
  const text = await read(parts.filter(part => part !== '' && part !== '.').join('/'))
  if (text === undefined) throw new Error(`the app's folder has no file "${file}"`)
  if (text.trim() === '') throw refusal('invalid-sql')
  return text
}

/**
 * The function name the model gave, checked before it reaches a path or an address.
 * @param value - the `function` argument.
 * @returns the name.
 * @throws {Error} for a missing or malformed name.
 */
function functionName(value: unknown): string {
  if (typeof value !== 'string' || !FUNCTION_NAME.test(value)) {
    throw new Error('name the function with lowercase letters, digits and -, starting with a letter, such as "book-slot"')
  }
  return value
}

/** The last segment of a path, as a default app name. */
function lastSegment(path: string): string {
  const parts = path.replaceAll('\\', '/').split('/').filter(part => part !== '')
  return parts[parts.length - 1] ?? 'App'
}
