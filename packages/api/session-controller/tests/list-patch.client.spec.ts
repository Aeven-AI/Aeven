/**
 * A projection value that changes, as a running Session pushes one per committed event, replaces that Session's row
 * alone: the list keeps every other row and its order without rebuilding lineage over every Session.
 */
import { describe, expect, it, vi } from 'vitest'
import type { SessionId } from '@aeven/api-remotes/client'
import type {} from '@aeven/session-title/client'
import { SessionManager } from '../src/client/sessions/manager.ts'
import { FakeApiClient, fakeRemote, ok } from './fake-api.client.ts'

const lineage = vi.hoisted(() => ({ calls: 0 }))
vi.mock('../src/client/sessions/lineage.ts', async (original) => {
  const module = await original<typeof import('../src/client/sessions/lineage.ts')>()
  return {
    ...module,
    flattenLineage: (...args: Parameters<typeof module.flattenLineage>) => {
      lineage.calls += 1
      return module.flattenLineage(...args)
    },
  }
})

const S1 = 'session-1' as SessionId
const S2 = 'session-2' as SessionId
const S3 = 'session-3' as SessionId

function summary(sessionId: SessionId, updatedAt: number) {
  return { sessionId, cwd: '/w', updatedAt, running: false, blank: false, createdAt: 1 }
}

describe('list rows after a projection change', () => {
  it('replaces only the changed Session\'s row, without rebuilding the list', async () => {
    const api = new FakeApiClient()
    api.onList = () => Promise.resolve(ok({ items: [summary(S1, 300), summary(S2, 200), summary(S3, 100)] as never[] }))
    const manager = new SessionManager(fakeRemote(api))
    await manager.refreshList()
    const before = manager.getListSnapshot()
    lineage.calls = 0

    manager.handleControlFrame({ type: 'projection', sessionId: S2, key: 'title', value: 'Renamed', seq: 9 })
    await new Promise(resolve => setTimeout(resolve, 0))
    const after = manager.getListSnapshot()

    expect(lineage.calls).toBe(0)
    expect(after.items.map(item => item.sessionId)).toEqual([S1, S2, S3])
    expect(after.items[1]?.title).toBe('Renamed')
    expect(after.items[0]).toBe(before.items[0])
    expect(after.items[2]).toBe(before.items[2])
  })
})
