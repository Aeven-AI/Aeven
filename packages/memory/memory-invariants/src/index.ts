/**
 * Host-plane provider of the confirmed-invariants document.
 *
 * One row in the Host composition owns the owner's invariants: it resolves where they live, enforces the
 * block's budget, and publishes {@link MemoryInvariants} for the two Consumers — the per-session block that
 * `memory-context` renders into the system prompt, and the management Remote behind Settings → Memory. Both
 * planes reach one instance and one budget, so a statement the management surface accepts is exactly what the
 * prompt assembles.
 *
 * @module @aeven/memory-invariants
 */
import { readdir, rm } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { InvariantStore, invariantsPath } from './invariants.ts'
import type {} from '@aeven/host-account-data'
import { AccountRecords } from '@aeven/sync'
import { brandString } from '@aeven/brand'
import type { Invariant, InvariantId, MemoryInvariants } from './types.ts'

export type * from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** The owner's confirmed invariants; present once this plugin is loaded. */
    memoryInvariants?: MemoryInvariants
  }
}

export const name = 'memory-invariants'

/** Reads the owner's document from disk; `ctx.sync` is optional and, where it runs, keeps it the same on every device. */
export const inject: string[] = []

/** Provider configuration. */
export interface Config {
  /** Absolute directory holding one document per owner. */
  root: string
  /**
   * Bound on the rendered content of one owner's block, framing and item lines included. It is paid for on every
   * request, so it stays bounded, and every write is refused rather than clipped when a statement would not fit.
   * The shipped default holds roughly twenty statements: the block is stable while the user leaves it alone, so it
   * sits in the cached prompt prefix, and it is the user's own floor rather than retrieved context.
   */
  maxChars: number
}

export const Config: z<Config> = z.object({
  root: z.string().min(1).required(),
  maxChars: z.natural().min(0).default(1500),
})

/**
 * Publish the invariants document.
 * @param ctx - Host context that receives the `memoryInvariants` service.
 * @param config - validated provider configuration.
 * @throws when the configured root is not an absolute directory.
 */
export function apply(ctx: Context, config: Config): void {
  if (!isAbsolute(config.root)) throw new Error(`memory-invariants root must be absolute: ${config.root}`)
  const store: InvariantStore = new InvariantStore(config.root, config.maxChars, (owner, ids) => {
    for (const id of ids) records.changed(owner, id)
  })
  // Every device of an account renders the same statements, so a fact confirmed on one reaches the requests of all.
  const records = new AccountRecords<Invariant>(ctx, {
    document: 'memory/facts',
    kind: 'facts',
    local: owner => new Map(store.read(owner).entries.map(entry => [entry.id, entry])),
    apply: (owner, id, entry) => { store.apply(owner, brandString<InvariantId>(id), entry) },
  })
  // Each account's statements are part of its data export, and go when a purged account is erased.
  ctx.inject(['accountData'], (scoped) => {
    scoped.effect(() => scoped.accountData.register({
      name: 'standing facts',
      owners: async () => (await readdir(config.root).catch(() => [] as string[]))
        .filter(file => file.endsWith('.json'))
        .map(file => decodeURIComponent(file.slice(0, -'.json'.length))),
      export: async (owner, out) => { await out.file('standing-facts.json', invariantsPath(config.root, owner)) },
      erase: async (owner) => { await rm(invariantsPath(config.root, owner), { force: true }) },
    }), 'memory-invariants: account data')
  })
  ctx.effect(() => ctx.provide('memoryInvariants', store), 'memory-invariants.service')
  ctx.logger(name).info('invariants ready (root=%s, maxChars=%d)', config.root, config.maxChars)
}
