/**
 * Request and value vocabulary of the `artifacts` Remote.
 * @module @aeven/host-artifacts/types
 */

import type { Branded } from '@aeven/brand'
import type { SessionId } from '@aeven/session/types'

/** Opaque id of one artifact: stable while its Session and path stay the same. */
export type ArtifactId = Branded<'ArtifactId'>

/** Opaque position after which the next page of Sessions is scanned. */
export type ArtifactCursor = Branded<'ArtifactCursor'>

/**
 * What an artifact is. A file's kind is decided by its extension; a Motion film is the `video` its `show_motion`
 * call stored.
 */
export type ArtifactKind = 'document' | 'slides' | 'pdf' | 'page' | 'image' | 'video'

/** One finished file Aeven created. */
export interface Artifact {
  /** The artifact's id. */
  readonly id: ArtifactId
  /** Session whose tool call created the file. */
  readonly sessionId: SessionId
  /** The file's path as the tool recorded it: absolute, or relative to the Session's working directory. */
  readonly path: string
  /** The file's name with its extension. */
  readonly name: string
  /**
   * What the artifact is called: a page's own `<title>`, else the readable name of the folder that holds a
   * file with a generic name such as `index.html`, else the conversation's title, else the file name.
   */
  readonly title: string
  /** What the file is. */
  readonly kind: ArtifactKind
  /** Time the creating tool result was logged, in Unix epoch milliseconds. */
  readonly createdAt: number
  /** Attachment id of the file's stored copy, absent when the tool result stored none. */
  readonly attachmentId?: string | undefined
  /**
   * The file version the stored copy was taken from, for a copy this Host stored because no tool result stored one;
   * a file that changed since is copied again.
   */
  readonly copied?: string | undefined
  /** For a Motion film, the `show_motion` call that last showed it. */
  readonly callId?: string | undefined
  /**
   * Set for a Motion film whose call stored a page, as calls did before films were stored as videos, and whose video
   * no `tool/result-file` event has added yet: `/api/motion/film-video` renders it for `callId`. `path` is then where
   * the film's folder would hold its MP4, which a device that rendered the folder may have.
   */
  readonly pending?: true | undefined
  /**
   * What the file is one export of, when the Session made it as part of a set: `resume` for a résumé the CV skill
   * built, `deck` for a slide deck. Read from the skill's source file in the same folder, `cv.json` or `deck.json`,
   * or, for a deck, from a slides file of the same name.
   */
  readonly family?: 'resume' | 'deck' | undefined
  /**
   * Whether the artifact exists only as its stored copy, such as a generated picture or clip: `path` is then the
   * copy's name rather than a file, and `attachmentId` is always set.
   */
  readonly stored?: true | undefined
  /**
   * Whether the file is not on this device now, such as one deleted, moved, or made on another device. Its stored
   * copy stands for it, or it is a file another device of the account holds and stored a card picture for. An
   * artifact with neither its file, a stored copy, nor such a picture is not listed.
   */
  readonly missing?: true | undefined
  /**
   * Id of the artifact's card picture, the same on every device of the account, so a picture one device drew is
   * read by the others under this id. Absent for a kind no renderer draws and on a Host that draws no pictures.
   */
  readonly thumb?: string | undefined
  /**
   * Opaque token of the file's current version on this device, absent when the file is missing. It changes
   * whenever the file does, so an address carrying it names one version and may be cached for good.
   */
  readonly version?: string | undefined
  /**
   * For a folder's `index.html`, when the Session last changed a file in that folder outside its build outputs,
   * installed packages and hidden folders, in milliseconds since the epoch. The card picture of an app follows it.
   */
  readonly edited?: number | undefined
  /**
   * For a page on this device, whether its site has a published copy; for a page another device holds, true when it
   * has one. Absent for anything else.
   */
  readonly published?: boolean | undefined
  /** Public URL of the page's published copy, when published. */
  readonly publishedUrl?: string | undefined
  /**
   * Set while the list is read from a Session log, never on a listed artifact: the page is the `index.html` of a
   * folder the Session worked in after starting a project, not a file a tool created. It is listed only while that
   * folder is on disk as an app project made since the Session began, or another device recorded holding it.
   */
  readonly project?: true | undefined
  /**
   * Whether the page is the one the conversation's app card opens, or one the Session showed, and a command wrote it.
   * The other pages that app's build wrote, and the source page it is built from, are not listed beside it.
   */
  readonly app?: true | undefined
}

declare module '@deepseek-ai/cordis' {
  interface Events {
    /**
     * A Session running on this Host changed its artifacts: it made, changed or linked a file, was renamed, or was
     * rewound. Sent only when the list differs from the one last sent for that Session.
     * @mode emit
     * @param sessionId - the Session.
     * @param items - all of that Session's artifacts that can be shown, newest first.
     * @param account - the one account the list is for, when it differs between the readers of the Session: a shared
     *   project's chat that hides its earlier history from members who joined later is sent once per member, each with
     *   what that member may read, and a list read again for one account goes to that account. Absent, every reader of
     *   the Session gets it.
     */
    'artifacts/change'(sessionId: SessionId, items: readonly Artifact[], account?: string): void
  }
}

/** Read one page of artifacts. */
export interface ArtifactListRequest {
  /** The previous page's `nextCursor`; absent starts at the newest Session. */
  readonly cursor?: ArtifactCursor | undefined
}

/** One page of artifacts: those of the next Sessions in newest-first order. */
export interface ArtifactListValue {
  /** Artifacts of the Sessions this page scanned, newest first. */
  readonly items: readonly Artifact[]
  /** Cursor for the next page, or `null` when every Session has been scanned. */
  readonly nextCursor: ArtifactCursor | null
  /** Sessions scanned up to and including this page. */
  readonly scanned: number
  /** Sessions of the signed-in account in total. */
  readonly total: number
}

/** Search the account's artifacts by what they are called, where they came from, and their own text. */
export interface ArtifactSearchRequest {
  /** What the reader typed; every word must appear, and the last may be the start of a word. */
  readonly query: string
}

/** The artifacts a search found. */
export interface ArtifactSearchValue {
  /** Ids of the matching artifacts the acting user may read, best match first. */
  readonly ids: readonly ArtifactId[]
  /**
   * Whether every stored Session was indexed when the search ran; false while the first index build, or an update
   * after new work, is still running, so a later search may find more.
   */
  readonly complete: boolean
}
