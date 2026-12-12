/**
 * Internal platform-profile builders for the local sandbox provider.
 *
 * @module @aeven/sandbox-local/profiles
 */

import { existsSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { grantArgs as landlockGrantArgs } from '@deepseek-ai/node-addon-landlock-run'
import { readableRoots, userDataRoots, writableRoots } from '@aeven/sandbox'
import type { SandboxExecutionPolicy, SandboxPolicy } from '@aeven/sandbox'

/**
 * Build the bwrap profile arguments for one file-effect policy.
 * @param policy - file-effect policy to express as bwrap mounts.
 * @returns profile arguments before the trailing separator and command argv.
 */
export function bwrapProfileArgs(policy: SandboxPolicy): string[] {
  const args = ['--ro-bind', '/', '/', '--dev', '/dev', '--unshare-pid', '--proc', '/proc', '--die-with-parent']
  // A read limit covers each user-data root with an empty tmpfs, then mounts back what stays readable.
  const readable = readableRoots(policy)
  if (readable !== undefined) {
    for (const root of userDataRoots()) if (existsSync(root)) args.push('--tmpfs', root)
    for (const root of readable) if (existsSync(root)) args.push('--ro-bind', root, root)
  }
  if (policy.mode === 'workspace-write') {
    args.push('--tmpfs', '/tmp')
    for (const root of [policy.workspaceRoot, ...policy.additionalWritableRoots ?? []]) args.push('--bind', root, root)
    // A later read-only mount wins over an enclosing writable bind; bwrap can only mount a path that exists.
    for (const root of policy.protectedRoots ?? []) if (existsSync(root)) args.push('--ro-bind', root, root)
  }
  return args
}

/**
 * Build the Landlock launcher grants for one file-effect policy.
 * @param policy - file-effect policy to express as Landlock allow-list grants.
 * @returns launcher grant arguments before the trailing separator and command argv.
 */
export function landlockProfileArgs(policy: SandboxPolicy): string[] {
  const readWrite = ['/dev/null']
  if (policy.mode === 'workspace-write') {
    readWrite.push('/tmp', policy.workspaceRoot, ...policy.additionalWritableRoots ?? [])
  }
  // Landlock only allows, so a read limit grants everything but the user-data roots, then what stays readable.
  const readable = readableRoots(policy)
  const readOnly = readable === undefined
    ? ['/']
    : [...userDataRoots().reduce<string[]>((allowed, hidden) => carve(allowed, hidden), ['/']), ...readable.filter(existsSync)]
  return landlockGrantArgs({ readOnly, readWrite })
}

/**
 * Remove one directory from a set of granted directories by granting, in place of each ancestor of it, that
 * ancestor's other entries.
 * @param allowed - granted absolute directories.
 * @param hidden - the absolute directory to withhold.
 * @returns grants that cover what `allowed` covered except `hidden`.
 */
function carve(allowed: readonly string[], hidden: string): string[] {
  return allowed.flatMap((granted) => {
    if (granted === hidden) return []
    const prefix = granted === '/' ? '/' : `${granted}/`
    if (!hidden.startsWith(prefix)) return [granted]
    return carve(entriesOf(granted), hidden)
  })
}

/** The directories directly in one directory; an unreadable directory grants nothing further. */
function entriesOf(directory: string): string[] {
  let names: string[]
  try {
    names = readdirSync(directory)
  } catch {
    // A directory this Host cannot list holds nothing a confined command could be granted.
    return []
  }
  return names.map(name => join(directory, name)).filter((path) => {
    try {
      return statSync(path).isDirectory()
    } catch {
      // A dangling link or a vanished entry is no directory to grant.
      return false
    }
  })
}

/**
 * The caller's argv as a read-limited execution runs it: under a read limit git cannot read the owner's global
 * configuration and stops, so git runs without it and without the global ignore file it names by default.
 * @param argv - the exact argv the caller is about to spawn.
 * @param policy - the per-call policy.
 * @returns `argv` unchanged without a read limit, else `argv` behind `env` with those git variables.
 */
export function readLimitedArgv(argv: readonly string[], policy: SandboxExecutionPolicy): string[] {
  if (policy.readableRoots === undefined) return [...argv]
  return [
    '/usr/bin/env',
    'GIT_CONFIG_GLOBAL=/dev/null',
    'GIT_CONFIG_COUNT=1',
    'GIT_CONFIG_KEY_0=core.excludesFile',
    'GIT_CONFIG_VALUE_0=/dev/null',
    ...argv,
  ]
}

/** Quote one path as an SBPL string literal. */
function sbplString(path: string): string {
  return `"${path.replaceAll('\\', String.raw`\\`).replaceAll('"', String.raw`\"`)}"`
}

/**
 * Build the sandbox-exec arguments and SBPL profile for one policy. The
 * writable roots come from the shared {@link writableRoots} helper (canonical,
 * deduplicated) so the Seatbelt grant and the in-process fs fence
 * (`@aeven/fs-sandbox`) can never drift apart.
 * @param policy - file-effect policy to express as an SBPL profile.
 * @returns sandbox-exec arguments before the trailing separator and command argv.
 */
export function seatbeltProfileArgs(policy: SandboxPolicy): string[] {
  const forms = ['(version 1)', '(allow default)', '(deny file-write*)', `(allow file-write* (literal ${sbplString('/dev/null')}))`]
  const roots = writableRoots(policy)
  if (roots.length > 0) {
    forms.push(`(allow file-write* ${roots.map(root => `(subpath ${sbplString(root)})`).join(' ')})`)
  }
  // A read limit denies the contents and listings of the user-data roots, then allows what stays readable; names on
  // the way to an allowed folder stay statable, so a path into it still resolves.
  const readable = readableRoots(policy)
  if (readable !== undefined) {
    const subpaths = (paths: readonly string[]): string => paths.map(path => `(subpath ${sbplString(path)})`).join(' ')
    forms.push(`(deny file-read-data file-read-xattr ${subpaths(userDataRoots())})`)
    if (readable.length > 0) forms.push(`(allow file-read-data file-read-xattr ${subpaths(readable)})`)
  }
  forms.push(...protectedForms(policy))
  return ['-p', forms.join(' ')]
}

/** SBPL denials for the policy's protected roots; a later rule wins over an earlier allow. */
function protectedForms(policy: SandboxExecutionPolicy): string[] {
  const roots = policy.protectedRoots ?? []
  return roots.length === 0 ? [] : [`(deny file-write* ${roots.map(root => `(subpath ${sbplString(root)})`).join(' ')})`]
}

/**
 * Build the sandbox-exec arguments for an unconfined execution that may write anywhere except the policy's
 * protected roots.
 * @param policy - the per-call policy whose protected roots are denied.
 * @returns sandbox-exec arguments before the trailing separator and command argv.
 */
export function seatbeltProtectArgs(policy: SandboxExecutionPolicy): string[] {
  return ['-p', ['(version 1)', '(allow default)', ...protectedForms(policy)].join(' ')]
}
