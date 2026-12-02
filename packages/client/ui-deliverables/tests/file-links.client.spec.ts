// @vitest-environment jsdom
/**
 * Prose file links: which file a scheme-less destination names, and how a
 * click opens it — the sidebar first, the Host's desktop where it is the
 * reader's own, a PDF in a new browser tab otherwise, and a browser download
 * for any other file.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { fileLinkTarget, openProducedFile, producedFileLinks, type FileOpening } from '../src/client/file-links.ts'

const DIGEST = '86ec77a0b7a0a8e14f0f5528d3a6cebf4cb92c4c122c457030c0d5a80c82d566'

/** Records every anchor the module clicks to start a download. */
function captureDownloads(): string[] {
  const downloads: string[] = []
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    downloads.push(this.href)
  })
  return downloads
}

/** Records every URL the module opens in a new browser tab. */
function captureTabs(): string[] {
  const tabs: string[] = []
  vi.spyOn(window, 'open').mockImplementation((url) => {
    tabs.push(String(url))
    return null
  })
  return tabs
}

/** File routes that name their inputs, with a sidebar answer and desktop capability per test. */
function opening(previews: boolean, canOpenPath: boolean) {
  return {
    previewFile: vi.fn<FileOpening['previewFile']>(() => Promise.resolve(previews)),
    fileUrl: (path: string, download?: boolean) => `https://app.test/file?path=${path}${download === true ? '&download' : ''}`,
    attachmentUrl: (id: string, download?: boolean) => `https://app.test/attachment?id=${id}${download === true ? '&download' : ''}`,
    canOpenPath: () => canOpenPath,
    openFile: vi.fn<FileOpening['openFile']>(),
  } satisfies FileOpening
}

afterEach(() => { vi.restoreAllMocks() })

describe('fileLinkTarget', () => {
  it('reads a stored copy from its place in the attachment store', () => {
    const copy = { kind: 'attachment', attachmentId: `sha256:${DIGEST}` }
    expect(fileLinkTarget(`../attachments/86/${DIGEST}`, '/w')).toEqual(copy)
    expect(fileLinkTarget(`/home/avn/attachments/v1/objects/86/${DIGEST}`, '/w')).toEqual(copy)
    // A prefix that is not the digest's own is a path that only looks like the store.
    expect(fileLinkTarget(`attachments/ff/${DIGEST}`, undefined)).toEqual({ kind: 'path', path: `attachments/ff/${DIGEST}` })
  })

  it('reads any other destination as a workspace path, decoded and relative to the root', () => {
    expect(fileLinkTarget('Applications/Open/Letter%20Open.pdf', '/w')).toEqual({ kind: 'path', path: 'Applications/Open/Letter Open.pdf' })
    expect(fileLinkTarget('./out/cv.pdf', '/w')).toEqual({ kind: 'path', path: 'out/cv.pdf' })
    expect(fileLinkTarget('/w/out/cv.pdf', '/w/')).toEqual({ kind: 'path', path: 'out/cv.pdf' })
    expect(fileLinkTarget('/elsewhere/cv.pdf', '/w')).toEqual({ kind: 'path', path: '/elsewhere/cv.pdf' })
    expect(fileLinkTarget('100%.pdf', undefined)).toEqual({ kind: 'path', path: '100%.pdf' })
    // The root itself and an empty destination name no file.
    expect(fileLinkTarget('/w', '/w')).toBeUndefined()
    expect(fileLinkTarget('./', undefined)).toBeUndefined()
  })
})

describe('openProducedFile', () => {
  it('stops at the sidebar when it shows the file, passing the stored copy along', async () => {
    const downloads = captureDownloads()
    const routes = opening(true, true)
    openProducedFile({ path: 'clip.mp4', attachmentId: 'sha256:a' }, routes)
    await vi.waitFor(() => { expect(routes.previewFile).toHaveBeenCalledWith('clip.mp4', 'https://app.test/attachment?id=sha256:a') })
    await Promise.resolve()
    expect(routes.openFile).not.toHaveBeenCalled()
    expect(downloads).toEqual([])
  })

  it('opens on the desktop when the sidebar cannot, and downloads where the Host is not the reader\'s', async () => {
    const downloads = captureDownloads()
    const tabs = captureTabs()
    const local = opening(false, true)
    openProducedFile({ path: 'cv.pdf' }, local)
    await vi.waitFor(() => { expect(local.openFile).toHaveBeenCalledWith('cv.pdf') })
    expect(downloads).toEqual([])
    expect(tabs).toEqual([])

    openProducedFile({ path: 'cv.docx', attachmentId: 'sha256:b' }, opening(false, false))
    await vi.waitFor(() => { expect(downloads).toEqual(['https://app.test/attachment?id=sha256:b&download']) })
    expect(tabs).toEqual([])
  })

  it('shows a PDF in a new browser tab where the Host is not the reader\'s, before asking the sidebar', () => {
    const downloads = captureDownloads()
    const tabs = captureTabs()
    const web = opening(false, false)
    openProducedFile({ path: 'cv/2026/cv.pdf', attachmentId: 'sha256:e' }, web)
    openProducedFile({ path: 'Letter.PDF' }, web)
    // Synchronous: the new tab opens within the click, which keeps the browser's user activation.
    expect(tabs).toEqual(['https://app.test/attachment?id=sha256:e', 'https://app.test/file?path=Letter.PDF'])
    expect(web.previewFile).not.toHaveBeenCalled()
    expect(downloads).toEqual([])
  })
})

describe('a produced file missing on this Host (#761)', () => {
  it('opens the path on the desktop and downloads the stored copy when the Host has nothing there', async () => {
    const downloads = captureDownloads()
    const local = opening(false, true)
    openProducedFile({ path: 'Rainbow_High_Set_of_6_Dolls.jpg', attachmentId: 'sha256:2abf' }, local)
    await vi.waitFor(() => { expect(local.openFile).toHaveBeenCalled() })
    const [path, onMissing] = local.openFile.mock.calls[0] ?? []
    expect(path).toBe('Rainbow_High_Set_of_6_Dolls.jpg')
    expect(downloads).toEqual([])
    onMissing?.()
    expect(downloads).toEqual(['https://app.test/attachment?id=sha256:2abf&download'])
  })

  it('leaves a file without a stored copy to the refusal dialog', async () => {
    const local = opening(false, true)
    openProducedFile({ path: 'notes.txt' }, local)
    await vi.waitFor(() => { expect(local.openFile).toHaveBeenCalledWith('notes.txt') })
  })

  it('opens the produced path a basename link names, not <cwd>/<basename>', async () => {
    const routes = opening(false, true)
    const link = producedFileLinks('/w', () => [{ path: '/w/out/crops/Rainbow.jpg' }], routes).resolve('Rainbow.jpg')
    expect(link?.href).toBe('https://app.test/file?path=/w/out/crops/Rainbow.jpg')
    link?.open()
    await vi.waitFor(() => { expect(routes.openFile).toHaveBeenCalledWith('/w/out/crops/Rainbow.jpg') })
  })
})

describe('producedFileLinks', () => {
  it('links a path to its workspace file and opens it the way a produced file opens', async () => {
    const downloads = captureDownloads()
    const routes = opening(false, false)
    const link = producedFileLinks('/w', () => [], routes).resolve('Applications/Open/Letter%20Open.docx')
    expect(link?.href).toBe('https://app.test/file?path=Applications/Open/Letter Open.docx')
    expect(link?.title).toBe('Applications/Open/Letter Open.docx')
    link?.open()
    await vi.waitFor(() => { expect(downloads).toEqual(['https://app.test/file?path=Applications/Open/Letter%20Open.docx&download']) })
    expect(routes.previewFile).toHaveBeenCalledWith('Applications/Open/Letter Open.docx')
  })

  it('downloads a stored copy, which names no path the sidebar could show', () => {
    const downloads = captureDownloads()
    const routes = opening(true, true)
    const link = producedFileLinks('/w', () => [], routes).resolve(`../attachments/86/${DIGEST}`)
    expect(link?.href).toBe(`https://app.test/attachment?id=sha256:${DIGEST}`)
    expect(link?.title).toBeUndefined()
    link?.open()
    expect(downloads).toEqual([`https://app.test/attachment?id=sha256:${DIGEST}&download`])
    expect(routes.previewFile).not.toHaveBeenCalled()
  })

  it('opens a file the Turn produced from its stored copy, where the page cannot reach the Host', () => {
    const tabs = captureTabs()
    const routes = opening(false, false)
    const produced = [{ path: '/w/pdf-test/Motivation_Letter.pdf', attachmentId: 'sha256:c' }]
    const link = producedFileLinks('/w', () => produced, routes).resolve('pdf-test/Motivation_Letter.pdf')
    expect(link?.href).toBe('https://app.test/attachment?id=sha256:c')
    link?.open()
    expect(tabs).toEqual(['https://app.test/attachment?id=sha256:c'])
    // Without a known root, a relative link names the one produced path ending in it, and two such paths name neither.
    const rootless = producedFileLinks(undefined, () => produced, routes).resolve('pdf-test/Motivation_Letter.pdf')
    expect(rootless?.href).toBe('https://app.test/attachment?id=sha256:c')
    const twice = [...produced, { path: '/elsewhere/pdf-test/Motivation_Letter.pdf', attachmentId: 'sha256:d' }]
    expect(producedFileLinks(undefined, () => twice, routes).resolve('pdf-test/Motivation_Letter.pdf')?.href)
      .toBe('https://app.test/file?path=pdf-test/Motivation_Letter.pdf')
    // A produced file without a copy keeps the workspace route, under the produced path.
    expect(producedFileLinks('/w', () => [{ path: '/w/a.pdf' }], routes).resolve('a.pdf')?.href).toBe('https://app.test/file?path=/w/a.pdf')
  })

  it('resolves nothing for a destination that names no file', () => {
    expect(producedFileLinks('/w', () => [], opening(true, true)).resolve('/w')).toBeUndefined()
  })
})
