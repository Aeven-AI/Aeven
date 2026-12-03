/** Event-level policy tests; a fake `fs` service with only `stat` serves the turn-start changed-files notice. */

import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { FsTargetKey, FsVersion } from '@aeven/fs'
import type { FsInfo, FsObservation, FsObservedExtent, FsTarget, FsWriteIntent } from '@aeven/fs'
import type { PreStepDecision } from '@aeven/agent'
import { createUserMessage } from '@aeven/llm'
import * as FsPolicy from '@aeven/fs-observation-policy'
import type { FsObservationActor } from '@aeven/fs-observation-policy'

function target(path: string): FsTarget {
  return { targetKey: FsTargetKey(path), displayPath: path }
}
const ownerExec = (session: object): FsObservationActor => ({ agent: { session } })
const present = (version: string): FsObservation => ({ kind: 'present', version: FsVersion(version), extent: { kind: 'whole' } })
const absent: FsObservation = { kind: 'absent' }
const seen = (version: string, extent: FsObservedExtent): FsObservation => ({ kind: 'present', version: FsVersion(version), extent })
const lines = (total: number, ...ranges: Array<[number, number]>): FsObservedExtent =>
  ({ kind: 'lines', ranges: ranges.map(([first, last]) => ({ first, last })), total })

/** Dispatch the write-intent waterfall with the bare default thunk. */
function writeIntent(ctx: Context, t: FsTarget, actor: object | undefined): Promise<FsWriteIntent | undefined> {
  return ctx.waterfall('fs/write-intent', t, actor, () => undefined)
}
/** Dispatch the edit-intent waterfall with the bare default thunk. */
function editIntent(ctx: Context, t: FsTarget, actor: object | undefined): Promise<{ version: FsVersion } | undefined> {
  return ctx.waterfall('fs/edit-intent', t, actor, () => undefined)
}

async function setup() {
  const ctx = new Context()
  const fiber = await ctx.plugin(FsPolicy)
  return { ctx, fiber }
}

describe('registration / disposal', () => {
  it('registers no service API (it is a plugin, not ctx.fsPolicy)', async () => {
    const { ctx } = await setup()
    expect((ctx as Context & { fsPolicy?: unknown }).fsPolicy).toBeUndefined()
  })

  it('mounts with no inject (reads no services)', async () => {
    // It mounts immediately even with nothing else in the context.
    const ctx = new Context()
    await ctx.plugin(FsPolicy)
    // The listener is live: an unobserved write decides createIfAbsent.
    expect(await writeIntent(ctx, target('a.txt'), undefined)).toEqual({ kind: 'createIfAbsent' })
  })
})

describe('write-intent decision', () => {
  it('an unobserved target decides createIfAbsent', async () => {
    const { ctx } = await setup()
    expect(await writeIntent(ctx, target('a.txt'), ownerExec({}))).toEqual({ kind: 'createIfAbsent' })
  })

  it('a no-owner actor decides createIfAbsent', async () => {
    const { ctx } = await setup()
    expect(await writeIntent(ctx, target('a.txt'), undefined)).toEqual({ kind: 'createIfAbsent' })
    expect(await writeIntent(ctx, target('a.txt'), {})).toEqual({ kind: 'createIfAbsent' })
  })

  it('an actor with an agent but no session has no owner (createIfAbsent)', async () => {
    // The middle optional-chain rung: agent present, session undefined ⇒ owner
    // undefined ⇒ unobservable, so a write can only be a blind create.
    const { ctx } = await setup()
    expect(await writeIntent(ctx, target('a.txt'), { agent: {} })).toEqual({ kind: 'createIfAbsent' })
  })

  it('an observed target decides replaceIfVersion at the observed version', async () => {
    const { ctx } = await setup()
    const exec = ownerExec({})
    ctx.emit('fs/observed', target('a.txt'), present('v7'), exec)
    expect(await writeIntent(ctx, target('a.txt'), exec)).toEqual({ kind: 'replaceIfVersion', version: 'v7' })
  })

  it('a target observed absent decides createIfAbsent', async () => {
    const { ctx } = await setup()
    const exec = ownerExec({})
    ctx.emit('fs/observed', target('a.txt'), absent, exec)
    expect(await writeIntent(ctx, target('a.txt'), exec)).toEqual({ kind: 'createIfAbsent' })
  })
})

describe('edit-intent decision', () => {
  it('rejects an unread edit with FS_NOT_OBSERVED', async () => {
    const { ctx } = await setup()
    await expect(editIntent(ctx, target('a.txt'), ownerExec({}))).rejects.toMatchObject({
      code: 'FS_NOT_OBSERVED',
      message: 'edit requires reading "a.txt" first',
    })
  })

  it('rejects an edit with no owner (cannot prove prior observation)', async () => {
    const { ctx } = await setup()
    await expect(editIntent(ctx, target('a.txt'), undefined)).rejects.toMatchObject({ code: 'FS_NOT_OBSERVED' })
  })

  it('rejects an edit whose actor has an agent but no session (no owner)', async () => {
    const { ctx } = await setup()
    await expect(editIntent(ctx, target('a.txt'), { agent: {} })).rejects.toMatchObject({ code: 'FS_NOT_OBSERVED' })
  })

  it('returns the observed version as the CAS basis after an observation', async () => {
    const { ctx } = await setup()
    const exec = ownerExec({})
    ctx.emit('fs/observed', target('a.txt'), present('v3'), exec)
    expect(await editIntent(ctx, target('a.txt'), exec)).toEqual({ version: 'v3' })
  })

  it('rejects editing a target observed absent with FS_NOT_FOUND', async () => {
    const { ctx } = await setup()
    const exec = ownerExec({})
    ctx.emit('fs/observed', target('a.txt'), absent, exec)
    await expect(editIntent(ctx, target('a.txt'), exec)).rejects.toMatchObject({ code: 'FS_NOT_FOUND' })
  })
})

describe('observed-state is the prior-observation record', () => {
  it('a read observation authorizes an in-place write at that version', async () => {
    const { ctx } = await setup()
    const exec = ownerExec({})
    ctx.emit('fs/observed', target('a.txt'), present('v0'), exec) // a read
    expect(await writeIntent(ctx, target('a.txt'), exec)).toEqual({ kind: 'replaceIfVersion', version: 'v0' })
  })

  it('a write/edit observation refreshes the basis, so the next edit needs no re-read', async () => {
    const { ctx } = await setup()
    const exec = ownerExec({})
    // A create records v1; the follow-up edit guards against v1 with no read.
    ctx.emit('fs/observed', target('a.txt'), present('v1'), exec)
    expect(await editIntent(ctx, target('a.txt'), exec)).toEqual({ version: 'v1' })
    // The edit records v2; a second edit guards against v2.
    ctx.emit('fs/observed', target('a.txt'), present('v2'), exec)
    expect(await editIntent(ctx, target('a.txt'), exec)).toEqual({ version: 'v2' })
  })

  it('a no-owner observation records nothing', async () => {
    const { ctx } = await setup()
    ctx.emit('fs/observed', target('a.txt'), present('v0'), undefined)
    // Still unobserved for any owner.
    await expect(editIntent(ctx, target('a.txt'), ownerExec({}))).rejects.toMatchObject({ code: 'FS_NOT_OBSERVED' })
  })

  it('supports present → absent → present transitions for one owner', async () => {
    const { ctx } = await setup()
    const exec = ownerExec({})
    const a = target('a.txt')
    ctx.emit('fs/observed', a, present('v1'), exec)
    expect(await writeIntent(ctx, a, exec)).toEqual({ kind: 'replaceIfVersion', version: 'v1' })

    ctx.emit('fs/observed', a, absent, exec)
    expect(await writeIntent(ctx, a, exec)).toEqual({ kind: 'createIfAbsent' })
    await expect(editIntent(ctx, a, exec)).rejects.toMatchObject({ code: 'FS_NOT_FOUND' })

    ctx.emit('fs/observed', a, present('v2'), exec)
    expect(await editIntent(ctx, a, exec)).toEqual({ version: 'v2' })
  })
})

describe('multi-owner isolation', () => {
  it('owner A observing does not grant owner B edit authority', async () => {
    const { ctx } = await setup()
    const a = ownerExec({})
    const b = ownerExec({})
    ctx.emit('fs/observed', target('a.txt'), present('v0'), a)
    await expect(editIntent(ctx, target('a.txt'), b)).rejects.toMatchObject({ code: 'FS_NOT_OBSERVED' })
    expect(await editIntent(ctx, target('a.txt'), a)).toEqual({ version: 'v0' })
  })

  it('each owner records its own observed version independently', async () => {
    const { ctx } = await setup()
    const a = ownerExec({})
    const b = ownerExec({})
    ctx.emit('fs/observed', target('a.txt'), present('v0'), a) // A observed v0
    // B never observed → createIfAbsent; A still holds v0 → replaceIfVersion.
    expect(await writeIntent(ctx, target('a.txt'), b)).toEqual({ kind: 'createIfAbsent' })
    expect(await writeIntent(ctx, target('a.txt'), a)).toEqual({ kind: 'replaceIfVersion', version: 'v0' })
  })
})

describe('single-slot, first-wins', () => {
  it('fully decides the slot without calling next() (the bare default is unreached)', async () => {
    const { ctx } = await setup()
    let defaultRan = false
    const intent = await ctx.waterfall('fs/write-intent', target('a.txt'), ownerExec({}), () => {
      defaultRan = true
      return undefined
    })
    expect(intent).toEqual({ kind: 'createIfAbsent' })
    expect(defaultRan).toBe(false)
  })

  it('a SECOND decider registered AFTER fs-observation-policy is not reached (first-wins short-circuit)', async () => {
    const { ctx } = await setup()
    let secondRan = false
    // Registered after fs-observation-policy, so it dispatches second; fs-observation-policy does
    // not call next(), so this never runs. (A decider registered BEFORE — or with
    // prepend — would instead win: first-wins is by convention, not enforced.)
    ctx.on('fs/edit-intent', () => {
      secondRan = true
      return Promise.resolve(undefined)
    })
    const exec = ownerExec({})
    ctx.emit('fs/observed', target('a.txt'), present('v0'), exec)
    await editIntent(ctx, target('a.txt'), exec)
    expect(secondRan).toBe(false)
  })

  it('a SECOND write-intent decider registered AFTER fs-observation-policy is not reached', async () => {
    const { ctx } = await setup()
    let secondRan = false
    ctx.on('fs/write-intent', () => {
      secondRan = true
      return Promise.resolve(undefined)
    })
    await writeIntent(ctx, target('a.txt'), ownerExec({}))
    expect(secondRan).toBe(false)
  })
})

describe('disposal releases recorded state (HMR safety)', () => {
  it('a fresh plugin after disposal starts with no inherited state', async () => {
    const ctx = new Context()
    const exec = ownerExec({})
    const fiber = await ctx.plugin(FsPolicy)
    ctx.emit('fs/observed', target('a.txt'), present('v0'), exec)
    expect(await editIntent(ctx, target('a.txt'), exec)).toEqual({ version: 'v0' })
    await fiber.dispose()

    await ctx.plugin(FsPolicy)
    // Same owner object, but state was released on disposal.
    await expect(editIntent(ctx, target('a.txt'), exec)).rejects.toMatchObject({ code: 'FS_NOT_OBSERVED' })
  })

  it('no listeners remain after disposal (the gate no longer decides)', async () => {
    const ctx = new Context()
    const fiber = await ctx.plugin(FsPolicy)
    await fiber.dispose()
    // With no listener, the waterfall falls through to the bare default.
    expect(await writeIntent(ctx, target('a.txt'), ownerExec({}))).toBeUndefined()
  })
})

describe('write-intent requires knowledge of the whole file', () => {
  it('refuses replacing a file read only in part with FS_PARTIALLY_OBSERVED', async () => {
    const { ctx } = await setup()
    const exec = ownerExec({})
    ctx.emit('fs/observed', target('a.md'), seen('v1', lines(3000, [1, 2000])), exec)
    await expect(writeIntent(ctx, target('a.md'), exec)).rejects.toMatchObject({
      code: 'FS_PARTIALLY_OBSERVED',
      message: 'replacing "a.md" requires reading all of it first',
    })
  })

  it('still lets an edit apply after a partial read, guarded at the read version', async () => {
    const { ctx } = await setup()
    const exec = ownerExec({})
    ctx.emit('fs/observed', target('a.md'), seen('v1', lines(3000, [1, 2000])), exec)
    expect(await editIntent(ctx, target('a.md'), exec)).toEqual({ version: 'v1' })
  })

  it('merges windows of one version, in any order, into whole-file knowledge', async () => {
    const { ctx } = await setup()
    const exec = ownerExec({})
    ctx.emit('fs/observed', target('a.md'), seen('v1', lines(3000, [2001, 3000])), exec)
    ctx.emit('fs/observed', target('a.md'), seen('v1', lines(3000, [1, 1000])), exec)
    await expect(writeIntent(ctx, target('a.md'), exec)).rejects.toMatchObject({ code: 'FS_PARTIALLY_OBSERVED' })
    ctx.emit('fs/observed', target('a.md'), seen('v1', lines(3000, [1001, 2000])), exec)
    expect(await writeIntent(ctx, target('a.md'), exec)).toEqual({ kind: 'replaceIfVersion', version: 'v1' })
  })

  it('leaves a gap from a clipped line unseen', async () => {
    const { ctx } = await setup()
    const exec = ownerExec({})
    ctx.emit('fs/observed', target('a.md'), seen('v1', lines(3, [1, 1], [3, 3])), exec)
    await expect(writeIntent(ctx, target('a.md'), exec)).rejects.toMatchObject({ code: 'FS_PARTIALLY_OBSERVED' })
  })

  it('drops windows of an older version: a changed file starts over', async () => {
    const { ctx } = await setup()
    const exec = ownerExec({})
    ctx.emit('fs/observed', target('a.md'), seen('v1', lines(20, [1, 10])), exec)
    ctx.emit('fs/observed', target('a.md'), seen('v2', lines(20, [11, 20])), exec)
    await expect(writeIntent(ctx, target('a.md'), exec)).rejects.toMatchObject({ code: 'FS_PARTIALLY_OBSERVED' })
  })

  it('treats a window over an empty file, or one covering every line, as the whole file', async () => {
    const { ctx } = await setup()
    const exec = ownerExec({})
    ctx.emit('fs/observed', target('empty.md'), seen('v1', lines(0)), exec)
    ctx.emit('fs/observed', target('short.md'), seen('v1', lines(5, [1, 5])), exec)
    expect(await writeIntent(ctx, target('empty.md'), exec)).toEqual({ kind: 'replaceIfVersion', version: 'v1' })
    expect(await writeIntent(ctx, target('short.md'), exec)).toEqual({ kind: 'replaceIfVersion', version: 'v1' })
  })

  it('keeps whole-file knowledge when a window of the same version follows', async () => {
    const { ctx } = await setup()
    const exec = ownerExec({})
    ctx.emit('fs/observed', target('a.md'), seen('v1', { kind: 'whole' }), exec)
    ctx.emit('fs/observed', target('a.md'), seen('v1', lines(20, [5, 6])), exec)
    expect(await writeIntent(ctx, target('a.md'), exec)).toEqual({ kind: 'replaceIfVersion', version: 'v1' })
  })

  it('carries whole-file knowledge through an edit, and partial knowledge not at all', async () => {
    const { ctx } = await setup()
    const exec = ownerExec({})
    ctx.emit('fs/observed', target('whole.md'), seen('v1', { kind: 'whole' }), exec)
    ctx.emit('fs/observed', target('whole.md'), seen('v2', { kind: 'derived' }), exec)
    expect(await writeIntent(ctx, target('whole.md'), exec)).toEqual({ kind: 'replaceIfVersion', version: 'v2' })

    ctx.emit('fs/observed', target('part.md'), seen('v1', lines(20, [1, 10])), exec)
    ctx.emit('fs/observed', target('part.md'), seen('v2', { kind: 'derived' }), exec)
    await expect(writeIntent(ctx, target('part.md'), exec)).rejects.toMatchObject({ code: 'FS_PARTIALLY_OBSERVED' })
    expect(await editIntent(ctx, target('part.md'), exec)).toEqual({ version: 'v2' })
  })
})

describe('turn-start changed-files notice', () => {
  const signal = new AbortController().signal
  const NOTICE_HEAD = 'These files changed after you last read or edited them, so what you saw of them is out of date:'
  const NOTICE_TAIL = 'Read a file again before you edit it or rely on its contents.'

  /** A policy plus a fake `fs` whose `stat` reports the versions in `disk` (absent key ⇒ missing file). */
  async function noticeSetup(options: { withFs?: boolean } = {}) {
    const ctx = new Context()
    const disk = new Map<string, string>()
    const stats: string[] = []
    if (options.withFs !== false) {
      ctx.provide('fs', {
        stat: (t: FsTarget): Promise<FsInfo | undefined> => {
          stats.push(t.displayPath)
          const version = disk.get(t.displayPath)
          return Promise.resolve(version === undefined ? undefined : { type: 'file', size: 1, version: FsVersion(version) })
        },
      } as never)
    }
    const fiber = await ctx.plugin(FsPolicy)
    return { ctx, fiber, disk, stats }
  }

  /** Dispatch one pre-step whose downstream chain enters with `[proposed]` (or rejects). */
  async function preStep(ctx: Context, session: object, step: number, downstream: PreStepDecision['kind'] = 'enter'): Promise<PreStepDecision> {
    const proposed = createUserMessage({ content: [{ type: 'text', text: 'proposal' }], source: { kind: 'user' } })
    const decision = await (ctx.waterfall as (...args: unknown[]) => Promise<PreStepDecision>)(
      'agent/pre-step',
      { agent: { session }, messages: [proposed], turn: 1, step, signal },
      () => Promise.resolve(downstream === 'enter' ? { kind: 'enter', messages: [proposed] } : { kind: 'reject' }),
    )
    return decision
  }

  function noticeText(decision: PreStepDecision): string | undefined {
    if (decision.kind !== 'enter') return undefined
    const notice = decision.messages.find(message => message.source.kind === 'plugin')
    const block = notice?.content[0]
    return block?.type === 'text' ? block.text : undefined
  }

  it('lists changed and removed files after the proposal, as a logged plugin notice', async () => {
    const { ctx, disk } = await noticeSetup()
    const session = {}
    const exec = ownerExec(session)
    disk.set('notes.md', 'v2').set('same.md', 'v1')
    ctx.emit('fs/observed', target('notes.md'), present('v1'), exec)
    ctx.emit('fs/observed', target('same.md'), present('v1'), exec)
    ctx.emit('fs/observed', target('gone.md'), present('v1'), exec)
    ctx.emit('fs/observed', target('never.md'), absent, exec)

    const decision = await preStep(ctx, session, 1)
    expect(decision.kind).toBe('enter')
    if (decision.kind !== 'enter') return
    expect(decision.messages).toHaveLength(2)
    expect(decision.messages[1]?.source).toEqual({
      kind: 'plugin',
      plugin: 'fs-observation-policy',
      form: 'notice',
      summary: 'Files changed since last read',
    })
    expect(noticeText(decision)).toBe(`${NOTICE_HEAD}\n- notes.md\n- gone.md (removed)\n${NOTICE_TAIL}`)
  })

  it('reports each change once, again when the file changes further, and not after a re-read', async () => {
    const { ctx, disk } = await noticeSetup()
    const session = {}
    const exec = ownerExec(session)
    disk.set('notes.md', 'v2')
    ctx.emit('fs/observed', target('notes.md'), present('v1'), exec)

    expect(noticeText(await preStep(ctx, session, 1))).toContain('- notes.md')
    expect(noticeText(await preStep(ctx, session, 1))).toBeUndefined()

    disk.set('notes.md', 'v3')
    expect(noticeText(await preStep(ctx, session, 1))).toContain('- notes.md')

    ctx.emit('fs/observed', target('notes.md'), present('v3'), exec)
    expect(noticeText(await preStep(ctx, session, 1))).toBeUndefined()
    disk.set('notes.md', 'v4')
    expect(noticeText(await preStep(ctx, session, 1))).toContain('- notes.md')
  })

  it('checks only the first step of a turn', async () => {
    const { ctx, disk, stats } = await noticeSetup()
    const session = {}
    disk.set('notes.md', 'v2')
    ctx.emit('fs/observed', target('notes.md'), present('v1'), ownerExec(session))
    expect(noticeText(await preStep(ctx, session, 2))).toBeUndefined()
    expect(stats).toEqual([])
  })

  it('adds nothing and records nothing when the downstream chain rejects the step', async () => {
    const { ctx, disk } = await noticeSetup()
    const session = {}
    disk.set('notes.md', 'v2')
    ctx.emit('fs/observed', target('notes.md'), present('v1'), ownerExec(session))
    expect(await preStep(ctx, session, 1, 'reject')).toEqual({ kind: 'reject' })
    expect(noticeText(await preStep(ctx, session, 1))).toContain('- notes.md')
  })

  it('checks only the session\'s own observations', async () => {
    const { ctx, disk, stats } = await noticeSetup()
    disk.set('notes.md', 'v2')
    ctx.emit('fs/observed', target('notes.md'), present('v1'), ownerExec({}))
    expect(noticeText(await preStep(ctx, {}, 1))).toBeUndefined()
    expect(stats).toEqual([])
  })

  it('passes the step through untouched when no fs service is mounted', async () => {
    const { ctx } = await noticeSetup({ withFs: false })
    const session = {}
    ctx.emit('fs/observed', target('notes.md'), present('v1'), ownerExec(session))
    const decision = await preStep(ctx, session, 1)
    expect(decision.kind === 'enter' && decision.messages).toHaveLength(1)
  })

  it('reported state is released on disposal (HMR safety)', async () => {
    const { ctx, fiber, disk } = await noticeSetup()
    const session = {}
    disk.set('notes.md', 'v2')
    ctx.emit('fs/observed', target('notes.md'), present('v1'), ownerExec(session))
    expect(noticeText(await preStep(ctx, session, 1))).toContain('- notes.md')
    await fiber.dispose()
    await ctx.plugin(FsPolicy)
    ctx.emit('fs/observed', target('notes.md'), present('v1'), ownerExec(session))
    expect(noticeText(await preStep(ctx, session, 1))).toContain('- notes.md')
  })
})
