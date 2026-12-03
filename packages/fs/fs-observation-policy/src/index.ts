/**
 * Event-only filesystem observation policy; it registers no service. A weak owner/target map
 * records every authoritative presence/absence observation and how much of the observed content
 * the owner saw; single-slot intent listeners derive guards from that state, and the provider
 * performs the atomic freshness/no-clobber check. At the first step of each turn it tells the
 * agent which files it saw have changed since. Without this plugin, tools retain the bare
 * provider's unconditional mutation behavior. See the package README for composition rules.
 * @module @aeven/fs-observation-policy
 */

import type { Context } from '@deepseek-ai/cordis'
import type { PreStepDecision } from '@aeven/agent'
import { FsError } from '@aeven/fs'
import type { FileSystem, FsLineRange, FsObservation, FsObservedExtent, FsTarget, FsVersion, FsWriteIntent } from '@aeven/fs'
import { createUserMessage } from '@aeven/llm'
import type { UserMessage } from '@aeven/llm'
import type { FsObservationActor } from './types.ts'

export type { FsObservationActor } from './types.ts'

/** Cordis plugin name used by loader diagnostics and as the notice's message source. */
export const name = 'fs-observation-policy'

/** What an owner knows of one present version: all of it, or these lines of a file with `total` lines. */
type Known =
  | { readonly kind: 'whole' }
  | { readonly kind: 'lines'; readonly ranges: readonly FsLineRange[]; readonly total: number }

/** One owner's record of one target: the target itself, so the turn check can stat it, and the last observation. */
type Entry =
  | { readonly target: FsTarget; readonly kind: 'present'; readonly version: FsVersion; readonly known: Known }
  | { readonly target: FsTarget; readonly kind: 'absent' }

/** A file an owner saw that is no longer at the version it saw. */
interface ChangedFile {
  readonly target: FsTarget
  /** The version on disk now, or `null` when the file is gone. */
  readonly now: FsVersion | null
}

/**
 * Merge line ranges into ascending, non-overlapping, non-adjacent ranges.
 * @param ranges - ranges in any order.
 * @returns the merged ranges.
 */
function mergeRanges(ranges: readonly FsLineRange[]): FsLineRange[] {
  const sorted = [...ranges].sort((left, right) => left.first - right.first)
  const merged: Array<{ first: number; last: number }> = []
  for (const range of sorted) {
    const tail = merged.at(-1)
    if (tail !== undefined && range.first <= tail.last + 1) tail.last = Math.max(tail.last, range.last)
    else merged.push({ first: range.first, last: range.last })
  }
  return merged
}

/**
 * Line knowledge that covers every line of the file, an empty file included, is knowledge of the whole file.
 * @param known - merged line knowledge.
 * @returns `whole` when the ranges cover lines 1 to `total`, otherwise `known`.
 */
function covering(known: Extract<Known, { kind: 'lines' }>): Known {
  const [only] = known.ranges
  const all = known.total === 0 || (known.ranges.length === 1 && only !== undefined && only.first === 1 && only.last >= known.total)
  return all ? { kind: 'whole' } : known
}

/**
 * What an owner knows of a version after an observation, given what it knew before.
 * @param extent - what the new observation saw.
 * @param version - the version the new observation saw.
 * @param prior - the owner's previous entry for the target, if any.
 * @returns the owner's knowledge of `version`.
 */
function knownAfter(extent: FsObservedExtent, version: FsVersion, prior: Entry | undefined): Known {
  switch (extent.kind) {
    case 'whole':
      return { kind: 'whole' }
    case 'derived':
      // A literal edit keeps every byte the owner knew outside the replaced text, but moves line numbers.
      return prior?.kind === 'present' && prior.known.kind === 'whole' ? { kind: 'whole' } : { kind: 'lines', ranges: [], total: 0 }
    case 'lines': {
      if (prior?.kind === 'present' && prior.version === version) {
        if (prior.known.kind === 'whole') return prior.known
        // Two readers that count lines differently do not add up; the newer count stands alone.
        if (prior.known.total === extent.total) {
          return covering({ kind: 'lines', ranges: mergeRanges([...prior.known.ranges, ...extent.ranges]), total: extent.total })
        }
      }
      return covering({ kind: 'lines', ranges: mergeRanges(extent.ranges), total: extent.total })
    }
    default: {
      const unreachable: never = extent
      return unreachable
    }
  }
}

/**
 * The model-facing notice listing files that changed since the agent last read or changed them.
 * @param changed - the changed files, in observation order.
 * @returns the notice message.
 */
function changedFilesNotice(changed: readonly ChangedFile[]): UserMessage {
  const lines = changed.map(file => `- ${file.target.displayPath}${file.now === null ? ' (removed)' : ''}`)
  return createUserMessage({
    content: [{
      type: 'text',
      text: `These files changed after you last read or edited them, so what you saw of them is out of date:\n${lines.join('\n')}\nRead a file again before you edit it or rely on its contents.`,
    }],
    source: { kind: 'plugin', plugin: name, form: 'notice', summary: 'Files changed since last read' },
  })
}

/**
 * Per-context observed-file state and the `fs/*` decisions over it. One
 * instance is created per `apply()` so disposal can drop all state for HMR.
 */
class ObservedStateGate {
  /**
   * Observed-file state, keyed first by the owner object (weakly held, so a
   * collected session frees its state), then by {@link FsTarget.targetKey}. An
   * entry's presence is the prior-observation record; its discriminant keeps
   * confirmed absence distinct from an unseen target.
   */
  private observed = new WeakMap<object, Map<string, Entry>>()

  /**
   * Per owner and target, the disk version a turn notice already reported (`null` for a removal), so each change is
   * reported once. A new observation of the target clears it.
   */
  private notified = new WeakMap<object, Map<string, FsVersion | null>>()

  /**
   * Derive the observed-state owner from the opaque event actor — normally the
   * active agent session. `undefined` when no owner can be derived (e.g. a
   * direct tool call with no agent); such calls read freely but cannot satisfy
   * the write/edit prior-observation policy.
   */
  private owner(actor: object | undefined): object | undefined {
    // tsgolint treats object as assignable to weak FsObservationActor, while tsc still requires the structural cast for property access.
    // See the analyzer-divergence consequence in .agents/notes/implemented/process/2026-07-29-oxlint-linter.md.
    // oxlint-disable-next-line typescript/no-unnecessary-type-assertion -- The analyzers disagree on this weak type.
    return (actor as FsObservationActor | undefined)?.agent?.session
  }

  private get(owner: object, targetKey: string): Entry | undefined {
    return this.observed.get(owner)?.get(targetKey)
  }

  private set(owner: object, targetKey: string, entry: Entry): void {
    let byTarget = this.observed.get(owner)
    if (!byTarget) {
      byTarget = new Map()
      this.observed.set(owner, byTarget)
    }
    byTarget.set(targetKey, entry)
    this.notified.get(owner)?.delete(targetKey)
  }

  /** Drop all recorded state (HMR safety / disposal). */
  clear(): void {
    this.observed = new WeakMap()
    this.notified = new WeakMap()
  }

  /**
   * Decide the write intent: unseen or confirmed absent ⇒ `createIfAbsent`;
   * confirmed present and wholly seen ⇒ `replaceIfVersion` at the observed
   * version; present but seen only in part ⇒ `FS_PARTIALLY_OBSERVED`, because a
   * replacement would carry the unseen lines from an older view of the file.
   */
  writeIntent(target: FsTarget, actor: object | undefined): FsWriteIntent {
    const owner = this.owner(actor)
    const prior = owner ? this.get(owner, target.targetKey) : undefined
    if (prior?.kind !== 'present') return { kind: 'createIfAbsent' }
    if (prior.known.kind !== 'whole') {
      throw new FsError(`replacing "${target.displayPath}" requires reading all of it first`, 'FS_PARTIALLY_OBSERVED')
    }
    return { kind: 'replaceIfVersion', version: prior.version }
  }

  /**
   * Decide the edit version guard: unseen rejects with `FS_NOT_OBSERVED`,
   * confirmed absence rejects with `FS_NOT_FOUND`, and presence supplies the
   * observed version as the CAS basis.
   */
  editIntent(target: FsTarget, actor: object | undefined): { version: FsVersion } {
    const owner = this.owner(actor)
    const prior = owner ? this.get(owner, target.targetKey) : undefined
    if (!owner || prior === undefined) {
      throw new FsError(`edit requires reading "${target.displayPath}" first`, 'FS_NOT_OBSERVED')
    }
    if (prior.kind === 'absent') {
      throw new FsError(`cannot edit "${target.displayPath}": not found`, 'FS_NOT_FOUND')
    }
    return { version: prior.version }
  }

  /** Record an authoritative present or absent observation for this owner and target. */
  observe(target: FsTarget, observation: FsObservation, actor: object | undefined): void {
    const owner = this.owner(actor)
    if (!owner) return
    if (observation.kind === 'absent') {
      this.set(owner, target.targetKey, { target, kind: 'absent' })
      return
    }
    const prior = this.get(owner, target.targetKey)
    this.set(owner, target.targetKey, {
      target,
      kind: 'present',
      version: observation.version,
      known: knownAfter(observation.extent, observation.version, prior),
    })
  }

  /**
   * Stat every file the owner saw present and list those whose version moved since, leaving out changes a notice
   * already reported. A file the provider cannot stat now is left out.
   * @param owner - the session whose observations to check.
   * @param fs - the filesystem the observations came from.
   * @param signal - the step's abort signal.
   * @returns the changed files, in observation order.
   */
  async changed(owner: object, fs: FileSystem, signal: AbortSignal): Promise<ChangedFile[]> {
    const entries = [...this.observed.get(owner)?.values() ?? []]
    const checked = await Promise.all(entries.map(async (entry): Promise<ChangedFile | undefined> => {
      if (entry.kind !== 'present') return undefined
      let info
      try {
        info = await fs.stat(entry.target, signal)
      } catch (error: unknown) {
        // A target this backend can no longer stat (permission, sandbox, I/O) has no version to compare; the
        // guarded mutations still check it when the agent touches it.
        if (error instanceof FsError) return undefined
        throw error
      }
      const now = info?.version ?? null
      if (now === entry.version) return undefined
      const reported = this.notified.get(owner)
      if (reported?.has(entry.target.targetKey) === true && reported.get(entry.target.targetKey) === now) return undefined
      return { target: entry.target, now }
    }))
    return checked.filter((file): file is ChangedFile => file !== undefined)
  }

  /**
   * Record that a notice reported these changes, so later turns do not repeat them.
   * @param owner - the session the notice went to.
   * @param changed - the reported files.
   */
  reported(owner: object, changed: readonly ChangedFile[]): void {
    let byTarget = this.notified.get(owner)
    if (!byTarget) {
      byTarget = new Map()
      this.notified.set(owner, byTarget)
    }
    for (const file of changed) byTarget.set(file.target.targetKey, file.now)
  }
}

/**
 * Register the `fs/*` listeners and the turn-start notice. No `inject`: the
 * intent decisions read only this plugin's `WeakMap`, and the notice reads the
 * optional `fs` service when a turn starts. The waterfalls are unbound (the tool
 * dispatches them with no `this`), so the listeners take the raw
 * `(target, actor, next)` arguments.
 */
export function apply(ctx: Context): void {
  const gate = new ObservedStateGate()

  ctx.effect(() => () => {
    // Drop all recorded state on disposal so a reloaded plugin starts clean
    // (HMR safety). The WeakMap itself would be GC'd, but replacing it makes the
    // release observable and immediate for tests.
    gate.clear()
  }, 'fs-observation-policy observed-state teardown')

  // fs/write-intent: occupy the single decision slot — do NOT call next().
  // Deferred through Promise.resolve().then so the declared Promise return type
  // holds (a throw rejects, never escapes synchronously through the waterfall).
  ctx.on('fs/write-intent', (target, actor) => Promise.resolve().then(() => gate.writeIntent(target, actor)))

  // fs/edit-intent: occupy the single decision slot — do not call next().
  ctx.on('fs/edit-intent', (target, actor) => Promise.resolve().then(() => gate.editIntent(target, actor)))

  // fs/observed must remain synchronous and non-throwing: emit does not await
  // promises, and successful mutations have already committed. WeakMap.set
  // satisfies that contract for both presence and absence.
  ctx.on('fs/observed', (target, observation, actor) => {
    gate.observe(target, observation, actor)
  })

  // The first step of a turn tells the agent which files it saw have changed since, so it reads them again instead
  // of working from its earlier view. The stats run while the rest of the pre-step chain decides.
  ctx.on('agent/pre-step', async (payload, next): Promise<PreStepDecision> => {
    const fs = ctx.get('fs')
    if (payload.step !== 1 || fs === undefined) return next()
    const owner = payload.agent.session
    const pending = gate.changed(owner, fs, payload.signal)
    // Marks the check handled while next() runs: the await below rethrows its failure, and a failing next() drops it.
    pending.catch(() => undefined)
    const decision = await next()
    const changed = await pending
    if (decision.kind !== 'enter' || changed.length === 0) return decision
    gate.reported(owner, changed)
    return { ...decision, messages: [...decision.messages, changedFilesNotice(changed)] }
  })
}
