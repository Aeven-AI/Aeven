/**
 * Which learned procedures a turn-start recall may offer: project procedures stay in their workspace, the newest
 * procedure of a name is chosen among those the session may see, and a session without a workspace sees none.
 */
import { describe, expect, it } from 'vitest'
import type { SessionId } from '@aeven/session'
import { ownerProfile } from '../src/runtime.ts'
import { recallHarness, signal, type FakeTrace } from './harness.ts'

const OWNER = 'owner-1'

interface Scanning {
  workspaceOf(scope: unknown): string | undefined
  procedureScan(request: unknown, deadlineAt: number): Promise<{ entries: readonly { id: string }[] }>
}

function procedure(id: string, ts: number, workspace?: string): FakeTrace {
  return {
    refId: id,
    ts,
    userText: `Learned procedure deploy-site: Deploy the site.\n\nSteps for ${id}`,
    summary: `Learned procedure deploy-site: steps for ${id}`,
    tags: ['domain:project', 'procedure:active'],
    ...{ ownerProfileId: ownerProfile(OWNER), ...workspace === undefined ? {} : { ownerWorkspaceId: workspace } },
  } as FakeTrace
}

async function scan(cwd: string | undefined, traces: (workspaceOf: (cwd: string) => string) => readonly FakeTrace[]): Promise<string[]> {
  let listed: readonly FakeTrace[] = []
  const { memory } = recallHarness([], { listTraces: () => Promise.resolve(listed) })
  const scanning = memory as unknown as Scanning
  const scopeAt = (path: string | undefined) => ({ owner: OWNER, sessionId: 'session-1' as SessionId, ...path === undefined ? {} : { cwd: path } })
  listed = traces(path => scanning.workspaceOf(scopeAt(path))!)
  const scanned = await scanning.procedureScan({ scope: scopeAt(cwd), query: 'deploy the site', timeoutMs: 5_000, signal }, Date.now() + 5_000)
  return scanned.entries.map(entry => entry.id)
}

describe('the procedures a turn-start recall may offer', () => {
  it('offers this workspace\'s procedure when another workspace has a newer one of the same name', async () => {
    expect(await scan('/a', workspaceOf => [procedure('other', 2, workspaceOf('/b')), procedure('mine', 1, workspaceOf('/a'))])).toEqual(['mine'])
  })

  it('offers no project procedure to a session without a workspace', async () => {
    expect(await scan(undefined, workspaceOf => [procedure('mine', 1, workspaceOf('/a'))])).toEqual([])
  })
})
