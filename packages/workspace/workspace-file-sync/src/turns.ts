/**
 * The files a conversation's last turn left, so the device that continues the conversation starts from them. A
 * conversation reaches the account's other devices at once, its files a moment later; a turn or a publish that started
 * in between would read the older files and overwrite the newer ones.
 *
 * While a turn that may change files runs, its device states that in the `file-sync/turns` document of the folder's
 * account or shared project, and once it ended the versions of the files it left. Another device waits for those
 * versions before its first tool call in the conversation, and before it publishes the conversation's app.
 */
import { setTimeout as delay } from 'node:timers/promises'
import { relative, isAbsolute, sep } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { Map as YMap } from 'yjs'
import type { FileSyncFolderId, FileSyncMark, FileSyncPeerId } from '@aeven/file-sync'
import type { SessionId } from '@aeven/session'
import type { SyncDocument } from '@aeven/sync'

/** The document holding what each conversation's last turn left, in the account's or the shared project's scope. */
export const TURN_FILES_DOCUMENT = 'file-sync/turns'

/** What one conversation's last turn left, as the document holds it. */
interface LeftFiles {
  /** The folder the conversation works in. */
  folder: string
  /** The device that ran the turn. */
  peer: string
  /** When the turn began to change files, in milliseconds since the epoch; changes after it belong to the turn. */
  at: number
  /** Set while the turn runs and until its files are listed. */
  running?: true
  /** The files the turn left, with those earlier turns left that this device waited for. */
  mark?: FileSyncMark
}

/** A turn of this device that may change files. */
interface RunningTurn {
  scope: string
  folder: FileSyncFolderId
  at: number
  /** Folder-relative paths the turn changed; with `directory` set, what a command may have changed is read there. */
  paths: Set<string>
  /** Files of earlier turns this device held when the turn began. */
  earlier?: FileSyncMark['files']
  /** Set once the document states the turn, so an entry of another device found there later states a later change. */
  stated?: true
  /** Settles once the document states the turn, while this device's own peer was still being read when it began. */
  stating?: Promise<void>
}

/** Limits of {@link TurnFiles}. */
export interface TurnFilesOptions {
  /** Longest the first tool call of a turn, or a publish, waits for the files another device's turn left. */
  turnWaitMs: number
  /** Interval between checks while one waits. */
  readPollMs: number
  /** Most conversations the document keeps; the one whose turn ended longest ago goes first. */
  turnsKept: number
}

/** Records what this device's turns leave and waits for what other devices' turns left. */
export class TurnFiles {
  private readonly documents = new Map<string, SyncDocument>()
  private readonly running = new Map<SessionId, RunningTurn>()
  private self: FileSyncPeerId | undefined
  /**
   * Each conversation's entry a wait ran out on, and whether the device that left it was connected then. It is waited
   * for again only once that device connects after a wait without it.
   */
  private readonly outwaited = new Map<SessionId, { entry: string; connected: boolean }>()

  /**
   * @param ctx - context providing `fileSync`.
   * @param options - waits and document size.
   */
  constructor(private readonly ctx: Context, private readonly options: TurnFilesOptions) {}

  /**
   * Take an account's or shared project's open document. A turn this device left unfinished, such as one it was
   * switched off in, is described now from the files it left.
   * @param scope - the account or the project's sync scope.
   * @param document - its {@link TURN_FILES_DOCUMENT}.
   */
  async attach(scope: string, document: SyncDocument): Promise<void> {
    this.documents.set(scope, document)
    const self = await this.ctx.fileSync.peerId()
    this.self = self
    for (const [id, left] of this.entries(document)) {
      const session = id as SessionId
      if (left.running !== true || left.peer !== self || this.running.has(session)) continue
      const turn: RunningTurn = {
        scope, folder: left.folder as FileSyncFolderId, at: left.at, paths: new Set(['']), stated: true,
        ...left.mark?.files === undefined ? {} : { earlier: left.mark.files },
      }
      this.running.set(session, turn)
      await this.ended(session)
    }
  }

  /**
   * Drop a scope's document, which its owner closes.
   * @param scope - the account or the project's sync scope.
   */
  detach(scope: string): void {
    this.documents.delete(scope)
  }

  /**
   * A conversation is about to change files here: state it once per turn, so a device that continues the conversation
   * waits for what the turn leaves.
   * @param session - the conversation.
   * @param directory - the absolute directory it works in, read whole when the turn ends.
   * @param at - when the change began, in milliseconds since the epoch; defaults to now.
   * @returns when it is stated; a device that knows its own peer states it before this returns.
   */
  async began(session: SessionId, directory: string, at = Date.now()): Promise<void> {
    const place = this.ctx.fileSync.folderAt(directory)
    if (place === undefined) return
    const turn = this.start(session, place.owner, place.id, at)
    turn?.paths.add(place.relative)
    await turn?.stating
  }

  /**
   * A conversation's turn ended here: list the files it left for the other devices. Nothing is listed for a turn that
   * changed none.
   * @param session - the conversation.
   */
  async ended(session: SessionId): Promise<void> {
    const turn = this.running.get(session)
    if (turn === undefined) return
    this.running.delete(session)
    const mark = await this.ctx.fileSync.mark(turn.folder, outermost(turn.paths), turn.at)
    const document = this.documents.get(turn.scope)
    // A turn that began while this one was being listed states its own files.
    if (document === undefined || this.running.has(session)) return
    const map = this.map(document)
    const now = map.get(session)
    // Another device changed files of the conversation while this turn's were listed: its entry holds readers back.
    if (turn.stated === true && now !== undefined && now.peer !== this.self) return
    if (mark === undefined) {
      map.delete(session)
      return
    }
    const files = mark.files === undefined ? undefined : { ...turn.earlier, ...mark.files }
    map.set(session, {
      folder: turn.folder,
      peer: mark.peer,
      at: turn.at,
      mark: { peer: mark.peer, sequence: mark.sequence, ...files === undefined ? {} : { files } },
    })
    const entries = [...map.entries()]
    if (entries.length <= this.options.turnsKept) return
    entries.sort(([, left], [, right]) => left.at - right.at)
    for (const [id] of entries.slice(0, entries.length - this.options.turnsKept)) if (!this.running.has(id as SessionId)) map.delete(id)
  }

  /**
   * Wait until this device holds the files the conversation's last turn on another device left, up to `turnWaitMs`.
   * What a wait ran out on is not waited for again, unless the device that left it was not connected then and is now.
   * @param session - the conversation.
   * @param signal - cancels the wait.
   * @returns undefined once they are here, or the device whose files are missing.
   */
  async missing(session: SessionId, signal: AbortSignal): Promise<FileSyncPeerId | undefined> {
    const deadline = Date.now() + this.options.turnWaitMs
    for (;;) {
      const left = this.leftBy(session)
      if (left === undefined || left.peer === await this.ctx.fileSync.peerId()) return undefined
      const folder = left.folder as FileSyncFolderId
      if (left.running !== true && (left.mark === undefined || await this.ctx.fileSync.holds(folder, left.mark))) return undefined
      const peer = left.peer as FileSyncPeerId
      const entry = JSON.stringify(left)
      const connected = await this.ctx.fileSync.connected(peer)
      const outwaited = this.outwaited.get(session)
      if (outwaited?.entry === entry && (outwaited.connected || !connected)) return peer
      const expired = Date.now() >= deadline
      if (expired || signal.aborted || !await this.ctx.fileSync.reachable(folder)) {
        // A device that left without listing its files says nothing about what it changed, so nothing is known missing.
        if (left.running === true && !connected) return undefined
        if (expired && !signal.aborted) this.outwaited.set(session, { entry, connected })
        return peer
      }
      await delay(this.options.readPollMs, undefined, { signal }).catch(() => undefined)
    }
  }

  /**
   * Forget an erased conversation.
   * @param session - the conversation.
   */
  erased(session: SessionId): void {
    this.running.delete(session)
    this.outwaited.delete(session)
    for (const document of this.documents.values()) {
      const map = this.map(document)
      if (map.has(session)) map.delete(session)
    }
  }

  private start(session: SessionId, scope: string, folder: FileSyncFolderId, at = Date.now()): RunningTurn | undefined {
    const current = this.running.get(session)
    if (current !== undefined) return current
    const document = this.documents.get(scope)
    if (document === undefined) return undefined
    const earlier = this.map(document).get(session)?.mark?.files
    const turn: RunningTurn = { scope, folder, at, paths: new Set(), ...earlier === undefined ? {} : { earlier } }
    this.running.set(session, turn)
    const record = (peer: FileSyncPeerId): void => {
      if (this.running.get(session) !== turn || this.documents.get(scope) !== document) return
      const map = this.map(document)
      const mark = map.get(session)?.mark
      map.set(session, { folder, peer, at: turn.at, running: true, ...mark === undefined ? {} : { mark } })
      turn.stated = true
    }
    if (this.self !== undefined) {
      record(this.self)
    } else {
      turn.stating = this.ctx.fileSync.peerId().then((peer) => {
        this.self = peer
        record(peer)
      })
    }
    return turn
  }

  private leftBy(session: SessionId): LeftFiles | undefined {
    for (const document of this.documents.values()) {
      const left = this.map(document).get(session)
      if (left !== undefined) return left
    }
    return undefined
  }

  private entries(document: SyncDocument): [string, LeftFiles][] {
    return [...this.map(document).entries()]
  }

  private map(document: SyncDocument): YMap<LeftFiles> {
    return document.doc.getMap<LeftFiles>('turns')
  }
}

/** The paths no other one contains; the empty path, which is the folder itself, contains every one. */
function outermost(paths: ReadonlySet<string>): string[] {
  const all = [...paths]
  return all.filter(path => !all.some(other => other !== path && contains(other, path)))
}

function contains(outer: string, inner: string): boolean {
  const inside = relative(`/${outer}`, `/${inner}`)
  return inside !== '' && inside !== '..' && !inside.startsWith(`..${sep}`) && !isAbsolute(inside)
}
