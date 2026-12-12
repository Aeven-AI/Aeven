/** An artifact's own address: its conversation with the file and stored copy after `#!`, read back the same way. */
import { describe, expect, it } from 'vitest'
import type { Artifact, ArtifactId } from '@aeven/host-artifacts/types'
import { artifactHref, cardHref, linkedArtifact, opensNowhere, withKnownCopy } from '../src/client/links.ts'

const UUID = '45df5e4a-4133-4743-a3ec-dd98619df5a1'

function artifact(over: Partial<Artifact> = {}): Artifact {
  return {
    id: 'a' as ArtifactId, sessionId: `session-${UUID}` as Artifact['sessionId'], path: '/Users/me/Aeven/vase & co/index.html',
    name: 'index.html', title: 'Vase', kind: 'page', createdAt: 1, ...over,
  }
}

describe('artifact links', () => {
  it('addresses the conversation and names the file and its copy after #!', () => {
    const href = artifactHref(artifact({ attachmentId: 'att-1' }))
    const url = new URL(href, 'https://chat.example')
    expect(url.pathname).toBe(`/c/${UUID}`)
    expect(linkedArtifact(url.pathname, url.hash)).toEqual({
      sessionId: `session-${UUID}`, path: '/Users/me/Aeven/vase & co/index.html', attachmentId: 'att-1',
    })
  })

  it('spells a bare conversation id with the agent marker', () => {
    const url = new URL(artifactHref(artifact({ sessionId: UUID as Artifact['sessionId'] })), 'https://chat.example')
    expect(url.pathname).toBe(`/c/agent-${UUID}`)
    expect(linkedArtifact(url.pathname, url.hash)?.sessionId).toBe(UUID)
  })

  it('opens the copy stored since for an address written before the file had one', () => {
    const film = artifact({ path: '/Users/me/project/tmp/film.mp4', kind: 'video', attachmentId: 'att-later' })
    const old = { sessionId: film.sessionId, path: film.path }
    expect(withKnownCopy(old, [artifact(), film]).attachmentId).toBe('att-later')
    expect(withKnownCopy(old, undefined)).toBe(old)
    expect(withKnownCopy({ ...old, attachmentId: 'att-own' }, [film]).attachmentId).toBe('att-own')
    // The same path in another conversation is another file.
    expect(withKnownCopy({ ...old, sessionId: 'session-other' as Artifact['sessionId'] }, [film]).attachmentId).toBeUndefined()
  })

  it('names no artifact without a file, or away from a conversation address', () => {
    expect(linkedArtifact(`/c/${UUID}`, '')).toBeUndefined()
    expect(linkedArtifact(`/c/${UUID}`, '#!other=1')).toBeUndefined()
    expect(linkedArtifact(`/c/${UUID}`, '#file=%2Fa.html')).toBeUndefined()
    expect(linkedArtifact('/created', '#!file=%2Fa.html')).toBeUndefined()
  })
})

describe('a Created card of a file another device holds', () => {
  it('opens nowhere without a stored copy, so the page shows the missing-file dialog instead of the conversation', () => {
    expect(opensNowhere(artifact({ kind: 'image', missing: true }))).toBe(true)
    expect(opensNowhere(artifact({ kind: 'image', missing: true, attachmentId: 'att-1' }))).toBe(false)
    expect(opensNowhere(artifact({ kind: 'image' }))).toBe(false)
    // A page may still be served on the conversation's preview site.
    expect(opensNowhere(artifact({ kind: 'page', missing: true }))).toBe(false)
  })

  it('links a published app whose files are not here to its site, and any other card to its conversation', () => {
    expect(cardHref(artifact({ missing: true, site: 'https://second-scrub-castle.aeven.app/' }))).toBe('https://second-scrub-castle.aeven.app/')
    expect(cardHref(artifact({ missing: true }))).toBe(artifactHref(artifact()))
  })
})
