/** Client-safe Remote wire types of the workspace file service. @module @aeven/api-workspace-files/types */

import type { Agent } from '@aeven/agent/types'
import type { Branded } from '@aeven/brand'
import type { Scoped } from '@aeven/scope'
import type {} from '@aeven/typert-protocol'

/** One direct child of a listed directory. */
export interface WorkspaceDirectoryEntry {
  /** Basename inside the listed directory. */
  readonly name: string
  /** Regular file, directory, or anything else (sockets, devices). */
  readonly type: 'file' | 'directory' | 'other'
  /** Byte size of a regular file, or null when the backend cannot report it. */
  readonly size: number | null
  /**
   * The file's state as `/api/workspace-file` names it, or null for a directory and when the backend reports no
   * version; a URL carrying it as `v` is served as never changing, because a changed file has another stamp.
   */
  readonly stamp: WorkspaceFileStamp | null
  /** Whether the name is one the deployment's ignore list hides by default, such as `.git` or `node_modules`. */
  readonly ignored: boolean
}

/** One directory's direct children. */
export interface WorkspaceDirectoryListing {
  /** Absolute path of the Session's workspace root. */
  readonly root: string
  /** The listed directory, relative to the root with `/` separators; empty for the root. */
  readonly path: string
  /** The children in the backend's order, cut at the entry cap. */
  readonly entries: readonly WorkspaceDirectoryEntry[]
  /** Whether the directory had more children than the cap let through. */
  readonly truncated: boolean
}

/** The leading page of one text file. */
export interface WorkspaceFileText {
  /** Absolute path of the file. */
  readonly absolutePath: string
  /** Byte size at the stat before the read, or null when unknown. */
  readonly bytes: number | null
  /** The file's first lines, `\n`-joined. */
  readonly text: string
  /** Whether `text` reaches the last line; false when the page cap cut it. */
  readonly eof: boolean
}

/** A file's content as the editor last read or saved it: the SHA-256 of its bytes, in lowercase hex. */
export type WorkspaceFileVersion = Branded<'WorkspaceFileVersion'>

/** A file's state on the Host as the filesystem reports it, without reading its bytes; see {@link WorkspaceDirectoryEntry.stamp}. */
export type WorkspaceFileStamp = Branded<'WorkspaceFileStamp'>

/** One line the source view shortens. */
export interface WorkspaceClippedLine {
  /** The line's number, counting from 1. */
  readonly line: number
  /** How many characters of the line the view leaves out. */
  readonly omitted: number
}

/**
 * One text file opened in the source view: whole and editable when it fits the editor, otherwise as a read-only view
 * whose very long lines are shortened.
 */
export interface WorkspaceFileDocument {
  /** Absolute path of the file. */
  readonly absolutePath: string
  /** The whole file, decoded as UTF-8. */
  readonly text: string
  /** The version a save must name as its base. */
  readonly version: WorkspaceFileVersion
  /**
   * Whether a save may change it; false under a read-only policy, outside the workspace, on a Host that cannot write
   * it, and for a view that shortens lines or stops before the end.
   */
  readonly writable: boolean
  /** The lines `text` shortens; empty when every line is whole. */
  readonly clipped: readonly WorkspaceClippedLine[]
  /** Whether `text` reaches the end of the file; false when the view's byte cap stopped it. */
  readonly complete: boolean
}

/**
 * Who changed a file right after a kept version: the agent, through its file tools or a turn's commands, or the
 * reader, through the editor's save or a restore.
 */
export type WorkspaceHistoryAuthor = 'agent' | 'editor'

/** One kept version of a file: its content just before a change. */
export interface WorkspaceHistoryEntry {
  /** The version, which `historyVersion` reads. */
  readonly version: WorkspaceFileVersion
  /** When the change after it happened, in epoch milliseconds. */
  readonly at: number
  /** Who made that change. */
  readonly by: WorkspaceHistoryAuthor
}

/** The kept versions of one file. */
export interface WorkspaceFileHistory {
  /** Whether this Host keeps versions at all. */
  readonly available: boolean
  /** The versions, newest first. */
  readonly entries: readonly WorkspaceHistoryEntry[]
}

/** One file a restore writes back. */
export interface WorkspaceRestoredFile {
  /** The file's place in the restored folder, `/`-separated. */
  readonly place: string
  /** The content to write. */
  readonly bytes: Uint8Array
  /** Whether the agent's next turn hears of the change, as it hears of the reader's saves. */
  readonly reported: boolean
}

/** One file a restore removes. */
export interface WorkspaceRemovedFile {
  /** The file's place in the restored folder, `/`-separated. */
  readonly place: string
  /** Whether the agent's next turn hears of the change, as it hears of the reader's saves. */
  readonly reported: boolean
}

/** What a save wrote. */
export interface WorkspaceFileSaved {
  /** The version of the content just written. */
  readonly version: WorkspaceFileVersion
}

/** What a reader may change in one Session's workspace from the explorer. */
export interface WorkspaceFilesAccess {
  /** Whether the explorer may create, rename, duplicate and delete entries. */
  readonly writable: boolean
  /** Why writing is unavailable: the Session's file policy is read-only, or this Host cannot reach the files itself. */
  readonly reason: 'read-only' | 'unsupported' | null
  /** Whether a delete moves the entry to a trash the reader can restore it from; false means a delete is permanent. */
  readonly trash: boolean
  /** Whether {@link WorkspaceFileChange} batches stream for this workspace. */
  readonly watch: boolean
}

/** One entry the explorer created or renamed to. */
export interface WorkspaceEntryRef {
  /** Path relative to the workspace root, `/`-joined. */
  readonly path: string
}

/** How much a delete takes with it. */
export interface WorkspaceEntryCount {
  /** Files and folders inside the entry, the entry itself excluded; zero for a file. */
  readonly items: number
  /** Whether the count stopped at its cap, so `items` is a lower bound. */
  readonly capped: boolean
}

/** One change a watcher saw in the workspace. */
export interface WorkspaceFileChange {
  /** Path relative to the workspace root, `/`-joined. */
  readonly path: string
  /** An entry appeared, its content changed, or it went away; a rename reports both ends. */
  readonly kind: 'created' | 'changed' | 'deleted'
}

/** One batch of the workspace change stream; the opening batch is empty and confirms the watch. */
export interface WorkspaceFileChanges {
  /** The changes gathered since the previous batch. */
  readonly changes: readonly WorkspaceFileChange[]
}

/** One path a name search found. */
export interface WorkspaceSearchHit {
  /** Path relative to the workspace root, `/`-joined. */
  readonly path: string
  /** Whether the hit is a directory or a file. */
  readonly type: 'file' | 'directory'
}

/** A bounded name search over the workspace tree. */
export interface WorkspaceSearchResult {
  /** Matches in walk order, cut at the hit cap. */
  readonly hits: readonly WorkspaceSearchHit[]
  /** Whether the walk stopped at a cap before covering the whole tree. */
  readonly truncated: boolean
}

declare module '@aeven/typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** No entry exists at that path. */
    'workspace-file/not-found': { readonly path: string }
    /** The listing path resolves outside the Session's workspace root. */
    'workspace-file/outside-workspace': { readonly path: string }
    /** The content is not decodable UTF-8 text, or the page carries NUL bytes. */
    'workspace-file/not-text': { readonly path: string }
    /** The path is not a regular file, so it has no text to preview. */
    'workspace-file/not-regular-file': { readonly path: string; readonly kind: 'directory' | 'other' }
    /** The path is not a directory, so it has no children to list. */
    'workspace-file/not-directory': { readonly path: string; readonly kind: 'file' | 'other' }
    /** An entry with that name already exists in the folder. */
    'workspace-file/exists': { readonly path: string }
    /** The name cannot be used for a file or folder. */
    'workspace-file/invalid-name': { readonly name: string; readonly reason: string }
    /** The Session's file policy is read-only, so the explorer may not change the workspace. */
    'workspace-file/read-only': { readonly path: string }
    /** The operating system refused the change. */
    'workspace-file/permission-denied': { readonly path: string }
    /** This Host does not hold the workspace's files itself, so it cannot change or watch them. */
    'workspace-file/unsupported': { readonly operation: string }
    /** The file is larger than the editor opens or saves. */
    'workspace-file/too-large': { readonly path: string; readonly limit: number }
    /** The file changed since the version a save named, or was removed; `version` is its content now, null when gone. */
    'workspace-file/conflict': { readonly path: string; readonly version: WorkspaceFileVersion | null }
  }
}

/** How a Files pane presents its open file. */
export type WorkspaceExplorerView = 'page' | 'source' | 'film' | 'markdown' | 'text' | 'image' | 'video' | 'audio'

/** Where a film, video, or audio file in a Files pane stands. */
export interface WorkspaceExplorerPlayback {
  /** The playhead, in seconds from the start. */
  readonly seconds: number
  /** The length in seconds, or null while the player does not know it yet. */
  readonly duration: number | null
  /** Whether it is playing rather than paused. */
  readonly playing: boolean
}

/** One open Files pill beside a Session, as the window showing it reports it. */
export interface WorkspaceExplorerPane {
  /** The file on show, as it was opened (workspace-relative or absolute), or null while the pane shows only the tree. */
  readonly file: string | null
  /** How the file is presented, or null without a file or while the viewer is still loading it. */
  readonly view: WorkspaceExplorerView | null
  /** The playhead of a film, video, or audio file, or null for other files. */
  readonly playback: WorkspaceExplorerPlayback | null
  /** Whether the folder tree is visible: alone, or docked beside the open file. */
  readonly tree: boolean
  /** The search field's text; empty when the tree lists folders rather than name hits. */
  readonly query: string
  /** Workspace-relative paths of the expanded folders, in the order they were opened. */
  readonly expanded: readonly string[]
  /** Whether the pane is on screen: its pill is the one shown and the sidebar is open. */
  readonly onScreen: boolean
}

/**
 * One request to the Files sidebar beside a Session:
 *
 * - `status` reads every open Files pill;
 * - `open` shows a file in a preview pill, or expands the tree to a folder;
 * - `close` closes the viewer of one file, or of every file when `path` is null, leaving the tree;
 * - `search` fills the search field of the pane on screen, or of the first Files pane;
 * - `view` changes the pane showing `path` (the pane on screen when null): an HTML file's page or source view, the
 *   docked tree, and a film's, video's, or audio file's playhead and playback;
 * - `phone-app` shows a phone app's page and opens its Install or Launch window on one phone's way.
 */
export type WorkspaceExplorerAction =
  | { readonly operation: 'status' }
  | { readonly operation: 'open'; readonly path: string; readonly type: 'file' | 'directory' }
  | { readonly operation: 'close'; readonly path: string | null }
  | { readonly operation: 'search'; readonly query: string }
  | {
    readonly operation: 'view'
    readonly path: string | null
    readonly html?: 'page' | 'source' | undefined
    readonly tree?: boolean | undefined
    readonly seconds?: number | undefined
    readonly playing?: boolean | undefined
  }
  | ({ readonly operation: 'phone-app' } & PhoneAppWindow)

/** The window a phone app is installed on one's own phone from, or brought into a store from. */
export interface PhoneAppWindow {
  /** The app's page: the `index.html` its folder's address stands for, workspace-relative or absolute. */
  readonly path: string
  /** `install` for one's own phone, `launch` for the stores. */
  readonly sheet: 'install' | 'launch'
  /** iPhone and the App Store, or Android and Google Play. */
  readonly platform: 'ios' | 'android'
}

/** One window showing a Session, as its explorer status names it; fresh per page load. */
export type WorkspaceExplorerWindowId = Branded<'WorkspaceExplorerWindowId'>

/**
 * Client-safe payload of one request to the Files sidebar beside a Session. Every window showing the Session answers
 * `status`, and the window the reader used last wins; every other action names that window in `window`, and the other
 * windows delegate it.
 */
export interface WorkspaceExplorerRequestEvent {
  /** What to read or change. */
  readonly action: WorkspaceExplorerAction
  /** The window that acts, as the latest status answer named it; absent for `status`. */
  readonly window?: WorkspaceExplorerWindowId | undefined
  /** Agent identity projected to the corresponding Client Context in transit. */
  agent?: Agent
  /** Cancellation lifetime of the pending request. */
  signal?: AbortSignal
}

/**
 * How an explorer request ended: `status` carries the open Files pills of the window the reader used last (an empty
 * list when that window shows the Session with no Files pill open), with the window and when the reader last used it;
 * `done` reports a change made, naming any viewer a search closed; `not-previewable` refuses a file without a viewer;
 * `not-open` reports that no Files pane shows the named file; `no-player` refuses a playhead or playback change for a
 * file that is not a film, video, or audio file; `no-window` reports that no window showed the Session.
 */
export type WorkspaceExplorerResult =
  | {
    readonly kind: 'status'
    readonly window: WorkspaceExplorerWindowId
    /** When the reader last pressed, typed in, or brought forward that window, in epoch milliseconds. */
    readonly activeAt: number
    readonly panes: readonly WorkspaceExplorerPane[]
  }
  | {
    readonly kind: 'done'
    /** The file whose viewer a search closed to show the tree, in a pane too narrow to dock the tree beside it. */
    readonly closed?: string
  }
  | { readonly kind: 'not-previewable' }
  | { readonly kind: 'not-open' }
  | { readonly kind: 'no-player' }
  | { readonly kind: 'no-window' }

declare module '@deepseek-ai/cordis' {
  interface Events {
    /**
     * Read or change the Files sidebar beside a session. The client
     * displaying that session answers; a listener without that session calls
     * `next()` to delegate.
     * Scope-filtered dispatch (`@aeven/scope`): agent-scoped listeners receive
     * only that agent.
     * @param request - the action and the agent it is for.
     * @mode waterfall
     */
    'workspace-files/explorer'(
      this: Scoped<Agent>,
      request: WorkspaceExplorerRequestEvent,
      next: () => Promise<WorkspaceExplorerResult>,
    ): Promise<WorkspaceExplorerResult>
  }
}
