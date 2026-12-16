/**
 * A file of a conversation's workspace is published to the Aeven API as a file link: its bytes travel as the request
 * body with the media type its name gives, under a key the workspace's own path for it fixes, so sharing it again
 * from another spelling of its path refreshes the same link; a path that holds no file, or one too large, is refused
 * before anything is sent.
 */
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { Context } from '@deepseek-ai/cordis'
import SessionStore, { SessionId } from '@aeven/session'
import { afterEach, describe, expect, it } from 'vitest'
import MessageShareService from '../src/index.ts'

const contexts: Context[] = []
const servers: Server[] = []
afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  await Promise.all(servers.splice(0).map(server => new Promise<void>((resolve) => { server.close(() => { resolve() }) })))
})

/** The Aeven API's `/api/shares/files` route on a loopback port: it records each upload and answers a file link. */
async function api(): Promise<{ url: string; uploads: Array<{ query: URLSearchParams; type: string; body: string }> }> {
  const uploads: Array<{ query: URLSearchParams; type: string; body: string }> = []
  const server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => { chunks.push(chunk) })
    req.on('end', () => {
      const url = new URL(req.url ?? '/', 'http://api')
      uploads.push({ query: url.searchParams, type: req.headers['content-type'] ?? '', body: Buffer.concat(chunks).toString('utf8') })
      res.writeHead(201, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({
        shareId: 'abcdefghijklmnopqrstuv', url: 'https://aeven.test/s/abcdefghijklmnopqrstuv', kind: 'file',
        title: url.searchParams.get('name'), sessionId: url.searchParams.get('sessionId'), messageId: url.searchParams.get('key'),
        file: { name: url.searchParams.get('name'), mediaType: req.headers['content-type'], size: Buffer.concat(chunks).length },
        createdAt: 1, updatedAt: 1,
      }))
    })
  })
  servers.push(server)
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  return { url: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`, uploads }
}

/** The service over a workspace holding `files`, by workspace path, whose absolute root is `/w`. */
async function mount(files: Record<string, string>, apiUrl: string, maxFileBytes = 1024) {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(SessionStore)
  const relative = (path: string): string => path.startsWith('/w/') ? path.slice(3) : path
  ctx.provide('sessionPersistence', { snapshot: async () => ({}), inspect: async () => ({ meta: {}, events: [] }) } as never)
  ctx.provide('credentials', { resolve: async () => ({ value: 'token-a' }) } as never)
  ctx.provide('identityUsers', { actingUser: () => ({ id: 'owner' }), mayReach: () => true, historyStart: () => 0 } as never)
  ctx.provide('workspaceFiles', {
    locateFile: async (_sessionId: string, path: string) => {
      const text = files[relative(path)]
      return text === undefined ? undefined : { target: relative(path), info: { type: 'file', size: Buffer.byteLength(text) } }
    },
    workspacePath: async (_sessionId: string, path: string) => relative(path),
  } as never)
  ctx.provide('fs', { readBytes: async (target: string) => new TextEncoder().encode(files[target]) } as never)
  await ctx.plugin(MessageShareService, { apiUrl, maxFileBytes } as never)
  return ctx.get('messageShare') as MessageShareService
}

describe('file links', () => {
  it('sends the file with its media type, and keys it by its workspace path however the path is spelled', async () => {
    const server = await api()
    const service = await mount({ 'clips/run.mp4': 'mp4 bytes' }, server.url)
    const sessionId = SessionId('chat')

    const first = await service.createFile({ sessionId, path: 'clips/run.mp4' })
    expect(first).toMatchObject({ ok: true, value: { kind: 'file', url: 'https://aeven.test/s/abcdefghijklmnopqrstuv', file: { name: 'run.mp4', mediaType: 'video/mp4', size: 9 } } })
    await service.createFile({ sessionId, path: '/w/clips/run.mp4' })

    expect(server.uploads).toHaveLength(2)
    expect(server.uploads[0]).toMatchObject({ type: 'video/mp4', body: 'mp4 bytes' })
    expect(server.uploads[0]?.query.get('name')).toBe('run.mp4')
    expect(server.uploads[0]?.query.get('sessionId')).toBe('chat')
    expect(server.uploads[0]?.query.get('key')).toMatch(/^file:[0-9a-f]{40}$/)
    expect(server.uploads[1]?.query.get('key')).toBe(server.uploads[0]?.query.get('key'))
  })

  it('refuses a path that holds no file, and a file past maxFileBytes, without calling the API', async () => {
    const server = await api()
    const service = await mount({ 'big.mov': 'x'.repeat(20) }, server.url, 10)
    const sessionId = SessionId('chat')

    await expect(service.createFile({ sessionId, path: 'gone.mp4' })).resolves.toEqual({ ok: false, error: { code: 'target-not-found' } })
    await expect(service.createFile({ sessionId, path: 'big.mov' })).resolves.toEqual({ ok: false, error: { code: 'too-large' } })
    expect(server.uploads).toEqual([])
  })
})
