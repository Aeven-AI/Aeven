/**
 * The apps inside a copied project folder. An app made with Æven's cloud backend holds its database's public reference
 * in the `VITE_AEVEN_DB_KEY` line of its folder's `.env`, or in an `EXPO_PUBLIC_AEVEN_DB_KEY` line. A copy carries,
 * next to that `.env`, what the recipient's Æven needs to give the copy a backend of its own: the database's structure
 * without rows, the names of the server functions to redeploy and of the secrets whose values the recipient sets, and
 * the times some functions ran at. The copy's `.env` loses the sender's database lines, so the copied app never reads
 * or writes the sender's database.
 *
 * A transfer moves the app's site and database to the recipient's account instead: its `.env` stays, and
 * {@link TRANSFER_FOLDER} next to it tells the recipient's Æven to take the site over, under its name, with the
 * secrets whose values the transfer cleared.
 *
 * The file names under {@link COPY_FOLDER} and {@link TRANSFER_FOLDER} are read by the web-apps skill's instructions,
 * which tell the recipient's Æven how to set the app up.
 * @module @aeven/host-project-offer/app-copy
 */

/**
 * Folder, inside an app's folder, that holds the app's build. A build bakes in the `.env` it was made with, so an app
 * whose `.env` loses its database lines travels without it, and the recipient's Æven builds it again.
 */
const BUILD_FOLDER = 'dist'

/**
 * The build folder of an app.
 * @param folder - the app's folder, by relative path with `/`; `''` at the project's root.
 * @returns the build folder's relative path.
 */
export function buildFolderOf(folder: string): string {
  return folder === '' ? BUILD_FOLDER : `${folder}/${BUILD_FOLDER}`
}

/** Folder, inside an app's folder, that holds what a copy needs to get its own backend. */
export const COPY_FOLDER = '.aeven/copy'

/** File, inside {@link COPY_FOLDER}, holding the SQL that recreates the database's structure without rows. */
export const STRUCTURE_FILE = 'structure.sql'

/** File, inside {@link COPY_FOLDER}, naming the functions to redeploy and the secrets to set, as JSON. */
export const APP_FILE = 'app.json'

/** Folder, inside an app's folder, that tells the recipient's Æven to take over a transferred app's site. */
export const TRANSFER_FOLDER = '.aeven/transfer'

/**
 * The `.env` lines an app's pages read its database from; they name the sender's database. A phone app's
 * `EXPO_PUBLIC_AEVEN_` lines that only point at a `VITE_AEVEN_` line name nothing, so they stay: the recipient's app
 * reads its own database through them.
 */
const DATABASE_LINE = new RegExp(String.raw`^\s*(?:export\s+)?(?:VITE_AEVEN_\w*\s*=`
  + String.raw`|EXPO_PUBLIC_AEVEN_\w*\s*=(?!\s*["']?\$\{?VITE_AEVEN_\w*\}?["']?\s*$))`)

/** The database reference in an `.env`'s key line. */
const KEY_LINE = /^\s*(?:export\s+)?(?:VITE|EXPO_PUBLIC)_AEVEN_DB_KEY\s*=\s*["']?([a-z0-9]+)["']?\s*$/m

/** What the Aeven API answers for a copy of one app. */
export interface AppCopySource {
  /** The SQL that recreates the database's structure without rows. */
  readonly sql: string
  /** The server functions, by name. */
  readonly functions: readonly string[]
  /** The secrets the functions read, by name. */
  readonly secrets: readonly string[]
  /** The functions that run by themselves, and when. A copy starts with none of them running. */
  readonly schedules: readonly AppSchedule[]
}

/** When one server function runs by itself. */
export interface AppSchedule {
  /** The function's name. */
  readonly function: string
  /** Five cron fields. */
  readonly cron: string
  /** The IANA time zone the fields are in. */
  readonly timeZone: string
}

/** What the Aeven API answers for a transfer of one app: the site that holds its database. */
export interface AppTransferSource {
  /** The site's identifier in the account directory. */
  readonly siteId: string
  /** The site's name, its address on the web. */
  readonly name: string
  /** The secrets the functions read, by name. */
  readonly secrets: readonly string[]
}

/**
 * The database reference an `.env` names.
 * @param env - the file's text.
 * @returns the reference, or undefined when the file names none.
 */
export function databaseReference(env: string): string | undefined {
  return KEY_LINE.exec(env)?.[1]
}

/**
 * Whether an `.env` names an Æven database.
 * @param env - the file's text.
 * @returns true when any line is one of the database lines.
 */
export function namesDatabase(env: string): boolean {
  return env.split(/\r?\n/).some(line => DATABASE_LINE.test(line))
}

/**
 * An `.env` without the lines that name the sender's database.
 * @param env - the file's text.
 * @returns the text with those lines left out.
 */
export function withoutDatabase(env: string): string {
  return env.split(/(?<=\n)/).filter(line => !DATABASE_LINE.test(line)).join('')
}

/**
 * The files a copy of one app adds next to its `.env`.
 * @param folder - the app's folder, relative to the project with `/`, empty for the project itself.
 * @param source - what the Aeven API answered for the app.
 * @returns each file's relative path and text.
 */
export function copyFiles(folder: string, source: AppCopySource): ReadonlyMap<string, string> {
  const base = folder === '' ? COPY_FOLDER : `${folder}/${COPY_FOLDER}`
  const app = { functions: [...source.functions], secrets: [...source.secrets], schedules: [...source.schedules] }
  return new Map([
    [`${base}/${STRUCTURE_FILE}`, source.sql],
    [`${base}/${APP_FILE}`, `${JSON.stringify(app, null, 2)}\n`],
  ])
}

/**
 * The file a transfer of one app adds next to its `.env`.
 * @param folder - the app's folder, relative to the project with `/`, empty for the project itself.
 * @param source - what the Aeven API answered for the app.
 * @returns the file's relative path and text: the site's name and the secret names, as JSON.
 */
export function transferFiles(folder: string, source: AppTransferSource): ReadonlyMap<string, string> {
  const base = folder === '' ? TRANSFER_FOLDER : `${folder}/${TRANSFER_FOLDER}`
  const app = { name: source.name, secrets: [...source.secrets] }
  return new Map([[`${base}/${APP_FILE}`, `${JSON.stringify(app, null, 2)}\n`]])
}
