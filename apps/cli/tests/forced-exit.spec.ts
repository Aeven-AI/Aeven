/**
 * A forced exit ends the process even while a worker thread is inside a native call, which `process.exit` alone waits
 * for, and keeps its exit code when nothing holds it.
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { execa } from 'execa'
import { afterEach, describe, expect, it } from 'vitest'

const source = pathToFileURL(join(import.meta.dirname, '../src/process-shutdown.ts')).href
const repoRoot = join(import.meta.dirname, '../../..')
const roots: string[] = []

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

/** Run a script that imports `exitNow` under the source launcher, killed after `timeout` ms if it has not ended. */
async function run(body: string, timeout: number) {
  const root = await mkdtemp(join(tmpdir(), 'avn-forced-exit-'))
  roots.push(root)
  const script = join(root, 'script.mjs')
  await writeFile(script, `import { exitNow } from ${JSON.stringify(source)}\nimport { Worker } from 'node:worker_threads'\n${body}\n`)
  const result = await execa(process.execPath, ['--import', 'tsx/esm', script], { cwd: repoRoot, timeout, killSignal: 'SIGKILL', reject: false })
  return { timedOut: result.timedOut, signal: result.signal, exitCode: result.exitCode }
}

describe.skipIf(process.platform === 'win32')('a forced exit', () => {
  it('kills the process once the grace passes while a worker thread is inside a native call', { timeout: 30_000 }, async () => {
    // The worker's call runs for minutes; `process.exit` alone would wait for it.
    const result = await run([
      "const worker = new Worker(\"require('node:crypto').pbkdf2Sync('x', 'y', 1e9, 64, 'sha512')\", { eval: true })",
      'worker.on(\'online\', () => { setTimeout(() => { exitNow(3, 200) }, 100) })',
    ].join('\n'), 20_000)
    expect(result.timedOut).toBe(false)
    expect(result.signal).toBe('SIGKILL')
  })

  it('exits with its code when nothing holds the exit', { timeout: 30_000 }, async () => {
    const result = await run('setTimeout(() => { exitNow(3, 200) }, 50)', 20_000)
    expect(result.exitCode).toBe(3)
    expect(result.signal).toBeUndefined()
  })
})
