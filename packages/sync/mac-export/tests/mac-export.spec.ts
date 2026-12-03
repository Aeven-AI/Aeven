/**
 * Pages and Keynote files made on a Mac of the account for a conversation on another device: the requesting device
 * asks only a present Mac that lists the format, reports the Mac's answer, waits until the made file arrives, and
 * always withdraws its request; an exporting Mac lists itself while the user allows it and answers a request with the
 * file its exporter made beside the page.
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import * as Y from 'yjs'
import { aevenFolderId } from '@aeven/aeven-folder-sync'
import type {} from '@aeven/file-sync'
import type {} from '@aeven/sync'
import MacExport, { type MacExportRequestEntry, type MacExportResultEntry, type MacExporterEntry } from '@aeven/mac-export'
import { renderMacExportOutcome } from '@aeven/mac-export/tool'

const OWNER = 'account-1'
const MAC = 'mac-1'

const dirs: string[] = []
const contexts: Context[] = []
afterEach(async () => {
  for (const ctx of contexts.splice(0)) ctx.registry.delete(MacExport)
  await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
})

async function scratch(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'mac-export-'))
  dirs.push(dir)
  return dir
}

const digest = (text: string): string => createHash('sha256').update(text).digest('hex')

interface Device {
  /** This device's id. */
  device: string
  /** The account's other desktops as session handoff lists them. */
  desktops?: Array<{ device: string; name: string; present: boolean }>
  /** Whether it makes files for other devices. */
  exporter?: boolean
  /** The `mac-export` settings section this device's settings hold. */
  allowRequests?: boolean
  /** The exporter script for Pages. */
  pagesScript?: string
}

/** The service on one device whose sync is ready, sharing the account's `mac-export` document and Aeven folder. */
async function mount(doc: Y.Doc, folder: string, device: Device, timeouts: { answerMs?: number; arriveMs?: number } = {}) {
  const ctx = new Context()
  contexts.push(ctx)
  const inFolder = (path: string): string | undefined => relative(folder, path).startsWith('..') ? undefined : path
  ctx.provide('sync', {
    status: () => ({ state: 'ready', device: device.device }),
    openDocument: async () => ({ doc, close: () => {} }),
  })
  ctx.provide('sessionHandoff', { devicesOf: () => ({ device: device.device, desktops: device.desktops ?? [] }) })
  ctx.provide('aevenFolder', { folderOf: async () => folder, localPath: async (_owner: string, path: string) => inFolder(path) })
  const scans: string[][] = []
  ctx.provide('fileSync', {
    scan: async (_id: string, paths: string[]) => { scans.push(paths) },
    prioritize: async () => true,
  })
  const settings = { allowRequests: device.allowRequests ?? true }
  const watchers: Array<() => void> = []
  ctx.provide('settings', {
    register: () => ({ get: () => settings, watch: (listener: () => void) => { watchers.push(listener); return () => {} } }),
  })
  await ctx.plugin(MacExport, MacExport.Config({
    exporter: device.exporter ?? false,
    ...device.pagesScript === undefined ? {} : { scripts: { pages: device.pagesScript } },
    ...timeouts,
  }))
  ctx.emit('sync/status', OWNER)
  const service = ctx.get('macExport') as MacExport
  const allow = (allowed: boolean): void => {
    settings.allowRequests = allowed
    for (const watcher of watchers) watcher()
  }
  return { ctx, service, scans, allow }
}

/** The document's three maps. */
function maps(doc: Y.Doc) {
  return {
    exporters: doc.getMap<MacExporterEntry>('exporters'),
    requests: doc.getMap<MacExportRequestEntry>('requests'),
    results: doc.getMap<MacExportResultEntry>('results'),
  }
}

/** The cloud device, which asks the account's one Mac. */
const CLOUD: Device = { device: 'cloud', desktops: [{ device: MAC, name: 'Studio Mac', present: true }] }

/** A CV page inside the Aeven folder. */
async function page(folder: string, text = '<html>cv</html>'): Promise<string> {
  const path = join(folder, 'cv.html')
  await writeFile(path, text)
  return path
}

/** Answer the first request the Mac receives as the Mac would, once it is written. */
function answerAs(doc: Y.Doc, answer: (request: MacExportRequestEntry) => MacExportResultEntry | Promise<MacExportResultEntry>): void {
  const { requests, results } = maps(doc)
  const onRequests = (event: Y.YMapEvent<MacExportRequestEntry>): void => {
    for (const id of event.keysChanged as Set<string>) {
      const request = requests.get(id)
      if (request === undefined) continue
      requests.unobserve(onRequests)
      void Promise.resolve(answer(request)).then((result) => { results.set(id, result) })
    }
  }
  requests.observe(onRequests)
}

describe('requesting device', () => {
  it('reports no Mac, and asks none, when no present Mac lists the format', async () => {
    const folder = await scratch()
    const doc = new Y.Doc()
    maps(doc).exporters.set(MAC, { formats: ['keynote'], at: Date.now() })
    const { service } = await mount(doc, folder, CLOUD)
    expect(await service.make(OWNER, 'pages', await page(folder), new AbortController().signal)).toEqual({ kind: 'no-mac' })

    const away = new Y.Doc()
    maps(away).exporters.set(MAC, { formats: ['pages'], at: Date.now() })
    const offline = await mount(away, folder, { device: 'cloud', desktops: [{ device: MAC, name: 'Studio Mac', present: false }] })
    expect(await offline.service.make(OWNER, 'pages', join(folder, 'cv.html'), new AbortController().signal)).toEqual({ kind: 'no-mac' })
    expect(maps(doc).requests.size + maps(away).requests.size).toBe(0)
    expect(renderMacExportOutcome({ kind: 'no-mac' }, 'keynote')).toBe(
      'No Mac of the user with Keynote and the Æven desktop app is online, so no Keynote file was made. Hand over the other files and say in one line that the Keynote file needs their Mac with Æven running.',
    )
  })

  it('refuses a page outside the account\'s Aeven folder', async () => {
    const folder = await scratch()
    const outside = join(await scratch(), 'cv.html')
    await writeFile(outside, 'x')
    const { service } = await mount(new Y.Doc(), folder, CLOUD)
    await expect(service.make(OWNER, 'pages', outside, new AbortController().signal)).rejects.toThrow(/not inside the account's Aeven folder/)
  })

  it('sends the page, asks the Mac for that content, and hands back the made file once it is here', async () => {
    const folder = await scratch()
    const doc = new Y.Doc()
    maps(doc).exporters.set(MAC, { formats: ['pages'], at: Date.now() })
    const { service, scans } = await mount(doc, folder, CLOUD)
    const source = await page(folder)
    const output = join(folder, 'cv.pages')
    let asked: MacExportRequestEntry | undefined
    answerAs(doc, async (request) => {
      asked = request
      await writeFile(output, 'pages file')
      return { state: 'done', output, digest: digest('pages file'), at: Date.now() }
    })

    const outcome = await service.make(OWNER, 'pages', source, new AbortController().signal)

    expect(outcome).toEqual({ kind: 'made', path: output, created: true, mac: 'Studio Mac' })
    expect(asked).toMatchObject({ format: 'pages', source, digest: digest('<html>cv</html>'), to: MAC, from: 'cloud' })
    expect(scans).toContainEqual(['cv.html'])
    expect(maps(doc).requests.size + maps(doc).results.size).toBe(0)
    expect(renderMacExportOutcome(outcome, 'pages', 'cv.pages')).toBe('Studio Mac made cv.pages. Hand it over with the other files.')
  })

  it('reports a file that was there before as edited, after waiting for its new content to arrive', async () => {
    const folder = await scratch()
    const doc = new Y.Doc()
    maps(doc).exporters.set(MAC, { formats: ['pages'], at: Date.now() })
    const { ctx, service } = await mount(doc, folder, CLOUD)
    const source = await page(folder)
    const output = join(folder, 'cv.pages')
    await writeFile(output, 'old pages file')
    answerAs(doc, () => ({ state: 'done', output, digest: digest('new pages file'), at: Date.now() }))

    const making = service.make(OWNER, 'pages', source, new AbortController().signal)
    await vi.waitFor(() => { expect(maps(doc).results.size).toBe(1) })
    await writeFile(output, 'new pages file')
    ctx.emit('file-sync/folder', aevenFolderId(OWNER))

    expect(await making).toEqual({ kind: 'made', path: output, created: false, mac: 'Studio Mac' })
  })

  it('reports the Mac\'s reason when it made nothing', async () => {
    const folder = await scratch()
    const doc = new Y.Doc()
    maps(doc).exporters.set(MAC, { formats: ['pages'], at: Date.now() })
    const { service } = await mount(doc, folder, CLOUD)
    answerAs(doc, () => ({ state: 'failed', message: 'Pages is not installed on this Mac', at: Date.now() }))

    const outcome = await service.make(OWNER, 'pages', await page(folder), new AbortController().signal)

    expect(outcome).toEqual({ kind: 'failed', message: 'Pages is not installed on this Mac', mac: 'Studio Mac' })
    expect(maps(doc).requests.size + maps(doc).results.size).toBe(0)
  })

  it('stops waiting, and withdraws the request, when the Mac does not answer or its file does not arrive in time', async () => {
    const folder = await scratch()
    const silent = new Y.Doc()
    maps(silent).exporters.set(MAC, { formats: ['pages'], at: Date.now() })
    const { service } = await mount(silent, folder, CLOUD, { answerMs: 30 })
    expect(await service.make(OWNER, 'pages', await page(folder), new AbortController().signal))
      .toEqual({ kind: 'timeout', stage: 'answer', mac: 'Studio Mac' })
    expect(maps(silent).requests.size).toBe(0)

    const slow = new Y.Doc()
    maps(slow).exporters.set(MAC, { formats: ['pages'], at: Date.now() })
    const late = await mount(slow, folder, CLOUD, { arriveMs: 30 })
    answerAs(slow, () => ({ state: 'done', output: join(folder, 'cv.pages'), digest: digest('never'), at: Date.now() }))
    expect(await late.service.make(OWNER, 'pages', join(folder, 'cv.html'), new AbortController().signal))
      .toEqual({ kind: 'timeout', stage: 'arrival', mac: 'Studio Mac' })
    expect(maps(slow).requests.size + maps(slow).results.size).toBe(0)
  })

  it('withdraws the request when the turn is stopped', async () => {
    const folder = await scratch()
    const doc = new Y.Doc()
    maps(doc).exporters.set(MAC, { formats: ['pages'], at: Date.now() })
    const { service } = await mount(doc, folder, CLOUD)
    const stop = new AbortController()
    const making = service.make(OWNER, 'pages', await page(folder), stop.signal)
    await vi.waitFor(() => { expect(maps(doc).requests.size).toBe(1) })
    stop.abort()
    await expect(making).rejects.toThrow()
    expect(maps(doc).requests.size).toBe(0)
  })
})

const PAGES_INSTALLED = process.platform === 'darwin'
  && execFileSync('mdfind', ['kMDItemCFBundleIdentifier == "com.apple.Pages"'], { encoding: 'utf8' }).trim() !== ''

describe.skipIf(!PAGES_INSTALLED)('exporting Mac', () => {
  /** An exporter that writes `<page name>.pages` beside the page, as the CV exporter does. */
  async function fakeExporter(): Promise<string> {
    const script = join(await scratch(), 'export.mjs')
    await writeFile(script, [
      "import { writeFileSync } from 'node:fs'",
      "import { basename, join } from 'node:path'",
      'const [page, dir, format] = process.argv.slice(2)',
      "writeFileSync(join(dir, basename(page, '.html') + '.' + format), 'made from ' + basename(page))",
    ].join('\n'))
    return script
  }

  it('lists itself while the user allows requests, and unlists itself when they switch it off', async () => {
    const folder = await scratch()
    const doc = new Y.Doc()
    const { allow } = await mount(doc, folder, { device: MAC, exporter: true, pagesScript: await fakeExporter() })
    await vi.waitFor(() => { expect(maps(doc).exporters.get(MAC)?.formats).toContain('pages') })
    allow(false)
    await vi.waitFor(() => { expect(maps(doc).exporters.has(MAC)).toBe(false) })
  })

  it('answers a request addressed to it with the file its exporter made beside the page', async () => {
    const folder = await scratch()
    const doc = new Y.Doc()
    const { scans } = await mount(doc, folder, { device: MAC, exporter: true, pagesScript: await fakeExporter() })
    const source = await page(folder)
    const { requests, results } = maps(doc)
    requests.set('other', { format: 'pages', source, digest: digest('<html>cv</html>'), to: 'mac-2', from: 'cloud', at: Date.now() })
    requests.set('mine', { format: 'pages', source, digest: digest('<html>cv</html>'), to: MAC, from: 'cloud', at: Date.now() })

    await vi.waitFor(() => { expect(results.get('mine')?.state).toBe('done') }, { timeout: 10_000 })

    const output = join(folder, 'cv.pages')
    expect(results.get('mine')).toMatchObject({ output, digest: digest('made from cv.html') })
    expect(await readFile(output, 'utf8')).toBe('made from cv.html')
    expect(scans).toContainEqual(['cv.pages'])
    expect(results.has('other')).toBe(false)
  })

  it('refuses a request while the user has switched requests off', async () => {
    const folder = await scratch()
    const doc = new Y.Doc()
    await mount(doc, folder, { device: MAC, exporter: true, allowRequests: false, pagesScript: await fakeExporter() })
    const source = await page(folder)
    maps(doc).requests.set('mine', { format: 'pages', source, digest: digest('<html>cv</html>'), to: MAC, from: 'cloud', at: Date.now() })

    await vi.waitFor(() => { expect(maps(doc).results.get('mine')?.state).toBe('failed') })
    expect(maps(doc).results.get('mine')?.message).toMatch(/switched off on this Mac/)
    expect(existsSync(join(folder, 'cv.pages'))).toBe(false)
  })
})
