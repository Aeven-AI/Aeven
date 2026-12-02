/**
 * Text files rebuilt from a Session log: a write sets a Markdown or text file's text, later edits change it in order,
 * a failed call changes nothing, and other kinds of file are not rebuilt.
 */
import { describe, expect, it } from 'vitest'
import type { SessionEvent } from '@aeven/session'
import { rebuildTexts } from '../src/log-text.ts'

let seq = 0

/** A tool call and its result, as the log records them. */
function call(name: string, args: unknown, isError = false): SessionEvent[] {
  const callId = `call-${String(++seq)}`
  return [
    { type: 'tool/call', seq, data: { callId, name, arguments: JSON.stringify(args) } },
    { type: 'tool/result', seq, data: { message: { source: { callId }, content: [{ isError }] } } },
  ] as unknown as SessionEvent[]
}

describe('rebuildTexts', () => {
  it('rebuilds a written Markdown file with its later edits applied in order', () => {
    const texts = rebuildTexts([
      ...call('write', { file_path: '/work/plan.md', content: '# Plan\n\nstep one\nstep one' }),
      ...call('edit', { file_path: '/work/plan.md', old_string: 'step one', new_string: 'step 1' }),
      ...call('edit', { file_path: '/work/plan.md', edits: [{ old_string: 'Plan', new_string: 'Roadmap' }] }),
      ...call('edit', { files: [{ file_path: '/work/plan.md', old_string: 'step', new_string: 'stage', replace_all: true }] }),
    ])
    expect(texts.get('/work/plan.md')).toBe('# Roadmap\n\nstage 1\nstage one')
  })

  it('keeps the text a failed call would have changed, and starts over at a later write', () => {
    const texts = rebuildTexts([
      ...call('write', { file_path: 'notes.txt', content: 'a' }),
      ...call('edit', { file_path: 'notes.txt', old_string: 'a', new_string: 'b' }, true),
      ...call('str_replace_editor', { command: 'create', path: 'todo.md', file_text: 'x y' }),
      ...call('str_replace_editor', { command: 'str_replace', path: 'todo.md', old_str: 'y', new_str: 'z' }),
    ])
    expect(texts.get('notes.txt')).toBe('a')
    expect(texts.get('todo.md')).toBe('x z')
  })

  it('rebuilds only Markdown and text files, and ignores edits to a file it never saw written', () => {
    const texts = rebuildTexts([
      ...call('write', { file_path: '/work/index.html', content: '<h1>x</h1>' }),
      ...call('edit', { file_path: '/work/old.md', old_string: 'a', new_string: 'b' }),
      ...call('write', { file_path: '/work/bad.md' }),
    ])
    expect([...texts.keys()]).toEqual([])
  })
})
