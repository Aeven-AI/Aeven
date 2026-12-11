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
  const roles = new Map<string, 'owner' | 'admin' | 'member'>([['alice', 'owner'], ['bob', 'member']])
  identity.registerProjectRoles({
    role: (projectId, userId) => (projectId === 'p-1' ? roles.get(userId) : undefined),
    joinedAt: () => undefined,
    members: projectId => (projectId === 'p-1' ? [...roles.keys()] : []),
  })
  const headers = new Map<string, { owner: string; project?: string }>([
    ['s-alice-shared', { owner: 'alice', project: 'p-1' }],
    ['s-alice-private', { owner: 'alice' }],
    ['s-bob-shared', { owner: 'bob', project: 'p-1' }],
    ['s-bob-private', { owner: 'bob' }],
    ['s-carol', { owner: 'carol', project: 'p-2' }],
  ])
  const workspaces: { id: string; owner?: string; hidden?: boolean; sessionIds: string[] }[] = [
    { id: 'ws-alice', owner: 'alice', sessionIds: ['s-alice-shared', 's-alice-private'] },
    { id: 'ws-bob', owner: 'bob', sessionIds: ['s-bob-shared', 's-bob-private'] },
    { id: 'ws-carol', owner: 'carol', sessionIds: ['s-carol'] },
  ]
  const links: Record<string, string> = { 'ws-alice': 'p-1', 'ws-bob': 'p-1', 'ws-carol': 'p-2' }
  ctx.provide('workspaceRegistry', {
    defaultWorkspaceId: 'ws-chats',
    list: () => workspaces,
    sessionOwner: (id: string) => headers.get(id)?.owner,
    sessionProject: (id: string) => headers.get(id)?.project,
    projectSessionIds: (project: string) => [...headers].filter(([, header]) => header.project === project).map(([id]) => id),
  } as never)
  ctx.on('workspace/shared-project', id => links[id])
  const view = (id: string): WorkspaceView => ({
    workspaceId: id as WorkspaceId,
    sessionIds: (workspaces.find(workspace => workspace.id === id)?.sessionIds ?? []) as SessionId[],
  } as unknown as WorkspaceView)
  return { ctx, roles, view, workspaces, links }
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

  it('keeps a chat a member started with the project when the member leaves, and shows it in the folder they join again with', async () => {
    const { ctx, roles, view, workspaces, links } = await bench()
    roles.delete('bob')
    delete links['ws-bob']
    expect(callerWorkspaceView(ctx, view('ws-alice'), { id: 'alice' }).sessionIds)
      .toEqual(['s-alice-shared', 's-alice-private', 's-bob-shared'])
    expect(callerWorkspaceView(ctx, view('ws-bob'), { id: 'bob' }).sessionIds).toEqual(['s-bob-private'])

    roles.set('bob', 'member')
    workspaces.push({ id: 'ws-bob-again', owner: 'bob', sessionIds: [] })
    links['ws-bob-again'] = 'p-1'
    expect(callerWorkspaceView(ctx, view('ws-bob-again'), { id: 'bob' }).sessionIds).toEqual(['s-alice-shared', 's-bob-shared'])
    // The folder bob left no longer lists the project's chats, which are now in the one bob joined with.
    expect(callerWorkspaceView(ctx, view('ws-bob'), { id: 'bob' }).sessionIds).toEqual(['s-bob-private'])
  })

  it('drops the project\'s chats from a member the project no longer lists', async () => {
    const { ctx, roles, view } = await bench()
    roles.delete('bob')
    expect(callerWorkspaceView(ctx, view('ws-bob'), { id: 'bob' }).sessionIds).toEqual(['s-bob-private'])
    expect(workspaceSessionVisible(ctx, 's-alice-shared' as SessionId, { id: 'bob' })).toBe(false)
  })
})

describe('a chat shared on its own', () => {
  it('lists the chat in the default workspace for every member and nobody else, and not while no hidden folder is linked', async () => {
    const { ctx, view, workspaces, links } = await bench()
    workspaces.push({ id: 'ws-chats', sessionIds: ['s-alice-private', 's-bob-private'] })
    // A project of one chat: its folder is a hidden workspace of alice's, holding the chat.
    workspaces.push({ id: 'ws-rain', owner: 'alice', hidden: true, sessionIds: ['s-rain'] })
    const reach = new Map([['alice', 'owner'], ['bob', 'member']])
    ;(ctx.get('identityUsers') as IdentityUsers).registerProjectRoles({
      role: (projectId, userId) => (projectId === 'p-chat' ? reach.get(userId) as never : undefined),
      joinedAt: () => undefined,
      members: projectId => (projectId === 'p-chat' ? [...reach.keys()] : []),
    })
    const registry = ctx.get('workspaceRegistry') as unknown as { sessionProject: (id: string) => string | undefined; projectSessionIds: (project: string) => string[] }
    const sessionProject = registry.sessionProject
    registry.sessionProject = id => (id === 's-rain' ? 'p-chat' : sessionProject(id))
    const projectSessionIds = registry.projectSessionIds
    registry.projectSessionIds = project => (project === 'p-chat' ? ['s-rain'] : projectSessionIds(project))
    const sessionOwner = (ctx.get('workspaceRegistry') as unknown as { sessionOwner: (id: string) => string | undefined }).sessionOwner
    Object.assign(registry, { sessionOwner: (id: string) => (id === 's-rain' ? 'alice' : sessionOwner(id)) })
    links['ws-rain'] = 'p-chat'

    expect(callerWorkspaceView(ctx, view('ws-chats'), { id: 'alice' }).sessionIds).toEqual(['s-alice-private', 's-rain'])
    expect(callerWorkspaceView(ctx, view('ws-chats'), { id: 'bob' }).sessionIds).toEqual(['s-bob-private', 's-rain'])
    expect(callerWorkspaceView(ctx, view('ws-chats'), { id: 'carol' }).sessionIds).toEqual([])
    // Another workspace than the default one does not list it.
    expect(callerWorkspaceView(ctx, view('ws-bob'), { id: 'bob' }).sessionIds).not.toContain('s-rain')
    delete links['ws-rain']
    expect(callerWorkspaceView(ctx, view('ws-chats'), { id: 'alice' }).sessionIds).toEqual(['s-alice-private'])
  })
})
