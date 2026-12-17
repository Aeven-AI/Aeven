/**
 * A file of a conversation's workspace is published to the Aeven API as a file link: its bytes travel as the request
 * body with the media type its name gives, under a key the workspace's own path for it fixes, so sharing it again
 * from another spelling of its path refreshes the same link; a path that holds no file, or one too large, is refused
 * before anything is sent. A file the workspace no longer holds, such as a generated clip, shares from the stored copy
 * its conversation's log cites. A list of files learns which of them have a link under the same key.
 */
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { Context } from '@deepseek-ai/cordis'
import SessionStore, { SessionId } from '@aeven/session'
import { afterEach, describe, expect, it, vi } from 'vitest'
import MessageShareService from '../src/index.ts'

const contexts: Context[] = []
const servers: Server[] = []
afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  await Promise.all(servers.splice(0).map(server => new Promise<void>((resolve) => { server.close(() => { resolve() }) })))
})

/** A file link the API answers, for the file `name` of `sessionId` under `key`. */
function link(sessionId: string, key: string, name: string, mediaType: string, size: number): Record<string, unknown> {
  return {
    shareId: 'abcdefghijklmnopqrstuv', url: 'https://aeven.test/s/abcdefghijklmnopqrstuv', kind: 'file',
    title: name, sessionId, messageId: key, file: { name, mediaType, size }, createdAt: 1, updatedAt: 1,
  }
}

/**
 * The Aeven API's `/api/shares/files` routes on a loopback port: it records each upload and answers a file link, and
 * answers a lookup with the links of the files uploaded so far.
 */
async function api(): Promise<{
  url: string
  uploads: Array<{ query: URLSearchParams; type: string; body: string }>
  lookups: Array<Array<{ sessionId: string; key: string }>>
}> {
  const uploads: Array<{ query: URLSearchParams; type: string; body: string }> = []
  const lookups: Array<Array<{ sessionId: string; key: string }>> = []
  const links = new Map<string, Record<string, unknown>>()
  const server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => { chunks.push(chunk) })
    req.on('end', () => {
      const url = new URL(req.url ?? '/', 'http://api')
      const body = Buffer.concat(chunks)
      res.writeHead(url.pathname === '/api/shares/files/lookup' ? 200 : 201, { 'Content-Type': 'application/json' })
      if (url.pathname === '/api/shares/files/lookup') {
        const { files } = JSON.parse(body.toString('utf8')) as { files: Array<{ sessionId: string; key: string }> }
        lookups.push(files)
        res.end(JSON.stringify({ items: files.flatMap(file => links.get(`${file.sessionId}/${file.key}`) ?? []) }))
        return
      }
      uploads.push({ query: url.searchParams, type: req.headers['content-type'] ?? '', body: body.toString('utf8') })
      const sessionId = url.searchParams.get('sessionId') ?? ''
      const key = url.searchParams.get('key') ?? ''
      const answer = link(sessionId, key, url.searchParams.get('name') ?? '', req.headers['content-type'] ?? '', body.length)
      links.set(`${sessionId}/${key}`, answer)
      res.end(JSON.stringify(answer))
    })
  })
  servers.push(server)
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  return { url: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`, uploads, lookups }
}

/**
 * The service over a workspace holding `files`, by workspace path, whose absolute root is `/w`; a path under
 * `/outside/` is refused as the workspace route refuses one.
 */
async function mount(
  files: Record<string, string>, apiUrl: string, maxFileBytes = 1024, maxLookupFiles = 500,
  apps?: { shareSite: (...args: unknown[]) => Promise<unknown>; keptPage?: (...args: unknown[]) => Promise<unknown> },
  stored: { events: unknown[]; copies: Record<string, string> } = { events: [], copies: {} },
) {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(SessionStore)
  const relative = (path: string): string => path.startsWith('/w/') ? path.slice(3) : path
  ctx.provide('sessionPersistence', { snapshot: async () => ({}), inspect: async () => ({ meta: {}, events: stored.events }) } as never)
  ctx.provide('attachments', {
    objectBytes: async (id: string) => stored.copies[id] === undefined ? undefined : Buffer.byteLength(stored.copies[id]),
    readObject: async (id: string) => {
      if (stored.copies[id] === undefined) throw Object.assign(new Error('absent'), { code: 'ATTACHMENT_NOT_FOUND' })
      return new TextEncoder().encode(stored.copies[id])
    },
  } as never)
  ctx.provide('credentials', { resolve: async () => ({ value: 'token-a' }) } as never)
  ctx.provide('identityUsers', { actingUser: () => ({ id: 'owner' }), mayReach: () => true, historyStart: () => 0 } as never)
  ctx.provide('workspaceFiles', {
    locateFile: async (_sessionId: string, path: string) => {
      if (path.startsWith('/outside/')) throw new Error('refused')
      const text = files[relative(path)]
      return text === undefined ? undefined : { target: relative(path), info: { type: 'file', size: Buffer.byteLength(text) } }
    },
    workspacePath: async (_sessionId: string, path: string) => {
      if (path.startsWith('/outside/')) throw new Error('refused')
      return relative(path)
    },
  } as never)
  ctx.provide('fs', { readBytes: async (target: string) => new TextEncoder().encode(files[target]) } as never)
  if (apps !== undefined) ctx.provide('appProjects', apps as never)
  await ctx.plugin(MessageShareService, { apiUrl, maxFileBytes, maxLookupFiles } as never)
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

  it('shares a file the workspace no longer holds from the stored copy its log cites, and finds its link by that copy', async () => {
    const server = await api()
    const cited = { type: 'tool/result', data: { meta: { producedFiles: [{ attachmentId: 'sha256:clip' }] }, message: { content: [] } } }
    const service = await mount({}, server.url, 1024, 500, undefined, { events: [cited], copies: { 'sha256:clip': 'clip bytes', 'sha256:other': 'other' } })
    const sessionId = SessionId('chat')

    const shared = await service.createFile({ sessionId, path: 'fashion-film.mp4', copy: 'sha256:clip' })
    expect(shared).toMatchObject({ ok: true, value: { file: { name: 'fashion-film.mp4', mediaType: 'video/mp4', size: 10 } } })
    expect(server.uploads[0]).toMatchObject({ type: 'video/mp4', body: 'clip bytes' })
    // A copy the log does not cite is not this conversation's to share.
    await expect(service.createFile({ sessionId, path: 'other.mp4', copy: 'sha256:other' })).resolves.toEqual({ ok: false, error: { code: 'target-not-found' } })
    expect(server.uploads).toHaveLength(1)

    const found = await service.fileLinks({ files: [{ sessionId, path: 'fashion-film.mp4', copy: 'sha256:clip' }] })
    expect(found).toMatchObject({ ok: true, value: { links: [{ sessionId, path: 'fashion-film.mp4', link: { url: 'https://aeven.test/s/abcdefghijklmnopqrstuv' } }] } })
  })

  it('finds the links of the files that have one, by workspace path, in batches of maxLookupFiles', async () => {
    const server = await api()
    const service = await mount({ 'clips/run.mp4': 'mp4 bytes', 'notes.md': '# Notes' }, server.url, 1024, 1)
    const sessionId = SessionId('chat')
    await service.createFile({ sessionId, path: 'clips/run.mp4' })

    const found = await service.fileLinks({
      files: [{ sessionId, path: '/w/clips/run.mp4' }, { sessionId, path: 'notes.md' }, { sessionId, path: '/outside/a.txt' }],
    })

    expect(found).toEqual({
      ok: true,
      value: { links: [{ sessionId, path: '/w/clips/run.mp4', link: expect.objectContaining({ url: 'https://aeven.test/s/abcdefghijklmnopqrstuv' }) as unknown }] },
    })
    // The refused path never reaches the API; the other two go one per call.
    expect(server.lookups).toEqual([
      [{ sessionId: 'chat', key: server.uploads[0]?.query.get('key') }],
      [{ sessionId: 'chat', key: expect.stringMatching(/^file:[0-9a-f]{40}$/) as string }],
    ])
  })

  it('sends a web page with the address of its running app, and refuses it when the app cannot be put online', async () => {
    const server = await api()
    const shareSite = vi.fn(async (...args: unknown[]) => (args[1] === 'app/index.html'
      ? { url: 'https://sabc.aeven.app/' }
      : { refused: 'build-failed' }))
    const service = await mount({ 'app/index.html': '<p>app', 'broken/index.html': '<p>', 'notes.txt': 'n' }, server.url, 1024, 500, { shareSite })
    const sessionId = SessionId('chat')

    await service.createFile({ sessionId, path: 'app/index.html' })
    expect(server.uploads[0]?.query.get('site')).toBe('https://sabc.aeven.app/')
    expect(shareSite).toHaveBeenCalledWith(sessionId, 'app/index.html', 'owner', expect.any(AbortSignal))

    await expect(service.createFile({ sessionId, path: 'broken/index.html' })).resolves.toEqual({ ok: false, error: { code: 'unavailable' } })
    await service.createFile({ sessionId, path: 'notes.txt' })
    expect(server.uploads).toHaveLength(2)
    expect(server.uploads[1]?.query.has('site')).toBe(false)
    expect(shareSite).toHaveBeenCalledTimes(2)
  })

  it('shares a page only another device holds from the copy that device kept, and finds its link again', async () => {
    const server = await api()
    const page = '/outside/water/index.html'
    const shareSite = vi.fn(async () => ({ url: 'https://swater.aeven.app/' }))
    const keptPage = vi.fn(async (...args: unknown[]) => (args[1] === page
      ? { size: 5, read: async () => new TextEncoder().encode('<p>wa') }
      : undefined))
    const service = await mount({}, server.url, 1024, 500, { shareSite, keptPage })
    const sessionId = SessionId('chat')

    const shared = await service.createFile({ sessionId, path: page })
    expect(shared).toMatchObject({ ok: true, value: { file: { name: 'index.html', mediaType: 'text/html', size: 5 } } })
    expect(server.uploads[0]).toMatchObject({ type: 'text/html', body: '<p>wa' })
    expect(server.uploads[0]?.query.get('site')).toBe('https://swater.aeven.app/')
    expect(keptPage).toHaveBeenCalledWith(sessionId, page, 'owner', expect.any(AbortSignal))

    const found = await service.fileLinks({ files: [{ sessionId, path: page }, { sessionId, path: '/outside/gone.html' }] })
    expect(found).toMatchObject({ ok: true, value: { links: [{ path: page, link: { url: 'https://aeven.test/s/abcdefghijklmnopqrstuv' } }] } })
    expect(server.lookups).toEqual([[{ sessionId: 'chat', key: server.uploads[0]?.query.get('key') }]])
    await expect(service.createFile({ sessionId, path: '/outside/gone.html' })).resolves.toEqual({ ok: false, error: { code: 'target-not-found' } })
  })

  it('refuses a kept page past maxFileBytes, and one whose bytes have yet to arrive, without calling the API', async () => {
    const server = await api()
    const keptPage = async (...args: unknown[]) => ({
      size: args[1] === '/outside/big.html' ? 2000 : 5, read: async () => { throw new Error('yet to arrive') },
    })
    const service = await mount({}, server.url, 1024, 500, { shareSite: async () => ({ url: 'https://s.aeven.app/' }), keptPage })
    const sessionId = SessionId('chat')

    await expect(service.createFile({ sessionId, path: '/outside/big.html' })).resolves.toEqual({ ok: false, error: { code: 'too-large' } })
    await expect(service.createFile({ sessionId, path: '/outside/late.html' })).resolves.toEqual({ ok: false, error: { code: 'unavailable' } })
    expect(server.uploads).toEqual([])
  })
})
