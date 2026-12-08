/**
 * Whether a reply shows its own Markdown image: a generated-image frame takes the images it draws, and every other
 * image stays where the reply put it, the Turn's produced images included.
 */
import { describe, expect, it } from 'vitest'
import { replyImageVisible } from '../src/client/chat/AssistantNodeView.tsx'

const PINK = '/datadrive/apps/aeven-hosted/home/sandbox/accounts/b1b1/chats/shots/hero-nofx.png'

describe('replyImageVisible', () => {
  it('keeps a produced image in the reply that shows it, whatever the Turn produced', () => {
    expect(replyImageVisible(PINK, { cwd: undefined, generated: undefined })).toBe(true)
    const generated = { callIds: new Set<string>(), attachmentIds: new Set(['sha256:abc']), sources: new Set(['out/a.png']) }
    expect(replyImageVisible(PINK, { cwd: '/datadrive/apps/aeven-hosted/home/sandbox/accounts/b1b1/chats', generated })).toBe(true)
  })

  it('leaves a generated image to its frame, by path relative to the workspace or by attachment id', () => {
    const generated = { callIds: new Set<string>(), attachmentIds: new Set(['sha256:abc']), sources: new Set(['out/a.png']) }
    const context = { cwd: '/w', generated }
    expect(replyImageVisible('/w/out/a.png', context)).toBe(false)
    expect(replyImageVisible('image:sha256:abc', context)).toBe(false)
    expect(replyImageVisible('/w/out/b.png', context)).toBe(true)
  })
})
