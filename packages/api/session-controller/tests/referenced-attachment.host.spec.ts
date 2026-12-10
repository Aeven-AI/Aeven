import type { SessionEvent } from '@aeven/session'
import { describe, expect, it } from 'vitest'
import { referencedAttachment } from '../src/commands.ts'

const ID = 'sha256:6329f0699110b95d437a5567527bfe0d9fdb4cc3f7bdfb3a68fe8d3614aa3704'
const COPY = { attachmentId: ID, mediaType: 'image/jpeg', width: 2695, height: 1555, bytes: 404545, name: 'booking-bcn.jpeg' }

/** The log of a Turn whose closing reply showed a screenshot the model saved in its folder. */
const events = [
  { type: 'turn/start', seq: 1, time: 1, data: { turn: 1 } },
  { type: 'reply-images/stored', seq: 2, time: 2, data: { turn: 1, images: [{ messageSeq: 1, source: '/chats/trip/booking-bcn.jpeg', attachment: COPY }] } },
  { type: 'turn/end', seq: 3, time: 3, data: { turn: 1, reason: { kind: 'completed' } } },
] as unknown as SessionEvent[]

describe('attachments a Session log cites', () => {
  it('include the stored copy of a local image a reply shows', () => {
    expect(referencedAttachment(events, 'image', ID)).toEqual(COPY)
  })

  it('do not offer that copy as a file, nor an image the log never stored', () => {
    expect(referencedAttachment(events, 'file', ID)).toBeUndefined()
    expect(referencedAttachment(events, 'image', `sha256:${'0'.repeat(64)}`)).toBeUndefined()
  })
})
