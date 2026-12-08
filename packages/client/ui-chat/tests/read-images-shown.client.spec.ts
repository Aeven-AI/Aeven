/**
 * The Turn's image index records which stored copies its replies show, so the closed Turn's tail can leave those
 * images to the reply.
 */
import { describe, expect, it } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import type { ConversationNodeDefinition } from '@aeven/client-ui-conversation/client'
import { registerReadImages, type ReadImages } from '../src/client/conversation-nodes/read-images.ts'

type Definition = ConversationNodeDefinition<ReadImages & { calls: ReadonlySet<string> }>

function definition(): Definition {
  let captured: Definition | undefined
  const ctx = { uiConversation: { events: { register: (value: Definition) => { captured = value } } } }
  registerReadImages(ctx as unknown as Context)
  if (captured === undefined) throw new Error('read-images did not register')
  return captured
}

describe('read-images shown copies', () => {
  it('records the attachment id of every copy reply-images/stored names', () => {
    const read = definition()
    const event = {
      type: 'reply-images/stored', seq: 9, time: 0,
      data: {
        turn: 1,
        images: [
          { source: '/w/shots/cancel%20page.png', attachment: { attachmentId: 'sha256:aaa' } },
          { source: '/w/shots/menu.png', attachment: { attachmentId: 'sha256:bbb' } },
        ],
      },
    }
    const start = read.start?.({} as never, {} as never) as ReadImages & { calls: ReadonlySet<string> }
    const next = read.update?.({ state: start } as never, { event } as never) as ReadImages
    expect([...next.shown]).toEqual(['sha256:aaa', 'sha256:bbb'])
    expect(next.byPath.get('/w/shots/cancel page.png')).toEqual({ attachmentId: 'sha256:aaa' })
  })
})
