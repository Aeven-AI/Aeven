import type { SessionEvent } from '@aeven/session'
import { describe, expect, it } from 'vitest'
import { citedAttachments } from '../src/cited-attachments.ts'

const ID = 'sha256:6329f0699110b95d437a5567527bfe0d9fdb4cc3f7bdfb3a68fe8d3614aa3704'
const COPY = { attachmentId: ID, mediaType: 'image/jpeg', width: 2695, height: 1555, bytes: 404545, name: 'booking-bcn.jpeg' }

/** The log of a Turn whose closing reply showed a screenshot the model saved in its folder. */
const events = [
  { type: 'turn/start', seq: 1, time: 1, data: { turn: 1 } },
  { type: 'reply-images/stored', seq: 2, time: 2, data: { turn: 1, images: [{ messageSeq: 1, source: '/chats/trip/booking-bcn.jpeg', attachment: COPY }] } },
  { type: 'turn/end', seq: 3, time: 3, data: { turn: 1, reason: { kind: 'completed' } } },
] as unknown as SessionEvent[]

/** A message showing the image `sha256:<seq>`, noting every time its data is read. */
function watched(seq: number, reads: number[] = []): SessionEvent {
  const data = { content: [{ type: 'image', attachment: { ...COPY, attachmentId: `sha256:${String(seq)}` } }] }
  return {
    type: 'user/message', seq, time: seq,
    get data() {
      reads.push(seq)
      return data
    },
  } as unknown as SessionEvent
}

describe('attachments a Session log cites', () => {
  it('include the stored copy of a local image a reply shows', async () => {
    expect((await citedAttachments(events)).images.get(ID)).toEqual(COPY)
  })

  it('do not offer that copy as a file, nor an image the log never stored', async () => {
    const cited = await citedAttachments(events)
    expect(cited.files.get(ID)).toBeUndefined()
    expect(cited.images.get(`sha256:${'0'.repeat(64)}`)).toBeUndefined()
  })

  it('are read once for all the pictures of a chat, then only from the events logged since', async () => {
    const reads: number[] = []
    const log = Array.from({ length: 100 }, (_, seq) => watched(seq, reads))

    await Promise.all([citedAttachments(log), citedAttachments([...log]), citedAttachments(log.slice(0, 40))])
    const cited = await citedAttachments(log)
    expect([...cited.images.keys()]).toEqual(log.map((_, seq) => `sha256:${String(seq)}`))
    expect(new Set(reads).size).toBe(100)
    const perEvent = reads.length / 100

    reads.length = 0
    const grown = [...log, watched(100, reads)]
    expect((await citedAttachments(grown)).images.has('sha256:100')).toBe(true)
    expect(reads).toEqual(Array.from({ length: perEvent }, () => 100))
  })

  it('of one log are never those of another that begins with the same event', async () => {
    const shared = watched(0)
    const one = [shared, watched(1)]
    const other = [shared, watched(2)]
    const longer = [shared, watched(3), watched(4)]

    const [first, second, third] = await Promise.all([citedAttachments(one), citedAttachments(other), citedAttachments(longer)])
    expect([...first.images.keys()]).toEqual(['sha256:0', 'sha256:1'])
    expect([...second.images.keys()]).toEqual(['sha256:0', 'sha256:2'])
    expect([...third.images.keys()]).toEqual(['sha256:0', 'sha256:3', 'sha256:4'])
    expect((await citedAttachments([])).images.size).toBe(0)
  })
})
