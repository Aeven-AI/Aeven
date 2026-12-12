/**
 * The workspace an account's memory is kept under on a Host that scopes memory by workspace: the session's own
 * workspace, a member's own copy of a shared project for that member's memory read in another member's project chat,
 * and a refusal for another account's private chat.
 */
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it } from 'vitest'
import type { MemoryScope } from '@aeven/memory'
import type { SessionId } from '@aeven/session'
import type { Workspace, WorkspaceId } from '@aeven/workspace'
import { memoryWorkspaceOf } from '../src/index.ts'

function host(filedIn: Record<string, string>): Context {
  const ctx = new Context()
  const workspace = (id: string, owner: string) => ({ id: id as WorkspaceId, owner }) as unknown as Workspace
  const workspaces = [workspace('ws-alice', 'alice'), workspace('ws-bob', 'bob'), workspace('ws-alice-own', 'alice')]
  ctx.provide('workspaceRegistry', {
    list: () => workspaces,
    placeSession: (id: string) => {
      const home = workspaces.find(candidate => candidate.id === filedIn[id])
      return home === undefined ? { state: 'unfiled' } : { state: 'filed', workspace: home }
    },
  } as never)
  ctx.on('workspace/shared-project', id => (id === 'ws-alice' || id === 'ws-bob' ? 'p-1' : undefined))
  return ctx
}

const scope = (owner: string, sessionId: string) => ({ owner, sessionId: sessionId as SessionId }) as MemoryScope

describe('memory workspace identity', () => {
  it('keeps a member\'s own memory read in another member\'s project chat under the member\'s copy of the project', () => {
    const ctx = host({ plan: 'ws-alice', notes: 'ws-alice-own' })
    expect(memoryWorkspaceOf(ctx, scope('alice', 'plan'))).toBe('ws-alice')
    expect(memoryWorkspaceOf(ctx, scope('bob', 'plan'))).toBe('ws-bob')
    expect(memoryWorkspaceOf(ctx, scope('carol', 'plan'))).toBeUndefined()
    expect(() => memoryWorkspaceOf(ctx, scope('bob', 'notes'))).toThrow('workspace belongs to another account')
  })
})
