/**
 * Resolution and optional on-demand installation of the native Claude Code CLI.
 * Desktop seeds prune the ~400 MB platform binary from `@anthropic-ai/claude-agent-sdk-*`
 * so users who do not connect Claude never download it; when connected, Aeven
 * downloads the pinned npm platform package, verifies its SHA-512 integrity,
 * and caches the binary across Aeven upgrades under `$AVN_HOME/claude-code/bin/`.
 *
 * @module @aeven/subagent-claude-code/executable
 */

import { existsSync } from 'node:fs'
import { chmod, mkdir, rename, rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { createRequire } from 'node:module'
import { avnHomePath } from '@aeven/home-paths'
import { downloadNpmTarball } from '@aeven/npm-tarball'
import type { SubprocessHandle, SubprocessSpawnSpec } from '@aeven/subprocess'

/** Pinned `@anthropic-ai/claude-agent-sdk` platform package version. */
export const CLAUDE_AGENT_SDK_VERSION = '0.3.334'

/** Default npm registry base URL for on-demand Claude Code downloads. */
export const DEFAULT_NPM_REGISTRY = 'https://registry.npmjs.org'

/**
 * Path where Aeven caches its on-demand managed Claude Code binary across upgrades.
 * @param platform - Node OS platform; selects the `.exe` name on Windows.
 * @returns `$AVN_HOME/claude-code/bin/claude` (or `claude.exe`).
 */
export function managedClaudeCodePath(platform: NodeJS.Platform = process.platform): string {
  return avnHomePath('claude-code', 'bin', platform === 'win32' ? 'claude.exe' : 'claude')
}

/**
 * Whether Aeven's managed on-demand Claude Code binary is currently installed.
 * @param platform - Node OS platform.
 * @returns `true` when the file at {@link managedClaudeCodePath} exists.
 */
export function isManagedClaudeCodeInstalled(platform: NodeJS.Platform = process.platform): boolean {
  return existsSync(managedClaudeCodePath(platform))
}

/**
 * Resolve the npm platform package name for the current host.
 * @param platform - Node OS platform.
 * @param arch - Node CPU architecture.
 * @returns scoped npm package name, or `undefined` when unsupported.
 */
export function claudeCodePlatformPackage(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): string | undefined {
  if (platform === 'darwin' && (arch === 'arm64' || arch === 'x64')) {
    return `@anthropic-ai/claude-agent-sdk-darwin-${arch}`
  }
  if (platform === 'win32' && (arch === 'x64' || arch === 'arm64')) {
    return `@anthropic-ai/claude-agent-sdk-win32-${arch}`
  }
  if (platform === 'linux' && (arch === 'x64' || arch === 'arm64')) {
    const musl = existsSync('/lib/libc.musl-x86_64.so.1') || existsSync('/lib/libc.musl-aarch64.so.1')
    return `@anthropic-ai/claude-agent-sdk-linux-${arch}${musl ? '-musl' : ''}`
  }
  return undefined
}

/**
 * Resolve the Claude Code CLI binary on this machine.
 * Checks in order:
 * 1. Bundled `@anthropic-ai/claude-agent-sdk-<platform>-<arch>` package (if not pruned).
 * 2. Aeven's managed on-demand cache (`$AVN_HOME/claude-code/bin/claude`).
 * 3. User-installed `claude` in `~/.local/bin` or `PATH`.
 * @returns the absolute binary path, or `undefined` when not installed.
 */
export function claudeCodeExecutable(): string | undefined {
  const sdk = createRequire(import.meta.resolve('@anthropic-ai/claude-agent-sdk'))
  const base = `@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}`
  const suffix = process.platform === 'win32' ? '.exe' : ''
  const candidates = process.platform === 'linux' ? [base, `${base}-musl`] : [base]
  for (const candidate of candidates) {
    let path: string
    try {
      path = sdk.resolve(`${candidate}/claude${suffix}`)
    } catch {
      // Platform package not installed or pruned; fall through to managed/system paths.
      continue
    }
    if (existsSync(path)) return path
  }

  const managed = managedClaudeCodePath()
  if (existsSync(managed)) return managed

  const binaryName = `claude${suffix}`
  const userLocal = process.platform === 'win32'
    ? undefined
    : join(homedir(), '.local', 'bin', binaryName)
  if (userLocal !== undefined && existsSync(userLocal)) return userLocal

  const pathEnv = process.env['PATH'] ?? ''
  for (const dir of pathEnv.split(delimiter)) {
    if (dir.length === 0) continue
    const candidate = join(dir, binaryName)
    if (existsSync(candidate)) return candidate
  }
  return undefined
}

/** Options for downloading and verifying the pinned Claude Code CLI binary on demand. */
export interface InstallManagedClaudeCodeOptions {
  readonly spawn: (spec: SubprocessSpawnSpec) => SubprocessHandle
  readonly graceMs: number
  readonly registryUrl?: string
  readonly version?: string
  readonly fetchImpl?: typeof fetch
  readonly signal?: AbortSignal
}

/**
 * Download the pinned `@anthropic-ai/claude-agent-sdk-<platform>-<arch>` tarball
 * from npm, verify its SHA-512 integrity, and install `claude` into Aeven's managed cache.
 * @param options - subprocess spawner, grace timer, and optional registry/fetch overrides.
 * @returns absolute path to the installed managed binary.
 */
export async function installManagedClaudeCode(options: InstallManagedClaudeCodeOptions): Promise<string> {
  const pkg = claudeCodePlatformPackage()
  if (pkg === undefined) {
    throw new Error(`Claude Code CLI is not available for ${process.platform}/${process.arch}.`)
  }
  const version = options.version ?? CLAUDE_AGENT_SDK_VERSION
  const stagingDir = join(tmpdir(), `aeven-claude-install-${process.pid}-${Date.now()}`)
  await mkdir(stagingDir, { recursive: true })
  const archivePath = join(stagingDir, 'claude.tgz')
  const binaryName = process.platform === 'win32' ? 'claude.exe' : 'claude'

  try {
    await downloadNpmTarball({
      registryUrl: options.registryUrl ?? DEFAULT_NPM_REGISTRY,
      name: pkg,
      version,
      destination: archivePath,
      label: 'Claude Code CLI',
      ...options.signal === undefined ? {} : { signal: options.signal },
      ...options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl },
    })

    const tar = options.spawn({
      argv: ['tar', '-xzf', archivePath, '-C', stagingDir, `package/${binaryName}`],
      cwd: stagingDir,
      stdio: { stdin: 'ignore', stdout: { maxBytes: 4096 }, stderr: { maxBytes: 16_384 } },
      graceMs: options.graceMs,
    })
    const outcome = await tar.done
    if (outcome.exitCode !== 0) {
      const stderr = tar.collected.stderr?.readFrom(0).text.trim() ?? ''
      throw new Error(`Failed to extract Claude Code CLI${stderr.length > 0 ? `: ${stderr}` : '.'}`)
    }

    const destination = managedClaudeCodePath()
    await mkdir(dirname(destination), { recursive: true })
    const tempDest = `${destination}.tmp-${process.pid}-${Date.now()}`
    await rename(join(stagingDir, 'package', binaryName), tempDest)
    if (process.platform !== 'win32') await chmod(tempDest, 0o755)
    await rename(tempDest, destination)

    if (process.platform === 'darwin') {
      const xattr = options.spawn({
        argv: ['xattr', '-d', 'com.apple.quarantine', destination],
        cwd: dirname(destination),
        stdio: { stdin: 'ignore', stdout: { maxBytes: 1024 }, stderr: { maxBytes: 1024 } },
        graceMs: options.graceMs,
      })
      await xattr.done.catch(() => undefined)
    }

    return destination
  } finally {
    await rm(stagingDir, { recursive: true, force: true }).catch(() => undefined)
  }
}

/** Remove Aeven's managed on-demand Claude Code binary. */
export async function uninstallManagedClaudeCode(): Promise<void> {
  await rm(managedClaudeCodePath(), { force: true })
}
