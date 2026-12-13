/**
 * Workspace plugin, browser half. Four registrations: WorkspaceHeaderSearch
 * fills the leading seat of the sidebar shell's header row (the control that
 * opens the Session search popup), WorkspaceHeaderActions fills that row's
 * trailing cluster (view options, add workspace), WorkspaceBrowser fills the
 * shell's `sidebar.workspaces` hole
 * (the list body and the workspace dialogs), and WorkspacePicker fills the
 * conversation hero's picker hole (`conversation.hero.workspace` — both hero
 * forms). All read real Host Workspaces through the global
 * useWorkspaces hook; the header actions and the list share one viewing store, and
 * each add surface declares its own `single` directory-flow child hole for
 * the composed picker package's client half (see the contract module doc).
 * Export discipline: packages/client/AGENTS.md.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { ClientRemote, RemoteHostFacts } from '@aeven/api-remotes/client'
import type { ISessions } from '@aeven/api-session-controller/client'
import type { IWorkspaces, WorkspaceId, WorkspaceSnapshot } from '@aeven/api-workspace-controller/client'
import type { HostObservable, SnapshotSelectorHook } from '@aeven/client-ui-slots'
// Type-only: pulls the Controller service merges.
import type {} from '@aeven/api-session-controller/client'
import type {} from '@aeven/api-workspace-controller/client'
// Type-only: pulls the locale plugin's Context merge (ctx.locale).
import type {} from '@aeven/client-locale/client'
// Type-only: pulls the SlotRegistry service merge (ctx.slots).
import type {} from '@aeven/client-ui-renderer/client'
// Type-only: pulls the Session root standard-hook merge.
import type {} from '@aeven/client-ui-session/client'
// Type-only: pulls the `settings.sync.files` slot declaration.
import type {} from '@aeven/client-ui-settings-sync/client'
import type { RemoteResult } from '@aeven/typert-protocol'
import type { SessionId } from '@aeven/session/types'
import type { ProjectMemberId, ProjectOfferId, SharedProjectId } from '@aeven/host-project-offer/types'
import type {
  SendCopyOutcome, TogetherFailure, TogetherProject, TogetherRole, WorkspaceBrowserInjected, WorkspaceHeaderActionsInjected,
  WorkspaceHeaderSearchInjected, WorkspacePickerInjected, WorkTogether,
} from './contract/slots.ts'
import { UiWorkspaceService } from './navigation.ts'
import { BrowserSessionUrlNavigation } from './session-url.ts'
import { createWorkspaceViewStore } from './stores.ts'
import { WorkspaceHeaderActions } from './HeaderActions.tsx'
import { WorkspaceHeaderSearch } from './rows/HeaderSearch.tsx'
import { WorkspaceBrowser } from './rows/WorkspaceBrowser.tsx'
import { WorkspacePicker } from './WorkspacePicker.tsx'
import { FilesSection, type FilesSectionInjected } from './settings/FilesSection.tsx'
import { en, es, zh, type WorkspaceKey } from './locales.ts'

export type { SessionMoveTarget, StartAddressClaim, StartPage, UiWorkspace } from './navigation.ts'
export type {
  DirectoryFlowOwnerProps, DirectoryFlowSlotName, DirectoryPickingHooks, DirectoryPickingInjected,
  SendCopyOutcome, TogetherFailure, TogetherProject, TogetherRole, WorkspaceBrowserInjected, WorkspaceBrowserProps,
  WorkspaceHeaderActionsInjected, WorkTogether,
  WorkspaceHeaderActionsProps, WorkspaceHeaderSearchInjected, WorkspaceHeaderSearchProps,
  WorkspacePickerInjected, WorkspacePickerProps,
} from './contract/slots.ts'
export type { WorkspaceKey } from './locales.ts'

declare module '@aeven/client-ui-slots' {
  interface GlobalStandardProps {
    /** Selector hook over the pure Workspace Controller snapshot. */
    useWorkspaces: SnapshotSelectorHook<WorkspaceSnapshot>
  }

  interface LocaleNamespaceMap {
    /** The workspace browsing region and pick/create flow copy. */
    workspace: WorkspaceKey
  }
}

/** Dictionary namespace owned by this plugin. */
const NS = 'workspace'

/**
 * Required services (cordis fiber inject). The target slots are declared by
 * the ui-sidebar / ui-conversation applies, whose activation order relative
 * to this one is NOT constrained: avn.client.inject edges are informational
 * (loading/prefetch metadata, never apply sequencing) and neither owner
 * provides a waitable service. apply therefore depends on each slot
 * declaration through `slots.inject()` instead of assuming order.
 */
export const inject = [
  'slots', 'sessions', 'workspaces', 'locale', 'remote', 'remote.directoryPicker', 'remote.workspace', 'remote.session',
]

/**
 * Register the browser and picker once their slot declarations are on the
 * ledger. Inject factories return plain callbacks; data reads use the
 * framework's global hooks.
 * @param ctx - client root context.
 */
export function apply(ctx: Context): void {
  const sessions = ctx.get('sessions') as ISessions
  const workspaces = ctx.get('workspaces') as IWorkspaces
  const uiWorkspace = new UiWorkspaceService(
    ctx, ctx.remote.directoryPicker, workspaces, sessions,
    new BrowserSessionUrlNavigation(() => window))
  ctx.slots.provideRoot({ hooks: { workspaces: workspaces.list } })
  ctx.effect(() => ctx.locale.register(NS, { zh, en, es }), 'ui-workspace: dictionaries')

  const searchSessions: WorkspaceHeaderSearchInjected['searchSessions'] = async (query, signal) => {
    const result = await sessions.search(query, signal)
    if (!result.ok) throw result.error
    return result.value
  }

  // Stable per-surface occupancy sources (the renderer's hook cache keys by
  // source identity): true while the surface's directory-flow hole is filled.
  const flowSource = (hole: 'sidebar.header.action.directoryFlow' | 'conversation.hero.workspace.directoryFlow'): HostObservable<boolean> => ({
    getSnapshot: () => ctx.slots.entries(hole).length > 0,
    subscribe: listener => ctx.slots.subscribe(hole, listener),
  })
  const headerFlowSource = flowSource('sidebar.header.action.directoryFlow')
  const hostInfo: HostObservable<RemoteHostFacts> = {
    getSnapshot: () => ctx.remote.$host,
    subscribe: listener => ctx.on('connection/reset', listener),
  }
  const pickerFlowSource = flowSource('conversation.hero.workspace.directoryFlow')
  const headerInjected = (): WorkspaceHeaderActionsInjected => ({
    startSession: (workspaceId) => { uiWorkspace.startSession(workspaceId) },
    createWorkspace: input => workspaces.create(input),
    hooks: { directoryFlow: headerFlowSource },
  })
  const searchInjected = (): WorkspaceHeaderSearchInjected => ({
    open: (sessionId, matchSeq) => {
      // `ctx.get`, not a declared injection: ui-conversation injects
      // uiWorkspace, so waiting on uiConversation here would deadlock both —
      // each plugin would hold the service the other waits for and neither
      // would ever activate. Resolved per call instead, by which point the
      // conversation surface that owns the transcript is running.
      // The result lands on its matched message without a highlight ring.
      if (matchSeq !== undefined) ctx.get('uiConversation')?.navigateToEvent(sessionId, matchSeq, { highlight: false })
      sessions.open(sessionId)
    },
    searchSessions,
    searchResultLimit: sessions.searchResultLimit,
  })
  // `ctx.get`, not a declared injection: the projectOffer Remote exists only where the Host mounts project offers.
  const offers = (): ClientRemote['projectOffer'] | undefined => ctx.get('remote.projectOffer') as ClientRemote['projectOffer'] | undefined
  // Named for the offer it makes: the client UI i18n gate reads a function named `*Copy` as one returning UI copy.
  const sendOffer = async (
    kind: 'sendCopy' | 'transfer', workspaceId: WorkspaceId, email: string, chats: readonly SessionId[],
  ): Promise<SendCopyOutcome> => {
    const remote = offers()
    if (remote === undefined) return 'failed'
    const carried = await remote[kind]({ workspaceId, email, ...chats.length === 0 ? {} : { chats } })
    if (!carried.ok) return 'failed'
    if (carried.value.ok) return 'sent'
    const { code } = carried.value.error
    return code === 'invalid-email' || code === 'too-large' || code === 'limit' || code === 'locked' ? code : 'failed'
  }
  /** A refused projectOffer call as the Work together dialog names it. */
  const togetherFailure = (code: string): TogetherFailure =>
    code === 'invalid-email' || code === 'already-member' || code === 'not-allowed' || code === 'limit' || code === 'locked'
      || code === 'busy' ? code : 'failed'
  /** The project a Workspace of the reader's is linked to, or one project by id, from the reader's project list. */
  const togetherProject = (
    projects: readonly {
      projectId: string
      workspaceId: string
      linkedWorkspaceId: string | null
      role: TogetherRole
      self: string
      members: TogetherProject['members']
      invites: TogetherProject['invites']
    }[],
    match: { workspaceId: WorkspaceId } | { projectId: string },
  ): TogetherProject | null => {
    // A member's own Workspace of the project is the one linked to it here; the project's `workspaceId` is its owner's.
    const found = projects.find(project => 'projectId' in match
      ? project.projectId === match.projectId
      : project.linkedWorkspaceId === match.workspaceId || (project.role === 'owner' && project.workspaceId === match.workspaceId))
    return found === undefined
      ? null
      : { projectId: found.projectId, role: found.role, self: found.self, members: found.members, invites: found.invites }
  }
  // Share one in-flight `projects()` RPC across parallel `together.load()` calls (e.g. sidebar mount with N shared workspaces).
  let pendingProjects: ReturnType<NonNullable<ReturnType<typeof offers>>['projects']> | undefined
  const fetchProjects = (): ReturnType<NonNullable<ReturnType<typeof offers>>['projects']> | undefined => {
    const remote = offers()
    if (remote === undefined) return undefined
    if (pendingProjects === undefined) {
      pendingProjects = remote.projects().finally(() => { pendingProjects = undefined })
    }
    return pendingProjects
  }
  const together: WorkTogether = {
    load: async (target) => {
      const remote = offers()
      let match: { workspaceId: WorkspaceId } | { projectId: string } = { workspaceId: target.kind === 'workspace' ? target.workspaceId : '' as WorkspaceId }
      if (target.kind === 'chat') {
        const sharing = await remote?.chatSharing({ sessionId: target.sessionId })
        if (sharing?.ok !== true) return 'failed'
        if (!sharing.value.ok) return togetherFailure(sharing.value.error.code)
        if (sharing.value.value.projectId === null) return null
        match = { projectId: sharing.value.value.projectId }
      }
      const carried = await fetchProjects()
      if (carried?.ok !== true) return 'failed'
      if (!carried.value.ok) return togetherFailure(carried.value.error.code)
      return togetherProject(carried.value.value.projects, match)
    },
    invite: async (target, email, role, known) => {
      const remote = offers()
      if (remote === undefined) return 'failed'
      let projectId = known as SharedProjectId | undefined
      if (projectId === undefined && target.kind === 'chat') {
        const shared = await uiWorkspace.shareChat(target.sessionId, target.title)
        if (typeof shared === 'string') return togetherFailure(shared)
        projectId = shared.projectId as SharedProjectId
      } else if (projectId === undefined && target.kind === 'workspace') {
        const shared = await remote.share({ workspaceId: target.workspaceId })
        if (!shared.ok) return 'failed'
        if (!shared.value.ok) return togetherFailure(shared.value.error.code)
        projectId = shared.value.value.projectId
      }
      if (projectId === undefined) return 'failed'
      const invited = await remote.invite({ projectId, email, role })
      if (!invited.ok) return 'failed'
      // A member of the project already reads every chat of it, so adding them to one is done once the chat is shared.
      if (!invited.value.ok && !(target.kind === 'chat' && invited.value.error.code === 'already-member')) {
        return togetherFailure(invited.value.error.code)
      }
      const listed = await remote.projects()
      if (!listed.ok || !listed.value.ok) return 'failed'
      return togetherProject(listed.value.value.projects, { projectId }) ?? 'failed'
    },
    setRole: async (projectId, userId, role) => {
      const carried = await offers()?.setRole({ projectId: projectId as SharedProjectId, userId: userId as ProjectMemberId, role })
      if (carried?.ok !== true) return 'failed'
      if (!carried.value.ok) return togetherFailure(carried.value.error.code)
      return togetherProject(carried.value.value.projects, { projectId }) ?? 'failed'
    },
    cancelInvite: async (projectId, offerId) => {
      const carried = await offers()?.cancelInvite({ offerId: offerId as ProjectOfferId })
      if (carried?.ok !== true) return 'failed'
      if (!carried.value.ok) return togetherFailure(carried.value.error.code)
      return togetherProject(carried.value.value.projects, { projectId }) ?? 'failed'
    },
    remove: async (projectId, userId) => {
      const carried = await offers()?.removeMember({ projectId: projectId as SharedProjectId, userId: userId as ProjectMemberId })
      if (carried?.ok !== true) return 'failed'
      if (!carried.value.ok) return togetherFailure(carried.value.error.code)
      return togetherProject(carried.value.value.projects, { projectId })
    },
    handOver: async (workspaceId, memberId) => {
      const carried = await offers()?.transfer({ workspaceId, memberId: memberId as ProjectMemberId })
      if (carried?.ok !== true) return 'failed'
      return carried.value.ok ? 'sent' : togetherFailure(carried.value.error.code)
    },
    shareChats: (workspaceId, sessionIds) => uiWorkspace.shareChats(workspaceId, sessionIds),
  }
  const browserInjected = (): WorkspaceBrowserInjected => ({
    // Explicit group actions keep their target; unscoped New Session inherits
    // the current Session Workspace before the recent-Workspace fallback.
    startSession: (workspaceId) => { uiWorkspace.startSession(workspaceId) },
    startPrivateSession: (workspaceId) => { uiWorkspace.startPrivateSession(workspaceId) },
    newSessionHref: () => uiWorkspace.newSessionHref(),
    publishGroupOrder: (workspaceIds) => { uiWorkspace.setGroupOrder(workspaceIds) },
    open: (sessionId) => { sessions.open(sessionId) },
    renameSession: async (sessionId, title) => {
      // Row → session-face hop: rename is a per-session verb (ISession), not
      // a list-service verb; the binding resolves any listed session.
      const session = sessions.binding(sessionId)?.session
      if (session === undefined) throw new Error(`unknown session "${sessionId}"`)
      const result = await session.rename(title)
      if (!result.ok) throw new Error(result.error.message)
    },
    renameWorkspace: async (workspaceId, title) => { await workspaces.rename(workspaceId, title) },
    deleteWorkspace: async (workspaceId) => { await workspaces.delete(workspaceId) },
    bindWorkspace: (workspaceId) => {
      // The chooser opens at this row's own folder, so linking two Workspaces
      // in a row cannot hand the second one's picker the first one's choice.
      const row = workspaces.list.getSnapshot().items.find(item => item.workspaceId === workspaceId)
      const start = row?.kind === 'folder' ? row.path ?? undefined : undefined
      void uiWorkspace.pickDirectory(start).then(async (path) => {
        if (path !== null) await workspaces.bind(workspaceId, path)
      }).catch((error: unknown) => {
        ctx.logger.warn(`workspace: choosing a folder for ${workspaceId} failed: ${String(error)}`)
      })
    },
    canSendCopy: () => offers() !== undefined,
    sendCopy: async (workspaceId, email, chats) => await sendOffer('sendCopy', workspaceId, email, chats),
    transfer: async (workspaceId, email, chats) => await sendOffer('transfer', workspaceId, email, chats),
    together,
    getWorkspaceFiles: (workspaceId) => {
      workspaces.getFiles(workspaceId).catch((error: unknown) => {
        ctx.logger.warn(`workspace: asking for the files of ${workspaceId} failed: ${String(error)}`)
      })
    },
    listConflicts: workspaceId => workspaces.conflicts(workspaceId),
    resolveConflict: async (workspaceId, copy, keep) => { await workspaces.resolveConflict(workspaceId, copy, keep) },
    insertWorkspaceBefore: async (workspaceId, beforeWorkspaceId) => {
      await workspaces.insertBefore(workspaceId, beforeWorkspaceId)
    },
    deleteSession: sessionId => uiWorkspace.deleteSession(sessionId),
    trashSession: sessionId => uiWorkspace.trashSession(sessionId),
    restoreSession: sessionId => uiWorkspace.restoreSession(sessionId),
    trashWorkspace: workspaceId => uiWorkspace.trashWorkspace(workspaceId),
    restoreWorkspace: workspaceId => uiWorkspace.restoreWorkspace(workspaceId),
    emptyTrash: () => uiWorkspace.emptyTrash(),
    insertSessionBefore: async (workspaceId, sessionId, beforeSessionId) => {
      await workspaces.insertSessionBefore(workspaceId, sessionId, beforeSessionId)
    },
    clearSessionDialogRequest: () => { uiWorkspace.clearSessionDialogRequest() },
    clearWorkspaceChoiceRequest: () => { uiWorkspace.clearWorkspaceChoiceRequest() },
    hooks: {
      hostInfo,
      sessionDialogRequest: uiWorkspace.sessionDialogRequest,
      workspaceChoiceRequest: uiWorkspace.workspaceChoiceRequest,
    },
  })
  const pickerInjected = (): WorkspacePickerInjected => ({
    createWorkspace: input => workspaces.create(input),
    hooks: { directoryFlow: pickerFlowSource },
  })
  // One viewing store for the header actions and the list: the view options
  // write the grouping and ordering the list reads.
  const viewStore = createWorkspaceViewStore()
  // Each registration declares its directory-flow child in the same call;
  // slot injection follows both the owner and declaration HMR lifetimes.
  ctx.slots.inject('sidebar.header.leading', () => ctx.slots.register(
    {
      name: 'sidebar.header.leading',
      inject: searchInjected,
      locale: NS,
    },
    WorkspaceHeaderSearch,
  ))
  ctx.slots.inject('sidebar.header.action', () => ctx.slots.register(
    {
      name: 'sidebar.header.action',
      id: 'workspace-controls',
      children: { 'sidebar.header.action.directoryFlow': { kind: 'single', scope: 'root' } },
      store: viewStore,
      inject: headerInjected,
      locale: NS,
    },
    WorkspaceHeaderActions,
  ))
  ctx.slots.inject('sidebar.workspaces', () => ctx.slots.register(
    {
      name: 'sidebar.workspaces',
      store: viewStore,
      inject: browserInjected,
      locale: NS,
    },
    WorkspaceBrowser,
  ))
  ctx.slots.inject('conversation.hero.workspace', () => ctx.slots.register(
    {
      name: 'conversation.hero.workspace',
      children: { 'conversation.hero.workspace.directoryFlow': { kind: 'single', scope: 'root' } },
      inject: pickerInjected,
      locale: NS,
    },
    WorkspacePicker,
  ))
  // The Files group inside Settings → Sync: file sync on this computer for the signed-in account.
  const value = async <T>(result: Promise<RemoteResult<T>>): Promise<T> => {
    const settled = await result
    if (!settled.ok) throw new Error(`workspace files: ${settled.error.code}: ${settled.error.message}`)
    return settled.value
  }
  const filesInjected: FilesSectionInjected = {
    load: () => value(ctx.remote.workspace.filesSettings()),
    setPaused: paused => value(ctx.remote.workspace.setFilesPaused({ paused })),
    setIgnores: ignores => value(ctx.remote.workspace.setFilesIgnores({ ignores })),
    storage: () => value(ctx.remote.workspace.storage()),
    changeStorage: request => value(ctx.remote.workspace.changeStorage(request)),
    reveal: (path) => {
      void ctx.remote.session.openWorkspacePath({ path, action: 'reveal' }).then((result) => {
        if (!result.ok) ctx.logger.warn(`workspace: showing ${path} failed: ${result.error.message}`)
      })
    },
    onChange: listener => workspaces.list.subscribe(listener),
  }
  ctx.slots.inject('settings.sync.files', () => ctx.slots.register({
    name: 'settings.sync.files',
    locale: NS,
    inject: () => filesInjected,
  }, FilesSection))
}
