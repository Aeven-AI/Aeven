/**
 * The chats a copy carries: the messages a person reads in a chat's log, its transcript, the text a project brief is
 * written from, and the files a received copy lists in Created.
 */
import { describe, expect, it } from 'vitest'
import type { SessionEvent } from '@aeven/session'
import { briefSource, chatLines, transcriptOf } from '../src/chats.ts'
import { openingText, receivedFiles } from '../src/index.ts'

const event = (seq: number, type: string, data: unknown) => ({ type, seq, time: seq, data }) as unknown as SessionEvent
const text = (value: string) => [{ type: 'text', text: value }]

describe('chatLines', () => {
  it('omits a prompt replaced by an admin removal notice, including its attachments', () => {
    const prompt = event(0, 'user/message', { role: 'user', source: { kind: 'user' }, content: [
      ...text('removed'), { type: 'image', attachment: { attachmentId: 'private', mediaType: 'image/png' } },
    ] })
    const notice = event(1, 'user/message', { role: 'user', source: { kind: 'removal' }, content: text('notice') })
    if (notice.type !== 'user/message') throw new Error('expected a user message')
    expect(chatLines([prompt, { ...notice, surfaceOp: { op: 'replace', start: prompt.seq, end: prompt.seq },
      sourceEventSeqs: [prompt.seq] }], 'Owner')).toEqual([])
  })


  it('keeps people\'s messages and Æven\'s replies, names each author, and drops what a rewind discarded', () => {
    const lines = chatLines([
      event(0, 'user/message', { role: 'user', source: { kind: 'user' }, content: text('First') }),
      event(1, 'user/message', { role: 'user', source: { kind: 'plugin', plugin: 'memory', form: 'notice' }, content: text('context') }),
      event(2, 'assistant/message', { turn: 0, step: 0, message: { role: 'assistant', content: [{ type: 'reasoning', text: 'hm' }, ...text('Hello')] } }),
      event(3, 'group/message', { role: 'user', source: { kind: 'user', sender: { account: 'b', name: 'Nat' } }, content: text('Hi') }),
      event(4, 'user/message', { role: 'user', source: { kind: 'user' }, content: text('Discarded') }),
      event(5, 'session/rewind', { seq: 4 }),
    ], 'Olivier')
    expect(lines.map(line => [line.author, line.text])).toEqual([['Olivier', 'First'], ['Æven', 'Hello'], ['Nat', 'Hi']])
  })
})

describe('transcriptOf', () => {
  it('names each picture once beside the transcript', () => {
    const image = { attachmentId: 'att-1', mediaType: 'image/jpeg' }
    const transcript = transcriptOf('Logo', [
      { author: 'Olivier', text: 'This one', images: [image] },
      { author: 'Æven', text: '', images: [image] },
    ], 'Chats from Olivier/Logo')
    expect(transcript.path).toBe('Chats from Olivier/Logo/transcript.md')
    expect(transcript.text).toBe('# Logo\n\n**Olivier:**\n\nThis one\n\n![](image-1.jpg)\n\n**Æven:**\n\n![](image-1.jpg)\n')
    expect([...transcript.images]).toEqual([['att-1', 'Chats from Olivier/Logo/image-1.jpg']])
  })
})

describe('briefSource', () => {
  it('keeps the newest messages of the newest chats within the byte budget', () => {
    const chats = [
      { title: 'New', lines: [{ author: 'A', text: 'old line', images: [] }, { author: 'B', text: 'new line', images: [] }] },
      { title: 'Older', lines: [{ author: 'A', text: 'kept out', images: [] }] },
    ]
    expect(briefSource(chats, 1000)).toBe('## Chat: New\nA: old line\nB: new line\n\n## Chat: Older\nA: kept out\n')
    expect(briefSource(chats, 26)).toBe('## Chat: New\nB: new line\n')
    expect(briefSource([{ title: 'Empty', lines: [] }], 1000)).toBe('')
  })
})

describe('receivedFiles', () => {
  it('lists the app pages and documents, without build output or the chat transcripts', () => {
    expect(receivedFiles([
      'index.html', 'bakery/package.json', 'bakery/index.html', 'notes/index.html', 'docs/menu.pdf', 'bakery/dist/report.pdf',
      'Chats from Olivier/Logo/transcript.md', 'Chats from Olivier/Logo/brief.docx', 'README.md',
    ], 'Chats from Olivier')).toEqual(['index.html', 'bakery/index.html', 'docs/menu.pdf'])
  })
})

describe('openingText', () => {
  it('points at the brief and the transcripts only when the copy carries them, and leaves publishing to the person', () => {
    expect(openingText('', 'Plan', false, undefined, false)).toBe(
      'Someone sent the person a copy of the project "Plan"; its files are this chat\'s folder. Introduce the project to the person in a few sentences.',
    )
    const full = openingText('Olivier', 'Plan', true, 'Chats from Olivier', true)
    expect(full).toContain('Read PROJECT-BRIEF.md first')
    expect(full).toContain('"Chats from Olivier"')
    expect(full).toContain('Publishing it stays theirs to decide.')
  })
})
