/**
 * Location of the native Claude Code CLI that ships with the pinned Agent SDK
 * as one platform package per operating system and architecture.
 *
 * @module @aeven/subagent-claude-code/executable
 */

import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'

/**
 * Resolve the Claude Code CLI binary the Agent SDK would launch on this machine.
 * Linux tries the glibc build before the musl build.
 * @returns the absolute binary path, or `undefined` when no platform package is installed.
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
      // This platform package is not installed; the next candidate may be.
      continue
    }
    if (existsSync(path)) return path
  }
  return undefined
}
