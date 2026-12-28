// @vitest-environment jsdom
/**
 * ui-deliverables browser half: the derivation contract of
 * `producedForClosing` over engine-published Turn data and the plugin registrations' fiber-teardown removal
 * (HMR safety) against the real SlotRegistry.
 */
import { Context } from '@deepseek-ai/cordis'
import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SessionLiveEventEntry, UseProjection } from '@aeven/api-session-controller/client'
import {
  ConversationNodeAssembler, UiConversation,
} from '@aeven/client-ui-conversation/client'
import type {
  ConversationLocationDataSource, ConversationLocationDataStore, ConversationMatch, ConversationNodeDefinition,
  ConversationStartMatch, ConversationTimelineSnapshot, ConversationTurnDataMap, ConversationViewDefinition,
  ConversationViewNode, TurnLocation,
} from '@aeven/client-ui-conversation/client'
import { SlotRegistry } from '@aeven/client-ui-renderer/client'
import { apply as applyLocale, inject as localeInject } from '@aeven/client-locale/client'
import type { ChatFileMentions, TurnTailOwnerProps } from '@aeven/client-ui-chat/client'
import { RemoteError, stubSettingsScope } from '@aeven/client-test-runtime'
import { ProducedFiles, type ProducedFilesInjected } from '../src/client/ProducedFiles.tsx'
import {
  basename, deliverablesDefinition, producedFileMentions, producedForClosing, selectProducedFiles,
  type DeliverablesTurnData, type ProducedFile, type ProducedFilesMatch,
} from '../src/client/turn-deliverables.ts'
import { apply, inject } from '../src/client/index.ts'
import type { ImageAttachmentRef } from '@aeven/attachment'
import type { SessionEvent } from '@aeven/session/types'
import { SessionId } from '@aeven/session'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

/** A Session with no projection values; the rows below carry their files in the match. */
const noProjection = ((_key: string, selector?: (value: undefined) => unknown) => selector?.(undefined)) as UseProjection

class TestTurnDataStore implements ConversationLocationDataStore<ConversationTurnDataMap> {
  private readonly values = new Map<string, unknown>()
  private readonly sources = new Map<string, ConversationLocationDataSource<unknown>>()

  get<Key extends Extract<keyof ConversationTurnDataMap, string>>(
    key: Key,
  ): Readonly<ConversationTurnDataMap[Key]> | undefined {
    return this.values.get(key) as Readonly<ConversationTurnDataMap[Key]> | undefined
  }

  source<Key extends Extract<keyof ConversationTurnDataMap, string>>(
    key: Key,
  ): ConversationLocationDataSource<Readonly<ConversationTurnDataMap[Key]> | undefined> {
    let source = this.sources.get(key)
    if (source === undefined) {
      source = { getSnapshot: () => this.get(key), subscribe: () => () => {} }
      this.sources.set(key, source)
    }
    return source as ConversationLocationDataSource<Readonly<ConversationTurnDataMap[Key]> | undefined>
  }

  set<Key extends Extract<keyof ConversationTurnDataMap, string>>(
    key: Key,
    value: ConversationTurnDataMap[Key],
  ): void {
    this.values.set(key, value)
  }
}

/** A Turn as the conversation locates it; `loaded: false` is one whose `turn/start` the loaded window lacks. */
const turnLocation = (turn: number, deliverables?: DeliverablesTurnData, loaded = true): TurnLocation => {
  const data = new TestTurnDataStore()
  if (deliverables !== undefined) data.set('deliverables', deliverables)
  const start = loaded ? { type: 'turn/start', seq: 0, time: 0, data: { turn } } as SessionEvent<'turn/start'> : undefined
  return { turn, start, end: undefined, status: 'closed', steps: [], data }
}

/** The files a selector match lists, or null for a declined or projected match. */
const filesOf = (match: ProducedFilesMatch | null): readonly ProducedFile[] | null =>
  Array.isArray(match) ? match as readonly ProducedFile[] : null

const produced = (...values: ReadonlyArray<readonly [seq: number, path: string]>): DeliverablesTurnData => ({
  produced: values.map(([seq, path]) => ({ seq, path, created: false })),
})

function tailOwner(
  data: DeliverablesTurnData | undefined,
  seq: number,
  openFile: (path: string) => void = () => {},
  turn = 1,
): TurnTailOwnerProps {
  return { seq, openFile, turn: turnLocation(turn, data) }
}

interface TimelineSnapshot {
  readonly timeline: ConversationTimelineSnapshot
}

class TestEventDefinitions {
  entries(): readonly ConversationNodeDefinition[] { return [deliverablesDefinition] }
  fallbackEntry(): ConversationNodeDefinition | undefined { return undefined }
}

class TestViewDefinitions {
  entries(): readonly ConversationViewDefinition[] { return [timelineViewDefinition] }
}

const timelineViewDefinition: ConversationViewDefinition<ConversationViewNode, TimelineSnapshot> = {
  target: 'test',
  create: () => {
    let current: TimelineSnapshot = { timeline: { turnOrder: [], turns: new Map() } }
    return {
      empty: current,
      replace: ({ timeline }) => (current = { timeline }),
      apply: ({ timeline }) => (current = { timeline }),
    }
  },
}

function at(
  seq: number,
  type: string,
  data: unknown,
): SessionLiveEventEntry {
  return {
    type: 'event',
    event: {
      seq, time: seq * 1_000, type, data,
      ...(type === 'tool/result' ? { surfaceOp: 'append' } : {}),
    } as SessionEvent,
  }
}

function matched(input: SessionLiveEventEntry, role: 'start'): ConversationStartMatch
function matched(input: SessionLiveEventEntry, role: 'update'): ConversationMatch
function matched(input: SessionLiveEventEntry, role: ConversationMatch['role']): ConversationMatch {
  return { event: input.event, role, location: { kind: 'unresolved' } }
}

function call(
  seq: number,
  callId: string,
  name: string,
  args: Readonly<Record<string, unknown>>,
  turn = 1,
): SessionLiveEventEntry {
  return rawCall(seq, callId, name, JSON.stringify(args), turn)
}

function rawCall(
  seq: number,
  callId: string,
  name: string,
  argsRaw: string,
  turn = 1,
): SessionLiveEventEntry {
  return at(
    seq,
    'tool/call',
    { turn, step: 1, callId, name, arguments: argsRaw },
  )
}

function result(seq: number, callId: string, isError = false, turn = 1): SessionLiveEventEntry {
  return at(seq, 'tool/result', {
    turn,
    step: 1,
    message: {
      source: { type: 'tool-result', callId },
      content: [{ type: 'tool-result', content: [], isError }],
    },
  })
}

function assembler(entries: readonly SessionLiveEventEntry[], hasMore = false): ConversationNodeAssembler {
  const value = new ConversationNodeAssembler(new TestEventDefinitions(), new TestViewDefinitions())
  value.replaceWindow(entries, hasMore)
  value.activateTarget('test')
  return value
}

function deliverablesOf(value: ConversationNodeAssembler, turn = 1): Readonly<DeliverablesTurnData> | undefined {
  const snapshot = value.snapshot('test') as TimelineSnapshot
  return snapshot.timeline.turns.get(turn)?.data.get('deliverables')
}

describe('produced-file Turn data', () => {
  it('lists verified generated Office and PDF outputs without an extension filter', () => {
    const producedFiles = ['report.pdf', 'report.docx', 'book.xlsx', 'slides.pptx', 'letter.pages', 'book.numbers', 'slides.key', 'data.csv']
      .map((path, index) => ({ path, created: index !== 2 }))
    const value = assembler([
      at(1, 'turn/start', { turn: 1 }),
      call(2, 'generate', 'bash', { command: 'generate documents', output_files: producedFiles.map(file => file.path) }),
      at(3, 'tool/result', {
        turn: 1, step: 1, meta: { producedFiles },
        message: { source: { type: 'tool-result', callId: 'generate' }, content: [{ type: 'tool-result', content: [] }] },
      }),
    ])
    expect(selectProducedFiles(tailOwner(deliverablesOf(value), 4))).toEqual(
      producedFiles.map(file => ({ ...file, counts: undefined, declared: true })),
    )
  })

  it('deduplicates paths in first-seen order and stops at the closing Assistant seq', () => {
    const data = produced(
      [3, 'out/index.html'],
      [4, 'out/app.css'],
      [4, 'out/index.html'],
      [8, 'after.txt'],
    )
    expect(producedForClosing(data, 6)).toEqual(['out/index.html', 'out/app.css'])
    expect(filesOf(selectProducedFiles(tailOwner(data, 6)))?.map(file => file.path)).toEqual(['out/index.html', 'out/app.css'])
    expect(producedForClosing(undefined)).toEqual([])
    expect(selectProducedFiles(tailOwner(undefined, 9, () => {}, 2))).toBeNull()
  })

  it('folds successful first-party mutation paths from their raw arguments', () => {
    const value = assembler([
      at(1, 'turn/start', { turn: 1 }),
      call(2, 'write', 'write', {
        file_path: 'out/index.html', path: 'wrong-write.txt', content: '<html></html>',
      }),
      result(3, 'write'),
      call(4, 'edit', 'edit', {
        file_path: 'out/app.css', path: 'wrong-edit.txt', old_string: 'red', new_string: 'blue',
        replace_all: false,
      }),
      result(5, 'edit'),
      call(6, 'create', 'str_replace_editor', {
        command: 'create', path: 'notes/new.md', file_path: 'wrong-create.txt', file_text: 'new',
      }),
      result(7, 'create'),
      call(8, 'replace', 'str_replace_editor', {
        command: 'str_replace', path: 'notes/existing.md', old_str: 'old', new_str: 'new',
      }),
      result(9, 'replace'),
      call(10, 'delete-text', 'str_replace_editor', {
        command: 'str_replace', path: 'notes/deleted-text.md', old_str: 'remove me',
      }),
      result(11, 'delete-text'),
      call(12, 'insert', 'str_replace_editor', {
        command: 'insert', path: 'notes/inserted.md', insert_line: 1, new_str: 'line',
      }),
      result(13, 'insert'),
    ])

    expect(producedForClosing(deliverablesOf(value))).toEqual([
      'out/index.html',
      'out/app.css',
      'notes/new.md',
      'notes/existing.md',
      'notes/deleted-text.md',
      'notes/inserted.md',
    ])
  })

  it.each([
    { caseName: 'write omits content', name: 'write', args: { file_path: 'write.txt' } },
    { caseName: 'write has non-string content', name: 'write', args: { file_path: 'write.txt', content: 1 } },
    {
      caseName: 'edit omits old_string', name: 'edit',
      args: { file_path: 'edit.txt', new_string: 'new' },
    },
    {
      caseName: 'edit has an empty old_string', name: 'edit',
      args: { file_path: 'edit.txt', old_string: '', new_string: 'new' },
    },
    {
      caseName: 'edit omits new_string', name: 'edit',
      args: { file_path: 'edit.txt', old_string: 'old' },
    },
    {
      caseName: 'edit does not change the string', name: 'edit',
      args: { file_path: 'edit.txt', old_string: 'same', new_string: 'same' },
    },
    {
      caseName: 'edit has a non-boolean replace_all', name: 'edit',
      args: { file_path: 'edit.txt', old_string: 'old', new_string: 'new', replace_all: 'yes' },
    },
    {
      caseName: 'editor create omits file_text', name: 'str_replace_editor',
      args: { command: 'create', path: 'create.txt' },
    },
    {
      caseName: 'editor create has non-string file_text', name: 'str_replace_editor',
      args: { command: 'create', path: 'create.txt', file_text: 1 },
    },
    {
      caseName: 'editor replace omits old_str', name: 'str_replace_editor',
      args: { command: 'str_replace', path: 'replace.txt', new_str: 'new' },
    },
    {
      caseName: 'editor replace has an empty old_str', name: 'str_replace_editor',
      args: { command: 'str_replace', path: 'replace.txt', old_str: '' },
    },
    {
      caseName: 'editor replace has non-string new_str', name: 'str_replace_editor',
      args: { command: 'str_replace', path: 'replace.txt', old_str: 'old', new_str: 1 },
    },
    {
      caseName: 'editor insert omits insert_line', name: 'str_replace_editor',
      args: { command: 'insert', path: 'insert.txt', new_str: 'new' },
    },
    {
      caseName: 'editor insert has a fractional insert_line', name: 'str_replace_editor',
      args: { command: 'insert', path: 'insert.txt', insert_line: 1.5, new_str: 'new' },
    },
    {
      caseName: 'editor insert has a negative insert_line', name: 'str_replace_editor',
      args: { command: 'insert', path: 'insert.txt', insert_line: -1, new_str: 'new' },
    },
    {
      caseName: 'editor insert omits new_str', name: 'str_replace_editor',
      args: { command: 'insert', path: 'insert.txt', insert_line: 1 },
    },
  ])('ignores a successful result when $caseName', ({ name, args }) => {
    const value = assembler([
      at(1, 'turn/start', { turn: 1 }),
      call(2, 'malformed', name, args),
      result(3, 'malformed'),
    ])

    expect(producedForClosing(deliverablesOf(value))).toEqual([])
  })

  it('ignores editor views, unsupported tools, failures, interruptions, malformed calls, and orphan results', () => {
    const replacement = result(25, 'replacement')
    const value = assembler([
      at(1, 'turn/start', { turn: 1 }),
      call(2, 'view', 'str_replace_editor', { command: 'view', path: 'viewed.txt' }),
      result(3, 'view'),
      call(4, 'read', 'read', { file_path: 'input.txt' }),
      result(5, 'read'),
      call(6, 'unknown', 'custom_edit', { file_path: 'custom.txt', path: 'custom.txt' }),
      result(7, 'unknown'),
      call(8, 'failed', 'write', { file_path: 'failed.txt', content: 'x' }),
      result(9, 'failed', true),
      call(10, 'interrupted', 'edit', {
        file_path: 'interrupted.txt', old_string: 'old', new_string: 'new',
      }),
      rawCall(11, 'invalid-json', 'write', '{'),
      result(12, 'invalid-json'),
      rawCall(13, 'null-args', 'write', 'null'),
      result(14, 'null-args'),
      rawCall(15, 'array-args', 'edit', '[]'),
      result(16, 'array-args'),
      call(17, 'missing-path', 'write', { content: 'x' }),
      result(18, 'missing-path'),
      call(19, 'blank-path', 'edit', {
        file_path: '   ', old_string: 'old', new_string: 'new',
      }),
      result(20, 'blank-path'),
      call(21, 'missing-editor-path', 'str_replace_editor', { command: 'create', file_text: 'x' }),
      result(22, 'missing-editor-path'),
      result(23, 'orphan'),
      call(24, 'replacement', 'str_replace_editor', {
        command: 'insert', path: 'replaced.txt', insert_line: 0, new_str: 'new',
      }),
      {
        ...replacement,
        event: {
          ...replacement.event,
          surfaceOp: { op: 'replace', start: 1, end: 1 },
        } as SessionEvent,
      },
      at(26, 'turn/end', { turn: 1, reason: { kind: 'interrupted' } }),
    ])

    expect(producedForClosing(deliverablesOf(value))).toEqual([])
  })

  it('rejects an invalid start match and preserves state for an unrelated update', () => {
    const startMatch = matched(at(1, 'turn/start', { turn: 1 }), 'start')
    const emptyContext: Parameters<typeof deliverablesDefinition.start>[0] = {
      key: 'deliverables:1',
      kind: 'deliverables',
      id: '1',
      matches: [startMatch],
      start: startMatch,
      state: undefined,
      current: new Map(),
    }
    const reader: Parameters<typeof deliverablesDefinition.start>[2] = { previous: () => undefined }
    const state = deliverablesDefinition.start(emptyContext, startMatch, reader)
    const unrelated = matched(at(2, 'turn/end', { turn: 1, reason: { kind: 'completed' } }), 'update')
    const context: Parameters<typeof deliverablesDefinition.update>[0] = { ...emptyContext, state }

    expect(() => deliverablesDefinition.start(
      emptyContext,
      unrelated as ConversationStartMatch,
      reader,
    ))
      .toThrow('deliverables start requires turn/start')
    expect(deliverablesDefinition.update(context, unrelated)).toBe(state)
  })

  it('replays a tail page once prepend supplies its missing Turn start', () => {
    const value = assembler([
      call(10, 'late', 'write', { file_path: 'history.txt', content: 'history' }),
      result(11, 'late'),
    ], true)
    expect(deliverablesOf(value)).toBeUndefined()

    value.prepend([at(1, 'turn/start', { turn: 1 })], false)
    value.flush()
    expect(producedForClosing(deliverablesOf(value))).toEqual(['history.txt'])
  })

  it('extends the same Turn data incrementally on live append', () => {
    const value = assembler([
      at(1, 'turn/start', { turn: 1 }),
      call(2, 'first', 'write', { file_path: 'first.txt', content: 'first' }),
      result(3, 'first'),
    ])
    const first = deliverablesOf(value)
    expect(producedForClosing(first)).toEqual(['first.txt'])

    value.append(call(4, 'second', 'edit', {
      file_path: 'second.txt', old_string: 'before', new_string: 'after',
    }))
    value.flush()
    expect(deliverablesOf(value)).toBe(first)

    value.append(result(5, 'second'))
    value.flush()
    expect(producedForClosing(deliverablesOf(value))).toEqual(['first.txt', 'second.txt'])
  })
})

describe('produced images (#761)', () => {
  /** A produced image's stored copy as a tool result shares it: an image block with its full reference. */
  const rainbow = {
    attachmentId: 'sha256:2abf4a2f', mediaType: 'image/jpeg', bytes: 622650, width: 1736, height: 1830,
    name: 'Rainbow_High_Set_of_6_Dolls.jpg',
  } as unknown as ImageAttachmentRef

  function imageResult(seq: number, callId: string, producedFiles: unknown, images: readonly unknown[]): SessionLiveEventEntry {
    return at(seq, 'tool/result', {
      turn: 1, step: 1, ...producedFiles === undefined ? {} : { meta: { producedFiles } },
      message: {
        source: { type: 'tool-result', callId },
        content: [{ type: 'tool-result', content: images.map(attachment => ({ type: 'image', attachment })) }],
      },
    })
  }

  it('carries the full image reference of a copy the producing result shares', () => {
    const value = assembler([
      at(1, 'turn/start', { turn: 1 }),
      call(2, 'crop', 'bash', { command: 'python crop.py', output_files: ['Rainbow_High_Set_of_6_Dolls.jpg'] }),
      imageResult(3, 'crop', [{ path: 'Rainbow_High_Set_of_6_Dolls.jpg', created: true, attachmentId: rainbow.attachmentId }], [rainbow]),
    ])
    expect(selectProducedFiles(tailOwner(deliverablesOf(value), 4))).toEqual([
      { path: 'Rainbow_High_Set_of_6_Dolls.jpg', created: true, counts: undefined, attachmentId: rainbow.attachmentId, image: rainbow, declared: true },
    ])
  })

  it('takes the reference from a later result of the Turn that shares the copy, as a desktop records it', () => {
    const path = '/Users/elizabethtrejo/.aeven/chats/Rainbow_High_Set_of_6_Dolls.jpg'
    const value = assembler([
      at(1, 'turn/start', { turn: 1 }),
      call(2, 'crop', 'bash', { command: 'python crop.py', output_files: [path] }),
      imageResult(3, 'crop', [{ path, created: true, attachmentId: rainbow.attachmentId }], []),
      call(4, 'view', 'read_image', { path }),
      imageResult(5, 'view', undefined, [rainbow]),
    ])
    expect(filesOf(selectProducedFiles(tailOwner(deliverablesOf(value), 6)))?.[0]?.image).toEqual(rainbow)
  })

  const props = {
    ensureWorkspacePathOpen: () => {}, revealFile: () => {},
    lightboxLabels: () => ({}) as never, previewFile: vi.fn().mockResolvedValue('shown'), previewApp: () => false, sourceApp: () => {},
    openFile: vi.fn(),
    fileUrl: (path: string) => `http://localhost/api/workspace-file?path=${path}`,
    attachmentUrl: (id: string) => `http://localhost/api/attachment-file?id=${id}`,
    isLoopback: false, useWorkspacePathOpen: vi.fn().mockReturnValue(true), t: vi.fn().mockImplementation((key: string) => key),
    useProjection: noProjection,
  }

  it('draws a produced image through the conversation renderer, the way a generated image is drawn, not as a row', () => {
    const renderImages = vi.fn().mockReturnValue(<span data-testid="rendered" />)
    const view = render(<ProducedFiles {...props} renderImages={renderImages} turn={turnLocation(3, undefined)}
      matched={[{ path: 'Rainbow_High_Set_of_6_Dolls.jpg', created: true, attachmentId: rainbow.attachmentId, image: rainbow }]} />)

    expect(renderImages).toHaveBeenCalledWith({ images: [{ attachment: rainbow }], align: 'start', layout: 'fill', turn: 3 })
    expect(view.getByTestId('rendered')).not.toBeNull()
    expect(view.container.querySelector('[data-produced-images="1"] [data-orientation="portrait"]')).not.toBeNull()
    expect(view.container.querySelector('[data-created-files]')).toBeNull()
  })

  it('opens an image drawn from its URL in the lightbox, not in the Files sidebar', () => {
    const openFile = vi.fn()
    const previewFile = vi.fn().mockResolvedValue('shown')
    const labels = { dialog: 'Preview', close: 'Close', previous: 'Previous', next: 'Next', download: 'Download' }
    const view = render(<ProducedFiles {...props} openFile={openFile} previewFile={previewFile} lightboxLabels={() => labels as never}
      matched={[{ path: 'photo.png', created: true }]} />)

    fireEvent.click(view.container.querySelector('[data-produced-images="1"] button') as HTMLElement)

    expect(document.querySelector('[role="dialog"][aria-label="Preview"]')).not.toBeNull()
    expect(openFile).not.toHaveBeenCalled()
    expect(previewFile).not.toHaveBeenCalled()
  })

  it('leaves out an image a reply of the Turn shows in its text, and keeps its row in the file table', () => {
    const renderImages = vi.fn().mockReturnValue(<span data-testid="rendered" />)
    const view = render(<ProducedFiles {...props} renderImages={renderImages} turn={turnLocation(3, undefined)}
      shownImages={new Set([rainbow.attachmentId as string])}
      matched={[{ path: 'Rainbow_High_Set_of_6_Dolls.jpg', created: true, attachmentId: rainbow.attachmentId, image: rainbow }]} />)

    expect(renderImages).not.toHaveBeenCalled()
    expect(view.container.querySelector('[data-produced-images]')).toBeNull()
    expect(view.container.querySelector('[data-created-files]')).not.toBeNull()
  })

  it('shows an image without a reference from its stored copy, and returns it to its row only when the copy fails', () => {
    const view = render(<ProducedFiles {...props}
      matched={[{ path: 'Rainbow_High_Set_of_6_Dolls_preview.jpg', created: true, attachmentId: 'sha256:3cd4812a' }]} />)
    const image = view.container.querySelector('img')
    expect(image?.getAttribute('src')).toBe('http://localhost/api/attachment-file?id=sha256:3cd4812a')
    expect(view.container.querySelector('[data-created-files]')).toBeNull()

    fireEvent.error(image as HTMLImageElement)
    expect(view.container.querySelector('[data-created-files]')).not.toBeNull()
  })
})

describe('producedFileMentions resolver', () => {
  const label = (path: string) => `打开 ${path}`

  it('resolves exact paths and unique basenames; ambiguity and unknowns stay unresolved', () => {
    const opened: string[] = []
    const resolver = producedFileMentions(
      ['out/index.html', 'a/style.css', 'b/style.css'].map(path => ({ path, created: true })),
      (file) => { opened.push(file.path) },
      label,
    )
    // Unique basename resolves to its full path; the full path rides title.
    const byBasename = resolver.resolve('index.html')
    expect(byBasename?.label).toBe('打开 out/index.html')
    expect(byBasename?.title).toBe('out/index.html')
    byBasename?.open()
    expect(opened).toEqual(['out/index.html'])
    // An exact path resolves even when its basename is ambiguous.
    const exact = resolver.resolve('a/style.css')
    expect(exact?.title).toBe('a/style.css')
    // A basename two paths share stays unresolved rather than guessing,
    // and so does a token naming nothing the turn wrote.
    expect(resolver.resolve('style.css')).toBeUndefined()
    expect(resolver.resolve('notes.md')).toBeUndefined()
    expect(basename('a\\b\\c.txt')).toBe('c.txt')
    // With no menu offered, a resolved file carries none — the platform's own
    // menu stays in place on the opener.
    expect(byBasename?.menu).toBeUndefined()
  })

  it('carries the owner menu on a resolved file where the client has one', () => {
    const menus: string[] = []
    const resolver = producedFileMentions(
      [{ path: 'out/index.html', created: true }],
      () => {},
      label,
      (path) => { menus.push(path) },
    )
    resolver.resolve('index.html')?.menu?.()
    expect(menus).toEqual(['out/index.html'])
    expect(resolver.resolve('nothing.md')).toBeUndefined()
  })
})


describe('a Turn whose turn/start the loaded window lacks', () => {
  const props = {
    ensureWorkspacePathOpen: () => {}, revealFile: () => {},
    lightboxLabels: () => ({}) as never, previewFile: vi.fn().mockResolvedValue('shown'), previewApp: () => false, sourceApp: () => {},
    openFile: vi.fn(),
    fileUrl: (path: string) => `http://localhost/api/workspace-file?path=${path}`,
    attachmentUrl: (id: string) => `http://localhost/api/attachment-file?id=${id}`,
    isLoopback: false, useWorkspacePathOpen: vi.fn().mockReturnValue(true), t: vi.fn().mockImplementation((key: string) => key),
  }
  /** A Session whose `turnDeliverables` projection holds `value`. */
  const projecting = (value: unknown): UseProjection =>
    (key: string, selector?: (value: unknown) => unknown) => {
      const current = key === 'turnDeliverables' ? value : undefined
      return selector === undefined ? current : selector(current)
    }

  it('claims the turn tail for the projection, and declines a loaded Turn that wrote nothing', () => {
    const owner = { seq: 40, openFile: () => {}, turn: turnLocation(7, undefined, false) }
    expect(selectProducedFiles(owner)).toEqual({ projectedTurn: 7 })
    expect(selectProducedFiles({ ...owner, turn: turnLocation(7) })).toBeNull()
  })

  it('lists the files the projection holds for the Turn, the built page among them', () => {
    const projection = [
      { turn: 6, produced: [{ seq: 3, path: 'earlier.md', created: true }] },
      { turn: 7, produced: [
        { seq: 12, path: '/work/vase/src/main.js', created: true, counts: { added: 40, deleted: 0 } },
        { seq: 30, path: '/work/vase/index.html', created: true, counts: { added: 85, deleted: 0 } },
      ] },
    ]
    const view = render(<ProducedFiles {...props} matched={{ projectedTurn: 7 }} seq={40} useProjection={projecting(projection)} />)
    fireEvent.click(view.getByLabelText('app.details'))
    expect(view.getByTitle('/work/vase/src/main.js')).not.toBeNull()
    expect(view.getByTitle('/work/vase/index.html')).not.toBeNull()
    expect(view.queryByTitle('earlier.md')).toBeNull()
  })

  it('renders nothing while the projection lists no files for the Turn', () => {
    const view = render(<ProducedFiles {...props} matched={{ projectedTurn: 7 }} seq={40} useProjection={projecting([])} />)
    expect(view.container.querySelector('[data-produced-files-row]')).toBeNull()
  })
})

describe('app card', () => {
  const props = {
    ensureWorkspacePathOpen: () => {}, revealFile: () => {},
    lightboxLabels: () => ({}) as never, fileUrl: (path: string) => `http://localhost/api/workspace-file?path=${path}`,
    attachmentUrl: (id: string) => `http://localhost/api/attachment-file?id=${id}`, t: vi.fn().mockImplementation((key: string) => key),
    useProjection: noProjection, isLoopback: false, useWorkspacePathOpen: vi.fn().mockReturnValue(true),
    openFile: vi.fn(), previewFile: vi.fn().mockResolvedValue('shown'), previewApp: () => false, sourceApp: () => {},
  }
  const bakery: ProducedFile[] = [
    { path: '/work/bakery/src/App.tsx', created: false, counts: { added: 9, deleted: 5 } },
    { path: '/work/bakery/about.html', created: true },
    { path: '/work/bakery/index.html', created: true },
  ]

  it('titles a Turn that made a web page with its folder and keeps the file rows behind Details', () => {
    const view = render(<ProducedFiles {...props} matched={bakery} />)
    const card = view.container.querySelector('[data-app-files]')
    expect(card?.querySelector('[title="bakery"]')).not.toBeNull()
    const rows = card?.querySelector('[data-changed-files]')?.parentElement
    expect(rows?.hasAttribute('data-open')).toBe(false)

    const details = view.getByRole('button', { name: 'app.details' })
    expect(details.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(details)
    expect(details.getAttribute('aria-expanded')).toBe('true')
    expect(rows?.hasAttribute('data-open')).toBe(true)
    expect(rows?.querySelector('[data-created-files]')).not.toBeNull()
    expect(view.getByTitle('/work/bakery/index.html')).not.toBeNull()

    fireEvent.click(details)
    expect(rows?.hasAttribute('data-open')).toBe(false)
  })

  it('never marks the header as pinned, so its title and button scroll away with the card', () => {
    vi.stubGlobal('IntersectionObserver', class {
      constructor(private readonly report: (entries: { isIntersecting: boolean }[]) => void) {}
      observe(): void { this.report([{ isIntersecting: false }]) }
      disconnect(): void {}
    })
    try {
      const view = render(<ProducedFiles {...props} matched={bakery} />)
      expect(view.container.querySelector('[data-app-files]')).not.toBeNull()
      expect(view.container.querySelector('[data-app-files] > [data-scroll]')).toBeNull()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('names an app built into an output folder after the app\'s own folder', () => {
    for (const [path, name] of [['water-tap/dist/index.html', 'water-tap'], ['/work/zenwax/.output/public/index.html', 'zenwax']] as const) {
      const view = render(<ProducedFiles {...props} matched={[{ path, created: true }]} />)
      expect(view.container.querySelector(`[data-app-files] [title="${name}"]`)).not.toBeNull()
      view.unmount()
      const entry = render(<ProducedFiles {...props} matched={[{ path, created: true, appEntry: true }]} />)
      expect(entry.container.querySelector(`[data-app-files] [title="${name}"]`)).not.toBeNull()
      entry.unmount()
    }
  })

  it('opens each delivered app at its recorded destination and leaves a reference index in the file list', () => {
    const value = assembler([
      at(1, 'turn/start', { turn: 1 }),
      call(2, 'build', 'bash', { command: 'build' }),
      at(3, 'tool/result', {
        turn: 1, step: 1,
        meta: { producedFiles: [
          { path: '/work/ref/index.html', created: true, appEntry: false },
          { path: '/work/app/dashboard.html', created: true, appEntry: true },
        ] },
        message: { source: { type: 'tool-result', callId: 'build' }, content: [{ type: 'tool-result', content: [] }] },
      }),
      call(4, 'write', 'write', { file_path: '/work/final/app/index.html', content: 'app', app_entry: true }),
      result(5, 'write'),
    ])
    const matched = filesOf(selectProducedFiles(tailOwner(deliverablesOf(value), 6)))
    const previewApp = vi.fn().mockReturnValue(true)
    const view = render(<ProducedFiles {...props} previewApp={previewApp} matched={matched ?? []} />)
    expect(view.getByTitle('/work/ref/index.html')).not.toBeNull()
    for (const button of view.getAllByLabelText('app.preview')) fireEvent.click(button)
    expect(previewApp).toHaveBeenCalledTimes(2)
    expect(previewApp).toHaveBeenNthCalledWith(1, expect.objectContaining({ path: '/work/app/dashboard.html' }))
    expect(previewApp).toHaveBeenNthCalledWith(2, expect.objectContaining({ path: '/work/final/app/index.html' }))
  })

  it('keeps reference-only indexes as rows and automatically previews unmarked command indexes', () => {
    const file = { path: '/work/index.html', created: true, declared: true as const }
    const view = render(<ProducedFiles {...props} matched={[{ ...file, appEntry: false }]} />)
    expect(view.queryByLabelText('app.preview')).toBeNull()
    view.rerender(<ProducedFiles {...props} matched={[file]} />)
    expect(view.getByLabelText('app.preview')).not.toBeNull()
  })

  it('previews the index page nearest the workspace root', async () => {
    const previewFile = vi.fn().mockResolvedValue('shown')
    const view = render(<ProducedFiles {...props} previewFile={previewFile}
      matched={[{ path: '/work/bakery/pages/menu.html', created: true }, ...bakery]} />)
    fireEvent.click(view.getByLabelText('app.preview'))
    await vi.waitFor(() => { expect(previewFile).toHaveBeenCalledWith('/work/bakery/index.html') })
  })

  it('previews the index page ahead of a shallower reference page a command saved', () => {
    const previewApp = vi.fn().mockReturnValue(true)
    const view = render(<ProducedFiles {...props} previewApp={previewApp} matched={[
      { path: '/work/ref/home.html', created: true, declared: true },
      { path: '/work/projects/bakery/index.html', created: true },
    ]} />)
    expect(view.container.querySelector('[data-app-files] [title="bakery"]')).not.toBeNull()
    fireEvent.click(view.getByLabelText('app.preview'))
    expect(previewApp).toHaveBeenCalledWith(expect.objectContaining({ path: '/work/projects/bakery/index.html' }))
  })

  it('keeps a web page a command fetched without an index page out of the app card', () => {
    const view = render(<ProducedFiles {...props} matched={[
      { path: '/work/ref/home.html', created: true, declared: true },
      { path: '/work/ref/styles.css', created: true, declared: true },
    ]} />)
    expect(view.container.querySelector('[data-app-files]')).toBeNull()
    expect(view.getByTitle('/work/ref/home.html')).not.toBeNull()
  })

  it('shows a single web page a file tool wrote as an app card', () => {
    const previewApp = vi.fn().mockReturnValue(true)
    const view = render(<ProducedFiles {...props} previewApp={previewApp} matched={[
      { path: '/work/invitation.html', created: true },
    ]} />)
    expect(view.container.querySelector('[data-app-files] [title="work"]')).not.toBeNull()
    fireEvent.click(view.getByLabelText('app.preview'))
    expect(previewApp).toHaveBeenCalledWith(expect.objectContaining({ path: '/work/invitation.html' }))
  })

  it('keeps a file-tool web page in the app card when the same Turn also has command outputs', () => {
    const value = assembler([
      at(1, 'turn/start', { turn: 1 }),
      call(2, 'fetch', 'bash', { command: 'curl https://example.com -o /work/site/ref/home.html' }),
      at(3, 'tool/result', {
        turn: 1, step: 1,
        meta: {
          producedFiles: [
            { path: '/work/site/ref/home.html', created: true },
            { path: '/work/site/assets/hero.mp4', created: true },
          ],
        },
        message: { source: { type: 'tool-result', callId: 'fetch' }, content: [{ type: 'tool-result', content: [] }] },
      }),
      call(4, 'data', 'write', { file_path: '/work/site/cv.json', content: '{}' }),
      result(5, 'data'),
      call(6, 'build', 'write', { file_path: '/work/site/index.html', content: '<!doctype html>' }),
      result(7, 'build'),
    ])
    const matched = filesOf(selectProducedFiles(tailOwner(deliverablesOf(value), 8)))
    expect(matched?.map(file => file.path)).toEqual([
      '/work/site/ref/home.html',
      '/work/site/assets/hero.mp4',
      '/work/site/index.html',
    ])
    const previewApp = vi.fn().mockReturnValue(true)
    const view = render(<ProducedFiles {...props} previewApp={previewApp} matched={matched ?? []} />)
    expect(view.container.querySelector('[data-app-files] [title="site"]')).not.toBeNull()
    fireEvent.click(view.getByLabelText('app.preview'))
    expect(previewApp).toHaveBeenCalledWith(expect.objectContaining({ path: '/work/site/index.html' }))
  })

  it('lists the code a command changed in an app beside the icon another command declared', () => {
    const ran = (seq: number, callId: string, meta?: unknown) => at(seq, 'tool/result', {
      turn: 1, step: 1, ...meta === undefined ? {} : { meta },
      message: { source: { type: 'tool-result', callId }, content: [{ type: 'tool-result', content: [] }] },
    })
    const value = assembler([
      at(1, 'turn/start', { turn: 1 }),
      // A Host that records no sources leaves what the command's own text writes.
      call(2, 'script', 'bash', { workdir: '/work', command: [
        'cp draft.ts shop/src/lib/cart.ts', "python3 - <<'PY'", "p = Path('shop/src/sheet.tsx')", 'p.write_text(s)', 'PY',
      ].join('\n') }),
      ran(3, 'script'),
      call(4, 'icon', 'bash', { workdir: '/work', command: 'make-icon', output_files: ['shop/assets/icon.png'] }),
      ran(5, 'icon', { producedFiles: [
        { path: '/work/shop/assets/icon.png', created: true }, { path: '/work/shop/src/theme.css', created: true, source: true },
      ] }),
      call(6, 'build', 'bash', { workdir: '/work/shop', command: 'npm run build' }),
      ran(7, 'build', { producedFiles: [{ path: '/work/shop/index.html', created: false, appEntry: true }] }),
    ])
    const listed = filesOf(selectProducedFiles(tailOwner(deliverablesOf(value), 8)))
    expect(listed?.map(file => file.path).sort()).toEqual([
      '/work/shop/assets/icon.png', '/work/shop/index.html', '/work/shop/src/lib/cart.ts', '/work/shop/src/sheet.tsx', '/work/shop/src/theme.css',
    ])
    const view = render(<ProducedFiles {...props} matched={listed ?? []} />)
    expect(view.container.querySelector('[data-app-files] [title="shop"]')).not.toBeNull()
    expect(view.getByRole('button', { name: /app\.details/ })).not.toBeNull()
  })

  it('previews a file-tool index page ahead of a shallower command-declared index page', () => {
    const previewApp = vi.fn().mockReturnValue(true)
    const view = render(<ProducedFiles {...props} previewApp={previewApp} matched={[
      { path: '/work/ref/index.html', created: true, declared: true },
      { path: '/work/projects/bakery/index.html', created: true },
    ]} />)
    expect(view.container.querySelector('[data-app-files] [title="bakery"]')).not.toBeNull()
    fireEvent.click(view.getByLabelText('app.preview'))
    expect(previewApp).toHaveBeenCalledWith(expect.objectContaining({ path: '/work/projects/bakery/index.html' }))
  })

  it('keeps an edited index page in the app card when a command produces media in the same Turn', () => {
    const value = assembler([
      at(1, 'turn/start', { turn: 1 }),
      call(2, 'encode', 'bash', { command: 'ffmpeg -i in.mp4 /work/site/assets/clip-720.mp4' }),
      at(3, 'tool/result', {
        turn: 1, step: 1,
        meta: { producedFiles: [{ path: '/work/site/assets/clip-720.mp4', created: true }] },
        message: { source: { type: 'tool-result', callId: 'encode' }, content: [{ type: 'tool-result', content: [] }] },
      }),
      call(4, 'patch', 'edit', {
        file_path: '/work/site/index.html', old_string: 'old.mp4', new_string: 'clip-720.mp4',
      }),
      result(5, 'patch'),
    ])
    const matched = filesOf(selectProducedFiles(tailOwner(deliverablesOf(value), 6)))
    expect(matched?.map(file => file.path)).toEqual([
      '/work/site/assets/clip-720.mp4',
      '/work/site/index.html',
    ])
    const previewApp = vi.fn().mockReturnValue(true)
    const view = render(<ProducedFiles {...props} previewApp={previewApp} matched={matched ?? []} />)
    expect(view.container.querySelector('[data-app-files] [title="site"]')).not.toBeNull()
    fireEvent.click(view.getByLabelText('app.preview'))
    expect(previewApp).toHaveBeenCalledWith(expect.objectContaining({ path: '/work/site/index.html' }))
  })

  it('previews the page by its artifact address where a plugin keeps one, so a reload opens it again', () => {
    const previewFile = vi.fn().mockResolvedValue('shown')
    const previewApp = vi.fn().mockReturnValue(true)
    const view = render(<ProducedFiles {...props} previewFile={previewFile} previewApp={previewApp} matched={bakery} />)
    fireEvent.click(view.getByLabelText('app.preview'))
    expect(previewApp).toHaveBeenCalledWith(expect.objectContaining({ path: '/work/bakery/index.html' }))
    expect(previewFile).not.toHaveBeenCalled()
  })

  /** A Turn that built an app where the sandbox let it write, then copied it into the workspace and wrote on there. */
  const moved: ProducedFile[] = [
    { path: '/Users/ana/Documents/Aeven/pagoda-island/index.html', created: true },
    { path: '/Users/ana/Documents/Aeven/pagoda-island/src/config.js', created: true },
    { path: '/Users/ana/work/3d/pagoda-island/src/scene/water.js', created: true },
    { path: '/Users/ana/work/3d/pagoda-island/src/main.js', created: true },
  ]

  it('previews the page of the folder the Turn moved the app to, under the same name', () => {
    const previewApp = vi.fn().mockReturnValue(true)
    const view = render(<ProducedFiles {...props} previewApp={previewApp} matched={moved} />)
    expect(view.container.querySelector('[data-app-files] [title="pagoda-island"]')).not.toBeNull()
    fireEvent.click(view.getByLabelText('app.preview'))
    expect(previewApp).toHaveBeenCalledWith({ path: '/Users/ana/work/3d/pagoda-island/index.html', created: true })
  })

  it('previews the page the Turn wrote in the folder it moved the app to', () => {
    const previewApp = vi.fn().mockReturnValue(true)
    const view = render(<ProducedFiles {...props} previewApp={previewApp}
      matched={[...moved.slice(0, 2), { path: '/Users/ana/work/3d/pagoda-island/web/home.html', created: true }, ...moved.slice(2)]} />)
    fireEvent.click(view.getByLabelText('app.preview'))
    expect(previewApp).toHaveBeenCalledWith(expect.objectContaining({ path: '/Users/ana/work/3d/pagoda-island/web/home.html' }))
  })

  it('keeps the page of an app whose folder the Turn left for a folder of another name', () => {
    const previewApp = vi.fn().mockReturnValue(true)
    const view = render(<ProducedFiles {...props} previewApp={previewApp}
      matched={[...bakery, { path: '/work/notes/todo.md', created: true }]} />)
    fireEvent.click(view.getByLabelText('app.preview'))
    expect(previewApp).toHaveBeenCalledWith(expect.objectContaining({ path: '/work/bakery/index.html' }))
  })

  it('names a page at the workspace root after the workspace', () => {
    const view = render(<ProducedFiles {...props} cwd="/Users/ana/zenwax/" matched={[{ path: 'index.html', created: true }]} />)
    expect(view.container.querySelector('[data-app-files] [title="zenwax"]')).not.toBeNull()
  })

  it('leaves a Turn without a web page to the plain file cards', () => {
    const view = render(<ProducedFiles {...props} matched={bakery.slice(0, 1)} />)
    expect(view.container.querySelector('[data-app-files]')).toBeNull()
    expect(view.getByTitle('/work/bakery/src/App.tsx')).not.toBeNull()
  })

  it('opens the workspace from its folder button only where the Host can open it', () => {
    const openFile = vi.fn()
    const local = render(<ProducedFiles {...props} isLoopback openFile={openFile} matched={bakery} />)
    fireEvent.click(local.getAllByRole('button', { name: /^produced\.showIn/ })[0]!)
    expect(openFile).toHaveBeenCalledWith('.')
    local.unmount()

    const remote = render(<ProducedFiles {...props} matched={bakery} />)
    expect(remote.queryByRole('button', { name: /^produced\.showIn/ })).toBeNull()
  })
})

describe('produced-file opening', () => {
  const props = {
    ensureWorkspacePathOpen: () => {}, revealFile: () => {},
    lightboxLabels: () => ({}) as never, previewApp: () => false, sourceApp: () => {},
    fileUrl: (path: string) => `http://localhost/api/workspace-file?path=${path}`,
    attachmentUrl: (id: string) => `http://localhost/api/attachment-file?id=${id}`, t: vi.fn().mockImplementation((key: string) => key),
    useProjection: noProjection }

  it.each([true, false])('previews files and opens unsupported files in the default app (created=%s)', async (created) => {
    const openFile = vi.fn()
    const previewFile = vi.fn().mockResolvedValue('shown')
    const view = render(<ProducedFiles {...props} matched={[{ path: 'report.pdf', created, counts: { added: 12, deleted: 3 } }]} openFile={openFile}
      previewFile={previewFile} isLoopback useWorkspacePathOpen={vi.fn().mockReturnValue(true)} />)
    expect(view.container.querySelector(created ? '[data-created-files]' : '[data-changed-files]')).not.toBeNull()
    expect(view.queryAllByText('changes.added')).toHaveLength(created ? 0 : 2)
    fireEvent.click(view.getByTitle('report.pdf'))
    await vi.waitFor(() => { expect(previewFile).toHaveBeenCalledWith('report.pdf') })
    expect(openFile).not.toHaveBeenCalled()
    previewFile.mockResolvedValue('external')
    fireEvent.click(view.getByTitle('report.pdf'))
    await vi.waitFor(() => { expect(openFile).toHaveBeenCalledWith('report.pdf') })
  })

  it('asks no Host to open a file the page cannot open there', async () => {
    const openFile = vi.fn()
    const previewFile = vi.fn().mockResolvedValue('external')
    const view = render(<ProducedFiles {...props} matched={[{ path: 'film.mp4', created: true }]} openFile={openFile}
      previewFile={previewFile} isLoopback={false} useWorkspacePathOpen={vi.fn().mockReturnValue(true)} />)
    fireEvent.click(view.getByTitle('film.mp4'))
    await vi.waitFor(() => { expect(previewFile).toHaveBeenCalledWith('film.mp4') })
    expect(openFile).not.toHaveBeenCalled()
  })
})

describe('plugin registration', () => {
  it('registers the tail entry and fiber disposal removes it', async () => {
    const ctx = new Context()
    await ctx.plugin(SlotRegistry).await()
    new UiConversation(ctx, { binding: () => undefined } as never)
    // The owning view's child declaration, stood up by a bench root entry.
    ctx.slots.register({
      name: 'root',
      children: { 'conversation.chat.turnTail': { kind: 'chain', scope: 'session' } },
    } as never, () => null)
    // ui-theme's Appearance row binds a durable scope through these two.
    const session = {
      canOpenWorkspacePath: () => Promise.resolve({ ok: true as const, value: true }),
    }
    ctx.provide('remote', {
      $on: () => () => {},
      $host: { home: undefined, isLoopback: false },
      session,
    } as never)
    ctx.provide('remote.session', session as never)
    const openSidebarFile = vi.fn().mockResolvedValue('shown')
    ctx.provide('sidebarFiles', {
      open: openSidebarFile,
      fileUrl: (sessionId: string, path: string) => `https://app.test/${sessionId}/${path}`,
    } as never)
    ctx.provide('settingsScope', { bind: () => stubSettingsScope().scope } as never)
    await ctx.plugin({ inject: localeInject, apply: applyLocale }).await()

    const fiber = ctx.plugin({ inject: [...inject], apply })
    await fiber.await()
    const [entry] = ctx.slots.entries('conversation.chat.turnTail')
    expect(entry).toBeDefined()
    const injectEntry = entry?.inject as ((sessionId: SessionId) => unknown) | undefined
    const injected = injectEntry?.(SessionId('preview-session')) as ProducedFilesInjected
    expect(injected.isLoopback).toBe(false)
    await injected.previewFile('site/index.html')
    expect(openSidebarFile).toHaveBeenCalledWith('preview-session', 'site/index.html')
    expect(typeof injected.ensureWorkspacePathOpen).toBe('function')
    // Served over HTTP there is no desktop to draw a file menu, so neither the
    // row nor the prose mention carries one; the platform's own menu is what
    // this reader gets on a produced file.
    expect(injected.openFileMenu).toBeUndefined()
    expect(injected.hooks.workspacePathOpen.getSnapshot()).toBeUndefined()
    ctx.emit('connection/reset')
    injected.ensureWorkspacePathOpen()
    await vi.waitFor(() => {
      expect(injected.hooks.workspacePathOpen.getSnapshot()).toBe(true)
    })
    injected.ensureWorkspacePathOpen()

    // The prose face is live while the plugin is: a produced turn yields a
    // resolver whose matches open the way the file's row does, in the Files
    // sidebar first, so the owner's desktop opener is not reached here.
    const opened: string[] = []
    const owner = tailOwner(
      produced([2, 'site/report.html']),
      3,
      (path) => { opened.push(path) },
    )
    const service = (ctx as unknown as { get(name: string): ChatFileMentions | undefined }).get('chatFileMentions')
    const mentions = service?.forClosing(owner, SessionId('s1'))
    mentions?.resolve('report.html')?.open()
    await vi.waitFor(() => { expect(openSidebarFile).toHaveBeenCalledWith('s1', 'site/report.html') })
    expect(opened).toEqual([])
    openSidebarFile.mockClear()
    // A turn that produced nothing yields no vocabulary at all.
    expect(service?.forClosing(tailOwner(undefined, 2), SessionId('s1'))).toBeUndefined()
    // Path links resolve for any step, through the Session's own workspace route,
    // and open in the sidebar first.
    const link = service?.forLinks({ cwd: '/w', openFile: (path) => { opened.push(path) } }, SessionId('s1'))
      .resolve('/w/site/report.html')
    expect(link?.href).toBe('https://app.test/s1/site/report.html')
    link?.open()
    await vi.waitFor(() => { expect(openSidebarFile).toHaveBeenCalledWith('s1', 'site/report.html') })

    await fiber.dispose()
    expect(ctx.slots.entries('conversation.chat.turnTail')).toHaveLength(0)
    // Fiber teardown retracts the service: the consumer's ctx.get sees the off state.
    expect((ctx as unknown as { get(name: string): unknown }).get('chatFileMentions')).toBeUndefined()
  })

  it('hands both surfaces the desktop file menu when the shell provides one', async () => {
    const shown: { readonly items: readonly unknown[] }[] = []
    vi.stubGlobal('window', {
      avnDesktop: {
        contextMenu: {
          show: (items: readonly unknown[]) => { shown.push({ items }); return Promise.resolve(null) },
        },
      },
    })
    const ctx = new Context()
    await ctx.plugin(SlotRegistry).await()
    new UiConversation(ctx, { binding: () => undefined } as never)
    ctx.slots.register({
      name: 'root',
      children: { 'conversation.chat.turnTail': { kind: 'chain', scope: 'session' } },
    } as never, () => null)
    const session = {
      canOpenWorkspacePath: () => Promise.resolve({ ok: true as const, value: true }),
      workspacePathApplications: () => Promise.resolve({ ok: true as const, value: [] }),
    }
    ctx.provide('remote', {
      $on: () => () => {},
      $host: { home: undefined, isLoopback: true },
      session,
    } as never)
    ctx.provide('remote.session', session as never)
    ctx.provide('sidebarFiles', { open: vi.fn().mockResolvedValue('shown') })
    ctx.provide('settingsScope', { bind: () => stubSettingsScope().scope } as never)
    await ctx.plugin({ inject: localeInject, apply: applyLocale }).await()

    const fiber = ctx.plugin({ inject: [...inject], apply })
    await fiber.await()
    const injected = ctx.slots.entries('conversation.chat.turnTail')[0]?.inject?.() as unknown as ProducedFilesInjected
    expect(typeof injected.openFileMenu).toBe('function')
    injected.openFileMenu?.('site/report.html', '/workspace')
    await vi.waitFor(() => { expect(shown).toHaveLength(1) })

    // The prose face carries the same menu, resolved per closing turn.
    const service = (ctx as unknown as { get(name: string): ChatFileMentions | undefined }).get('chatFileMentions')
    service?.forClosing(tailOwner(produced([2, 'site/report.html']), 3, () => {}), SessionId('s1'))?.resolve('report.html')?.menu?.()
    await vi.waitFor(() => { expect(shown).toHaveLength(2) })

    await fiber.dispose()
    vi.unstubAllGlobals()
  })

  it('queries the workspace opener lazily and replaces stale results after reconnect', async () => {
    const ctx = new Context()
    await ctx.plugin(SlotRegistry).await()
    new UiConversation(ctx, { binding: () => undefined } as never)
    ctx.slots.register({
      name: 'root',
      children: { 'conversation.chat.turnTail': { kind: 'chain', scope: 'session' } },
    } as never, () => null)
    const first = Promise.withResolvers<{ ok: true; value: boolean }>()
    const second = Promise.withResolvers<{ ok: true; value: boolean }>()
    const staleFailure = Promise.withResolvers<{ ok: false; error: RemoteError }>()
    const capability = vi.fn()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)
      .mockReturnValueOnce(staleFailure.promise)
      .mockResolvedValueOnce({ ok: false, error: new RemoteError('gateway/internal', 'offline', {}) })
    const session = { canOpenWorkspacePath: capability }
    ctx.provide('remote', {
      $on: () => () => {},
      $host: { home: undefined, isLoopback: true },
      session,
    } as never)
    ctx.provide('remote.session', session as never)
    ctx.provide('sidebarFiles', { open: vi.fn().mockResolvedValue('shown') })
    ctx.provide('settingsScope', { bind: () => stubSettingsScope().scope } as never)
    await ctx.plugin({ inject: localeInject, apply: applyLocale }).await()
    const fiber = ctx.plugin({ inject: [...inject], apply })
    await fiber.await()
    const entry = ctx.slots.entries('conversation.chat.turnTail')[0]
    const injected = entry?.inject?.() as unknown as ProducedFilesInjected

    injected.ensureWorkspacePathOpen()
    injected.ensureWorkspacePathOpen()
    expect(capability).toHaveBeenCalledOnce()
    ctx.emit('connection/reset')
    expect(capability).toHaveBeenCalledTimes(2)
    first.resolve({ ok: true, value: false })
    await Promise.resolve()
    expect(injected.hooks.workspacePathOpen.getSnapshot()).toBeUndefined()
    second.resolve({ ok: true, value: true })
    await vi.waitFor(() => { expect(injected.hooks.workspacePathOpen.getSnapshot()).toBe(true) })

    ctx.emit('connection/reset')
    ctx.emit('connection/reset')
    staleFailure.resolve({ ok: false, error: new RemoteError('gateway/internal', 'stale offline', {}) })
    await vi.waitFor(() => { expect(injected.hooks.workspacePathOpen.getSnapshot()).toBe(false) })
    await fiber.dispose()
  })
})
