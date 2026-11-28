/**
 * World-model abstraction runs after every induced policy. A cluster whose policies are as they were when it was
 * last abstracted makes no model call; a cluster whose policies changed is abstracted again.
 */
import { describe, expect, it } from 'vitest'
import { DEFAULT_CONFIG } from '@deepseek-ai/memos-local-plugin/core/config/index.js'
import { clusterFingerprint, runL3 } from '@deepseek-ai/memos-local-plugin/core/memory/l3/l3.js'
import type { PolicyRow, WorldModelRow } from '@deepseek-ai/memos-local-plugin/core/types.js'

const silent = {
  info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, trace: () => {},
  child() { return silent },
} as never

function policy(id: string, support: number, gain: number): PolicyRow {
  return {
    id, title: `policy ${id}`, trigger: 'when a build fails', procedure: 'read the error, then fix it',
    verification: 'the build passes', boundary: 'local builds', support, gain, status: 'active',
    sourceEpisodeIds: [], createdAt: 1, updatedAt: 1, vec: new Float32Array([1, 0, 0]),
    metadata: { domainTags: ['build'], toolNames: ['bash'] },
  } as unknown as PolicyRow
}

/** In-memory repositories for one account, and an LLM that answers every abstraction with the same draft. */
function fixture(policies: PolicyRow[]) {
  const kv = new Map<string, unknown>()
  const worldModels = new Map<string, WorldModelRow>()
  let calls = 0
  const repos = {
    policies: { list: () => policies },
    traces: { list: () => [] },
    kv: {
      get: <T>(key: string, fallback: T): T => (kv.has(key) ? kv.get(key) as T : fallback),
      set: (key: string, value: unknown) => { kv.set(key, value) },
      del: (key: string) => { kv.delete(key) },
    },
    worldModel: {
      getById: (id: string) => worldModels.get(id) ?? null,
      insert: (row: WorldModelRow) => { worldModels.set(row.id, row) },
      updateBody: () => {}, updateConfidence: () => {},
      findByDomainTag: (tag: string) => [...worldModels.values()].filter(row => row.domainTags.includes(tag)),
      list: () => [...worldModels.values()],
    },
    embeddingRetryQueue: { enqueue: () => {} },
  }
  const llm = {
    completeJson: () => {
      calls += 1
      return Promise.resolve({
        value: {
          title: 'Builds', domain_tags: ['build'], body: 'Read build errors before changing code.', confidence: 0.8,
          environment: [{ label: 'local', description: 'builds run locally' }], inference: [], constraints: [], supersedes_world_ids: [],
        },
        raw: '', servedBy: 'host',
      })
    },
  }
  const config = { ...DEFAULT_CONFIG.algorithm.l3Abstraction, cooldownDays: 0 }
  const run = () => runL3({ trigger: 'l2.policy.induced' } as never, { repos, llm, log: silent, config } as never)
  return { run, calls: () => calls, worldModels }
}

describe('world-model abstraction of unchanged clusters', () => {
  it('abstracts a cluster once, skips it while its policies are unchanged, and again once they change', async () => {
    const policies = [policy('p1', 3, 0.4), policy('p2', 2, 0.3)]
    const { run, calls, worldModels } = fixture(policies)

    const first = await run()
    expect(calls()).toBe(1)
    expect(worldModels.size).toBe(1)
    expect(first.abstractions.map(a => a.skippedReason)).toEqual([null])

    // A reward moves gain without changing what the policies say: nothing to abstract.
    policies[0] = { ...policies[0]!, gain: 0.45 }
    const second = await run()
    expect(calls()).toBe(1)
    expect(second.abstractions.map(a => a.skippedReason)).toEqual(['unchanged'])

    // New evidence raises support: the cluster is abstracted again.
    policies[1] = { ...policies[1]!, support: 3 }
    await run()
    expect(calls()).toBe(2)
  })

  it('fingerprints the policies regardless of their order and ignores gain', () => {
    const a = policy('a', 1, 0.1)
    const b = policy('b', 1, 0.1)
    expect(clusterFingerprint({ policies: [a, b] })).toBe(clusterFingerprint({ policies: [b, { ...a, gain: 0.9 }] }))
    expect(clusterFingerprint({ policies: [a, b] })).not.toBe(clusterFingerprint({ policies: [a, { ...b, procedure: 'other' }] }))
  })
})
