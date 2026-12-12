/**
 * The Git runner refuses a command whose standard output went past its output limit, since every caller parses that
 * output as a complete listing.
 */
import type { Context } from '@deepseek-ai/cordis'
import { describe, expect, it } from 'vitest'
import { Git } from '../src/git.ts'

function runner(stdout: { text: string; lossy: boolean }): Git {
  const read = (text: string, lossy: boolean) => ({ readFrom: () => ({ text, nextOffset: text.length, lossy }) })
  const subprocess = {
    resolveExecutable: () => Promise.resolve(process.execPath),
    spawn: () => ({
      done: Promise.resolve({ exitCode: 0, signal: null }),
      collected: { stdout: read(stdout.text, stdout.lossy), stderr: read('', false) },
    }),
  }
  // The runner reads only `subprocess` from its context.
  const ctx = { subprocess } as unknown as Context
  return new Git(ctx, {
    installPollMs: 1_000,
    installTimeoutMs: 1_000,
    commandTimeoutMs: 10_000,
    transferTimeoutMs: 10_000,
    graceMs: 100,
    outputMaxBytes: 1_024,
    confine: argv => [...argv],
  })
}

describe('Git command output', () => {
  it('fails a command whose standard output exceeded the limit instead of returning its tail', async () => {
    const git = runner({ text: 'b.txt\0c.txt\0', lossy: true })
    await expect(git.run(['ls-files', '-z'], { cwd: process.cwd() })).rejects.toThrow('git ls-files printed more than 1024 bytes')
    await expect(git.output(['ls-files', '-z'], { cwd: process.cwd() })).rejects.toThrow('more than 1024 bytes')
  })

  it('returns standard output that fit within the limit', async () => {
    const git = runner({ text: 'a.txt\0b.txt\0', lossy: false })
    expect(await git.output(['ls-files', '-z'], { cwd: process.cwd() })).toBe('a.txt\0b.txt\0')
  })
})
