/**
 * The writable-root derivation shared by every enforcement dialect that
 * expresses a mode as a canonical allow-list: `workspace-write` means "the
 * workspace root plus the platform temp areas", and this module is that
 * meaning's one home. The Seatbelt profile
 * (`@aeven/sandbox-local`) and the in-process filesystem fence
 * (`@aeven/fs-sandbox`) both derive their allow-list here, so "the
 * write tool cannot write /tmp but bash can" asymmetries cannot arise between
 * them. The bwrap and Landlock dialects keep their own grant spellings (an
 * ephemeral `/tmp` mount, launcher-owned flags) — the honest per-runner
 * differences recorded in the sandbox RFC — with parity pinned by test.
 *
 * @module avn-sandbox/roots
 */

import { realpathSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { delimiter, dirname, isAbsolute } from 'node:path'
import type { SandboxExecutionPolicy } from './index.ts'

/**
 * Resolve a granted root to the path the enforcement layer actually compares:
 * canonical (symlinks resolved), because both Seatbelt filters and the fs
 * fence's containment check match resolved paths — `/tmp` IS `/private/tmp`
 * on darwin, and an as-spelled grant would match nothing.
 * @param path - the root as configured or platform-reported.
 * @returns the canonical path, or the spelling as-is when resolution fails
 *   (a missing root matches nothing until it exists — the conservative
 *   outcome; inventing a fallback would grant a path the caller never named).
 */
export function canonicalPath(path: string): string {
  try {
    // Node's JavaScript realpath implementation lexically collapses `..`
    // before resolving a preceding symlink on some platforms. The native
    // implementation follows the filesystem's component-by-component lookup,
    // matching chdir/spawn and the enforcement layers this identity feeds.
    return realpathSync.native(path)
  } catch {
    // realpathSync.native failed: the path (or a prefix) is missing or unreadable.
    return path
  }
}

/**
 * The roots one confined execution may WRITE under — the mode's meaning as a
 * canonical, deduplicated allow-list. `read-only` allows nothing;
 * `workspace-write` allows the policy's workspace root, its additional roots,
 * the host `/tmp`, and the per-user platform temp dir (`os.tmpdir()` — the
 * real temp area for mkstemp-family tools; omitting it would deny what the
 * mode promises).
 * @param policy - the file-effect policy to derive the allow-list from.
 * @returns the canonical writable roots; empty exactly under `read-only`.
 */
export function writableRoots(policy: SandboxExecutionPolicy): string[] {
  if (policy.mode !== 'workspace-write') return []
  return [...new Set([policy.workspaceRoot, ...policy.additionalWritableRoots ?? [], '/tmp', tmpdir()].map(canonicalPath))]
}

/**
 * Where each platform keeps people's own files: home folders and mounted drives. An execution whose policy names
 * `readableRoots` reads nothing under these except under those roots. A fixed security boundary, not a tunable: it
 * names the places a request planted in a shared chat must not read.
 */
const USER_DATA_ROOTS: Readonly<Partial<Record<NodeJS.Platform, readonly string[]>>> = {
  darwin: ['/Users', '/Volumes'],
  linux: ['/home', '/root', '/media', '/mnt', '/run/media'],
}

/**
 * The canonical directories holding people's own files on this host — the platform's home and drive roots plus the
 * current user's home directory when it lies elsewhere.
 * @returns the roots, deduplicated; empty on a platform without such roots.
 */
export function userDataRoots(): string[] {
  const roots = [...USER_DATA_ROOTS[process.platform] ?? []]
  const home = homedir()
  if (!roots.some(root => home === root || home.startsWith(`${root}/`))) roots.push(home)
  return [...new Set(roots.map(canonicalPath))]
}

/**
 * The directories an execution with a read limit may read under the user-data roots: the policy's readable roots,
 * its writable roots, and the installations of the tools the Host's own `PATH` and Node binary name there (such as a
 * version manager's Node), so commands keep working. A tool's bin directory is granted, and its parent too when that
 * parent lies at least two levels below a home folder, so no home folder or folder directly in one is ever granted.
 * @param policy - the per-call policy; without `readableRoots` there is no read limit.
 * @returns the canonical readable directories, or undefined when the policy sets no read limit.
 */
export function readableRoots(policy: SandboxExecutionPolicy): string[] | undefined {
  if (policy.readableRoots === undefined) return undefined
  const hidden = userDataRoots()
  const home = canonicalPath(homedir())
  const tools = [...(process.env['PATH'] ?? '').split(delimiter), dirname(process.execPath)]
    .filter(entry => isAbsolute(entry))
    .map(canonicalPath)
    .filter(bin => hidden.some(root => bin.startsWith(`${root}/`)))
    .flatMap((bin) => {
      const prefix = dirname(bin)
      return depthBelowHome(prefix, hidden, home) >= 2 ? [bin, prefix] : [bin]
    })
  return [...new Set([...policy.readableRoots.map(canonicalPath), ...writableRoots(policy), ...tools])]
}

/**
 * How many folders a path lies below the home folder holding it: the current user's home, else the folder directly
 * in a user-data root (`/Users/<name>`, `/home/<name>`, a drive under `/Volumes`).
 * @param path - a canonical path.
 * @param hidden - the user-data roots.
 * @param home - the current user's canonical home folder.
 * @returns the depth; 0 for a home folder or a user-data root itself, infinite outside them.
 */
function depthBelowHome(path: string, hidden: readonly string[], home: string): number {
  const below = (base: string): number | undefined => (path === base ? 0 : path.startsWith(`${base}/`)
    ? path.slice(base.length + 1).split('/').length
    : undefined)
  const fromHome = below(home)
  if (fromHome !== undefined) return fromHome
  for (const root of hidden) {
    const fromRoot = below(root)
    if (fromRoot !== undefined) return Math.max(0, fromRoot - 1)
  }
  return Number.POSITIVE_INFINITY
}
