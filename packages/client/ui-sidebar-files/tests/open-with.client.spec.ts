// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ClientRemote, SessionId } from '@aeven/api-remotes/client'
import { canPreviewFile } from '../src/client/open-with.tsx'

/**
 * Answer the file route's HEAD requests: 404 for the paths named absent, 200 for every other path. Site lookups, the
 * POST requests the preview site answers, find no site.
 */
function fileRoute(absent: readonly string[] = []) {
  const heads: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: { method?: string }) => {
    if (init?.method !== 'HEAD') return new Response(JSON.stringify({ error: 'not found' }), { status: 404 })
    const path = new URL(url).searchParams.get('path') ?? ''
    heads.push(path)
    return new Response(null, { status: absent.includes(path) ? 404 : 200 })
  }))
  return heads
}

afterEach(() => { vi.unstubAllGlobals() })

describe('sidebar viewer selection', () => {
  it.each(['pdf', 'doc', 'docx', 'docm', 'xls', 'xlsx', 'xlsm', 'ppt', 'pptx', 'ppsx', 'odt', 'ods', 'odp', 'pages', 'numbers', 'key', 'rtf'])(
    'hands .%s documents to another application without reading them as text', async (extension) => {
      fileRoute()
      const read = vi.fn()
      const remote = { workspaceFiles: { read } } as unknown as ClientRemote
      expect(await canPreviewFile(remote, 'session' as SessionId, `/workspace/report.${extension}`)).toBe('external')
      expect(read).not.toHaveBeenCalled()
    },
  )

  it('keeps images in the sidebar and detects other binary files through the workspace reader', async () => {
    fileRoute()
    const read = vi.fn().mockResolvedValue({ ok: false, error: { code: 'workspace-file/not-text' } })
    const remote = { workspaceFiles: { read } } as unknown as ClientRemote
    expect(await canPreviewFile(remote, 'session' as SessionId, 'image.png')).toBe('viewer')
    expect(read).not.toHaveBeenCalled()
    expect(await canPreviewFile(remote, 'session' as SessionId, 'unknown.bin')).toBe('external')
    read.mockResolvedValue({ ok: true, value: { text: 'notes' } })
    expect(await canPreviewFile(remote, 'session' as SessionId, 'notes.md')).toBe('viewer')
  })

  it('reports a picture, a clip, or a document the file route does not serve as missing, unless a copy is at hand', async () => {
    const heads = fileRoute(['shot.png', 'film.mp4', 'report.pdf'])
    const remote = { workspaceFiles: { read: vi.fn() } } as unknown as ClientRemote
    const session = 'session' as SessionId
    expect(await canPreviewFile(remote, session, 'shot.png')).toBe('missing')
    expect(await canPreviewFile(remote, session, 'film.mp4')).toBe('missing')
    expect(await canPreviewFile(remote, session, 'report.pdf')).toBe('missing')
    expect(await canPreviewFile(remote, session, 'shot.png', true)).toBe('viewer')
    expect(await canPreviewFile(remote, session, 'report.pdf', true)).toBe('external')
    expect(heads).toEqual(['shot.png', 'film.mp4', 'report.pdf'])
  })

  it('leaves the open to report a file route it cannot reach', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('offline') }))
    const remote = { workspaceFiles: { read: vi.fn() } } as unknown as ClientRemote
    expect(await canPreviewFile(remote, 'session' as SessionId, 'shot.png')).toBe('viewer')
  })

  it.each(['workspace-file/not-found', 'workspace-file/outside-workspace'])(
    'shows a file this Host cannot read (%s) from its preview site or the file route, and reports any other as missing', async (code) => {
      const read = vi.fn().mockResolvedValue({ ok: false, error: { code } })
      const remote = { workspaceFiles: { read } } as unknown as ClientRemote
      const asked: string[] = []
      const served = `/Users/other/${code}/served.md`
      vi.stubGlobal('fetch', vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
        if (init?.method === 'HEAD') return new Response(null, { status: new URL(url).searchParams.get('path') === served ? 200 : 404 })
        const { path } = JSON.parse(init?.body ?? '{}') as { path: string }
        asked.push(path)
        const site = path === `/Users/other/${code}/water-world/index.html`
        return new Response(JSON.stringify(site
          ? { origin: 'https://p--water.sites.test', url: 'https://p--water.sites.test/', grant: 'g', name: 'water', hostSuffix: '.sites.test', sharing: false, address: 'https://water.sites.test/', app: false }
          : { error: 'not found' }), { status: site ? 200 : 404, headers: { 'Content-Type': 'application/json' } })
      }))
      const session = `session-${code}` as SessionId
      expect(await canPreviewFile(remote, session, `/Users/other/${code}/water-world/index.html`)).toBe('viewer')
      expect(await canPreviewFile(remote, session, `/Users/other/${code}/gone/index.html`)).toBe('missing')
      // A file that is not a page has no site to ask; the file route may still serve the copy the conversation stored.
      expect(await canPreviewFile(remote, session, `/Users/other/${code}/notes.md`)).toBe('missing')
      expect(await canPreviewFile(remote, session, served)).toBe('served')
      expect(asked).toEqual([`/Users/other/${code}/water-world/index.html`, `/Users/other/${code}/gone/index.html`])
    },
  )
})
