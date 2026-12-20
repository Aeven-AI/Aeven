/**
 * Pages and Keynote files made on a Mac of the account for a conversation that runs on another device, such as Aeven
 * Cloud, which has neither app.
 *
 * The account's `mac-export` synced document carries three maps. A Mac with `exporter` set lists itself in `exporters`
 * with the formats whose app is installed, while the user allows it in this device's `mac-export` settings. Another
 * device asks one present Mac by writing an entry to `requests`: the page to export, as a path inside the account's
 * Aeven folder, and the digest of the content it sent. The Mac waits until that content arrives through file sync,
 * runs the shipped CV or slides exporter on it, and writes `done` with the made file's path and digest, or `failed`
 * with the reason, to `results`. The requesting device then waits until that file arrives and removes both entries.
 * A Mac runs one export at a time, only for requests addressed to it, only on pages inside the Aeven folder, and only
 * the fixed exporter of the requested format: a request names no command.
 *
 * @module @aeven/mac-export
 */

import { createHash, randomUUID } from 'node:crypto'
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { readdir, readFile, stat } from 'node:fs/promises'
import { basename, dirname, extname, isAbsolute, join, relative, sep } from 'node:path'
import { Service, type Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { Map as YMap, Transaction, YMapEvent } from 'yjs'
import { brandString } from '@aeven/brand'
import { SHIPPED_PRESET_ROOT } from '@aeven/agent-presets'
import { aevenFolderId } from '@aeven/aeven-folder-sync'
import { accountNow, type SyncDocument } from '@aeven/sync'
import type {} from '@aeven/file-sync'
import type {} from '@aeven/session-handoff'
import type { SettingsScope } from '@aeven/settings'
import { MAX_TIMER_DELAY_MS } from '@aeven/timeout'
import type {
  MacExporterEntry, MacExportFormat, MacExportOutcome, MacExportRequestEntry, MacExportRequestId, MacExportResultEntry,
} from './types.ts'

export type * from './types.ts'

const DOCUMENT = 'mac-export'

/** This device's settings namespace for whether it takes requests from the account's other devices. */
export const MAC_EXPORT_SETTINGS_NAMESPACE = 'mac-export'

/** This device's `mac-export` settings. */
export interface MacExportSettings {
  /** Whether this Mac makes Pages and Keynote files that the account's other devices ask for (default true). */
  allowRequests: boolean
}

const SettingsSchema: z<MacExportSettings> = z.object({
  allowRequests: z.boolean().default(true),
})

/** What making one format takes on a Mac: the shipped skill whose exporter makes it, its format argument, and the app. */
interface FormatSpec {
  /** The aeven preset skill whose `scripts/export.mjs` makes the format. */
  skill: string
  /** The exporter's format argument. */
  argument: string
  /** The made file's extension. */
  extension: string
  /** The app's bundle identifier, which Spotlight finds when the app is installed. */
  bundleId: string
}

/** The formats and how each is made. */
export const MAC_EXPORT_FORMATS: Readonly<Record<MacExportFormat, FormatSpec>> = {
  pages: { skill: 'cv', argument: 'pages', extension: '.pages', bundleId: 'com.apple.Pages' },
  keynote: { skill: 'slides', argument: 'key', extension: '.key', bundleId: 'com.apple.iWork.Keynote' },
}

/** Plugin configuration. Invalid values fail plugin load. */
export interface Config {
  /**
   * Whether this device makes files for the account's other devices (default false). Only a Mac makes them, and only
   * the formats whose app is installed.
   */
  exporter: boolean
  /** The exporter script of each format; omitted, the shipped CV and slides skills' `scripts/export.mjs`. */
  scripts?: Partial<Record<MacExportFormat, string>>
  /** Most milliseconds one export may take on this Mac, waiting for the page to arrive included. */
  exportMs: number
  /** Most milliseconds a requesting device waits for the Mac's answer. */
  answerMs: number
  /** Most milliseconds a requesting device waits for the made file to arrive after the answer. */
  arriveMs: number
}

const timeout = (fallback: number) => z.natural().min(1).max(MAX_TIMER_DELAY_MS).default(fallback)

/**
 * The exporter script of a format: the configured one, or the shipped skill's exporter.
 * @param config - validated configuration.
 * @param format - the format.
 * @returns the script's absolute path.
 */
export function exporterScript(config: Config, format: MacExportFormat): string {
  return config.scripts?.[format] ?? join(SHIPPED_PRESET_ROOT, 'aeven', 'skills', MAC_EXPORT_FORMATS[format].skill, 'scripts', 'export.mjs')
}

/**
 * The SHA-256 hex digest of a file's content.
 * @param path - the file.
 * @returns the digest, or undefined when the file cannot be read.
 */
async function digestOf(path: string): Promise<string | undefined> {
  try {
    return createHash('sha256').update(await readFile(path)).digest('hex')
  } catch {
    // Missing or unreadable, such as a file still arriving: the caller waits for the next file-sync status change.
    return undefined
  }
}

/**
 * The files with one extension in a directory, with their modification times.
 * @param dir - the directory.
 * @param extension - the extension, with its dot.
 * @returns modification time by file name; empty when the directory cannot be listed.
 */
async function filesWith(dir: string, extension: string): Promise<Map<string, number>> {
  const found = new Map<string, number>()
  let names: string[]
  try {
    names = await readdir(dir)
  } catch {
    // A folder that is gone holds no file: the export reports that it made none.
    return found
  }
  for (const name of names) {
    if (extname(name).toLowerCase() !== extension) continue
    const info = await stat(join(dir, name)).catch(() => undefined)
    if (info !== undefined) found.set(name, info.mtimeMs)
  }
  return found
}

/** One account's open document and its maps. */
interface OpenDocument {
  handle: SyncDocument
  exporters: YMap<MacExporterEntry>
  requests: YMap<MacExportRequestEntry>
  results: YMap<MacExportResultEntry>
}

/** Pages and Keynote files that a Mac of the account makes for the account's other devices. */
export class MacExport extends Service {
  /** Deployment configuration; see {@link Config}. */
  static Config: z<Partial<Config>, Config> = z.object({
    exporter: z.boolean().default(false),
    scripts: z.object({ pages: z.string(), keynote: z.string() }),
    exportMs: timeout(300_000),
    answerMs: timeout(360_000),
    arriveMs: timeout(120_000),
  })

  private readonly documents = new Map<string, Promise<OpenDocument | undefined>>()
  /** Each running export on this Mac by request id, with the process to stop when its request is withdrawn. */
  private readonly running = new Map<string, { child?: ChildProcess; stopped: boolean }>()
  /** Exports on this Mac run one at a time, in arrival order. */
  private queue: Promise<void> = Promise.resolve()
  /** The formats whose app is installed on this Mac, found once. */
  private installed: Promise<MacExportFormat[]> | undefined
  private settingsScope: SettingsScope<MacExportSettings> | undefined

  /**
   * @param ctx - Host context; `sync`, `sessionHandoff`, `aevenFolder`, `fileSync`, and `settings` are read optionally.
   * @param config - validated configuration.
   */
  constructor(ctx: Context, private readonly config: Config) {
    super(ctx, 'macExport')
    ctx.on('sync/status', (owner) => { void this.attach(owner) })
    ctx.on('sync/reset', (owner) => { void this.close(owner) })
    if (this.exports()) {
      ctx.inject(['settings'], (scoped) => {
        const scope = scoped.settings.register(MAC_EXPORT_SETTINGS_NAMESPACE, SettingsSchema)
        this.settingsScope = scope
        const stop = scope.watch(() => { void this.publishAll() })
        void this.publishAll()
        scoped.effect(() => () => {
          stop()
          this.settingsScope = undefined
        }, 'mac-export: settings')
      })
    }
    ctx.effect(() => async () => {
      for (const run of this.running.values()) {
        run.stopped = true
        run.child?.kill('SIGTERM')
      }
      this.running.clear()
      for (const owner of [...this.documents.keys()]) await this.close(owner)
    }, 'mac-export: documents and exports')
  }

  /**
   * Have a present Mac of the account make a Pages or Keynote file from a page, and wait until the file is here.
   * @param owner - the account.
   * @param format - the format to make.
   * @param source - absolute path of the page on this device, inside the account's Aeven folder.
   * @param signal - ends the wait; the request is withdrawn.
   * @returns how it ended; the made file sits beside the page.
   * @throws when the page is not inside the account's Aeven folder or cannot be read.
   */
  async make(owner: string, format: MacExportFormat, source: string, signal: AbortSignal): Promise<MacExportOutcome> {
    const folder = await this.ctx.get('aevenFolder')?.folderOf(owner)
    const inside = folder === undefined ? undefined : relative(folder, source)
    if (inside === undefined || inside === '' || inside.startsWith('..') || isAbsolute(inside)) {
      throw new Error(`${source} is not inside the account's Aeven folder, which the Mac receives`)
    }
    const digest = await digestOf(source)
    if (digest === undefined) throw new Error(`cannot read ${source}`)
    const devices = this.ctx.get('sessionHandoff')?.devicesOf(owner)
    const document = await this.attach(owner)
    if (devices === undefined || document === undefined) return { kind: 'no-mac' }
    const mac = devices.desktops.find(desktop =>
      desktop.present && document.exporters.get(desktop.device)?.formats.includes(format) === true)
    if (mac === undefined) return { kind: 'no-mac' }
    const macName = mac.name === '' ? 'the Mac' : mac.name
    const before = await filesWith(dirname(source), MAC_EXPORT_FORMATS[format].extension)
    // The Mac exports only the content sent now, so the page leaves at once instead of at the next periodic scan.
    await this.ctx.get('fileSync')?.scan(aevenFolderId(owner), [inside.split(sep).join('/')]).catch(() => undefined)
    const id = brandString<MacExportRequestId>(randomUUID())
    document.requests.set(id, { format, source, digest, to: mac.device, from: devices.device, at: accountNow() })
    try {
      const result = await this.answer(document, id, AbortSignal.any([signal, AbortSignal.timeout(this.config.answerMs)]))
      signal.throwIfAborted()
      if (result === undefined) return { kind: 'timeout', stage: 'answer', mac: macName }
      if (result.state === 'failed') return { kind: 'failed', message: result.message ?? 'the export failed', mac: macName }
      const local = result.output === undefined ? undefined : await this.ctx.get('aevenFolder')?.localPath(owner, result.output)
      if (local === undefined || result.digest === undefined) return { kind: 'failed', message: 'the Mac reported a file outside the Aeven folder', mac: macName }
      const arrived = await this.arrival(owner, local, result.digest, AbortSignal.any([signal, AbortSignal.timeout(this.config.arriveMs)]))
      signal.throwIfAborted()
      if (!arrived) return { kind: 'timeout', stage: 'arrival', mac: macName }
      return { kind: 'made', path: local, created: !before.has(basename(local)), mac: macName }
    } finally {
      document.handle.doc.transact(() => {
        document.requests.delete(id)
        document.results.delete(id)
      })
    }
  }

  /** Whether this device makes files for others: configured to, and a Mac. */
  private exports(): boolean {
    return this.config.exporter && process.platform === 'darwin'
  }

  /**
   * Open the account's document once this device syncs it; on an exporting Mac, list this Mac and take requests.
   * @param owner - the account.
   * @returns the open document, or undefined while sync does not serve the account.
   */
  private attach(owner: string): Promise<OpenDocument | undefined> {
    const existing = this.documents.get(owner)
    if (existing !== undefined) return existing
    const sync = this.ctx.get('sync')
    const state = sync?.status(owner).state
    if (sync === undefined || state === 'disabled' || state === 'starting') return Promise.resolve(undefined)
    const opening = sync.openDocument(owner, DOCUMENT).then((handle): OpenDocument => {
      const document: OpenDocument = {
        handle,
        exporters: handle.doc.getMap<MacExporterEntry>('exporters'),
        requests: handle.doc.getMap<MacExportRequestEntry>('requests'),
        results: handle.doc.getMap<MacExportResultEntry>('results'),
      }
      if (this.exports()) {
        const onRequests = (event: YMapEvent<MacExportRequestEntry>, _transaction: Transaction): void => {
          this.take(owner, document, event.keysChanged)
        }
        document.requests.observe(onRequests)
        this.take(owner, document, document.requests.keys())
        void this.publish(owner, document)
      }
      return document
    }).catch((error: unknown) => {
      this.warn(`opening the account's mac-export document failed: ${String(error)}`)
      this.documents.delete(owner)
      return undefined
    })
    this.documents.set(owner, opening)
    return opening
  }

  private async close(owner: string): Promise<void> {
    const opening = this.documents.get(owner)
    this.documents.delete(owner)
    ;(await opening)?.handle.close()
  }

  /** List or unlist this Mac in every open account's `exporters`, after a settings change. */
  private async publishAll(): Promise<void> {
    for (const [owner, opening] of this.documents) {
      const document = await opening
      if (document !== undefined) await this.publish(owner, document)
    }
  }

  /**
   * List this Mac in the account's `exporters` with the formats it makes now, or remove its entry when it makes none.
   * @param owner - the account.
   * @param document - the account's open document.
   */
  private async publish(owner: string, document: OpenDocument): Promise<void> {
    const me = this.ctx.get('sessionHandoff')?.devicesOf(owner)?.device
    if (me === undefined) return
    const formats = this.allowed() ? await this.installedFormats() : []
    const current = document.exporters.get(me)
    if (formats.length === 0) {
      if (current !== undefined) document.exporters.delete(me)
      return
    }
    if (JSON.stringify(current?.formats) !== JSON.stringify(formats)) document.exporters.set(me, { formats, at: accountNow() })
  }

  /** Whether the user allows requests from other devices; true until settings say otherwise. */
  private allowed(): boolean {
    return this.settingsScope?.get().allowRequests ?? true
  }

  /** The formats whose app Spotlight finds on this Mac, looked up once. */
  private installedFormats(): Promise<MacExportFormat[]> {
    const find = (format: MacExportFormat): Promise<MacExportFormat | undefined> => new Promise((resolve) => {
      execFile('mdfind', [`kMDItemCFBundleIdentifier == "${MAC_EXPORT_FORMATS[format].bundleId}"`], { timeout: 10_000 }, (error, stdout) => {
        resolve(error === null && stdout.trim() !== '' ? format : undefined)
      })
    })
    this.installed ??= Promise.all((Object.keys(MAC_EXPORT_FORMATS) as MacExportFormat[]).map(find))
      .then(found => found.filter((format): format is MacExportFormat => format !== undefined))
    return this.installed
  }

  /**
   * Queue the requests addressed to this Mac that have no answer yet, and stop the exports whose request was withdrawn.
   * @param owner - the account.
   * @param document - the account's open document.
   * @param keys - the request ids that changed.
   */
  private take(owner: string, document: OpenDocument, keys: Iterable<string>): void {
    const me = this.ctx.get('sessionHandoff')?.devicesOf(owner)?.device
    if (me === undefined) return
    for (const id of keys) {
      const entry = document.requests.get(id)
      const run = this.running.get(id)
      if (entry === undefined) {
        if (run !== undefined) {
          run.stopped = true
          run.child?.kill('SIGTERM')
        }
        continue
      }
      // A request older than any requester still waits for is left to the device that wrote it, which removes it.
      if (entry.to !== me || run !== undefined || document.results.has(id) || accountNow() - entry.at > this.config.answerMs) continue
      const slot: { child?: ChildProcess; stopped: boolean } = { stopped: false }
      this.running.set(id, slot)
      this.queue = this.queue.then(async () => {
        const result = slot.stopped ? undefined : await this.run(owner, entry, slot)
        this.running.delete(id)
        if (result !== undefined && document.requests.has(id)) document.results.set(id, result)
      }).catch((error: unknown) => { this.warn(`an export failed: ${String(error)}`) })
    }
  }

  /**
   * Make one requested file on this Mac.
   * @param owner - the account.
   * @param entry - the request.
   * @param slot - the run's stop flag, which also receives its process.
   * @returns the answer, or undefined when the request was withdrawn meanwhile.
   */
  private async run(
    owner: string, entry: MacExportRequestEntry, slot: { child?: ChildProcess; stopped: boolean },
  ): Promise<MacExportResultEntry | undefined> {
    const failed = (message: string): MacExportResultEntry => ({ state: 'failed', message, at: accountNow() })
    const spec = MAC_EXPORT_FORMATS[entry.format]
    if (!this.allowed()) return failed('making Pages and Keynote files for other devices is switched off on this Mac')
    if (!(await this.installedFormats()).includes(entry.format)) return failed(`${entry.format === 'pages' ? 'Pages' : 'Keynote'} is not installed on this Mac`)
    const page = await this.ctx.get('aevenFolder')?.localPath(owner, entry.source)
    if (page === undefined || extname(page).toLowerCase() !== '.html') return failed('the page is not an HTML file inside the Aeven folder')
    const deadline = AbortSignal.timeout(this.config.exportMs)
    if (!(await this.arrival(owner, page, entry.digest, deadline))) {
      return slot.stopped ? undefined : failed('the page did not arrive on this Mac through file sync in time')
    }
    const dir = dirname(page)
    const before = await filesWith(dir, spec.extension)
    const { code, stderr } = await new Promise<{ code: number | null; stderr: string }>((resolve) => {
      // The Host's own runtime runs the exporter; inside Electron it runs as plain Node.
      const child = spawn(process.execPath, [exporterScript(this.config, entry.format), page, dir, spec.argument], {
        cwd: dir,
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
        stdio: ['ignore', 'ignore', 'pipe'],
      })
      slot.child = child
      let tail = ''
      child.stderr.setEncoding('utf8')
      child.stderr.on('data', (chunk: string) => { tail = (tail + chunk).slice(-4_000) })
      const stop = (): void => { child.kill('SIGTERM') }
      deadline.addEventListener('abort', stop, { once: true })
      child.on('error', (error) => { resolve({ code: null, stderr: error.message }) })
      child.on('close', (exit) => {
        deadline.removeEventListener('abort', stop)
        resolve({ code: exit, stderr: tail })
      })
    })
    if (slot.stopped) return undefined
    const after = await filesWith(dir, spec.extension)
    const made = [...after].find(([name, mtime]) => before.get(name) !== mtime)?.[0]
    if (made === undefined) {
      const reason = stderr.trim().split('\n').filter(line => line.trim() !== '').at(-1)
      return failed(deadline.aborted ? 'the export took too long on this Mac' : reason ?? `the exporter ended with exit ${String(code)}`)
    }
    const output = join(dir, made)
    const digest = await digestOf(output)
    if (digest === undefined) return failed(`cannot read the made file ${made}`)
    const folder = await this.ctx.get('aevenFolder')?.folderOf(owner)
    if (folder !== undefined) {
      await this.ctx.get('fileSync')?.scan(aevenFolderId(owner), [relative(folder, output).split(sep).join('/')]).catch(() => undefined)
    }
    return { state: 'done', output, digest, at: accountNow() }
  }

  /**
   * Wait for a request's answer.
   * @param document - the account's open document.
   * @param id - the request.
   * @param signal - ends the wait.
   * @returns the answer, or undefined when the wait ended first.
   */
  private answer(document: OpenDocument, id: string, signal: AbortSignal): Promise<MacExportResultEntry | undefined> {
    return new Promise((resolve) => {
      const done = (value: MacExportResultEntry | undefined): void => {
        document.results.unobserve(onResults)
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      }
      const onResults = (event: YMapEvent<MacExportResultEntry>): void => {
        if (event.keysChanged.has(id) && document.results.has(id)) done(document.results.get(id))
      }
      const onAbort = (): void => { done(undefined) }
      document.results.observe(onResults)
      signal.addEventListener('abort', onAbort, { once: true })
      if (document.results.has(id)) done(document.results.get(id))
      else if (signal.aborted) done(undefined)
    })
  }

  /**
   * Wait until a file inside the account's Aeven folder holds the given content on this device, pulling it first.
   * @param owner - the account.
   * @param path - the file's absolute path here.
   * @param digest - SHA-256 hex digest of the expected content.
   * @param signal - ends the wait.
   * @returns whether the content arrived.
   */
  private async arrival(owner: string, path: string, digest: string, signal: AbortSignal): Promise<boolean> {
    if (existsSync(path) && await digestOf(path) === digest) return true
    const id = aevenFolderId(owner)
    const fileSync = this.ctx.get('fileSync')
    const folder = await this.ctx.get('aevenFolder')?.folderOf(owner)
    if (fileSync === undefined || folder === undefined) return false
    await fileSync.prioritize(id, relative(folder, path).split(sep).join('/')).catch(() => false)
    return new Promise((resolve) => {
      let settled = false
      // Checks run one after another, so each file-sync change reads the file after the previous read ended.
      let checks: Promise<void> = Promise.resolve()
      const finish = (value: boolean): void => {
        if (settled) return
        settled = true
        dispose()
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      }
      const check = (): void => {
        checks = checks.then(async () => {
          if (!settled && await digestOf(path) === digest) finish(true)
        })
      }
      const dispose = this.ctx.on('file-sync/folder', (changed) => { if (changed === id) check() })
      const onAbort = (): void => { finish(false) }
      signal.addEventListener('abort', onAbort, { once: true })
      if (signal.aborted) finish(false)
      else check()
    })
  }

  private warn(message: string): void {
    this.ctx.logger('mac-export').warn(message)
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    macExport: MacExport
  }
}

export default MacExport
