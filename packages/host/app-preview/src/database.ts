/**
 * The model-facing `app_database` tool: an app's own PostgreSQL database in Aeven Cloud, through the Aeven API's
 * `/api/app-databases` routes, with Aeven sign-in for the app's readers.
 *
 * A database belongs to one app site: the folder's site in the conversation, filed in the account directory under the
 * site's id. Turning it on answers the public values the app's pages use with supabase-js: the database address, the
 * key, which is the database's public reference, and the sign-in page. SQL runs as the database's owner role in one
 * transaction; a statement that can delete data waits for the user's approval first. Every call carries the
 * conversation owner's own Aeven access token.
 * @module
 */
import type { Context } from '@deepseek-ai/cordis'
import type { Session } from '@aeven/session'
import { defineTool } from '@aeven/tools'
import type {} from '@aeven/user-approval'
import { assertNever } from '@aeven/util-values'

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

/** Explanations for the refusals the API states by name. */
const REFUSALS: Readonly<Record<string, string>> = {
  'signed-out': 'The user is not signed in to Aeven on this device, so the database cannot be reached.',
  'not-found': 'This app has no site in the account; open its preview once, then try again.',
  'no-database': 'This app has no database yet; turn it on with action "enable" first.',
  'invalid-name': 'The app name must be 1 to 80 characters.',
  'too-many-databases': 'The account holds as many app databases as it may.',
  'app-databases-unavailable': 'App databases are not available right now.',
  'invalid-sql': 'Send the SQL as a non-empty string.',
  'sql-too-large': 'The SQL is too large for one call; split it into several migrations.',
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

  /** Send one JSON request with the account's token; throws {@link AppDatabaseError} for a refusal. */
  private async call(account: string, method: string, path: string, body?: unknown): Promise<Readonly<Record<string, unknown>>> {
    const token = await this.options.sessionToken(account)
    if (token === undefined || token === '') throw refusal('signed-out')
    const headers: Record<string, string> = { Authorization: `Bearer ${token}`, Accept: 'application/json' }
    const init: RequestInit = { method, headers, signal: AbortSignal.timeout(this.options.timeoutMs), redirect: 'error' }
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json'
      init.body = JSON.stringify(body)
    }
    const response = await fetch(`${this.options.apiUrl.replace(/\/+$/, '')}/api/app-databases${path}`, init)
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
 * Whether SQL can delete data or take access away: a statement that drops, truncates, deletes, or revokes.
 * Comments and quoted text are left out of the check, so a word inside a string literal does not count.
 * @param sql - the statements.
 * @returns true when the user approves the call before it runs.
 */
export function deletesData(sql: string): boolean {
  const code = sql
    .replace(/--[^\n]*/g, ' ')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/'(?:[^']|'')*'/g, "''")
    .replace(/\$([A-Za-z_]*)\$[\s\S]*?\$\1\$/g, ' ')
  return /\b(?:drop|truncate|delete|revoke)\b/i.test(code)
}

/** Where a conversation's relative paths start, and the roots its sites' folders are stated against. */
export interface FolderBases {
  /** The directory a relative path the model writes starts from. */
  readonly cwd: string | undefined
  /** The conversation's workspace root, then any other absolute root its paths may begin with. */
  readonly roots: readonly (string | undefined)[]
}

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
  const absolute = named.startsWith('/') || /^[A-Za-z]:\//.test(named)
  const joined = absolute || bases.cwd === undefined ? named : `${forward(bases.cwd)}/${named}`
  const parts: string[] = []
  for (const part of joined.split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..') {
      if (parts.pop() === undefined) throw new Error(`the app folder "${app}" climbs above the filesystem root`)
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
}

/** An app folder's site: its id in the account directory, its name, and the account that owns it. */
export interface AppSite {
  readonly siteId: string
  readonly name: string
  readonly owner: string | undefined
}

/** The actions the tool takes. */
const ACTIONS = ['enable', 'status', 'schema', 'sql'] as const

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
      + '"sql" runs migrations and queries as the database owner in one transaction; "schema" lists tables, columns, '
      + 'row-level security and policies; "status" answers the values again. Every new table starts with row-level '
      + 'security on and no policy, so pages can read or write it only after a policy allows it. SQL that drops, '
      + 'truncates, deletes or revokes asks the user first.',
    parameters: {
      action: {
        type: 'string' as const,
        required: true,
        enum: [...ACTIONS],
        description: 'What to do: "enable", "status", "schema", or "sql".',
      },
      app: {
        type: 'string' as const,
        required: true,
        description: 'The app\'s folder: the folder holding its package.json or index.html.',
      },
      name: {
        type: 'string' as const,
        description: 'For "enable": the app\'s name, shown to users on the sign-in page. Defaults to the folder name.',
      },
      sql: {
        type: 'string' as const,
        description: 'For "sql": one or more PostgreSQL statements, run together in one transaction.',
      },
    },
    output: {
      schema: { type: 'string' },
      render: (_args: unknown, value: string) => [{ type: 'text' as const, text: value }],
    },
    async execute(args, exec) {
      const agent = exec.agent
      if (agent === undefined) throw new Error('app_database needs a conversation to act for')
      const site = await deps.siteOf(agent.session, args.app)
      if (site.owner === undefined) throw refusal('signed-out')
      const owner = site.owner
      switch (args.action) {
        case 'enable': {
          const name = typeof args.name === 'string' && args.name.trim() !== '' ? args.name : lastSegment(args.app)
          const database = await deps.databases.enable(owner, site.siteId, name)
          return `The database is on. Put these lines in the app's .env file (they are public values, safe to ship):\n${envLines(database)}`
        }
        case 'status': {
          const database = await deps.databases.get(owner, site.siteId)
          return `The database of "${database.name}" is on. The app's .env lines:\n${envLines(database)}`
        }
        case 'schema':
          return JSON.stringify(await deps.databases.schema(owner, site.siteId), null, 2)
        case 'sql': {
          if (typeof args.sql !== 'string' || args.sql.trim() === '') throw refusal('invalid-sql')
          if (deletesData(args.sql)) {
            const outcome = await ctx.approval.request({
              agent,
              toolName: exec.name,
              callId: exec.callId,
              signal: exec.signal,
              reason: `Run SQL that can delete data in the database of the app "${site.name}"`,
            })
            if (outcome !== 'allowed-once') throw new Error(`the user did not approve this SQL (${outcome}); nothing was run`)
          }
          return JSON.stringify(await deps.databases.sql(owner, site.siteId, args.sql), null, 2)
        }
        default:
          return assertNever(args.action)
      }
    },
  }))
}

/** The last segment of a path, as a default app name. */
function lastSegment(path: string): string {
  const parts = path.replaceAll('\\', '/').split('/').filter(part => part !== '')
  return parts[parts.length - 1] ?? 'App'
}
