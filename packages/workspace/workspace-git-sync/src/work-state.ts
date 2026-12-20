/**
 * Work-state checkpoints: a repository's uncommitted and unpushed work, which the device that works in it publishes
 * and the device that continues the work applies before its first turn there. A checkpoint holds the base commit and
 * branch, a bundle of the commits no remote has, a binary diff of tracked changes, and copies of the untracked files
 * `.gitignore` does not exclude; it travels through a transfer folder the publishing device serves to the account's
 * other devices.
 * @module @aeven/workspace-git-sync/work-state
 */
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, existsSync } from 'node:fs'
import { constants, copyFile, cp, lstat, mkdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, join, posix, relative, resolve, sep } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { Map as YMap } from 'yjs'
import { brandString } from '@aeven/brand'
import { mapConcurrent } from '@aeven/concurrency'
import type { FileSyncFolderId, FileSyncPeerId } from '@aeven/file-sync'
import type { SyncDocument } from '@aeven/sync'
import type { DeviceId } from '@aeven/sync-vault'
import type { WorkspaceId } from '@aeven/workspace'
import { isLocked, openTransfer, OutputLimitError, removeTransfer, type Git, type GitResult } from './git.ts'
import { lacksIndex, stampOf } from './metadata.ts'
import type { RepositoryUnit } from './nested.ts'
import { baseOf, brings, decided, withState, type Changes, type Seen, type SharedState } from './shared-states.ts'
import { folderComplete, untilFolder } from './wait.ts'

/** One device's latest checkpoint of a repository workspace, as the account's devices read it. */
export interface Checkpoint {
  /** The device that wrote it. */
  device: string
  /** That device's file transport peer. */
  peer: string
  /** The transfer folder the checkpoint travels in, the same for every checkpoint of this workspace and device. */
  folder: string
  /** Content address: equal checkpoints have equal ids. */
  id: string
  /** The commit the work builds on. */
  head: string
  /** The branch checked out, absent on a detached `HEAD`. */
  branch?: string
  /** When its work was last written, epoch milliseconds; a rewrite of unchanged work keeps the earlier time. */
  at: number
  /**
   * Whether it carries work: tracked changes, untracked files, or commits no remote has. A checkpoint without work only
   * records where the device's branch stands. Absent on a checkpoint written before devices recorded it, which counts
   * as carrying work.
   */
  work?: boolean
  /**
   * The work the checkpoint already holds. Absent on a checkpoint written before devices recorded it, which counts as
   * holding its own work and every earlier checkpoint.
   */
  seen?: Seen
}

/** The work a device's copy of a repository holds, as its state file records it. */
interface CopyRecord {
  /** The copy; absent in a record written before records named their copy. */
  path?: string
  /** The work it holds; absent in a record from before devices recorded it, which holds everything up to `at`. */
  seen?: Seen
  /** In such a record, the time of the checkpoint applied last. */
  at?: number
  /** The states of it this device published, oldest first; absent before the first one an Æven that keeps them published. */
  states?: SharedState[]
  /** In the record under {@link envKey}, the environment files this copy has held. */
  env?: string[]
}

/**
 * How a copy's own work relates to a checkpoint: there is none, the checkpoint holds all of it, or the copy has work
 * the checkpoint does not hold.
 */
type LocalWork = 'none' | 'included' | 'separate'

/** What bringing a checkpoint into a work tree came to: `same` when the tree now equals the checkpoint. */
type Brought = 'same' | 'combined' | 'failed'

/** The description written last into a checkpoint's folder, so a receiver knows the content is complete. */

interface CheckpointMeta {
  id: string
  bundle: boolean
  untracked: string[]
  /** The sizes of the changes and of the bundle, 0 without one; absent in a checkpoint of an earlier version. */
  bytes?: { diff: number; bundle: number }
}

/** Limits and locations of checkpoints. */
export interface WorkStateOptions {
  /** The directory an account's transfer folders live in. */
  transferRoot: (owner: string) => string
  /**
   * Whether the Git runner confines its commands, because the work trees belong to accounts other than this Host's
   * user: files then move into and out of a work tree only through confined copies, never through this Host's own
   * file calls.
   */
  confined: boolean
  /**
   * Largest checkpoint, in bytes, of tracked changes and untracked files together. Tracked changes over it write no
   * checkpoint; an untracked file that would take the checkpoint over it stays on this device, and the rest travels.
   */
  checkpointMaxBytes: number
  /** Untracked files a checkpoint reads the size of at once. */
  checkpointFileConcurrency: number
  /** Folder names whose untracked files no checkpoint lists or carries, wherever they lie in the work tree. */
  checkpointSkip: readonly string[]
  /** Delay after a turn before its work is checkpointed, so a burst of turns writes one checkpoint. */
  checkpointDebounceMs: number
  /** Longest a turn waits for another device's checkpoint to arrive before it runs without it. */
  handoffWaitMs: number
  /** Longest that wait goes on while nothing of the checkpoint is arriving. */
  handoffStallMs: number
  /** File recording which checkpoint each repository last applied on this device. */
  stateFile: string
}

/** What a checkpoint starts from: the commit and branch a work tree stands on, and what differs from that commit. */
interface Look {
  /** Undefined before the first commit. */
  head: string | undefined
  /** Empty on a detached `HEAD`. */
  branch: string
  /** Whether tracked files may differ from the commit or the index. */
  tracked: boolean
  /** Untracked files outside the skipped folders, without the repositories inside the work tree. */
  untracked: string[]
}

/** The account's repositories document as this device opened it. */
interface Account {
  device: DeviceId
  document: SyncDocument
}

/** Name of the bundle of unpushed commits inside a checkpoint folder. */
const BUNDLE = 'commits.bundle'
/** Name of the binary diff of tracked changes inside a checkpoint folder. */
const DIFF = 'changes.diff'
/** Directory holding copies of untracked files inside a checkpoint folder. */
const UNTRACKED = 'untracked'
/** Name of the description written last inside a checkpoint folder. */
const META = 'checkpoint.json'
/** Message of the stash entry that holds a work tree's own changes while a checkpoint is brought in. */
const STASH = 'Aeven: before applying work from another device'
/** Keeps the changes of this device that the checkpoint brought in last already held, instead of a stash entry each time. */
const REPLACED = 'refs/aeven/replaced'
/** Untracked files one confined copy or one `git hash-object` takes, which keeps its argv well under the system's limit. */
const COPY_BATCH = 200
/**
 * How recent a file's last change may be for its content digest to be read again rather than reused: the coarsest
 * timestamp resolution among the file systems a work tree sits on, so a second write within the same tick is not missed.
 */
const RACY_MS = 2_000

/** An untracked file's content digest, and the file's size, times, and inode it was read at. */
interface Digest {
  stamp: string
  digest: string
}

/** Writes, publishes, and applies the account's work-state checkpoints on this device. */
export class WorkState {
  private readonly timers = new Map<RepositoryUnit, { timer: NodeJS.Timeout; write: () => void; settle: () => void }>()
  // The transfer folders of checkpoints that had not arrived when they were wanted.
  private readonly awaited = new Map<string, { owner: string; unit: RepositoryUnit }>()
  private readonly writing = new Map<RepositoryUnit, Promise<void>>()
  // The applied state, read once: every caller shares the one object the first read makes.
  private applied: Promise<Record<string, CopyRecord>> | undefined
  // The applied-state write in progress and the one queued after it, which takes every change made meanwhile.
  private persisting: Promise<void> = Promise.resolve()
  private queuedPersist: Promise<void> | undefined
  // Each work tree's untracked files' content digests as the last checkpoint of it read them.
  private readonly digests = new Map<string, Map<string, Digest>>()
  // Checkpoints whose handoff wait ran out on this Host run: later turns check for them once instead of waiting again.
  private readonly missed = new Set<string>()
  private disposed = false

  /**
   * @param ctx - context providing `sync` and optionally `fileSync`.
   * @param git - this device's Git.
   * @param options - limits and locations.
   * @param account - the account's opened repositories document, once this device syncs the account.
   */
  constructor(
    private readonly ctx: Context,
    private readonly git: Git,
    private readonly options: WorkStateOptions,
    private readonly account: (owner: string) => Promise<Account | undefined>,
  ) {}

  /**
   * Checkpoint a workspace's work tree after `checkpointDebounceMs`; a later call within the delay replaces it.
   * @param owner - the account.
   * @param unit - the repository: a workspace's own, or one inside its work tree.
   * @param path - its work tree here.
   * @returns when the checkpoint, or the later one that replaced it, is written.
   */
  schedule(owner: string, unit: RepositoryUnit, path: string): Promise<void> {
    const before = this.timers.get(unit)
    clearTimeout(before?.timer)
    return new Promise((resolve) => {
      const write = (): void => {
        this.timers.delete(unit)
        void this.checkpoint(owner, unit, path).then(() => {
          before?.settle()
          resolve()
        })
      }
      this.timers.set(unit, {
        timer: setTimeout(write, this.options.checkpointDebounceMs),
        write,
        settle: () => {
          before?.settle()
          resolve()
        },
      })
    })
  }

  /**
   * Write a workspace's pending checkpoint now because a turn begins there: another device may already wait for the
   * work the last turn left.
   * @param unit - the repository: a workspace's own, or one inside its work tree.
   */
  flush(unit: RepositoryUnit): void {
    const pending = this.timers.get(unit)
    clearTimeout(pending?.timer)
    pending?.write()
  }

  /**
   * The repository whose checkpoint a transfer folder carries, when that checkpoint was wanted here and had not arrived.
   * @param folder - the transfer folder.
   * @returns the repository and its scope, or undefined when nothing here waits for the folder.
   */
  awaits(folder: string): { owner: string; unit: RepositoryUnit } | undefined {
    return this.awaited.get(folder)
  }

  /**
   * Write and publish a workspace's checkpoint now, after any checkpoint of it still being written. A work tree equal
   * to the published checkpoint writes nothing.
   * @param owner - the account.
   * @param unit - the repository: a workspace's own, or one inside its work tree.
   * @param path - its work tree here.
   * @param received - the checkpoint the work tree was just brought to, whose work this one repeats, so it counts as no
   *   work of this device.
   * @returns whether the published checkpoint holds all the work of the tree: false when some of it is too large to
   *   travel, or when writing it failed.
   */
  checkpoint(owner: string, unit: RepositoryUnit, path: string, received?: Checkpoint): Promise<boolean> {
    return this.alone(unit, () => this.writeCheckpoint(owner, unit, path, received))
  }

  /** Write a checkpoint inside {@link alone}; a failure is reported and counts as work left behind. */
  private async writeCheckpoint(owner: string, unit: RepositoryUnit, path: string, received?: Checkpoint): Promise<boolean> {
    if (this.disposed) return false
    try {
      return await this.checkpointNow(owner, unit, path, received)
    } catch (error) {
      this.warn(`checkpointing a repository failed: ${String(error)}`)
      return false
    }
  }

  /**
   * Run one step that reads or changes a repository's work tree after the ones already queued for it. A checkpoint
   * written while another device's files are being brought in would count those files as work of this device, which then
   * puts back the ones the other device renames or deletes.
   */
  private alone<T>(unit: RepositoryUnit, run: () => Promise<T>): Promise<T> {
    const mine = (this.writing.get(unit) ?? Promise.resolve()).then(run)
    this.writing.set(unit, mine.then(() => undefined, () => undefined))
    return mine
  }

  /**
   * Bring in the work other devices checkpointed for a workspace that this copy does not hold yet, the latest first.
   *
   * A work tree without local changes moves to the checkpoint, and so does one whose changes the checkpoint already
   * holds; those changes are stashed first. Local changes the checkpoint does not hold are combined with it: where both
   * changed the same lines of a file, the later work's version of that file stays, and this device's earlier version
   * stays in a stash. A tree with such changes on another branch than the
   * checkpoint's is left alone, and so is one whose branch was checked out after the checkpoint was written. Commits a
   * checkpoint would leave behind keep a ref; a device whose branch is ahead of the checkpoint keeps its branch, and
   * the changes and files apply on top. A checkpoint without work moves a tree to the other device's commit and never
   * touches changes it does not hold.
   *
   * The first turn waits up to `handoffWaitMs` for the checkpoints to arrive while the device that published one is
   * connected, and gives up once the transfer folder's status has not changed for `handoffStallMs`, as when that device
   * does not send it; once that wait runs out, later turns on this Host run check for that checkpoint once and do not
   * wait for it again. A turn that finds the publishing device not connected does not wait, since nothing can arrive
   * from it, and a later turn waits once the device is connected.
   * @param owner - the account.
   * @param unit - the repository: a workspace's own, or one inside its work tree.
   * @param path - its work tree here.
   * @param signal - the turn's abort signal; aborting ends the wait.
   * @param reading - a reader of the files asks, and no turn: local changes the checkpoint does not hold stay as they
   *   are, and nothing is combined with them.
   * @returns undefined once the checkpoints are brought in, or the file transport peer of a device whose checkpoint
   *   had not arrived when the wait ran out or was aborted.
   */
  async apply(
    owner: string, unit: RepositoryUnit, path: string, signal: AbortSignal, reading = false,
  ): Promise<FileSyncPeerId | undefined> {
    const account = await this.account(owner)
    if (this.ctx.get('fileSync') === undefined || account === undefined || this.disposed) return undefined
    let missing: FileSyncPeerId | undefined
    const deadline = Date.now() + this.options.handoffWaitMs
    const others = [...checkpointMap(account).entries()]
      .filter(([key, checkpoint]) => key.startsWith(`${unit}/`) && checkpoint.device !== account.device)
      .sort(([, left], [, right]) => right.at - left.at)
    for (const [key, listed] of others) {
      let checkpoint = listed
      // A device may publish again while this one waits for or brings in what it published before.
      for (;;) {
        if (signal.aborted) return missing
        const run = { signal, deadline, reading }
        const arrived = !isUsable(checkpoint) || await this.applyIfNew(account, owner, unit, path, key, checkpoint, run)
        const latest = checkpointMap(account).get(key)
        if (latest !== undefined && latest.id !== checkpoint.id && Date.now() < deadline) {
          checkpoint = latest
          continue
        }
        if (!arrived) missing ??= brandString<FileSyncPeerId>(checkpoint.peer)
        break
      }
    }
    return missing
  }

  /** Bring in one device's checkpoint unless this copy holds its work already. Returns false when it has not arrived. */
  private async applyIfNew(
    account: Account, owner: string, unit: RepositoryUnit, path: string, key: string, checkpoint: Checkpoint,
    run: { signal: AbortSignal; deadline: number; reading: boolean },
  ): Promise<boolean> {
    // One brought in before may hold this one's work as well.
    if (!brings(this.seenOf(account, unit, checkpoint), await this.seenHere(account, unit, path))) {
      // Shared before it brings something: the transport connects to the device again for a new folder, which the
      // first turn that needs its work would wait for.
      await this.follow(owner, checkpoint)
      return true
    }
    const checkpoints = checkpointMap(account)
    const replaced = new AbortController()
    const notice = (): void => { if (checkpoints.get(key)?.id !== checkpoint.id) replaced.abort() }
    checkpoints.observe(notice)
    try {
      return await this.applyOne(account, owner, unit, path, checkpoint, { ...run, replaced: replaced.signal })
    } finally {
      checkpoints.unobserve(notice)
    }
  }

  /** Bring in one checkpoint. Returns false when it has not arrived. */
  private async applyOne(
    account: Account, owner: string, unit: RepositoryUnit, path: string, checkpoint: Checkpoint,
    run: { signal: AbortSignal; replaced: AbortSignal; deadline: number; reading: boolean },
  ): Promise<boolean> {
    const carries = checkpoint.work !== false
    const incoming = join(this.options.transferRoot(owner), 'incoming', checkpoint.folder)
    this.awaited.delete(checkpoint.folder)
    const meta = carries ? await this.arrived(owner, checkpoint, incoming, run) : undefined
    if (carries && meta === undefined) this.awaited.set(checkpoint.folder, { owner, unit })
    if (carries && meta === undefined) return false
    await this.alone(unit, () => this.bringOne(account, owner, unit, path, checkpoint, incoming, meta, run))
    return true
  }

  /** Bring an arrived checkpoint into the work tree, record the work it holds, and publish the tree as received. */
  private async bringOne(
    account: Account, owner: string, unit: RepositoryUnit, path: string, checkpoint: Checkpoint, incoming: string,
    meta: CheckpointMeta | undefined, run: { signal: AbortSignal; reading: boolean },
  ): Promise<void> {
    if (run.signal.aborted) return
    const carries = checkpoint.work !== false
    await this.leaveOutTransfers(owner, path)
    const changed = await this.changed(path)
    const here = (await this.appliedState())[unit]
    const known = here !== undefined && this.isRecordOf(here, path)
    // What is in the work tree now counts, not what the last checkpoint of it found. A fresh copy without changes has
    // nothing to protect.
    const whole = changed || known ? await this.writeCheckpoint(owner, unit, path) : true
    const own = known || changed ? checkpointMap(account).get(`${unit}/${account.device}`) : undefined
    const seen = this.seenOf(account, unit, checkpoint)
    const before = await this.seenHere(account, unit, path)
    if (carries && changed && whole && own?.id === checkpoint.id) {
      // Both devices hold the same work already.
      await this.holdsAlso(account, unit, path, joined(before, seen))
      return
    }
    const unseen = !whole || brings(before, seen)
    const states = (await this.appliedState())[unit]?.states ?? []
    const base = unseen ? baseOf(states, seen) : undefined
    if (base?.id === checkpoint.id) {
      // The other device holds a state this one published and changed since: there is nothing of its own to bring in.
      if (whole && states.at(-1)?.id === own?.id) await this.holdsAlso(account, unit, path, joined(before, seen))
      else await this.record(unit, path, joined(before, seen))
      return
    }
    const now = states.at(-1)
    const local: LocalWork = !changed ? 'none' : unseen ? 'separate' : 'included'
    if (local === 'separate' && (run.reading || !carries)) return
    const branch = (await this.git.run(['symbolic-ref', '--quiet', '--short', 'HEAD'], { cwd: path })).stdout.trim()
    const later = own !== undefined && own.at >= checkpoint.at
    if (branch !== (checkpoint.branch ?? '') && (local === 'separate' || (local === 'none' && later))) return
    const brought = meta === undefined
      ? await this.followBranch(path, checkpoint, local)
      : await this.applyFolder(path, incoming, checkpoint, meta, {
        local,
        later: unseen && later,
        ...base === undefined || now?.id !== own?.id || now === undefined ? {} : { since: { base: base.files, here: now.files } },
      })
    if (brought === 'failed') return
    await this.record(unit, path, joined(before, seen))
    // Publishing the tree as received keeps this copy of the other device's work from counting as work of this one.
    if (brought === 'same') await this.writeCheckpoint(owner, unit, path, checkpoint)
  }

  /**
   * Record that this copy, as its published checkpoint has it, holds more work, and tell the other devices: one that
   * does not know its work is in there takes the checkpoint for separate work and leaves its own files as they are.
   */
  private async holdsAlso(account: Account, unit: RepositoryUnit, path: string, seen: Seen): Promise<void> {
    await this.record(unit, path, seen)
    const checkpoints = checkpointMap(account)
    const key = `${unit}/${account.device}`
    const published = checkpoints.get(key)
    if (published === undefined) return
    const held = this.seenOf(account, unit, published)
    if (brings(seen, held)) checkpoints.set(key, { ...published, seen: joined(held, seen) })
  }

  /** Share a checkpoint's transfer folder with the device that writes it. */
  private async follow(owner: string, checkpoint: Checkpoint): Promise<void> {
    await this.ctx.get('fileSync')?.share({
      id: brandString<FileSyncFolderId>(checkpoint.folder),
      owner,
      path: join(this.options.transferRoot(owner), 'incoming', checkpoint.folder),
      peers: [brandString<FileSyncPeerId>(checkpoint.peer)],
      exact: true,
    })
  }

  /** The description of a checkpoint's folder once the folder is complete here, waiting for it as {@link apply} states. */
  private async arrived(
    owner: string, checkpoint: Checkpoint, incoming: string,
    run: { signal: AbortSignal; replaced: AbortSignal; deadline: number },
  ): Promise<CheckpointMeta | undefined> {
    const fileSync = this.ctx.get('fileSync')
    if (fileSync === undefined) return undefined
    const folder = brandString<FileSyncFolderId>(checkpoint.folder)
    const peer = brandString<FileSyncPeerId>(checkpoint.peer)
    // Read before the share: sharing a folder with a connected peer restarts the transport's connection to it.
    const online = await fileSync.connected(peer)
    await this.follow(owner, checkpoint)
    const expected = checkpoint.id
    // The description can arrive ahead of the files it names, with nothing announced for the folder in between.
    const complete = async (): Promise<boolean> => {
      const meta = await readMeta(incoming)
      if (meta?.id !== expected) return false
      const size = async (entry: string): Promise<number | undefined> => (await stat(join(incoming, entry)).catch(() => undefined))?.size
      const [diff, bundle] = [await size(DIFF), await size(BUNDLE)]
      if (diff === undefined || (meta.bundle && bundle === undefined)) return false
      if (meta.bytes !== undefined && (diff !== meta.bytes.diff || (meta.bundle && bundle !== meta.bytes.bundle))) return false
      return (await this.absent(incoming, travels(meta.untracked))).length === 0
    }
    const missedBefore = this.missed.has(expected)
    const over = AbortSignal.any([run.signal, run.replaced])
    const here = missedBefore || !online
      ? await folderComplete(fileSync, folder, complete)
      : await untilFolder(this.ctx, fileSync, folder, run.deadline, complete, over, this.options.handoffStallMs)
    // One the device replaced meanwhile never arrives; the caller goes on with the newer one.
    if (run.signal.aborted || (!here && run.replaced.aborted)) return undefined
    if (!here) {
      // An offline device's checkpoint is not missed: the turn after that device connects waits for it.
      if (online && !missedBefore) {
        this.missed.add(expected)
        this.warn('the work from another device did not arrive in time; this turn and later ones run without it until it arrives')
      }
      return undefined
    }
    this.missed.delete(expected)
    const meta = await readMeta(incoming)
    // The folder may hold the next checkpoint by now, whose files belong to another commit than this one names.
    return meta?.id === expected ? meta : undefined
  }

  /**
   * The work a published checkpoint holds. One from before devices recorded it holds its own work and, as it was
   * brought in over every earlier one, those devices' work up to its time.
   */
  private seenOf(account: Account, unit: RepositoryUnit, checkpoint: Checkpoint): Seen {
    if (checkpoint.seen !== undefined) return checkpoint.seen
    return { ...this.seenUntil(account, unit, checkpoint.at), [checkpoint.device]: checkpoint.at }
  }

  /** Each device's work as its checkpoint up to a time holds it. */
  private seenUntil(account: Account, unit: RepositoryUnit, at: number): Seen {
    let seen: Seen = {}
    for (const [key, checkpoint] of checkpointMap(account)) {
      if (key.startsWith(`${unit}/`) && checkpoint.at <= at) seen = joined(seen, checkpoint.seen ?? { [checkpoint.device]: checkpoint.at })
    }
    return seen
  }

  /**
   * The work this device's copy of a repository holds. A copy made again holds none of it. Before this device first
   * recorded it, its copy holds everything up to the checkpoint it applied last and the work it published itself.
   */
  private async seenHere(account: Account, unit: RepositoryUnit, path: string): Promise<Seen> {
    const record = (await this.appliedState())[unit]
    const known = record !== undefined && this.isRecordOf(record, path)
    if (record?.seen !== undefined) return known ? record.seen : {}
    const own = checkpointMap(account).get(`${unit}/${account.device}`)
    const published = own === undefined || own.work === false ? 0 : own.at
    return this.seenUntil(account, unit, Math.max(published, known ? record.at ?? 0 : 0))
  }

  /**
   * Whether a record is about this copy. A record from before records named their copy counts for this one on a device a
   * person works on, so their local work is not stashed for it again; a Host serving many accounts, whose copies are
   * made again without anyone working in them, brings the work in once more.
   */
  private isRecordOf(record: CopyRecord, path: string): boolean {
    return (record.path ?? (this.options.confined ? undefined : path)) === path
  }

  /** Stop pending checkpoints and let running ones finish. */
  async dispose(): Promise<void> {
    this.disposed = true
    for (const pending of this.timers.values()) {
      clearTimeout(pending.timer)
      pending.settle()
    }
    this.timers.clear()
    await Promise.all(this.writing.values())
  }

  private async checkpointNow(owner: string, unit: RepositoryUnit, path: string, received?: Checkpoint): Promise<boolean> {
    const fileSync = this.ctx.get('fileSync')
    const account = await this.account(owner)
    if (fileSync === undefined || account === undefined) return false
    if (lacksIndex(path)) return false
    await this.leaveOutTransfers(owner, path)
    const { head, branch, tracked, untracked } = await this.look(path)
    // A repository without a commit has no base for other devices to build on.
    if (head === undefined) return false
    const checkpoints = checkpointMap(account)
    const key = `${unit}/${account.device}`
    const published = checkpoints.get(key)
    const folderId = published?.folder ?? randomUUID()
    const dir = join(this.options.transferRoot(owner), 'checkpoints', folderId)
    const staging = `${dir}.staging`
    const jailed = this.options.confined ? this.git : undefined
    await removeTransfer(jailed, staging)
    const hash = createHash('sha256').update(`${head}\n${branch}\n`)
    // An unchanged work tree whose folder still holds the checkpoint is only shared again, as after a restart.
    const sharedAgain = async (id: string, changes: () => Promise<Changes>): Promise<boolean> => {
      if (published?.id !== id || (await readMeta(dir))?.id !== id) return false
      await fileSync.share({ id: brandString<FileSyncFolderId>(folderId), owner, path: dir, exact: true })
      const held = await this.seenHere(account, unit, path)
      const seen = joined(this.seenOf(account, unit, published), held)
      if (published.seen === undefined || brings(seen, published.seen)) checkpoints.set(key, { ...published, seen })
      await this.record(unit, path, seen)
      await this.remember(account, unit, id, this.seenOf(account, unit, published), changes)
      return true
    }
    if (!tracked && untracked.length === 0 && await sharedAgain(hash.copy().digest('hex'), () => Promise.resolve({}))) return true
    await mkdir(staging, { recursive: true })
    try {
      await this.git.output([...PLAIN_DIFF, head, `--output=${join(staging, DIFF)}`], { cwd: path, roots: [staging] })
      const unpushed = Number((await this.git.output(['rev-list', '--count', 'HEAD', '--not', '--remotes'], { cwd: path })).trim())
      const diffBytes = (await stat(join(staging, DIFF))).size
      if (diffBytes > this.options.checkpointMaxBytes) {
        this.warn(`the changes to tracked files in ${path} are larger than checkpointMaxBytes and do not travel to other devices`)
        return false
      }
      for await (const chunk of createReadStream(join(staging, DIFF))) hash.update(chunk as Buffer)
      let bytes = diffBytes
      // A symbolic link does not travel: on another device it would name a different file, or none.
      const stats = await mapConcurrent(untracked, this.options.checkpointFileConcurrency, async (entry) => {
        const info = await lstat(join(path, entry)).catch(() => undefined)
        if (info?.isFile() !== true) return undefined
        return { entry, size: info.size, mtimeMs: info.mtimeMs, ctimeMs: info.ctimeMs, stamp: stampOf(info) }
      })
      const sized = stats.filter(entry => entry !== undefined)
      // Smallest first, so a file too large for what the checkpoint has left stays behind alone and the rest travels.
      sized.sort((a, b) => a.size - b.size || (a.entry < b.entry ? -1 : 1))
      const travelling: typeof sized = []
      const behind: string[] = []
      for (const file of sized) {
        if (bytes + file.size > this.options.checkpointMaxBytes) {
          behind.push(file.entry)
          continue
        }
        travelling.push(file)
        bytes += file.size
      }
      const files = travelling.map(file => file.entry)
      const digests = await this.contentDigests(path, travelling)
      for (const entry of files) hash.update(`${entry}\0${digests.get(entry) ?? ''}\n`)
      const id = hash.digest('hex')
      const work = diffBytes > 0 || files.length > 0 || unpushed > 0
      const whole = files.length === untracked.length
      const changes = async (): Promise<Changes> => ({
        ...tracked ? await this.digestsIn(path, await this.namesChanged(path)) : {},
        ...Object.fromEntries(digests),
      })
      if (await sharedAgain(id, changes)) return whole
      const held = await this.seenHere(account, unit, path)
      if (behind.length > 0) {
        this.warn(`untracked files in ${path} exceed what checkpointMaxBytes leaves and stay on this device: ${behind.join(', ')}`)
      }
      if (unpushed > 0) {
        await this.git.output(['bundle', 'create', join(staging, BUNDLE), 'HEAD', '--not', '--remotes'], { cwd: path, roots: [staging], transfer: true })
      }
      await this.copyUntracked(path, files, join(staging, UNTRACKED))
      const bundled = unpushed > 0 ? (await stat(join(staging, BUNDLE))).size : 0
      const meta: CheckpointMeta = { id, bundle: unpushed > 0, untracked: files, bytes: { diff: diffBytes, bundle: bundled } }
      // The folder stays and only the checkpoint's own entries are replaced: the file transport keeps entries of its
      // own in a folder it shares and stops sending one whose entries are gone. The description is removed first and
      // written last, so a receiver that reads it reads a complete checkpoint. Each entry moves in by name, so nothing
      // else a command left in the staging folder is read or followed on the way.
      await mkdir(dir, { recursive: true })
      for (const entry of [META, DIFF, BUNDLE, UNTRACKED]) await removeTransfer(jailed, dir, join(dir, entry))
      for (const entry of [DIFF, BUNDLE, UNTRACKED]) {
        if (existsSync(join(staging, entry))) await rename(join(staging, entry), join(dir, entry))
      }
      await writeFile(join(dir, META), JSON.stringify(meta), { flag: 'wx' })
      await fileSync.share({ id: brandString<FileSyncFolderId>(folderId), owner, path: dir, exact: true })
      // A folder shared before is read again now: the transport alone notices a change only seconds later, which the
      // device that takes over would wait for.
      await fileSync.scan(brandString<FileSyncFolderId>(folderId), [META, DIFF, BUNDLE, UNTRACKED])
      const unchanged = published?.id === id
      // Unchanged work written again, as after a restart cleared the transfer folders, keeps the time it was done, and
      // work this device only received keeps the time the other device did it.
      const after = Math.max(published?.at ?? 0, held[account.device] ?? 0) + 1
      const at = unchanged
        ? published.at
        : received?.at ?? Math.max(after, await this.changedAt(account, unit, path, work, travelling))
      const own = unchanged ? this.seenOf(account, unit, published) : received === undefined ? { [account.device]: at } : {}
      const seen = joined(held, own)
      checkpoints.set(key, {
        device: account.device,
        peer: await fileSync.peerId(),
        folder: folderId,
        id,
        head,
        ...branch === '' ? {} : { branch },
        at,
        work,
        seen,
      })
      await this.record(unit, path, seen)
      await this.remember(account, unit, id, seen, changes)
      return whole
    } finally {
      await removeTransfer(jailed, staging)
    }
  }

  /**
   * Have Git ignore the transfer folders where they lie in the work tree, as a shared project's do on a Host serving
   * many accounts: a checkpoint would hold itself, and a stash would take away the one being brought in.
   * @throws {Error} when Git lists them still, as where the repository's own `.gitignore` wants them.
   */
  private async leaveOutTransfers(owner: string, path: string): Promise<void> {
    if (!this.options.confined) return
    const root = this.options.transferRoot(owner)
    const [tree, parent] = await Promise.all([path, dirname(root)].map(folder => realpath(folder).catch(() => undefined)))
    if (tree === undefined || parent === undefined || (parent !== tree && !parent.startsWith(join(tree, sep)))) return
    const inside = relative(tree, join(parent, basename(root))).split(sep).join('/')
    const ignored = async (): Promise<boolean> =>
      (await this.git.run(['check-ignore', '--quiet', '--no-index', '--', `${inside}/any`], { cwd: path })).exitCode === 0
    if (await ignored()) return
    const exclude = (await this.git.output(['rev-parse', '--git-path', 'info/exclude'], { cwd: path })).trim()
    const write = 'mkdir -p "$(dirname "$1")" && printf "\\n/%s/\\n" "$2" >> "$1"'
    await this.git.tool(['/bin/sh', '-c', write, 'exclude', exclude, inside], { cwd: path })
    if (!await ignored()) throw new Error(`Git does not ignore the transfer folder ${inside} in ${path}`)
  }

  /** What a work tree holds besides its commit, from one listing of it. */
  private async look(path: string): Promise<Look> {
    const skip = this.options.checkpointSkip
    // `git status` cannot leave folders out of its untracked files as `git ls-files` does.
    const others = async (): Promise<string[]> => (await this.git.output(
      ['ls-files', '-z', '--others', '--exclude-standard', ...skip.map(name => `--exclude=${name}/`)], { cwd: path },
    )).split('\0')
    const status = async (): Promise<Look> => {
      const listed = (await this.git.output([
        'status', '--porcelain=v2', '--branch', '-z', '--no-renames', '--no-ahead-behind', '--ignore-submodules=dirty',
        `--untracked-files=${skip.length === 0 ? 'all' : 'no'}`,
      ], { cwd: path })).split('\0')
      const header = (name: string): string => listed.find(entry => entry.startsWith(`# ${name} `))?.slice(name.length + 3) ?? ''
      const head = header('branch.oid')
      const branch = header('branch.head')
      if (head === '') throw new Error('git status named no commit')
      return {
        head: head === '(initial)' ? undefined : head,
        branch: branch === '(detached)' ? '' : branch,
        tracked: listed.some(entry => /^[12u] /u.test(entry)),
        untracked: listed.filter(entry => entry.startsWith('? ')).map(entry => entry.slice(2)),
      }
    }
    // More changes than one listing holds: the diff and the list of untracked files are shorter.
    const apart = async (): Promise<Look> => {
      const head = await this.git.run(['rev-parse', '--verify', 'HEAD'], { cwd: path })
      const branch = (await this.git.run(['symbolic-ref', '--quiet', '--short', 'HEAD'], { cwd: path })).stdout.trim()
      return { head: head.exitCode === 0 ? head.stdout.trim() : undefined, branch, tracked: true, untracked: await others() }
    }
    const [looked, untracked] = await Promise.all([
      status().catch((error: unknown) => {
        if (error instanceof OutputLimitError) return apart()
        throw error
      }),
      skip.length === 0 ? undefined : others(),
    ])
    // An entry ending in `/` is a repository inside the work tree, which has checkpoints of its own.
    return { ...looked, untracked: (untracked ?? looked.untracked).filter(entry => entry !== '' && !entry.endsWith('/')) }
  }

  /**
   * When a work tree's present state came about: the last modification of a changed file, so work done while the
   * account did not sync counts from when it was done. A tree without changes counts from now, and one this device has
   * no record of yet, which nobody changed, from its commit.
   */
  private async changedAt(
    account: Account, unit: RepositoryUnit, path: string, work: boolean, untracked: ReadonlyArray<{ mtimeMs: number }>,
  ): Promise<number> {
    const now = Date.now()
    if (!work) {
      const record = (await this.appliedState())[unit]
      if (record === undefined ? checkpointMap(account).has(`${unit}/${account.device}`) : this.isRecordOf(record, path)) return now
      return (Number((await this.git.run(['log', '-1', '--format=%ct'], { cwd: path })).stdout.trim()) || 0) * 1000
    }
    const names = await this.namesChanged(path)
    const times = await mapConcurrent(names, this.options.checkpointFileConcurrency, async entry =>
      (await lstat(join(path, entry)).catch(() => undefined))?.mtimeMs ?? 0)
    const last = Math.max(0, ...times, ...untracked.map(file => file.mtimeMs))
    return last === 0 ? now : Math.min(now, Math.round(last))
  }

  /** The tracked files a work tree holds differently from its commit, a renamed one under both names. */
  private async namesChanged(path: string): Promise<string[]> {
    const listed = await this.git.output(
      ['diff', '--name-only', '--no-renames', '--no-relative', '--ignore-submodules=dirty', '-z', 'HEAD'], { cwd: path },
    )
    return listed.split('\0').filter(entry => entry !== '')
  }

  /** The content digests of files of a work tree, empty for one that is not there; links and folders are left out. */
  private async digestsIn(path: string, files: readonly string[]): Promise<Record<string, string>> {
    const places = await mapConcurrent(files, this.options.checkpointFileConcurrency, entry => placeIn(path, entry))
    const result: Record<string, string> = Object.fromEntries(files.filter((_, index) => places[index] === 'free').map(file => [file, '']))
    for (const batch of batches(files.filter((_, index) => places[index] === 'file'))) {
      const digests = (await this.git.output(['hash-object', '--no-filters', '--', ...batch], { cwd: path })).trim().split('\n')
      for (const [index, file] of batch.entries()) result[file] = digests[index] ?? ''
    }
    return result
  }

  /**
   * Whether a work tree has changes of its own: of tracked files, or untracked files outside the skipped folders. A
   * repository inside it is one of its own and is no change.
   */
  private async changed(path: string): Promise<boolean> {
    const listed = await this.git.output(
      ['status', '--porcelain', '-z', '--untracked-files=all', '--ignore-submodules=dirty', ...this.besidesSkipped()], { cwd: path },
    )
    return listed.split('\0').some(entry => entry !== '' && !(entry.startsWith('?? ') && entry.endsWith('/')))
  }

  /** The pathspec of a work tree without the skipped folders; empty when none are skipped. */
  private besidesSkipped(): string[] {
    const skip = this.options.checkpointSkip
    return skip.length === 0 ? [] : ['--', ':/', ...skip.map(name => `:(exclude,top,glob)**/${name}/**`)]
  }

  /**
   * Put a work tree's own changes into a stash entry, which its commit names: the person's own entries may lie before
   * or after it.
   * @returns the entry's commit, or undefined when the work tree had no changes left to keep.
   */
  private async stash(path: string): Promise<string | undefined> {
    const run = (args: string[]) => this.git.run(args, { cwd: path })
    const entries = async (): Promise<string[]> => (await run(['stash', 'list', '--format=%H %s'])).stdout.split('\n')
    const before = new Set(await entries())
    const made = async (): Promise<string | undefined> =>
      (await entries()).find(entry => !before.has(entry) && entry.endsWith(STASH))?.split(' ')[0]
    for (let attempt = 0; ; attempt++) {
      const pushed = await run(['stash', 'push', '--include-untracked', '-m', STASH, ...this.besidesSkipped()])
      // Git exits 0 without an entry when there is nothing to keep.
      const kept = await made()
      if (pushed.exitCode === 0) return kept
      if (kept !== undefined) {
        // Another program's lock stopped Git after it kept the changes and before it took them out of the work tree.
        await this.discard(run, [], kept)
        return kept
      }
      const left = /index\.stash\.\d+\.lock/u.exec(pushed.stderr)?.[0]
      if (left !== undefined && attempt === 0) {
        await this.removeStale(path, left)
        continue
      }
      // A command that waits for the lock, so the next try follows its release.
      if (!isLocked(pushed) || attempt > 0) throw new Error(`git stash failed: ${pushed.stderr.trim().slice(-300)}`)
      await run(['update-index', '-q', '--refresh'])
    }
  }

  /**
   * Delete the lock a stash that crashed left on its own temporary index. Git names that index after the process id of
   * the stash, so a stash that finds it locked carries the id of the one that is gone; a confined command gets the same
   * id every time and would find the lock for ever.
   */
  private async removeStale(path: string, name: string): Promise<void> {
    const file = resolve(path, (await this.git.output(['rev-parse', '--git-path', name], { cwd: path })).trim())
    if (this.options.confined) await this.git.tool(['rm', '-f', '--', file], { cwd: path })
    else await rm(file, { force: true })
  }

  /** Let go of the stash entry whose changes the checkpoint just brought in holds; the latest one keeps a ref. */
  private async dropIncluded(run: RunGit, stashed: string): Promise<void> {
    await run(['update-ref', REPLACED, stashed])
    await this.dropStash(run, stashed)
  }

  /** Remove one stash entry, at whatever place it has now. */
  private async dropStash(run: RunGit, stashed: string): Promise<void> {
    const index = (await run(['stash', 'list', '--format=%H'])).stdout.split('\n').indexOf(stashed)
    if (index !== -1) await run(['stash', 'drop', `stash@{${String(index)}}`])
  }

  /** Put a work tree's own changes back as they were; the entry stays when Git refuses. */
  private async popStash(run: RunGit, stashed: string): Promise<void> {
    if ((await run(['stash', 'apply', '--index', stashed])).exitCode === 0) await this.dropStash(run, stashed)
    else this.warn(`putting this device's changes back failed; they are in the Git stash entry ${stashed}`)
  }

  /**
   * The content digests of a work tree's untracked files, through Git so that a confined runner reads them in the
   * account's jail. A file whose size, times, and inode are as the last checkpoint read them keeps its digest unless it
   * changed within `RACY_MS` of that read; only the files listed now stay remembered.
   * @param path - the work tree.
   * @param files - the files with their stat stamps.
   * @returns each file's digest.
   */
  private async contentDigests(
    path: string, files: ReadonlyArray<{ entry: string; ctimeMs: number; stamp: string }>,
  ): Promise<Map<string, string>> {
    const known = this.digests.get(path)
    const next = new Map<string, Digest>()
    const result = new Map<string, string>()
    const unread: typeof files[number][] = []
    for (const file of files) {
      const hit = known?.get(file.entry)
      if (hit?.stamp === file.stamp) {
        next.set(file.entry, hit)
        result.set(file.entry, hit.digest)
      } else unread.push(file)
    }
    const readAt = Date.now()
    for (let start = 0; start < unread.length; start += COPY_BATCH) {
      const batch = unread.slice(start, start + COPY_BATCH)
      const listed = await this.git.output(['hash-object', '--no-filters', '--', ...batch.map(file => file.entry)], { cwd: path })
      const digests = listed.trim().split('\n')
      for (const [index, file] of batch.entries()) {
        const digest = digests[index] ?? ''
        result.set(file.entry, digest)
        if (readAt - file.ctimeMs > RACY_MS) next.set(file.entry, { stamp: file.stamp, digest })
      }
    }
    this.digests.set(path, next)
    return result
  }

  /**
   * Copy a work tree's untracked files into a checkpoint folder, keeping their paths: through a confined `cp` when the
   * Git runner confines its commands, since a path component may have become a link into another account's files.
   */
  private async copyUntracked(path: string, files: readonly string[], to: string): Promise<void> {
    if (files.length === 0) return
    await mkdir(to, { recursive: true })
    if (this.options.confined) {
      for (let start = 0; start < files.length; start += COPY_BATCH) {
        const batch = files.slice(start, start + COPY_BATCH)
        const copied = await this.git.tool(
          ['cp', '--parents', '--no-dereference', '--preserve=mode,timestamps', '-t', to, '--', ...batch],
          { cwd: path, roots: [to] },
        )
        if (copied.exitCode !== 0) throw new Error(`copying untracked files failed: ${copied.stderr.trim().slice(-300)}`)
      }
      await openTransfer(this.git, to)
      return
    }
    await this.copyEach(files.map(entry => [join(path, entry), join(to, entry)]), (from, target) => cp(from, target))
  }

  /**
   * Copy files, `checkpointFileConcurrency` at once. The first failure starts no further copy and is thrown once the
   * ones under way ended, so whoever takes the copies out again finds all of them.
   */
  private async copyEach(
    pairs: ReadonlyArray<readonly [from: string, to: string]>, copy: (from: string, to: string) => Promise<void>,
  ): Promise<void> {
    for (const directory of new Set(pairs.map(([, to]) => dirname(to)))) await mkdir(directory, { recursive: true })
    const failures: unknown[] = []
    await mapConcurrent(pairs, this.options.checkpointFileConcurrency, async ([from, to]) => {
      if (failures.length === 0) await copy(from, to).catch((error: unknown) => { failures.push(error) })
    })
    if (failures.length > 0) throw failures[0]
  }

  /**
   * Follow another device's branch when its checkpoint carries no work: the work tree moves to the commit the other
   * device stands on when that commit builds on this device's. Changes the other device's work already held, such as
   * ones it committed or discarded, are stashed first.
   * @returns `combined` when the tree holds commits that commit does not, and stays; `failed` when the commit cannot be
   *   got or the checkout failed, so a later turn tries again.
   */
  private async followBranch(path: string, checkpoint: Checkpoint, local: LocalWork): Promise<Brought> {
    const run = (args: string[], transfer = false) => this.git.run(args, { cwd: path, transfer })
    const before = await this.position(run)
    if (before.head !== checkpoint.head || before.branch !== (checkpoint.branch ?? '')) {
      if (!(await this.reachable(run, checkpoint.head))) return 'failed'
      if (!(await isAncestor(run, 'HEAD', checkpoint.head))) return 'combined'
      // Another branch here of the same name with commits of its own is this device's work.
      if (checkpoint.branch !== undefined && await this.leaves(run, checkpoint)) return 'combined'
    }
    const stashed = local === 'none' ? undefined : await this.stash(path)
    const moved = await this.moveTo(run, checkpoint)
    if (moved.exitCode === 0) {
      if (stashed !== undefined) await this.dropIncluded(run, stashed)
      return 'same'
    }
    this.warn(`following another device's branch failed: ${moved.stderr.trim().slice(-300)}`)
    if (stashed !== undefined) await this.popStash(run, stashed)
    return 'failed'
  }

  /**
   * Bring a work tree to a received checkpoint: take its commits, stash local changes, move to its branch, apply its
   * changes and files, then put the local changes it does not hold back on top. Nothing is stashed while the
   * checkpoint's commit cannot be got, and the tree returns to what it was when the checkpoint cannot be brought in.
   * @param here - how the tree's own changes relate to the checkpoint (`local`); whether this device has work the
   *   checkpoint does not hold and that is later, and so stays where both changed one line or where each has commits the
   *   other does not (`later`); and the changes of the state both devices held last with the ones here now (`since`).
   * @returns `failed` leaves it for a later turn to try again.
   */
  private async applyFolder(
    path: string, incoming: string, checkpoint: Checkpoint, meta: CheckpointMeta,
    { local, later, since }: { local: LocalWork; later: boolean; since?: { base: Changes; here: Changes } },
  ): Promise<Brought> {
    const run = (args: string[], transfer = false) => this.git.run(args, { cwd: path, roots: [incoming], transfer })
    if (meta.bundle) {
      await run(['fetch', '--no-tags', join(incoming, BUNDLE), '+HEAD:refs/aeven/checkpoint'], true)
    }
    if (!(await this.reachable(run, checkpoint.head))) {
      this.warn('the work from another device builds on a commit this device cannot get yet; it applies once that commit arrives')
      return 'failed'
    }
    const files = travels(meta.untracked)
    const before = await this.position(run)
    // This device is ahead of the checkpoint: its branch stays, and the checkpoint's changes and files apply on top.
    const ahead = before.head !== checkpoint.head && await isAncestor(run, checkpoint.head, 'HEAD')
    if (later && !ahead && !(await isAncestor(run, 'HEAD', checkpoint.head))) {
      this.warn(`${path} and another device each have commits the other does not; the later ones, on this device, stay`)
      return 'combined'
    }
    const stashed = local === 'none' ? undefined : await this.stash(path)
    // The checkpoint's files that are not in the tree yet: going back deletes no file that was there before.
    let added: string[] = []
    const back = async (): Promise<void> => {
      await this.discard(run, added, stashed)
      const returned = await run(before.branch === '' ? ['checkout', '--detach', before.head] : ['checkout', '-B', before.branch, before.head])
      if (stashed !== undefined && returned.exitCode === 0) await this.popStash(run, stashed)
    }
    const bringAll = async (): Promise<Brought> => {
      const moved = ahead ? undefined : await this.moveTo(run, checkpoint)
      if (moved !== undefined && moved.exitCode !== 0) {
        this.warn(`switching to the work from another device failed: ${moved.stderr.trim().slice(-300)}`)
        return 'failed'
      }
      const places = await mapConcurrent(files, this.options.checkpointFileConcurrency, entry => placeIn(path, entry))
      added = files.filter((_, index) => places[index] === 'free')
      if (!(await this.bring(run, path, incoming, files, ahead))) return 'failed'
      const only = since === undefined ? { here: [], there: [] } : decided(since.base, since.here, await this.changesIn(run, path, files))
      await this.asCommitted(run, only.here)
      if (local === 'separate' && stashed !== undefined) {
        const tree = answered(await run(['write-tree'])).trim()
        const theirs = {
          files: only.there,
          restore: async (): Promise<void> => {
            const inTree = await this.held(run, tree, only.there)
            for (const batch of batches([...inTree])) await run(['--literal-pathspecs', 'checkout', tree, '--', ...batch])
            const others = only.there.filter(file => !inTree.has(file))
            await this.takeOut(run, others)
            await this.copyIn(path, incoming, files.filter(file => others.includes(file)))
          },
        }
        const kept = await this.unstash(run, path, files, later, stashed, theirs)
        if (kept === undefined) return 'failed'
        if (kept.length > 0) {
          this.warn(`${path}: another device changed the same files; this device's versions of ${kept.join(', ')} are in a Git stash`)
        }
      }
      return ahead || only.here.length > 0 || (local === 'separate' && stashed !== undefined) ? 'combined' : 'same'
    }
    let brought: Brought
    try {
      brought = await bringAll()
    } catch (error) {
      await back()
      throw error
    }
    if (brought === 'failed') {
      await back()
      return 'failed'
    }
    // Applied changes stay unstaged, as the files of a work tree somebody edits are.
    await run(['reset', '--quiet'])
    if (local === 'included' && stashed !== undefined) await this.dropIncluded(run, stashed)
    return brought
  }

  /** The changes of a checkpoint just brought into a work tree, without the files that did not arrive with it. */
  private async changesIn(run: RunGit, path: string, files: readonly string[]): Promise<Changes> {
    const listed = answered(await run(['diff', '--cached', '--name-only', '--no-renames', '--no-relative', '--ignore-submodules=dirty', '-z', 'HEAD']))
    return await this.digestsIn(path, [...new Set([...listed.split('\0').filter(name => name !== ''), ...files])])
  }

  /** Which of some files a commit or tree holds. */
  private async held(run: RunGit, tree: string, files: readonly string[]): Promise<Set<string>> {
    const names = new Set<string>()
    for (const batch of batches(files)) {
      const listed = answered(await run(['ls-tree', '-z', '--name-only', tree, '--', ...batch]))
      for (const name of listed.split('\0')) if (name !== '') names.add(name)
    }
    return names
  }

  /** Make files of a work tree what its commit holds, where a file the commit does not hold goes. */
  private async asCommitted(run: RunGit, files: readonly string[]): Promise<void> {
    const committed = await this.held(run, 'HEAD', files)
    for (const batch of batches([...committed])) await run(['--literal-pathspecs', 'checkout', 'HEAD', '--', ...batch])
    await this.takeOut(run, files.filter(file => !committed.has(file)))
  }

  /** Take files out of a work tree and its index. */
  private async takeOut(run: RunGit, files: readonly string[]): Promise<void> {
    for (const batch of batches(files)) await run(['--literal-pathspecs', 'rm', '--force', '--quiet', '--ignore-unmatch', '--', ...batch])
    await this.remove(run, files)
  }

  /** Apply a checkpoint's changes, staged, and copy its untracked files into a tree without changes of its own. */
  private async bring(
    run: RunGit, path: string, incoming: string, files: readonly string[], ahead: boolean,
  ): Promise<boolean> {
    const diff = join(incoming, DIFF)
    if (((await stat(diff).catch(() => undefined))?.size ?? 0) > 0) {
      // On a device ahead of the checkpoint its newer commits may already hold a change, which a three-way apply sees.
      const applied = await run(['apply', ...ahead ? ['--3way'] : ['--index'], '--binary', '--whitespace=nowarn', diff])
      if (applied.exitCode !== 0) {
        this.warn(`applying the changes from another device failed: ${applied.stderr.trim().slice(-300)}`)
        if (!ahead) return false
        // Where the newer commits here changed the same lines, their version stays; the other files still travel.
        if (await this.settle(run, 'ours') === undefined) await run(['reset', '--hard', '--quiet'])
      }
    }
    return await this.copyIn(path, incoming, files)
  }

  /** The untracked files a checkpoint names that its folder does not hold here. */
  private async absent(incoming: string, files: readonly string[]): Promise<string[]> {
    const found = await mapConcurrent(files, this.options.checkpointFileConcurrency, async entry =>
      (await lstat(join(incoming, UNTRACKED, ...entry.split('/'))).catch(() => undefined))?.isFile() === true)
    return files.filter((_, index) => found[index] !== true)
  }

  /**
   * Copy the untracked files a checkpoint names into a work tree, where a file that is already there stays. The folder
   * may hold others: a device that started again has no record of what it removed from its folder, and the transport
   * then brings the receivers' old files back to it.
   */
  private async copyIn(path: string, incoming: string, files: readonly string[]): Promise<boolean> {
    const from = join(incoming, UNTRACKED)
    const missing = new Set(await this.absent(incoming, files))
    if (missing.size > 0) this.warn(`untracked files of another device did not arrive in ${path}: ${[...missing].join(', ').slice(0, 300)}`)
    const here = files.filter(entry => !missing.has(entry))
    if (this.options.confined) {
      // A confined copy keeps files the work tree already has, as the loop below does for this device's own user. The
      // directories come first: once GNU `cp` made one itself, it fails for every later file that is already there.
      for (const batch of batches(here)) {
        const directories = [...new Set(batch.map(entry => posix.dirname(entry)))]
        const made = await this.git.tool(['mkdir', '-p', '--', ...directories], { cwd: path })
        const copied = made.exitCode !== 0 ? made : await this.git.tool(
          ['cp', '--parents', '--update=none', '--no-dereference', '-t', path, '--', ...batch], { cwd: from, roots: [path] },
        )
        if (copied.exitCode === 0) continue
        this.warn(`copying the untracked files from another device failed: ${copied.stderr.trim().slice(-300)}`)
        return false
      }
      return true
    }
    const pairs = here.map((entry): [string, string] => [join(from, ...entry.split('/')), join(path, ...entry.split('/'))])
    await this.copyEach(pairs.filter(([, to]) => !existsSync(to)), async (source, to) => {
      // Two names that differ in case alone are one file on some systems; the one that is there first stays.
      await copyFile(source, to, constants.COPYFILE_EXCL).catch((error: unknown) => {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      })
    })
    return true
  }

  /**
   * Put the stashed changes back on top of a checkpoint just brought in. Where both changed the same lines, or hold a
   * file differently that this device's Git does not track, one version of the file stays. The stash entry is dropped
   * once the tree holds every version of this device that is to stay, and is kept while it alone holds one.
   * @param files - the untracked files the checkpoint brought.
   * @param later - whether the stashed versions are the ones that stay.
   * @param stashed - the stash entry's commit.
   * @param theirs - the files whose stashed version the checkpoint was made from, so the checkpoint's version stays,
   *   and what puts that version back.
   * @returns the files whose stashed version only the stash holds, or undefined when Git refused to put the stash back.
   */
  private async unstash(
    run: RunGit, path: string, files: readonly string[], later: boolean, stashed: string,
    theirs: { files: readonly string[]; restore: () => Promise<void> },
  ): Promise<string[] | undefined> {
    const replaced = new Set(theirs.files)
    const listed = await run(['ls-tree', '-r', '-z', `${stashed}^3`])
    // Each untracked file of the stash with its object name.
    const blobs = new Map(listed.exitCode !== 0
      ? []
      : listed.stdout.split('\0').filter(line => line !== '').map((line): [string, string] => {
        const tab = line.indexOf('\t')
        return [line.slice(tab + 1), line.slice(0, tab).split(' ')[2] ?? '']
      }))
    if (files.length > 0) {
      // Git merges no new file into a tree that holds an untracked one of that name; as a staged file it conflicts.
      const fresh = await run(['diff', '--name-only', '--no-relative', '--no-renames', '--diff-filter=A', '-z', `${stashed}^1`, stashed])
      const names = new Set(fresh.stdout.split('\0'))
      for (const batch of batches(files.filter(file => names.has(file)))) {
        await run(['--literal-pathspecs', 'add', '--force', '--ignore-errors', '--', ...batch])
      }
    }
    // Git puts back all untracked files or fails, so it gets the tracked changes alone and each file is placed here.
    const tracked = blobs.size === 0 ? stashed : await this.trackedPart(run, stashed)
    const settled = (await run(['stash', 'apply', tracked])).exitCode === 0 ? [] : await this.settle(run, later ? 'theirs' : 'ours')
    if (settled === undefined) return undefined
    const own = [...blobs.keys()].filter(file => !replaced.has(file))
    const places = await mapConcurrent(own, this.options.checkpointFileConcurrency, entry => placeIn(path, entry))
    const there = (place: Place): string[] => own.filter((_, index) => places[index] === place)
    const same = new Set<string>()
    for (const batch of batches(there('file'))) {
      const here = (await run(['hash-object', '--', ...batch])).stdout.trim().split('\n')
      for (const [index, file] of batch.entries()) if (blobs.get(file) === here[index]) same.add(file)
    }
    const contested = [...there('file'), ...there('other')].filter(file => !same.has(file))
    for (const batch of batches([...there('free'), ...later ? [...same, ...contested] : []])) {
      if ((await run(['--literal-pathspecs', 'checkout', `${stashed}^3`, '--', ...batch])).exitCode !== 0) return undefined
    }
    // A folder of the other device where this device has a file, or the reverse: both cannot stand.
    const kept = [...there('blocked'), ...later ? [] : [...settled.filter(file => !replaced.has(file)), ...contested]]
    await theirs.restore()
    if (kept.length === 0) await (replaced.size > 0 ? this.dropIncluded(run, stashed) : this.dropStash(run, stashed))
    return [...new Set(kept)]
  }

  /** A stash commit's changes of tracked files as a stash commit without its untracked files. */
  private async trackedPart(run: RunGit, stashed: string): Promise<string> {
    const made = await run([
      '-c', 'user.name=Aeven', '-c', 'user.email=aeven@localhost',
      'commit-tree', `${stashed}^{tree}`, '-p', `${stashed}^1`, '-p', `${stashed}^2`, '-m', STASH,
    ])
    if (made.exitCode !== 0) throw new Error(`reading a stash entry failed: ${made.stderr.trim().slice(-300)}`)
    return made.stdout.trim()
  }

  /**
   * Keep one side's version of every file a merge left in conflict; a file that side deleted goes.
   * @returns the files that were in conflict, or undefined when there were none.
   */
  private async settle(run: RunGit, side: 'ours' | 'theirs'): Promise<string[] | undefined> {
    const listed = await run(['diff', '--name-only', '--no-relative', '--diff-filter=U', '-z'])
    const files = [...new Set(listed.stdout.split('\0').filter(name => name !== ''))]
    for (const file of files) {
      if ((await run(['--literal-pathspecs', 'checkout', `--${side}`, '--', file])).exitCode === 0) {
        // Resolved in the index too: Git puts no stash back while a file there is in conflict.
        await run(['--literal-pathspecs', 'add', '--force', '--', file])
        continue
      }
      await run(['--literal-pathspecs', 'rm', '--force', '--quiet', '--', file])
    }
    return files.length === 0 ? undefined : files
  }

  /**
   * Take a checkpoint just brought in out of the work tree again, with whatever part of the stash was put back.
   * @param files - the untracked files the checkpoint added.
   * @param stashed - the stash entry that holds the work tree's own changes, if it had any.
   */
  private async discard(run: RunGit, files: readonly string[], stashed: string | undefined): Promise<void> {
    await run(['reset', '--hard', '--quiet'])
    const listed = stashed === undefined ? undefined : await run(['ls-tree', '-r', '-z', '--name-only', `${stashed}^3`])
    const own = listed?.exitCode === 0 ? listed.stdout.split('\0').filter(name => name !== '') : []
    await this.remove(run, [...new Set([...files, ...own])])
  }

  /** Delete untracked files of a work tree through Git, which a confined runner keeps inside the account's jail. */
  private async remove(run: RunGit, files: readonly string[]): Promise<void> {
    for (const batch of batches(files)) await run(['--literal-pathspecs', 'clean', '--force', '--quiet', '--', ...batch])
  }

  /** The branch and commit a work tree stands on; the branch is empty on a detached `HEAD`. */
  private async position(run: RunGit): Promise<{ branch: string; head: string }> {
    return {
      branch: (await run(['symbolic-ref', '--quiet', '--short', 'HEAD'])).stdout.trim(),
      head: (await run(['rev-parse', 'HEAD'])).stdout.trim(),
    }
  }

  /** Whether moving the checkpoint's branch to its commit would leave commits only this device's branch holds. */
  private async leaves(run: RunGit, checkpoint: Checkpoint): Promise<boolean> {
    const ref = `refs/heads/${checkpoint.branch ?? ''}`
    if ((await run(['rev-parse', '--verify', '--quiet', ref])).exitCode !== 0) return false
    return !(await isAncestor(run, ref, checkpoint.head))
  }

  /** Check out a checkpoint's branch at its commit; commits that branch or a detached `HEAD` leaves behind keep a ref. */
  private async moveTo(run: RunGit, checkpoint: Checkpoint): Promise<GitResult> {
    const kept = `refs/aeven/before/${checkpoint.id.slice(0, 12)}`
    if (!(await isAncestor(run, 'HEAD', checkpoint.head))) await run(['update-ref', kept, 'HEAD'])
    if (checkpoint.branch === undefined) return await run(['checkout', '--detach', checkpoint.head])
    if (await this.leaves(run, checkpoint)) await run(['update-ref', `${kept}-branch`, `refs/heads/${checkpoint.branch}`])
    return await run(['checkout', '-B', checkpoint.branch, checkpoint.head])
  }

  /** Whether a commit is here, after fetching from every remote when it was not. */
  private async reachable(run: RunGit, commit: string): Promise<boolean> {
    if ((await run(['cat-file', '-e', `${commit}^{commit}`])).exitCode === 0) return true
    await run(['fetch', '--no-tags', '--all'], true)
    return (await run(['cat-file', '-e', `${commit}^{commit}`])).exitCode === 0
  }

  private appliedState(): Promise<Record<string, CopyRecord>> {
    this.applied ??= (async () => {
      try {
        const parsed: unknown = JSON.parse(await readFile(this.options.stateFile, 'utf8'))
        return typeof parsed === 'object' && parsed !== null ? parsed as Record<string, CopyRecord> : {}
      } catch {
        // No state yet, or one this version cannot read: every checkpoint counts as not applied.
        return {}
      }
    })()
    return this.applied
  }

  /**
   * The environment files a copy of a workspace's repository has held, whether they are still there or were deleted.
   * @param workspace - the workspace.
   * @param path - its work tree here.
   * @returns their paths; none for a copy without a record.
   */
  async envHeld(workspace: WorkspaceId, path: string): Promise<ReadonlySet<string>> {
    const record = (await this.appliedState())[envKey(workspace)]
    return new Set(record?.path === path ? record.env : [])
  }

  /**
   * Add to the environment files a copy has held; names already recorded write nothing.
   * @param workspace - the workspace.
   * @param path - its work tree here.
   * @param names - the files' paths in the work tree.
   */
  async recordEnv(workspace: WorkspaceId, path: string, names: Iterable<string>): Promise<void> {
    const held = await this.envHeld(workspace, path)
    const env = [...new Set([...held, ...names])]
    if (env.length === held.size) return
    const state = await this.appliedState()
    state[envKey(workspace)] = { path, env }
    await this.persistApplied()
  }

  /** Record the work a copy holds; an unchanged record writes nothing. */
  private async record(unit: RepositoryUnit, path: string, seen: Seen): Promise<void> {
    const state = await this.appliedState()
    const known = state[unit]
    if (known?.path === path && known.seen !== undefined && !brings(seen, known.seen)) return
    state[unit] = { path, seen, ...known?.states === undefined || !this.isRecordOf(known, path) ? {} : { states: known.states } }
    await this.persistApplied()
  }

  /** Keep a state of a copy this device published; the one kept last again writes nothing. */
  private async remember(
    account: Account, unit: RepositoryUnit, id: string, seen: Seen, changes: () => Promise<Changes>,
  ): Promise<void> {
    if ((await this.appliedState())[unit]?.states?.at(-1)?.id === id) return
    const files = await changes()
    const record = (await this.appliedState())[unit]
    if (record === undefined) return
    const others = [...checkpointMap(account).entries()]
      .filter(([key, checkpoint]) => key.startsWith(`${unit}/`) && checkpoint.device !== account.device)
      .map(([, checkpoint]) => this.seenOf(account, unit, checkpoint))
    record.states = withState(record.states ?? [], { id, seen, files }, others)
    await this.persistApplied()
  }

  /**
   * Write the applied state after the write in progress, through a temporary file renamed into place so a reader never
   * sees part of it; changes made while a write waits join it, so a burst of records writes the file once more.
   */
  private persistApplied(): Promise<void> {
    if (this.queuedPersist !== undefined) return this.queuedPersist
    const queued = this.persisting.then(async () => {
      this.queuedPersist = undefined
      const file = this.options.stateFile
      await mkdir(dirname(file), { recursive: true })
      await writeFile(`${file}.tmp`, JSON.stringify(await this.appliedState()))
      await rename(`${file}.tmp`, file)
    })
    this.queuedPersist = queued
    this.persisting = queued.catch((error: unknown) => { this.warn(`recording an applied checkpoint failed: ${String(error)}`) })
    return queued
  }

  private warn(message: string): void {
    this.ctx.logger('workspace-git-sync').warn(`workspace-git-sync: ${message}`)
  }
}

/** The state file's key of a workspace's environment files, which is no repository's key: those hold no `/`. */
function envKey(workspace: WorkspaceId): string {
  return `${workspace}/env`
}

/** Runs Git in one work tree; `transfer` gives it the transfer time limit. */
type RunGit = (args: string[], transfer?: boolean) => Promise<GitResult>

/**
 * A binary diff with the paths and content any device applies, whatever the user's Git configuration shows diffs as. A
 * repository inside the work tree counts with its commit alone, since its changes travel in its own checkpoints.
 */
const PLAIN_DIFF: readonly string[] = [
  'diff', '--binary', '--no-ext-diff', '--no-textconv', '--no-color', '--no-relative', '--unified=3', '--src-prefix=a/', '--dst-prefix=b/',
  '--submodule=short', '--ignore-submodules=dirty',
]

/**
 * What stands at a path of a work tree: nothing, a regular file, a link or other entry a file can replace, or a folder
 * there or a file in place of one of its folders, which a file cannot replace.
 */
type Place = 'free' | 'file' | 'other' | 'blocked'

/** What stands at a `/`-separated path of a work tree; a link on the way to it is a file in place of a folder. */
async function placeIn(root: string, entry: string): Promise<Place> {
  const segments = entry.split('/')
  for (let depth = 1; depth <= segments.length; depth++) {
    const info = await lstat(join(root, ...segments.slice(0, depth))).catch(() => undefined)
    if (info === undefined) return 'free'
    if (depth < segments.length ? !info.isDirectory() : info.isDirectory()) return 'blocked'
    if (depth === segments.length) return info.isFile() ? 'file' : 'other'
  }
  return 'free'
}

/** A list of paths in parts one command's argv takes. */
function batches(files: readonly string[]): string[][] {
  const count = Math.ceil(files.length / COPY_BATCH)
  return Array.from({ length: count }, (_, index) => files.slice(index * COPY_BATCH, (index + 1) * COPY_BATCH))
}

/**
 * What Git answered. A command that failed, as while another program holds the index, has no answer: an empty one would
 * read as files that are not there.
 */
function answered(result: GitResult): string {
  if (result.exitCode !== 0) throw new Error(`bringing in the work from another device failed: ${result.stderr.trim().slice(-300)}`)
  return result.stdout
}

/** Whether a commit is an ancestor of another, or the same one. */
async function isAncestor(run: RunGit, commit: string, of: string): Promise<boolean> {
  return (await run(['merge-base', '--is-ancestor', commit, of])).exitCode === 0
}

/** Whether a checkpoint another device wrote can be used: its folder id names a directory here, and its branch reaches Git's argv. */
function isUsable({ folder, branch, head }: Checkpoint): boolean {
  return /^[0-9a-f-]{36}$/u.test(folder) && branch?.startsWith('-') !== true && /^[0-9a-f]{40,64}$/u.test(head)
}

/** The work two copies hold together. */
function joined(left: Seen, right: Seen): Seen {
  const both: Record<string, number> = { ...left }
  for (const [device, at] of Object.entries(right)) both[device] = Math.max(both[device] ?? 0, at)
  return both
}

/**
 * Each device's latest checkpoint of every repository.
 * @param account - the account's or shared project's open documents.
 * @returns the checkpoints, keyed `<repository unit>/<device id>`.
 */
export function checkpointMap(account: Account): YMap<Checkpoint> {
  return account.document.doc.getMap<Checkpoint>('checkpoints')
}

/**
 * The untracked files a checkpoint may bring here. Another device, in a shared project another person's, wrote the list:
 * a path that leaves the work tree or reaches `.git` under any name a file system knows it by is skipped, and so is a
 * name Windows cannot store, which would never arrive there.
 * @param untracked - `/`-separated paths.
 * @param platform - this device's platform.
 * @returns the paths that may be written here.
 */
export function travels(untracked: readonly string[], platform: NodeJS.Platform = process.platform): string[] {
  return untracked.filter(entry => !entry.split('/').some((segment) => {
    // Windows drops dots and spaces at the end and knows `.git` by its short name; macOS drops invisible characters.
    const name = segment.replace(/[\u200c-\u200f\u202a-\u202e\u206a-\u206f\ufeff]/gu, '').replace(/[. ]+$/u, '').toLowerCase()
    if (name === '' || name === '.git' || name === 'git~1') return true
    return platform === 'win32' && (/[<>:"|?*\\\u0000-\u001f]/u.test(segment) || /[. ]$/u.test(segment) || /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/u.test(name))
  }))
}

/** The description in a checkpoint folder, once it is complete. */
async function readMeta(dir: string): Promise<CheckpointMeta | undefined> {
  try {
    const parsed: unknown = JSON.parse(await readFile(join(dir, META), 'utf8'))
    if (typeof parsed !== 'object' || parsed === null) return undefined
    const meta = parsed as Partial<CheckpointMeta>
    if (typeof meta.id !== 'string' || typeof meta.bundle !== 'boolean' || !Array.isArray(meta.untracked)) return undefined
    const bytes = meta.bytes
    return {
      id: meta.id, bundle: meta.bundle, untracked: meta.untracked.filter(entry => typeof entry === 'string'),
      ...typeof bytes?.diff === 'number' && typeof bytes.bundle === 'number' ? { bytes: { diff: bytes.diff, bundle: bytes.bundle } } : {},
    }
  } catch {
    // Absent or half-written: the checkpoint has not arrived yet.
    return undefined
  }
}
