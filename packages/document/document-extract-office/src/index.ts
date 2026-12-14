/**
 * Office document reader backed by the LibreOffice engine that
 * `@deepseek-ai/libreoffice-kit` provides for the host platform. It runs after
 * the built-in readers: it reads legacy Word, Excel, and PowerPoint files and
 * retries Office files the built-in readers return no text for.
 *
 * The engine initializes lazily on first use. If the Desktop seed pruned the
 * ~147 MB platform binary from `node_modules`, the first legacy Office document
 * downloads the pinned `@deepseek-ai/libreoffice-kit-<target>` package from
 * npm, verifies its SHA-512 integrity, and caches it under `$AVN_HOME/libreoffice-kit/`.
 * @module @aeven/document-extract-office
 */

import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { ENGINE_VERSION, ENGINE_VERSIONS, createConverterFactory } from '@deepseek-ai/libreoffice-kit'
import type { ConverterFactory, EnginePackageResolver } from '@deepseek-ai/libreoffice-kit'
import { DocumentExtractionLimiter } from '@aeven/document-extract/execution'
import type {} from '@aeven/document-extract'
import type { DocumentExtractInput, DocumentExtractProviderId, ExtractedDocument } from '@aeven/document-extract'
import { avnHomePath } from '@aeven/home-paths'
import { downloadNpmTarball } from '@aeven/npm-tarball'

/** Stable plugin name. */
export const name = 'document-extract-office'
/** Services this provider needs. */
export const inject = ['documentExtract']

/** Office reader policy. */
export interface Config {
  /** Wall-clock limit of one conversion, measured from when it leaves the queue. */
  timeoutMs: number
  /** Simultaneous conversions; each runs its own engine process. */
  concurrency: number
  /** npm registry base URL used when downloading the optional LibreOffice engine on first use. */
  registryUrl: string
}

export const Config: z<Partial<Config>, Config> = z.object({
  timeoutMs: z.natural().min(1).default(120_000),
  concurrency: z.natural().min(1).max(4).default(1),
  registryUrl: z.string().min(1).default('https://registry.npmjs.org'),
})

/** Provider id registered on `ctx.documentExtract`. */
export const PROVIDER_ID = 'office' as DocumentExtractProviderId

/** Word-processing formats the engine exports as UTF-8 text. */
const TEXT_FORMATS: readonly string[] = ['doc', 'docx', 'odt']
/** Spreadsheet and presentation formats exported as PDF and read by the registry's PDF readers. */
const PDF_FORMATS: readonly string[] = ['xls', 'xlsx', 'ods', 'ppt', 'pptx', 'odp']

const MEDIA_TYPES: readonly string[] = [
  'application/msword',
  'application/vnd.ms-excel',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/vnd.oasis.opendocument.text',
  'application/vnd.oasis.opendocument.spreadsheet',
  'application/vnd.oasis.opendocument.presentation',
]

function officePlatformTarget(): string | undefined {
  if (process.platform === 'darwin' && (process.arch === 'arm64' || process.arch === 'x64')) {
    return `darwin-${process.arch}`
  }
  if (process.platform === 'win32' && (process.arch === 'arm64' || process.arch === 'x64')) {
    return `win32-${process.arch}`
  }
  if (process.platform === 'linux' && (process.arch === 'arm64' || process.arch === 'x64')) {
    return `linux-${process.arch}-glibc`
  }
  return undefined
}

function runCommand(command: string, args: readonly string[], cwd: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, stdio: ['ignore', 'ignore', 'pipe'] })
    let stderr = ''
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk: string) => { stderr += chunk })
    child.once('error', reject)
    child.once('close', (code) => {
      if (code === 0) resolve()
      else reject(new Error(`${command} exited with ${String(code)}${stderr.trim().length > 0 ? `: ${stderr.trim()}` : ''}`))
    })
  })
}

async function ensureCachedEngineManifest(
  registryUrl: string,
  signal?: AbortSignal,
): Promise<{ readonly pkgName: string; readonly manifestPath: string }> {
  const target = officePlatformTarget()
  if (target === undefined) {
    throw new Error(`LibreOffice engine is not available for ${process.platform}/${process.arch}.`)
  }
  const pkgName = `@deepseek-ai/libreoffice-kit-${target}`
  const version = ENGINE_VERSIONS[target] ?? '0.2.4'
  const installDir = avnHomePath('libreoffice-kit', version, target)
  const manifestPath = join(installDir, 'package.json')
  if (existsSync(manifestPath)) return { pkgName, manifestPath }

  const stagingDir = await mkdtemp(join(tmpdir(), 'avn-office-engine-'))
  const archivePath = join(stagingDir, 'engine.tgz')
  try {
    await downloadNpmTarball({
      registryUrl,
      name: pkgName,
      version,
      destination: archivePath,
      label: 'LibreOffice engine',
      ...signal === undefined ? {} : { signal },
    })
    await runCommand('tar', ['-xzf', archivePath, '-C', stagingDir], stagingDir)
    await mkdir(dirname(installDir), { recursive: true })
    const tempDir = `${installDir}.tmp-${process.pid}-${Date.now()}`
    await rename(join(stagingDir, 'package'), tempDir)
    await rm(installDir, { recursive: true, force: true })
    await rename(tempDir, installDir)
    return { pkgName, manifestPath }
  } finally {
    await rm(stagingDir, { recursive: true, force: true }).catch(() => undefined)
  }
}

function moduleNotFound(name: string): NodeJS.ErrnoException {
  const error = new Error(`Cannot find package '${name}'`) as NodeJS.ErrnoException
  error.code = 'MODULE_NOT_FOUND'
  return error
}

/**
 * Convert one document in a private directory the engine alone writes to.
 * @param factory - engine shared by this plugin's conversions.
 * @param input - document bytes and lowercase extension.
 * @param signal - caller cancellation.
 * @returns text for word-processing formats, PDF bytes otherwise.
 */
async function convert(
  factory: ConverterFactory,
  input: DocumentExtractInput,
  signal: AbortSignal,
): Promise<{ readonly kind: 'text'; readonly text: string } | { readonly kind: 'pdf'; readonly data: Uint8Array }> {
  const work = await mkdtemp(join(tmpdir(), 'avn-office-'))
  const converter = await factory.create()
  try {
    const inputPath = join(work, `document.${input.extension}`)
    await writeFile(inputPath, input.data)
    const text = TEXT_FORMATS.includes(input.extension)
    const outputPath = join(work, text ? 'document.txt' : 'document.pdf')
    await converter.convert({ inputPath, outputPath }, signal)
    if (!text) return { kind: 'pdf', data: new Uint8Array(await readFile(outputPath)) }
    const decoded = (await readFile(outputPath, 'utf8')).replace(/^﻿/, '').replace(/\r\n?/g, '\n')
    return { kind: 'text', text: decoded.replace(/\n{3,}/g, '\n\n').trim() }
  } finally {
    await converter.dispose()
    await rm(work, { recursive: true, force: true })
  }
}

/**
 * Register the Office reader. The LibreOffice engine is initialized lazily on
 * first use and downloaded on demand when pruned from a Desktop seed.
 * @param ctx - plugin context carrying `documentExtract`.
 * @param config - conversion policy.
 */
export function apply(ctx: Context, config: Config): void {
  let factory: ConverterFactory | undefined
  let initializing: Promise<ConverterFactory> | undefined
  const state = { disposed: false }

  const ensureFactory = (signal?: AbortSignal): Promise<ConverterFactory> => {
    if (state.disposed) return Promise.reject(new Error('document-extract-office: plugin was disposed'))
    if (factory !== undefined) return Promise.resolve(factory)
    if (initializing !== undefined) return initializing
    initializing = (async () => {
      try {
        const created = await createConverterFactory({ timeoutMs: config.timeoutMs })
        if (state.disposed) {
          await created.dispose()
          throw new Error('document-extract-office: plugin was disposed')
        }
        factory = created
        return created
      } catch {
        // Bundled engine was pruned or is absent; download the pinned platform package on demand.
        const cached = await ensureCachedEngineManifest(config.registryUrl, signal)
        const resolveEnginePackage: EnginePackageResolver = (requested) => {
          if (requested === cached.pkgName) return cached.manifestPath
          throw moduleNotFound(requested)
        }
        const created = await createConverterFactory({ timeoutMs: config.timeoutMs, resolveEnginePackage })
        if (state.disposed) {
          await created.dispose()
          throw new Error('document-extract-office: plugin was disposed')
        }
        factory = created
        return created
      }
    })().finally(() => {
      initializing = undefined
    })
    return initializing
  }

  ctx.effect(() => () => {
    state.disposed = true
    const current = factory
    factory = undefined
    return current?.dispose()
  }, 'document-extract-office: engine')

  const limiter = new DocumentExtractionLimiter(config.concurrency)
  const extract = async (input: DocumentExtractInput, signal: AbortSignal): Promise<ExtractedDocument> => {
    const activeFactory = await ensureFactory(signal)
    const converted = await limiter.run(() => convert(activeFactory, input, signal))
    if (converted.kind === 'text') return { text: converted.text, method: 'office' }
    // The office provider claims no PDF extension, so this cannot re-enter it.
    const read = await ctx.documentExtract.extract({ data: converted.data, name: 'converted.pdf', mediaType: 'application/pdf' }, signal)
    return { text: read.text, method: 'office', ...read.pages === undefined ? {} : { pages: read.pages } }
  }

  ctx.effect(() => ctx.documentExtract.register({
    info: {
      id: PROVIDER_ID,
      version: ENGINE_VERSION,
      formats: { extensions: [...TEXT_FORMATS, ...PDF_FORMATS], mediaTypes: MEDIA_TYPES },
      priority: 10,
    },
    extract,
  }), 'document-extract-office: provider')
}
