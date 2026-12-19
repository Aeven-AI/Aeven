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

/**
 * One workspace of the account that is a shared project. A member's workspace is linked when it accepts the
 * invitation, before any of its devices holds the project key; `scope` is set once one joins the project's scope.
 */
export interface SharedWorkspace {
  /** The project's id, as the Aeven API names it. */
  readonly projectId: string
  /** The project's sync scope, as `ctx.sync.joinProject` returned it; every member's devices sync the project there. */
  readonly scope?: string
}

/**
 * The document describing the folders that sync as folders, in {@link SYNCED_FOLDERS_MAP}: an account's for its own
 * workspaces, a project scope's for the shared project. `@aeven/workspace-file-sync` writes it, and
 * `@aeven/workspace-git-sync` leaves the workspaces it names alone, so one of the two carries each workspace.
 */
export const SYNCED_FOLDERS_DOCUMENT = 'file-sync/folders'

/** The map of {@link SYNCED_FOLDERS_DOCUMENT}: workspace id, or project id in a project's scope, to the folder. */
export const SYNCED_FOLDERS_MAP = 'folders'

/** The project-scope document listing the project's members, in {@link PROJECT_MEMBERS_MAP}. */
export const PROJECT_MEMBERS_DOCUMENT = 'project/members'

/** The map of {@link PROJECT_MEMBERS_DOCUMENT}: member account id to its role. */
export const PROJECT_MEMBERS_MAP = 'members'

/** The project-scope document listing each member device's file-sync peer id, in {@link PROJECT_PEERS_MAP}. */
export const PROJECT_PEERS_DOCUMENT = 'file-sync/peers'

/** The map of {@link PROJECT_PEERS_DOCUMENT}: peer id to {@link ProjectPeer}. */
export const PROJECT_PEERS_MAP = 'peers'

/** One member device in a shared project's peers document. */
export interface ProjectPeer {
  /** The member account the device syncs the project for. */
  readonly member: string
}

/** A member's role in a shared project; every role reads and writes the project's chats and files. */
export type SharedProjectRole = 'owner' | 'admin' | 'member'
