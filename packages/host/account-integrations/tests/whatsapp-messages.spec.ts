/** Which of the messages a linked number received can wake a bot. */
import { describe, expect, it } from 'vitest'
import { receivedMessages } from '../src/whatsapp.ts'

/** One message as the daemon's `list_messages` answers it. */
const message = (change: Record<string, unknown> = {}) => ({
  id: 'A1', chat_jid: '31612345678@s.whatsapp.net', sender_name: 'Ana', is_from_me: false, is_group: false,
  timestamp: '2026-12-20T10:00:00Z', content: 'Can I come tomorrow?', ...change,
})

describe('messages a linked number received', () => {
  it('names the sender by the number of the chat', () => {
    expect(receivedMessages({ messages: [message()] })).toEqual({
      size: 1,
      received: [{ id: 'A1', chat: '31612345678@s.whatsapp.net', phone: '+31612345678', name: 'Ana', at: '2026-12-20T10:00:00Z', text: 'Can I come tomorrow?' }],
    })
  })

  it('leaves out what the owner sent, groups, channels and status posts, and still counts the page', () => {
    const left = [
      message({ is_from_me: true }), message({ is_group: true, chat_jid: '1203630@g.us' }), message({ chat_jid: 'status@broadcast' }),
      message({ chat_jid: '1203@newsletter' }),
    ]
    expect(receivedMessages({ messages: left })).toEqual({ size: 4, received: [] })
    expect(receivedMessages({ messages: null })).toEqual({ size: 0, received: [] })
  })

  it('gives no number for a chat whose number WhatsApp hides, and names what a message without text carries', () => {
    const [hidden] = receivedMessages({ messages: [message({ chat_jid: '99887766@lid', content: undefined, media_type: 'image' })] }).received
    expect(hidden).not.toHaveProperty('phone')
    expect(hidden).toMatchObject({ chat: '99887766@lid', text: '', media: 'image' })
  })
})
