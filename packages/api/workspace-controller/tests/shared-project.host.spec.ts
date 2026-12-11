import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { IdentityUsers } from '@aeven/identity-user'
import type { SessionId } from '@aeven/session'
import type { WorkspaceId } from '@aeven/workspace/types'
import { callerWorkspaceView, workspaceSessionVisible } from '../src/feed.ts'
import type { WorkspaceView } from '../src/types.ts'

/** Two members' workspaces linked to one shared project, each holding a shared chat and a private one. */
async function bench() {
  const ctx = new Context()
  await ctx.plugin(IdentityUsers)
  const identity = ctx.get('identityUsers') as IdentityUsers
  identity.registerResolver({ id: 'test', resolve: () => undefined })
  const roles = new Map([['alice', 'owner'], ['bob', 'view']] as const)
  identity.registerProjectRoles({ role: (projectId, userId) => (projectId === 'p-1' ? roles.get(userId as never) : undefined) })
  const headers = new Map<string, { owner: string; project?: string }>([
    ['s-alice-shared', { owner: 'alice', project: 'p-1' }],
    ['s-alice-private', { owner: 'alice' }],
    ['s-bob-shared', { owner: 'bob', project: 'p-1' }],
    ['s-bob-private', { owner: 'bob' }],
    ['s-carol', { owner: 'carol', project: 'p-2' }],
  ])
  const workspaces = [
    { id: 'ws-alice', owner: 'alice', sessionIds: ['s-alice-shared', 's-alice-private'] },
    { id: 'ws-bob', owner: 'bob', sessionIds: ['s-bob-shared', 's-bob-private'] },
    { id: 'ws-carol', owner: 'carol', sessionIds: ['s-carol'] },
  ]
  ctx.provide('workspaceRegistry', {
    list: () => workspaces,
    sessionOwner: (id: string) => headers.get(id)?.owner,
    sessionProject: (id: string) => headers.get(id)?.project,
  } as never)
  ctx.on('workspace/shared-project', id => ({ 'ws-alice': 'p-1', 'ws-bob': 'p-1', 'ws-carol': 'p-2' } as Record<string, string>)[id])
  const view = (id: string): WorkspaceView => ({
    workspaceId: id as WorkspaceId,
    sessionIds: (workspaces.find(workspace => workspace.id === id)?.sessionIds ?? []) as SessionId[],
  } as unknown as WorkspaceView)
  return { ctx, roles, view }
}

describe('a workspace linked to a shared project', () => {
  it('lists the shared chats of every member\'s linked workspace to each member, and private chats to their owner', async () => {
    const { ctx, view } = await bench()
    expect(callerWorkspaceView(ctx, view('ws-alice'), { id: 'alice' }).sessionIds)
      .toEqual(['s-alice-shared', 's-alice-private', 's-bob-shared'])
    expect(callerWorkspaceView(ctx, view('ws-bob'), { id: 'bob' }).sessionIds)
      .toEqual(['s-bob-shared', 's-bob-private', 's-alice-shared'])
    // A project the caller is not a member of shows nothing, even in a workspace of its own.
    expect(callerWorkspaceView(ctx, view('ws-carol'), { id: 'carol' }).sessionIds).toEqual([])
    expect(['s-alice-shared', 's-bob-private'].map(id => workspaceSessionVisible(ctx, id as SessionId, { id: 'bob' })))
      .toEqual([true, true])
  })

  it('drops the project\'s chats from a member the project no longer lists', async () => {
    const { ctx, roles, view } = await bench()
    roles.delete('bob')
    expect(callerWorkspaceView(ctx, view('ws-bob'), { id: 'bob' }).sessionIds).toEqual(['s-bob-private'])
    expect(workspaceSessionVisible(ctx, 's-alice-shared' as SessionId, { id: 'bob' })).toBe(false)
  })
})
