/**
 * Optional Antigravity CLI (`agy`) runtime detector, SHA-512 verified
 * downloader, and updater. Keeps the ~278 MB binary outside Aeven's installer
 * and downloads it only when the user explicitly connects Antigravity.
 *
 * @module @aeven/llm-antigravity/runtime-installer
 */

import { createHash } from 'node:crypto'
import { createWriteStream, existsSync } from 'node:fs'
import { access, chmod, constants, mkdir, rename, rm, stat } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { ReadableStream as NodeReadableStream } from 'node:stream/web'
import { avnHomePath } from '@aeven/home-paths'
import { scrubbedParentEnv, type SubprocessHandle, type SubprocessSpawnSpec } from '@aeven/subprocess'

/** Default Google release manifest base URL used by `antigravity.google/cli/install.sh`. */
export const DEFAULT_MANIFEST_BASE_URL = 'https://antigravity-cli-auto-updater-974169037036.us-central1.run.app'

/** Platform identifier accepted by Google's Antigravity CLI manifest endpoint. */
export type AntigravityPlatform =
  | 'darwin_arm64'
  | 'darwin_amd64'
  | 'linux_amd64'
  | 'linux_arm64'
  | 'linux_amd64_musl'
  | 'linux_arm64_musl'
  | 'windows_amd64'

/** Release manifest returned by Google's Antigravity CLI updater endpoint. */
export interface AntigravityManifest {
  readonly version: string
  readonly url: string
  readonly sha512: string
}

/** Result of detecting an installed Antigravity CLI binary. */
export interface DetectedAntigravityBinary {
  /** Absolute path to the executable. */
  readonly path: string
  /** Reported version string, such as `1.5.30`, when `agy --version` succeeded. */
  readonly version?: string
  /** Whether the binary lives in Aeven's managed runtime directory (and can be updated/uninstalled by Aeven). */
  readonly managed: boolean
}

/** Live progress reported while downloading and verifying the official binary. */
export interface AntigravityInstallProgress {
  readonly phase: 'manifest' | 'downloading' | 'verifying' | 'extracting'
  readonly downloadedBytes: number
  readonly totalBytes?: number
  readonly version?: string
}

/** Options controlling runtime detection and managed installation. */
export interface AntigravityRuntimeInstallerOptions {
  /** Explicit binary path from config; takes precedence over managed and PATH detection. */
  readonly configuredBinaryPath?: string
  /** Directory where Aeven stores its managed `agy` binary. */
  readonly managedDir?: string
  /** Base URL serving `/manifests/<platform>.json`. */
  readonly manifestBaseUrl?: string
  /** Grace in milliseconds before a helper subprocess (`--version`, `tar`, `xattr`) is killed. */
  readonly graceMs: number
  /** Shared subprocess service spawn operation. */
  readonly spawn: (spec: SubprocessSpawnSpec) => SubprocessHandle
  /** Optional custom `fetch` implementation for testing. */
  readonly fetchImpl?: typeof fetch
  /** Optional platform override for testing. */
  readonly platform?: NodeJS.Platform
  /** Optional architecture override for testing. */
  readonly arch?: string
}

/**
 * Build the child process environment for `agy` commands.
 * @param extra - explicit deployment entries layered over the scrubbed parent environment.
 * @param profileHome - optional isolated home directory for per-user or managed Antigravity profiles.
 * @returns sanitized environment record.
 */
export function antigravityChildEnvironment(
  extra: Readonly<Record<string, string>>,
  profileHome?: string,
): Record<string, string> {
  const env = scrubbedParentEnv()
  if (profileHome !== undefined && profileHome.length > 0) {
    env['HOME'] = profileHome
    if (process.platform === 'win32') env['USERPROFILE'] = profileHome
  }
  for (const [key, value] of Object.entries(extra)) env[key] = value
  return env
}

/**
 * Map Node's `process.platform` and `process.arch` to Google's Antigravity CLI manifest platform key.
 * @param platform - Node OS platform string.
 * @param arch - Node CPU architecture string.
 * @returns manifest platform key, or `undefined` when unsupported.
 */
export function resolveAntigravityPlatform(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): AntigravityPlatform | undefined {
  if (platform === 'darwin') {
    if (arch === 'arm64') return 'darwin_arm64'
    if (arch === 'x64') return 'darwin_amd64'
    return undefined
  }
  if (platform === 'win32') {
    return arch === 'x64' ? 'windows_amd64' : undefined
  }
  if (platform === 'linux') {
    const musl = existsSync('/lib/libc.musl-x86_64.so.1') || existsSync('/lib/libc.musl-aarch64.so.1')
    if (arch === 'x64') return musl ? 'linux_amd64_musl' : 'linux_amd64'
    if (arch === 'arm64') return musl ? 'linux_arm64_musl' : 'linux_arm64'
    return undefined
  }
  return undefined
}

/**
 * Compare two dot-separated version strings such as `1.5.30` and `1.5.31`.
 * @param a - first version.
 * @param b - second version.
 * @returns negative if `a < b`, positive if `a > b`, zero if equal.
 */
export function compareVersions(a: string, b: string): number {
  const pa = a.trim().split('.').map(part => Number.parseInt(part, 10) || 0)
  const pb = b.trim().split('.').map(part => Number.parseInt(part, 10) || 0)
  const len = Math.max(pa.length, pb.length)
  for (let i = 0; i < len; i += 1) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (diff !== 0) return diff
  }
  return 0
}

/**
 * Parse and validate Google's Antigravity CLI release manifest JSON.
 * @param raw - decoded JSON value.
 * @returns validated manifest fields.
 * @throws {Error} when required fields are missing or malformed.
 */
export function parseAntigravityManifest(raw: unknown): AntigravityManifest {
  if (typeof raw !== 'object' || raw === null) {
    throw new Error('Antigravity release manifest is not a JSON object.')
  }
  const obj = raw as Record<string, unknown>
  const version = obj['version']
  const url = obj['url']
  const sha512 = obj['sha512']
  if (typeof version !== 'string' || version.length === 0) {
    throw new Error('Antigravity release manifest is missing a valid version.')
  }
  if (typeof url !== 'string' || !url.startsWith('https://')) {
    throw new Error('Antigravity release manifest is missing a valid HTTPS download URL.')
  }
  if (typeof sha512 !== 'string' || !/^[0-9a-f]{128}$/iu.test(sha512)) {
    throw new Error('Antigravity release manifest is missing a valid SHA-512 checksum.')
  }
  return { version, url, sha512: sha512.toLowerCase() }
}

async function isExecutableFile(filePath: string, platform: NodeJS.Platform): Promise<boolean> {
  try {
    const info = await stat(filePath)
    if (!info.isFile()) return false
    if (platform !== 'win32') await access(filePath, constants.X_OK)
    return true
  } catch {
    // Missing path, broken symlink, or non-executable file.
    return false
  }
}

/** Detects, installs, updates, and uninstalls the optional Antigravity CLI binary. */
export class AntigravityRuntimeInstaller {
  private readonly managedDir: string
  private readonly manifestBaseUrl: string
  private readonly fetchImpl: typeof fetch
  private readonly platform: NodeJS.Platform
  private readonly arch: string

  constructor(private readonly options: AntigravityRuntimeInstallerOptions) {
    this.managedDir = options.managedDir ?? avnHomePath('antigravity', 'bin')
    this.manifestBaseUrl = (options.manifestBaseUrl ?? DEFAULT_MANIFEST_BASE_URL).replace(/\/+$/u, '')
    this.fetchImpl = options.fetchImpl ?? fetch
    this.platform = options.platform ?? process.platform
    this.arch = options.arch ?? process.arch
  }

  /** Path where Aeven installs its managed `agy` binary. */
  get managedBinaryPath(): string {
    return join(this.managedDir, this.platform === 'win32' ? 'agy.exe' : 'agy')
  }

  /**
   * Detect an existing compatible `agy` binary without downloading anything.
   * Checks configured path first, then Aeven's managed runtime directory, then common user/PATH locations.
   * @returns detected binary metadata, or `undefined` when not installed.
   */
  async detect(): Promise<DetectedAntigravityBinary | undefined> {
    const candidates: Array<{ readonly path: string; readonly managed: boolean }> = []
    if (this.options.configuredBinaryPath !== undefined && this.options.configuredBinaryPath.length > 0) {
      candidates.push({ path: this.options.configuredBinaryPath, managed: false })
    }
    candidates.push({ path: this.managedBinaryPath, managed: true })

    const binaryName = this.platform === 'win32' ? 'agy.exe' : 'agy'
    if (this.platform === 'win32') {
      const localAppData = process.env['LOCALAPPDATA']
      if (localAppData !== undefined && localAppData.length > 0) {
        candidates.push({ path: join(localAppData, 'agy', 'bin', binaryName), managed: false })
      }
    } else {
      candidates.push({ path: join(homedir(), '.local', 'bin', binaryName), managed: false })
    }

    const pathEnv = process.env['PATH'] ?? ''
    for (const dir of pathEnv.split(delimiter)) {
      if (dir.length > 0) candidates.push({ path: join(dir, binaryName), managed: false })
    }

    const seen = new Set<string>()
    for (const candidate of candidates) {
      if (seen.has(candidate.path)) continue
      seen.add(candidate.path)
      if (!await isExecutableFile(candidate.path, this.platform)) continue
      const version = await this.probeVersion(candidate.path)
      if (version === undefined) continue
      return { path: candidate.path, version, managed: candidate.managed }
    }
    return undefined
  }

  /**
   * Fetch Google's latest release manifest for the current platform.
   * @param signal - optional abort signal.
   * @returns validated release manifest.
   */
  async fetchManifest(signal?: AbortSignal): Promise<AntigravityManifest> {
    const target = resolveAntigravityPlatform(this.platform, this.arch)
    if (target === undefined) {
      throw new Error(`Antigravity CLI does not support ${this.platform}/${this.arch}.`)
    }
    const response = await this.fetchImpl(`${this.manifestBaseUrl}/manifests/${target}.json`, {
      ...signal === undefined ? {} : { signal },
    })
    if (!response.ok) {
      throw new Error(`Failed to fetch Antigravity CLI manifest (HTTP ${response.status}).`)
    }
    return parseAntigravityManifest(await response.json())
  }

  /**
   * Check whether a newer official release is available than the currently detected version.
   * @param currentVersion - installed version string.
   * @param signal - optional abort signal.
   * @returns newer version string if available, otherwise `undefined`.
   */
  async checkUpdate(currentVersion: string, signal?: AbortSignal): Promise<string | undefined> {
    const manifest = await this.fetchManifest(signal)
    return compareVersions(manifest.version, currentVersion) > 0 ? manifest.version : undefined
  }

  /**
   * Download, SHA-512 verify, and install (or update) the official Antigravity CLI into Aeven's managed directory.
   * @param onProgress - optional callback receiving live download/verification phases.
   * @param signal - optional abort signal.
   * @returns metadata for the newly installed binary.
   */
  async install(
    onProgress?: (progress: AntigravityInstallProgress) => void,
    signal?: AbortSignal,
  ): Promise<DetectedAntigravityBinary> {
    onProgress?.({ phase: 'manifest', downloadedBytes: 0 })
    const manifest = await this.fetchManifest(signal)

    const stagingDir = join(tmpdir(), `aeven-agy-install-${process.pid}-${Date.now()}`)
    await mkdir(stagingDir, { recursive: true })
    const isTarGz = manifest.url.includes('.tar.gz')
    const archivePath = join(stagingDir, isTarGz ? 'agy.tar.gz' : 'agy.exe')

    try {
      const response = await this.fetchImpl(manifest.url, {
        ...signal === undefined ? {} : { signal },
      })
      if (!response.ok || response.body === null) {
        throw new Error(`Failed to download Antigravity CLI (HTTP ${response.status}).`)
      }
      const totalHeader = response.headers.get('content-length')
      const totalBytes = totalHeader !== null && /^\d+$/u.test(totalHeader) ? Number.parseInt(totalHeader, 10) : undefined
      let downloadedBytes = 0
      onProgress?.({
        phase: 'downloading',
        downloadedBytes: 0,
        ...totalBytes === undefined ? {} : { totalBytes },
        version: manifest.version,
      })

      const hash = createHash('sha512')
      const out = createWriteStream(archivePath)
      const bodyStream = Readable.fromWeb(response.body as unknown as NodeReadableStream<Uint8Array>)
      bodyStream.on('data', (chunk: Buffer) => {
        hash.update(chunk)
        downloadedBytes += chunk.length
        onProgress?.({
          phase: 'downloading',
          downloadedBytes,
          ...totalBytes === undefined ? {} : { totalBytes },
          version: manifest.version,
        })
      })
      await pipeline(bodyStream, out)

      onProgress?.({
        phase: 'verifying',
        downloadedBytes,
        ...totalBytes === undefined ? {} : { totalBytes },
        version: manifest.version,
      })
      const actualHash = hash.digest('hex').toLowerCase()
      if (actualHash !== manifest.sha512) {
        throw new Error('Antigravity CLI checksum verification failed (SHA-512 mismatch).')
      }

      onProgress?.({
        phase: 'extracting',
        downloadedBytes,
        ...totalBytes === undefined ? {} : { totalBytes },
        version: manifest.version,
      })
      let extractedPath = archivePath
      if (isTarGz) {
        const tar = this.options.spawn({
          argv: ['tar', '-xzf', archivePath, '-C', stagingDir, 'antigravity'],
          cwd: stagingDir,
          stdio: { stdin: 'ignore', stdout: { maxBytes: 4096 }, stderr: { maxBytes: 16_384 } },
          graceMs: this.options.graceMs,
        })
        const outcome = await tar.done
        if (outcome.exitCode !== 0) {
          const stderr = tar.collected.stderr?.readFrom(0).text.trim() ?? ''
          throw new Error(`Failed to extract Antigravity CLI archive${stderr.length > 0 ? `: ${stderr}` : '.'}`)
        }
        extractedPath = join(stagingDir, 'antigravity')
      }

      const destination = this.managedBinaryPath
      await mkdir(dirname(destination), { recursive: true })
      const tempDest = `${destination}.tmp-${process.pid}-${Date.now()}`
      await rename(extractedPath, tempDest)
      if (this.platform !== 'win32') await chmod(tempDest, 0o755)
      await rename(tempDest, destination)

      if (this.platform === 'darwin') {
        const xattr = this.options.spawn({
          argv: ['xattr', '-d', 'com.apple.quarantine', destination],
          cwd: dirname(destination),
          stdio: { stdin: 'ignore', stdout: { maxBytes: 1024 }, stderr: { maxBytes: 1024 } },
          graceMs: this.options.graceMs,
        })
        await xattr.done.catch(() => undefined)
      }

      const version = await this.probeVersion(destination) ?? manifest.version
      return { path: destination, version, managed: true }
    } finally {
      await rm(stagingDir, { recursive: true, force: true }).catch(() => undefined)
    }
  }

  /**
   * Remove Aeven's managed Antigravity CLI binary.
   * Leaves any externally installed system `agy` untouched.
   */
  async uninstall(): Promise<void> {
    await rm(this.managedBinaryPath, { force: true })
  }

  private async probeVersion(binaryPath: string): Promise<string | undefined> {
    try {
      const child = this.options.spawn({
        argv: [binaryPath, '--version'],
        cwd: homedir(),
        stdio: { stdin: 'ignore', stdout: { maxBytes: 4096 }, stderr: { maxBytes: 4096 } },
        graceMs: this.options.graceMs,
      })
      const outcome = await child.done
      if (outcome.exitCode !== 0) return undefined
      const text = (child.collected.stdout?.readFrom(0).text ?? '').trim()
      const match = /\d+\.\d+\.\d+/u.exec(text)
      return match?.[0] ?? (text.length > 0 ? text : undefined)
    } catch {
      // Binary failed to spawn or is not a valid executable.
      return undefined
    }
  }
}
