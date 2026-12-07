// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import type { ClientRemote, SessionId } from '@aeven/api-remotes/client'
import { canPreviewFile } from '../src/client/open-with.tsx'

describe('sidebar viewer selection', () => {
  it.each(['pdf', 'doc', 'docx', 'docm', 'xls', 'xlsx', 'xlsm', 'ppt', 'pptx', 'ppsx', 'odt', 'ods', 'odp', 'pages', 'numbers', 'key', 'rtf'])(
    'hands .%s documents to the desktop without reading them as text', async (extension) => {
      const read = vi.fn()
      const remote = { workspaceFiles: { read } } as unknown as ClientRemote
      expect(await canPreviewFile(remote, 'session' as SessionId, `/workspace/report.${extension}`)).toBe(false)
      expect(read).not.toHaveBeenCalled()
    },
  )

  it('keeps images in the sidebar and detects other binary files through the workspace reader', async () => {
    const read = vi.fn().mockResolvedValue({ ok: false, error: { code: 'workspace-file/not-text' } })
    const remote = { workspaceFiles: { read } } as unknown as ClientRemote
    expect(await canPreviewFile(remote, 'session' as SessionId, 'image.png')).toBe(true)
    expect(read).not.toHaveBeenCalled()
    expect(await canPreviewFile(remote, 'session' as SessionId, 'unknown.bin')).toBe(false)
    read.mockResolvedValue({ ok: true, value: { text: 'notes' } })
    expect(await canPreviewFile(remote, 'session' as SessionId, 'notes.md')).toBe(true)
  })

  it.each(['workspace-file/not-found', 'workspace-file/outside-workspace'])(
    'shows a page this Host cannot read (%s) when the Host serves it on the preview site, and no other such file', async (code) => {
      const read = vi.fn().mockResolvedValue({ ok: false, error: { code } })
      const remote = { workspaceFiles: { read } } as unknown as ClientRemote
      const asked: string[] = []
      vi.stubGlobal('fetch', vi.fn(async (_url: unknown, init?: { body?: string }) => {
        const { path } = JSON.parse(init?.body ?? '{}') as { path: string }
        asked.push(path)
        const served = path === `/Users/other/${code}/water-world/index.html`
        return new Response(JSON.stringify(served
          ? { origin: 'https://p--water.sites.test', url: 'https://p--water.sites.test/', grant: 'g', name: 'water', hostSuffix: '.sites.test', sharing: false, address: 'https://water.sites.test/', app: false }
          : { error: 'not found' }), { status: served ? 200 : 404, headers: { 'Content-Type': 'application/json' } })
      }))
      try {
        const session = `session-${code}` as SessionId
        expect(await canPreviewFile(remote, session, `/Users/other/${code}/water-world/index.html`)).toBe(true)
        expect(await canPreviewFile(remote, session, `/Users/other/${code}/gone/index.html`)).toBe(false)
        // A file that is not a page has no site to ask.
        expect(await canPreviewFile(remote, session, `/Users/other/${code}/notes.md`)).toBe(false)
        expect(asked).toEqual([`/Users/other/${code}/water-world/index.html`, `/Users/other/${code}/gone/index.html`])
      } finally {
        vi.unstubAllGlobals()
      }
    },
  )
})
