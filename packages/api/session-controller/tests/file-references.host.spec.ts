import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@aeven/agent'
import type { FileReferenceCandidate } from '@aeven/file-reference/types'
import { describe, expect, it, vi } from 'vitest'
import { SessionFileReferences } from '../src/file-references.ts'

describe('SessionFileReferences', () => {
  it('delegates the resolved Agent, query, and cancellation signal unchanged', async () => {
    const ctx = new Context()
    const candidates: FileReferenceCandidate[] = [{ path: 'src', kind: 'directory' }]
    const list = vi.fn(() => Promise.resolve(candidates))
    ctx.provide('fileReferences', { list } as never)
    const adapter = new SessionFileReferences(ctx)
    const agent = { id: 'target' } as unknown as Agent
    const signal = new AbortController().signal

    await expect(adapter.list(agent, 'sr', signal)).resolves.toBe(candidates)
    expect(list).toHaveBeenCalledWith(agent, 'sr', signal)
  })

  it('starts on a Host composed without a file-reference provider and finds no files there', async () => {
    const ctx = new Context()
    ctx.provide('typert', { registerRemote: () => () => {} } as never)
    ctx.plugin(SessionFileReferences)
    await vi.waitFor(() => { expect(ctx.get('sessionFileReferences')).toBeDefined() })
    const agent = { id: 'target' } as unknown as Agent

    await expect(ctx.get('sessionFileReferences')!.list(agent, '', new AbortController().signal)).resolves.toEqual([])
  })
})
