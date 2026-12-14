import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import IdentityUsers from '@aeven/identity-user'
import LlmRuntime from '@aeven/llm'
import type { SubprocessHandle, SubprocessOutcome, SubprocessSpawnSpec } from '@aeven/subprocess'
import * as LlmClaudeCode from '@aeven/llm-claude-code'

const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!()
  vi.unstubAllEnvs()
})

/**
 * A `claude` CLI that answers only `auth status` and `auth logout`: it reports a sign-in exactly when the spawn
 * carries a setup token. Any other call, such as the model listing, fails to start.
 */
function fakeCli(spec: SubprocessSpawnSpec): SubprocessHandle {
  if (spec.argv[1] !== 'auth') throw new Error('only `claude auth` runs in this spec')
  const text = JSON.stringify({ loggedIn: spec.env?.['CLAUDE_CODE_OAUTH_TOKEN'] !== undefined })
  return {
    pid: 1,
    stdin: undefined,
    stdout: undefined,
    stderr: undefined,
    collected: { stdout: { readFrom: () => ({ text }) } } as unknown as SubprocessHandle['collected'],
    done: Promise.resolve({ exitCode: 0, signal: null } as SubprocessOutcome),
    terminate: () => undefined,
    waitForExit: () => Promise.resolve(true),
  }
}

async function boot(): Promise<{ ctx: Context; root: string }> {
  const home = await mkdtemp(join(tmpdir(), 'avn-claude-accounts-'))
  cleanups.push(() => rm(home, { recursive: true, force: true }))
  vi.stubEnv('AVN_HOME', home)
  const root = join(home, 'accounts-root')
  const ctx = new Context()
  cleanups.push(() => ctx.fiber.dispose())
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(IdentityUsers)
  ctx.provide('agents', { currentInitiator: () => undefined } as unknown as Context['agents'])
  ctx.provide('subprocess', { spawn: fakeCli } as unknown as Context['subprocess'])
  ctx.provide('tools', {} as unknown as Context['tools'])
  await ctx.plugin(LlmClaudeCode, { accounts: true, accountsRoot: root, binaryPath: join(home, 'claude') })
  return { ctx, root }
}

/** The routes `owner` can use, after the account sources prepared that account. */
function routesOf(ctx: Context, owner: string): Promise<string[]> {
  return ctx.identityUsers.runAs({ id: owner }, async () => {
    await ctx.llm.prepareAccount()
    return ctx.llm.listProviders().map(provider => provider.id)
  })
}

describe('hosted Claude Code accounts', () => {
  it('serves an account the route only while a setup token signs it in', async () => {
    const { ctx } = await boot()
    expect(await routesOf(ctx, 'alice')).not.toContain('claude-code')

    const accounts = ctx.get('claudeCodeAccounts')!
    expect((await accounts.forAccount('alice').signInWithToken('sk-ant-oat-alice')).status).toBe('signed-in')
    expect(await routesOf(ctx, 'alice')).toContain('claude-code')
    expect(await routesOf(ctx, 'bob')).not.toContain('claude-code')

    await accounts.forAccount('alice').signOut()
    expect(await routesOf(ctx, 'alice')).not.toContain('claude-code')
  })

  it('serves an account whose setup token was stored before the Host started', async () => {
    const { ctx, root } = await boot()
    const profile = join(root, 'carol', '.aeven-cli', 'claude')
    await mkdir(profile, { recursive: true })
    await writeFile(join(profile, 'oauth-token.json'), JSON.stringify({ token: 'sk-ant-oat-carol' }))

    expect(await routesOf(ctx, 'carol')).toContain('claude-code')
  })
})
