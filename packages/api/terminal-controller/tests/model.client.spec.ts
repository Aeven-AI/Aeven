import { describe, expect, it, vi } from 'vitest'
import { TerminalView, type TerminalRemote } from '../src/client/model.ts'
import type { SessionId } from '@aeven/session/types'
import type { TerminalAttachmentId, WebTerminalId } from '../src/types.ts'

const settle = async (): Promise<void> => { for (let turn = 0; turn < 20; turn++) await Promise.resolve() }

/** A view connected to a shell whose every request answers when the test says so. */
async function connected() {
  const sent: string[] = []
  const answers: (() => void)[] = []
  const answer = (call: string): Promise<{ ok: true; value: undefined }> => {
    sent.push(call)
    return new Promise((resolve) => { answers.push(() => { resolve({ ok: true, value: undefined }) }) })
  }
  const info = { id: 'one' as WebTerminalId, title: 'bash', cols: 80, rows: 24, state: 'running', controllerId: undefined as TerminalAttachmentId | undefined }
  const remote = {
    environment: () => Promise.resolve({ ok: true, value: { maxInputBytes: 1000, maxCols: 500, maxRows: 500, scrollback: 0 } }),
    list: () => Promise.resolve({ ok: true, value: [info] }),
    shells: () => Promise.resolve({ ok: true, value: [] }),
    async *follow(_session: SessionId, _id: WebTerminalId, attachment: TerminalAttachmentId) {
      yield { type: 'state', sequence: 0, info: { ...info, controllerId: attachment } }
      await new Promise(() => {})
    },
    write: (_session: SessionId, _id: WebTerminalId, _attachment: TerminalAttachmentId, data: string) => answer(data),
    resize: (_session: SessionId, _id: WebTerminalId, _attachment: TerminalAttachmentId, cols: number, rows: number) => answer(`${cols}x${rows}`),
  } as unknown as TerminalRemote
  const gateway = {
    $stream: ({ open }: { open: (signal: AbortSignal) => AsyncIterable<unknown> }) => {
      const { signal } = new AbortController()
      return {
        dispose: () => Promise.resolve(),
        async *[Symbol.asyncIterator]() {
          for await (const value of open(signal)) yield { value, generation: 0, signal, accept: () => {} }
        },
      }
    },
  } as unknown as ConstructorParameters<typeof TerminalView>[2]
  const view = new TerminalView('session' as SessionId, remote, gateway, 'one' as WebTerminalId, false)
  view.mount()
  await vi.waitFor(() => { expect(view.state.getSnapshot().writable).toBe(true) })
  return { view, sent, reply: async () => { answers.shift()?.(); await settle() } }
}

describe('typing in a terminal', () => {
  it('sends what is typed during a request together in the next one', async () => {
    const { view, sent, reply } = await connected()
    view.write('l')
    await settle()
    for (const key of ['s', ' ', '-', 'l', '\r']) view.write(key)
    await settle()
    expect(sent).toEqual(['l'])
    await reply()
    expect(sent).toEqual(['l', 's -l\r'])
  })

  it('keeps input typed after a resize behind it', async () => {
    const { view, sent, reply } = await connected()
    view.write('a')
    await settle()
    view.write('b')
    view.resize(100, 30)
    view.write('c')
    for (let turn = 0; turn < 3; turn++) await reply()
    expect(sent).toEqual(['a', 'b', '100x30', 'c'])
  })

  it('counts joined input against the queue limit once it has left', async () => {
    const { view, sent, reply } = await connected()
    view.write('a')
    await settle()
    view.write('b'.repeat(500))
    view.write('c'.repeat(400))
    await reply()
    await reply()
    view.write('d'.repeat(1000))
    await settle()
    expect(view.state.getSnapshot().phase).toBe('connected')
    expect(sent.map(data => data.length)).toEqual([1, 900, 1000])
  })
})

describe('a restored tab whose terminal the Host no longer holds', () => {
  /** A view restored for a terminal the Host does not list, with the shells it may start. */
  async function restored(shells: { path: string; name: string }[]) {
    const created: unknown[] = []
    const remote = {
      environment: () => Promise.resolve({ ok: true, value: { maxInputBytes: 1000, maxCols: 500, maxRows: 500, scrollback: 0 } }),
      list: () => Promise.resolve({ ok: true, value: [] }),
      shells: () => Promise.resolve({ ok: true, value: shells }),
      create: (_session: SessionId, request: unknown) => { created.push(request); return new Promise(() => {}) },
    } as unknown as TerminalRemote
    const view = new TerminalView('session' as SessionId, remote, {} as ConstructorParameters<typeof TerminalView>[2], 'one' as WebTerminalId, false)
    await view.refresh()
    return { view, created }
  }

  it('stops at the launch guide and starts the picked shell under the same identity', async () => {
    const { view, created } = await restored([{ path: '/bin/bash', name: 'bash' }])
    expect(view.state.getSnapshot()).toMatchObject({ phase: 'idle', choosingShell: true, issue: undefined })
    expect(created).toEqual([])
    view.chooseShell('/bin/bash')
    await settle()
    expect(created).toEqual([{ id: 'one', shellPath: '/bin/bash', cols: 80, rows: 24 }])
  })

  it('says the terminal is gone where the Host lists no shell', async () => {
    const { view, created } = await restored([])
    expect(view.state.getSnapshot()).toMatchObject({ issue: 'missingTerminal' })
    expect(created).toEqual([])
  })
})
