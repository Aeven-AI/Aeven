import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { downloadNpmTarball } from '../src/index.ts'

const BYTES = new TextEncoder().encode('tarball bytes')
const INTEGRITY = `sha512-${createHash('sha512').update(BYTES).digest('base64')}`
let dirs: string[] = []

afterEach(async () => {
  await Promise.all(dirs.map(dir => rm(dir, { recursive: true, force: true })))
  dirs = []
})

async function destination(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'avn-npm-tarball-'))
  dirs.push(dir)
  return join(dir, 'package.tgz')
}

function registry(integrity: string): { fetchImpl: typeof fetch; urls: string[] } {
  const urls: string[] = []
  const fetchImpl: typeof fetch = (input) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    urls.push(url)
    if (url.endsWith('.tgz')) return Promise.resolve(new Response(BYTES))
    return Promise.resolve(Response.json({ dist: { tarball: 'https://registry.example/pkg/-/pkg-1.0.0.tgz', integrity } }))
  }
  return { fetchImpl, urls }
}

describe('downloadNpmTarball', () => {
  it('writes the tarball when its SHA-512 matches the published integrity', async () => {
    const file = await destination()
    const { fetchImpl, urls } = registry(INTEGRITY)
    await downloadNpmTarball({ registryUrl: 'https://registry.example/', name: '@scope/pkg', version: '1.0.0', destination: file, label: 'Pkg', fetchImpl })
    expect(urls[0]).toBe('https://registry.example/%40scope%2Fpkg/1.0.0')
    expect(await readFile(file)).toEqual(Buffer.from(BYTES))
  })

  it('removes the file and rejects when the digest differs', async () => {
    const file = await destination()
    const other = `sha512-${createHash('sha512').update('other').digest('base64')}`
    const { fetchImpl } = registry(other)
    await expect(downloadNpmTarball({ registryUrl: 'https://registry.example', name: 'pkg', version: '1.0.0', destination: file, label: 'Pkg', fetchImpl }))
      .rejects.toThrow('Pkg checksum verification failed')
    expect(existsSync(file)).toBe(false)
  })

  it('rejects metadata without a SHA-512 integrity', async () => {
    const file = await destination()
    const { fetchImpl } = registry('sha1-abc')
    await expect(downloadNpmTarball({ registryUrl: 'https://registry.example', name: 'pkg', version: '1.0.0', destination: file, label: 'Pkg', fetchImpl }))
      .rejects.toThrow('missing a SHA-512 integrity digest')
  })
})
