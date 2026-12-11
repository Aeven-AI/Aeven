/**
 * The synced documents that tie an account's workspaces to shared projects. `@aeven/host-project-offer` writes them
 * and `@aeven/workspace-file-sync` reads them, so a shared workspace's files travel with every member's devices
 * instead of only the account's.
 * @module
 */

/** The account document mapping each of the account's shared workspaces to its project, in {@link SHARED_WORKSPACES_MAP}. */
export const SHARED_WORKSPACES_DOCUMENT = 'workspace/shared-projects'

/** The map of {@link SHARED_WORKSPACES_DOCUMENT}: workspace id to {@link SharedWorkspace}. */
export const SHARED_WORKSPACES_MAP = 'workspaces'

/** One workspace of the account that is a shared project. */
export interface SharedWorkspace {
  /** The project's id, as the Aeven API names it. */
  readonly projectId: string
  /** The project's sync scope, as `ctx.sync.joinProject` returned it; every member's devices sync the project there. */
  readonly scope: string
}

/** The project-scope document listing the project's members, in {@link PROJECT_MEMBERS_MAP}. */
export const PROJECT_MEMBERS_DOCUMENT = 'project/members'

/** The map of {@link PROJECT_MEMBERS_DOCUMENT}: member account id to its role. */
export const PROJECT_MEMBERS_MAP = 'members'

/** What a member of a shared project may do. */
export type SharedProjectRole = 'owner' | 'admin' | 'edit' | 'view'
