/**
 * Work-state checkpoints: a repository's uncommitted and unpushed work, which the device that works in it publishes
 * and the device that continues the work applies before its first turn there. A checkpoint holds the base commit and
 * branch, a bundle of the commits no remote has, a binary diff of tracked changes, and copies of the untracked files
 * `.gitignore` does not exclude; it travels through a transfer folder the publishing device serves to the account's
 * other devices.
 * @module @aeven/workspace-git-sync/work-state
 */
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, existsSync, type Stats } from 'node:fs'
import { cp, lstat, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { Map as YMap } from 'yjs'
import { brandString } from '@aeven/brand'
import { mapConcurrent } from '@aeven/concurrency'
import type { FileSyncFolderId, FileSyncPeerId } from '@aeven/file-sync'
import type { SyncDocument } from '@aeven/sync'
import type { DeviceId } from '@aeven/sync-vault'
import { COPY_MISSING, type Git, type GitResult } from './git.ts'
import type { RepositoryUnit } from './nested.ts'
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
}

/** The description written last into a checkpoint's folder, so a receiver knows the content is complete. */
/** The checkpoint a device last applied to a repository, as its state file records it. */
interface AppliedCheckpoint {
  id: string
  at: number
  /** The copy it was applied to; absent in a record written before records named their copy. */
  path?: string
}

interface CheckpointMeta {
  id: string
  bundle: boolean
  untracked: string[]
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
  private readonly timers = new Map<RepositoryUnit, NodeJS.Timeout>()
  private readonly writing = new Map<RepositoryUnit, Promise<void>>()
  // The applied state, read once: every caller shares the one object the first read makes.
  private applied: Promise<Record<string, AppliedCheckpoint>> | undefined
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
   */
  schedule(owner: string, unit: RepositoryUnit, path: string): void {
    clearTimeout(this.timers.get(unit))
    this.timers.set(unit, setTimeout(() => {
      this.timers.delete(unit)
      void this.checkpoint(owner, unit, path)
    }, this.options.checkpointDebounceMs))
  }

  /**
   * Drop a workspace's pending checkpoint while a turn runs there, so its Git commands stay out of the turn; the turn's
   * end schedules the next one.
   * @param unit - the repository: a workspace's own, or one inside its work tree.
   */
  postpone(unit: RepositoryUnit): void {
    clearTimeout(this.timers.get(unit))
    this.timers.delete(unit)
  }

  /**
   * Write and publish a workspace's checkpoint now, after any checkpoint of it still being written. A work tree equal
   * to the published checkpoint writes nothing.
   * @param owner - the account.
   * @param unit - the repository: a workspace's own, or one inside its work tree.
   * @param path - its work tree here.
   * @returns when the checkpoint is published or skipped.
   */
  checkpoint(owner: string, unit: RepositoryUnit, path: string): Promise<void> {
    if (this.disposed) return Promise.resolve()
    const run = (this.writing.get(unit) ?? Promise.resolve())
      .then(() => this.checkpointNow(owner, unit, path))
      .catch((error: unknown) => { this.warn(`checkpointing a repository failed: ${String(error)}`) })
    this.writing.set(unit, run)
    return run
  }

  /**
   * Apply the newest checkpoint another device published for a workspace, when it is newer than this device's own
   * work there and than what was applied last; this device's own checkpoint without work does not count. Local
   * changes are stashed first, and commits the checkpoint would leave behind keep a ref, so nothing this device had is
   * lost; on a device whose branch is ahead of the checkpoint the branch stays and the changes and files apply on top.
   * A checkpoint without work only moves a clean work tree forward to the other device's commit. The first turn waits
   * up to `handoffWaitMs` for the checkpoint to arrive while the device that published it is connected, and gives up
   * once the transfer folder's status has not changed for `handoffStallMs`, as when that device does not send it; once
   * that wait runs out, later turns on this Host run check for that checkpoint once and do not wait for it again. A
   * turn that finds the publishing device not connected does not wait, since nothing can arrive from it, and a later
   * turn waits once the device is connected.
   * @param owner - the account.
   * @param unit - the repository: a workspace's own, or one inside its work tree.
   * @param path - its work tree here.
   * @param signal - the turn's abort signal; aborting ends the wait.
   * @returns when the checkpoint is applied, or the wait for it ran out or was aborted.
   */
  async apply(owner: string, unit: RepositoryUnit, path: string, signal: AbortSignal): Promise<void> {
    const fileSync = this.ctx.get('fileSync')
    const account = await this.account(owner)
    if (fileSync === undefined || account === undefined || this.disposed) return
    const checkpoints = checkpointMap(account)
    const own = checkpoints.get(`${unit}/${account.device}`)
    const recorded = (await this.appliedState())[unit]
    // A checkpoint applied to an earlier copy of the repository is not in this one. A record from before records named
    // their copy counts for this one on a device a person works on, so their local work is not stashed for it again; a
    // Host serving many accounts, whose copies are made again without anyone working in them, applies it once more.
    const applied = recorded !== undefined && (recorded.path ?? (this.options.confined ? undefined : path)) === path ? recorded : undefined
    let newest: Checkpoint | undefined
    for (const [key, checkpoint] of checkpoints) {
      if (!key.startsWith(`${unit}/`) || checkpoint.device === account.device) continue
      if (newest === undefined || checkpoint.at > newest.at) newest = checkpoint
    }
    // This device's own checkpoint outranks another's only when it carries work: one that records where the branch
    // moved, after a pull or a commit here, leaves no work of this device to protect from the other device's.
    const known = Math.max(own?.work === false ? 0 : own?.at ?? 0, applied?.at ?? 0)
    if (newest === undefined || newest.at <= known || newest.id === applied?.id) return
    // Another device wrote these fields: the folder id names a directory here, and the branch reaches Git's argv.
    if (!/^[0-9a-f-]{36}$/u.test(newest.folder) || newest.branch?.startsWith('-') === true || !/^[0-9a-f]{40,64}$/u.test(newest.head)) return
    if (newest.work === false) {
      // Nothing to carry over: a clean work tree follows the other device's branch, and local work is never stashed for it.
      if (await this.followBranch(path, newest)) await this.recordApplied(unit, { id: newest.id, at: newest.at, path })
      return
    }
    const folder = brandString<FileSyncFolderId>(newest.folder)
    const peer = brandString<FileSyncPeerId>(newest.peer)
    const incoming = join(this.options.transferRoot(owner), 'incoming', newest.folder)
    // Read before the share: sharing a folder with a connected peer restarts the transport's connection to it.
    const online = await fileSync.connected(peer)
    await fileSync.share({ id: folder, owner, path: incoming, peers: [peer] })
    const expected = newest.id
    const complete = async (): Promise<boolean> => (await readMeta(incoming))?.id === expected
    const missedBefore = this.missed.has(expected)
    const arrived = missedBefore || !online
      ? await folderComplete(fileSync, folder, complete)
      : await untilFolder(
        this.ctx, fileSync, folder, Date.now() + this.options.handoffWaitMs, complete, signal, this.options.handoffStallMs,
      )
    if (signal.aborted) return
    if (!arrived) {
      // An offline device's checkpoint is not missed: the turn after that device connects waits for it.
      if (online && !missedBefore) {
        this.missed.add(expected)
        this.warn('the work from another device did not arrive in time; this turn and later ones run without it until it arrives')
      }
      return
    }
    this.missed.delete(expected)
    const meta = await readMeta(incoming)
    if (meta === undefined) return
    if (await this.applyFolder(path, incoming, newest, meta)) await this.recordApplied(unit, { id: newest.id, at: newest.at, path })
  }

  /** Stop pending checkpoints and let running ones finish. */
  async dispose(): Promise<void> {
    this.disposed = true
    for (const timer of this.timers.values()) clearTimeout(timer)
    this.timers.clear()
    await Promise.all(this.writing.values())
  }

  private async checkpointNow(owner: string, unit: RepositoryUnit, path: string): Promise<void> {
    const fileSync = this.ctx.get('fileSync')
    const account = await this.account(owner)
    if (fileSync === undefined || account === undefined) return
    const headResult = await this.git.run(['rev-parse', '--verify', 'HEAD'], { cwd: path })
    // A repository without a commit has no base for other devices to build on.
    if (headResult.exitCode !== 0) return
    const head = headResult.stdout.trim()
    const branch = (await this.git.run(['symbolic-ref', '--quiet', '--short', 'HEAD'], { cwd: path })).stdout.trim()
    const checkpoints = checkpointMap(account)
    const key = `${unit}/${account.device}`
    const published = checkpoints.get(key)
    const folderId = published?.folder ?? randomUUID()
    const dir = join(this.options.transferRoot(owner), 'checkpoints', folderId)
    const staging = `${dir}.staging`
    await rm(staging, { recursive: true, force: true })
    await mkdir(staging, { recursive: true })
    try {
      await this.git.output(['diff', '--binary', 'HEAD', `--output=${join(staging, DIFF)}`], { cwd: path, roots: [staging] })
      const skipped = this.options.checkpointSkip.map(name => `--exclude=${name}/`)
      const listed = await this.git.output(['ls-files', '-z', '--others', '--exclude-standard', ...skipped], { cwd: path })
      const untracked = listed.split('\0').filter(entry => entry !== '')
      const unpushed = Number((await this.git.output(['rev-list', '--count', 'HEAD', '--not', '--remotes'], { cwd: path })).trim())
      const diffBytes = (await stat(join(staging, DIFF))).size
      if (diffBytes > this.options.checkpointMaxBytes) {
        this.warn(`the changes to tracked files in ${path} are larger than checkpointMaxBytes and do not travel to other devices`)
        return
      }
      const hash = createHash('sha256').update(`${head}\n${branch}\n`)
      for await (const chunk of createReadStream(join(staging, DIFF))) hash.update(chunk as Buffer)
      let bytes = diffBytes
      // A symbolic link does not travel: on another device it would name a different file, or none.
      const stats = await mapConcurrent(untracked, this.options.checkpointFileConcurrency, async (entry) => {
        const info = await lstat(join(path, entry)).catch(() => undefined)
        return info?.isFile() === true ? { entry, size: info.size, ctimeMs: info.ctimeMs, stamp: stampOf(info) } : undefined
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
      // An unchanged work tree whose folder still holds the checkpoint is only shared again, as after a restart.
      if (published?.id === id && (await readMeta(dir))?.id === id) {
        await fileSync.share({ id: brandString<FileSyncFolderId>(folderId), owner, path: dir })
        return
      }
      if (behind.length > 0) {
        this.warn(`untracked files in ${path} exceed what checkpointMaxBytes leaves and stay on this device: ${behind.join(', ')}`)
      }
      if (unpushed > 0) {
        await this.git.output(['bundle', 'create', join(staging, BUNDLE), 'HEAD', '--not', '--remotes'], { cwd: path, roots: [staging], transfer: true })
      }
      await this.copyUntracked(path, files, join(staging, UNTRACKED))
      const meta: CheckpointMeta = { id, bundle: unpushed > 0, untracked: files }
      // The folder stays and only the checkpoint's own entries are replaced: the file transport keeps entries of its
      // own in a folder it shares and stops sending one whose entries are gone. The description is removed first and
      // written last, so a receiver that reads it reads a complete checkpoint. Each entry moves in by name, so nothing
      // else a command left in the staging folder is read or followed on the way.
      await mkdir(dir, { recursive: true })
      for (const entry of [META, DIFF, BUNDLE, UNTRACKED]) await rm(join(dir, entry), { recursive: true, force: true })
      for (const entry of [DIFF, BUNDLE, UNTRACKED]) {
        if (existsSync(join(staging, entry))) await rename(join(staging, entry), join(dir, entry))
      }
      await writeFile(join(dir, META), JSON.stringify(meta), { flag: 'wx' })
      await fileSync.share({ id: brandString<FileSyncFolderId>(folderId), owner, path: dir })
      checkpoints.set(key, {
        device: account.device,
        peer: await fileSync.peerId(),
        folder: folderId,
        id,
        head,
        ...branch === '' ? {} : { branch },
        // Unchanged work written again, as after a restart cleared the transfer folders, keeps the time it was done.
        at: published?.id === id ? published.at : Date.now(),
        work,
      })
    } finally {
      await rm(staging, { recursive: true, force: true })
    }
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
      return
    }
    for (const entry of files) {
      const target = join(to, entry)
      await mkdir(dirname(target), { recursive: true })
      await cp(join(path, entry), target)
    }
  }

  /**
   * Follow another device's branch when its checkpoint carries no work: a clean work tree here moves to the commit
   * the other device stands on when that commit builds on this device's, and a tree with local changes stays as it is.
   * @returns whether the checkpoint is done with: the tree stands on its commit, or builds on commits that commit does
   * not hold; false while local changes are here, the commit cannot be got, or the checkout failed, so a later turn
   * tries again.
   */
  private async followBranch(path: string, checkpoint: Checkpoint): Promise<boolean> {
    const run = (args: string[], transfer = false) => this.git.run(args, { cwd: path, transfer })
    if ((await run(['status', '--porcelain'])).stdout.trim() !== '') return false
    const current = (await run(['rev-parse', 'HEAD'])).stdout.trim()
    if (current === checkpoint.head) return true
    if (!(await this.reachable(run, checkpoint.head))) return false
    if ((await run(['merge-base', '--is-ancestor', 'HEAD', checkpoint.head])).exitCode !== 0) return true
    const moved = checkpoint.branch === undefined
      ? await run(['checkout', '--detach', checkpoint.head])
      : await run(['checkout', '-B', checkpoint.branch, checkpoint.head])
    if (moved.exitCode === 0) return true
    this.warn(`following another device's branch failed: ${moved.stderr.trim().slice(-300)}`)
    return false
  }

  /**
   * Bring a work tree to a received checkpoint: take its commits, stash local changes, move to its branch, then apply
   * its changes and files. Nothing is stashed while the checkpoint's commit cannot be got, and the stash is restored
   * when the branch cannot move.
   * @returns whether the checkpoint applied; false leaves it for a later turn to try again.
   */
  private async applyFolder(path: string, incoming: string, checkpoint: Checkpoint, meta: CheckpointMeta): Promise<boolean> {
    const run = (args: string[], transfer = false) => this.git.run(args, { cwd: path, roots: [incoming], transfer })
    if (meta.bundle) {
      await run(['fetch', '--no-tags', join(incoming, BUNDLE), '+HEAD:refs/aeven/checkpoint'], true)
    }
    if (!(await this.reachable(run, checkpoint.head))) {
      this.warn('the work from another device builds on a commit this device cannot get yet; it applies once that commit arrives')
      return false
    }
    let stashed = false
    if ((await run(['status', '--porcelain'])).stdout.trim() !== '') {
      await this.git.output(['stash', 'push', '--include-untracked', '-m', 'Aeven: before applying work from another device'], { cwd: path })
      stashed = true
    }
    const current = (await run(['rev-parse', 'HEAD'])).stdout.trim()
    // This device is ahead of the checkpoint: its branch stays, and the checkpoint's changes and files apply on top of
    // its newer commits; a change those commits already hold fails to apply and is reported, a file already here stays.
    const ahead = current !== checkpoint.head && (await run(['merge-base', '--is-ancestor', checkpoint.head, 'HEAD'])).exitCode === 0
    if (current !== checkpoint.head && !ahead) {
      if ((await run(['merge-base', '--is-ancestor', 'HEAD', checkpoint.head])).exitCode !== 0) {
        // Diverged: keep this device's commits reachable before the branch moves to the checkpoint.
        await run(['update-ref', `refs/aeven/before/${checkpoint.id.slice(0, 12)}`, current])
      }
      const moved = checkpoint.branch === undefined
        ? await run(['checkout', '--detach', checkpoint.head])
        : await run(['checkout', '-B', checkpoint.branch, checkpoint.head])
      if (moved.exitCode !== 0) {
        this.warn(`switching to the work from another device failed: ${moved.stderr.trim().slice(-300)}`)
        if (stashed) await run(['stash', 'pop'])
        return false
      }
    }
    const diff = join(incoming, DIFF)
    if (((await stat(diff).catch(() => undefined))?.size ?? 0) > 0) {
      const applied = await run(['apply', '--binary', '--whitespace=nowarn', diff])
      if (applied.exitCode !== 0) {
        this.warn(`applying the changes from another device failed: ${applied.stderr.trim().slice(-300)}`)
        // On a device ahead of the checkpoint its newer commits may already hold the change, so the rest still applies.
        if (!ahead) return false
      }
    }
    if (this.options.confined) {
      // A confined copy keeps files the work tree already has, as the loop below does for this device's own user.
      if (meta.untracked.length === 0) return true
      const copied = await this.git.tool(COPY_MISSING.concat(`${join(incoming, UNTRACKED)}/.`, '.'), { cwd: path, roots: [incoming] })
      if (copied.exitCode === 0) return true
      this.warn(`copying the untracked files from another device failed: ${copied.stderr.trim().slice(-300)}`)
      return false
    }
    for (const entry of meta.untracked) {
      // Another device wrote the list; a path that would leave the work tree or reach `.git` is skipped.
      const segments = entry.split('/')
      if (segments.some(segment => segment === '' || segment === '.' || segment === '..' || segment === '.git')) continue
      const to = join(path, ...segments)
      const from = join(incoming, UNTRACKED, ...segments)
      if (existsSync(to) || (await lstat(from).catch(() => undefined))?.isFile() !== true) continue
      await mkdir(dirname(to), { recursive: true })
      await cp(from, to)
    }
    return true
  }

  /** Whether a commit is here, after fetching from every remote when it was not. */
  private async reachable(run: (args: string[], transfer?: boolean) => Promise<GitResult>, commit: string): Promise<boolean> {
    if ((await run(['cat-file', '-e', `${commit}^{commit}`])).exitCode === 0) return true
    await run(['fetch', '--no-tags', '--all'], true)
    return (await run(['cat-file', '-e', `${commit}^{commit}`])).exitCode === 0
  }

  private appliedState(): Promise<Record<string, AppliedCheckpoint>> {
    this.applied ??= (async () => {
      try {
        const parsed: unknown = JSON.parse(await readFile(this.options.stateFile, 'utf8'))
        return typeof parsed === 'object' && parsed !== null ? parsed as Record<string, AppliedCheckpoint> : {}
      } catch {
        // No state yet, or one this version cannot read: every checkpoint counts as not applied.
        return {}
      }
    })()
    return this.applied
  }

  private async recordApplied(unit: RepositoryUnit, entry: AppliedCheckpoint): Promise<void> {
    const state = await this.appliedState()
    state[unit] = entry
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

/** What changes when a file's contents may have: its size, modification and change times, and inode. */
function stampOf(info: Stats): string {
  return `${String(info.size)}:${String(info.mtimeMs)}:${String(info.ctimeMs)}:${String(info.ino)}`
}

/** `<repository unit>/<device id>` to each device's latest checkpoint of the repository. */
function checkpointMap(account: Account): YMap<Checkpoint> {
  return account.document.doc.getMap<Checkpoint>('checkpoints')
}

/** The description in a checkpoint folder, once it is complete. */
async function readMeta(dir: string): Promise<CheckpointMeta | undefined> {
  try {
    const parsed: unknown = JSON.parse(await readFile(join(dir, META), 'utf8'))
    if (typeof parsed !== 'object' || parsed === null) return undefined
    const meta = parsed as Partial<CheckpointMeta>
    if (typeof meta.id !== 'string' || typeof meta.bundle !== 'boolean' || !Array.isArray(meta.untracked)) return undefined
    return { id: meta.id, bundle: meta.bundle, untracked: meta.untracked.filter(entry => typeof entry === 'string') }
  } catch {
    // Absent or half-written: the checkpoint has not arrived yet.
    return undefined
  }
}
