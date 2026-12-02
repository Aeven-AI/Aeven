// @vitest-environment jsdom
/**
 * Where a card reads its picture from: the Host's small card picture first for every kind, addressed by the picture
 * id the list gave so a browser keeps it for good, then the stored copy or the file.
 */
import { describe, expect, it } from 'vitest'
import type { Artifact, ArtifactId } from '@aeven/host-artifacts/types'
import { pictureSources } from '../src/client/pictures.ts'

function artifact(fields: Partial<Artifact> & Pick<Artifact, 'path' | 'kind'>): Artifact {
  return { id: fields.path as ArtifactId, sessionId: 's1' as Artifact['sessionId'], name: fields.path, title: fields.path, createdAt: 1, ...fields }
}

/** One source as its route and the query fields a card depends on. */
function read(source: string): { route: string; copy: string | null; id: string | null; film: string | null; path: string | null } {
  const url = new URL(source)
  const field = (name: string): string | null => url.searchParams.get(name)
  return { route: url.pathname, copy: field('copy'), id: field('id'), film: field('film'), path: field('path') }
}

const alone = { pdfBeside: () => undefined, fileUrl: (_session: string, path: string) => `http://localhost/api/workspace-file?path=${path}` }

describe('pictureSources', () => {
  it('asks a generated picture\'s small card picture, by its id, before the full-size copy', () => {
    const sources = pictureSources(artifact({ path: 'cat.png', kind: 'image', stored: true, attachmentId: 'sha256:cat', thumb: 'a'.repeat(40) }), alone)
    expect(sources.map(read)).toEqual([
      { route: '/api/artifact-preview', copy: 'sha256:cat', id: 'a'.repeat(40), film: null, path: 'cat.png' },
      { route: '/api/attachment-file', copy: null, id: 'sha256:cat', film: null, path: null },
    ])
  })

  it('asks a generated clip\'s frame, by its id, before the clip', () => {
    const sources = pictureSources(artifact({ path: 'clip.mp4', kind: 'video', stored: true, attachmentId: 'sha256:clip', thumb: 'b'.repeat(40) }), alone)
    expect(sources.map(read)).toEqual([
      { route: '/api/artifact-preview', copy: 'sha256:clip', id: 'b'.repeat(40), film: null, path: 'clip.mp4' },
      { route: '/api/attachment-file', copy: null, id: 'sha256:clip', film: null, path: null },
    ])
  })

  it('asks a Motion film\'s picture from its stored film, and from its folder when it stored none', () => {
    const stored = pictureSources(artifact({ path: '/work/film/index.html', kind: 'motion', attachmentId: 'sha256:film', thumb: 'c'.repeat(40) }), alone)
    expect(stored.map(read)).toEqual([
      { route: '/api/artifact-preview', copy: 'sha256:film', id: 'c'.repeat(40), film: '1', path: '/work/film/index.html' },
    ])
    const folder = pictureSources(artifact({ path: '/work/film/index.html', kind: 'motion' }), alone)
    // Without a stored film the Host draws the film its folder bundles into, so the address still asks for a film.
    expect(folder.map(read)).toEqual([{ route: '/api/artifact-preview', copy: null, id: null, film: '1', path: '/work/film/index.html' }])
  })

  it('draws a file here from the file, one not here from its stored copy, and falls back to the file only for a picture or clip', () => {
    expect(pictureSources(artifact({ path: '/work/a.md', kind: 'document', version: 'v1' }), alone).map(read)).toEqual([
      { route: '/api/artifact-preview', copy: null, id: null, film: null, path: '/work/a.md' },
    ])
    expect(pictureSources(artifact({ path: '/work/a.pdf', kind: 'pdf', missing: true, attachmentId: 'sha256:pdf' }), alone).map(read)).toEqual([
      { route: '/api/artifact-preview', copy: 'sha256:pdf', id: null, film: null, path: '/work/a.pdf' },
    ])
    expect(pictureSources(artifact({ path: '/work/a.png', kind: 'image', version: 'v1' }), alone).map(read)).toEqual([
      { route: '/api/artifact-preview', copy: null, id: null, film: null, path: '/work/a.png' },
      { route: '/api/workspace-file', copy: null, id: null, film: null, path: '/work/a.png' },
    ])
  })

  it('shows an Office file by the picture of the PDF exported beside it, then by its own', () => {
    const pdf = artifact({ path: '/work/cv.pdf', kind: 'pdf', version: 'v1', thumb: 'd'.repeat(40) })
    const sources = pictureSources(artifact({ path: '/work/cv.docx', kind: 'document', version: 'v1' }), { ...alone, pdfBeside: () => pdf })
    expect(sources.map(read)).toEqual([
      { route: '/api/artifact-preview', copy: null, id: 'd'.repeat(40), film: null, path: '/work/cv.pdf' },
      { route: '/api/artifact-preview', copy: null, id: null, film: null, path: '/work/cv.docx' },
    ])
  })
})
