/**
 * World-model abstraction and skill crystallization on the shared model: a slot that names no model keeps its own
 * output cap, so their JSON is not cut off at the shared 1024 tokens, and retry records written under that cap no
 * longer keep a cluster quarantined.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { DEFAULT_CONFIG } from '@deepseek-ai/memos-local-plugin/core/config/index.js'
import { createLlmClient } from '@deepseek-ai/memos-local-plugin/core/llm/client.js'
import { __resetHostLlmBridgeForTests, registerHostLlmBridge, type HostLlmCompleteInput } from '@deepseek-ai/memos-local-plugin/core/llm/host-bridge.js'
import { sharedWithSlotLimits } from '@deepseek-ai/memos-local-plugin/core/llm/slot-limits.js'
import { readRetryState } from '@deepseek-ai/memos-local-plugin/core/memory/l3/l3.js'

afterEach(() => { __resetHostLlmBridgeForTests() })

const shared = { ...DEFAULT_CONFIG.llm, provider: 'host' as const }

describe('a dedicated slot without its own model', () => {
  it('runs on the shared provider with the slot\'s output cap and timeout', () => {
    const slot = sharedWithSlotLimits(shared, DEFAULT_CONFIG.l3Llm)
    expect(slot).toMatchObject({ provider: 'host', maxTokens: DEFAULT_CONFIG.l3Llm.maxTokens, timeoutMs: DEFAULT_CONFIG.l3Llm.timeoutMs })
    expect(DEFAULT_CONFIG.l3Llm.maxTokens).toBeGreaterThan(shared.maxTokens)
    expect(sharedWithSlotLimits(shared, DEFAULT_CONFIG.skillEvolver)?.maxTokens).toBe(DEFAULT_CONFIG.skillEvolver.maxTokens)
  })

  it('sends the slot\'s output cap to the host bridge', async () => {
    const calls: HostLlmCompleteInput[] = []
    registerHostLlmBridge({
      id: 'spec',
      complete: (input) => {
        calls.push(input)
        return Promise.resolve({ text: 'ok', model: 'spec', durationMs: 0 })
      },
    })
    const slot = sharedWithSlotLimits(shared, DEFAULT_CONFIG.l3Llm)
    await createLlmClient(slot as never).complete([{ role: 'user', content: 'abstract' }], { op: 'l3.abstraction' })
    await createLlmClient(shared as never).complete([{ role: 'user', content: 'summarize' }], { op: 'capture.summarize' })
    expect(calls.map(call => call.maxTokens)).toEqual([DEFAULT_CONFIG.l3Llm.maxTokens, shared.maxTokens])
  })

  it('leaves a slot with its own model, or with the shared limits, to the existing clients', () => {
    expect(sharedWithSlotLimits(shared, { ...DEFAULT_CONFIG.l3Llm, provider: 'anthropic', model: 'own-model' })).toBeNull()
    expect(sharedWithSlotLimits(shared, { maxTokens: shared.maxTokens, timeoutMs: shared.timeoutMs })).toBeNull()
    expect(sharedWithSlotLimits(shared, undefined)).toBeNull()
  })
})

describe('L3 retry records', () => {
  const quarantined = { failures: 4, nextRetryAt: Date.now() + 3_600_000, quarantined: true, reason: 'llm_failed' }

  it('drops a quarantine written under the 1024-token cap', () => {
    expect(readRetryState({ ...quarantined, version: 2 })).toBeNull()
    expect(readRetryState(quarantined)).toBeNull()
  })

  it('keeps a quarantine of the current version', () => {
    expect(readRetryState({ ...quarantined, version: 3 })).toMatchObject({ quarantined: true, failures: 4 })
  })
})
