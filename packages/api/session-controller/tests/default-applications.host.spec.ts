/**
 * The saved default applications, over the real storage hub, domain layer and JSON backend: a listing saves its
 * extension's default, the index page carries the saved set where the Host opens files on a desktop, a listing with
 * no default forgets it, and the set survives a restart of the Host.
 */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import type { IndexInjection } from '@aeven/host-webserver'
import Storage from '@aeven/storage'
import * as StorageDomain from '@aeven/storage-domain'
import * as StorageJson from '@aeven/storage-json'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_APPLICATIONS_GLOBAL, DefaultApplications, OPENS_PATHS_GLOBAL } from '../src/default-applications.ts'

const BRAVE = { id: 'com.brave.Browser', name: 'Brave Browser', default: true, icon: 'data:image/png;base64,AA==' }
const SAFARI = { id: 'com.apple.Safari', name: 'Safari', default: false, icon: null }

const roots: string[] = []
const contexts: Context[] = []
afterEach(async () => {
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

/** A Host whose storage lives in `root`, with the saved set mounted on it. */
async function host(root: string, shown = true): Promise<{ ctx: Context; saved: DefaultApplications }> {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(Storage)
  await ctx.plugin(StorageJson, { root })
  await ctx.plugin(StorageDomain, { backend: 'json' })
  let ready = false
  const saved = new DefaultApplications(ctx, () => !ready || shown)
  // The domain opens asynchronously once the storage domain is injected; the page carries the set from then on.
  await vi.waitFor(() => { expect(injected(ctx)).toHaveLength(2) })
  ready = true
  return { ctx, saved }
}

/** The rows the index page would carry. */
function injected(ctx: Context): IndexInjection[] {
  const table: IndexInjection[] = []
  ctx.emit('webserver/index-inject', table)
  return table
}

async function scratch(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'avn-default-applications-'))
  roots.push(root)
  return root
}

/** The page's record that this Host opens paths on a desktop. */
const OPENS: IndexInjection = { kind: 'global', name: OPENS_PATHS_GLOBAL, value: true }

describe('saved default applications', () => {
  it('carries the default of a listed file\'s extension into the index page', async () => {
    const { ctx, saved } = await host(await scratch())
    await saved.remember('/w/site/Index.HTML', [SAFARI, BRAVE])
    expect(injected(ctx)).toEqual([OPENS, {
      kind: 'global',
      name: DEFAULT_APPLICATIONS_GLOBAL,
      value: { html: { id: BRAVE.id, name: BRAVE.name, icon: BRAVE.icon } },
    }])
  })

  it('forgets an extension whose listing names no default, and saves nothing for a file without an extension', async () => {
    const { ctx, saved } = await host(await scratch())
    await saved.remember('/w/a.html', [BRAVE])
    await saved.remember('/w/b.html', [SAFARI])
    await saved.remember('/w/Makefile', [BRAVE])
    expect(injected(ctx)).toEqual([OPENS, { kind: 'global', name: DEFAULT_APPLICATIONS_GLOBAL, value: {} }])
  })

  it('carries only that it opens no paths on a Host without a desktop', async () => {
    const { ctx, saved } = await host(await scratch(), false)
    await saved.remember('/w/a.html', [BRAVE])
    expect(injected(ctx)).toEqual([{ ...OPENS, value: false }])
  })

  it('keeps the saved set across a restart of the Host', async () => {
    const root = await scratch()
    const first = await host(root)
    await first.saved.remember('/w/a.html', [BRAVE])
    await first.ctx.fiber.dispose()
    contexts.splice(contexts.indexOf(first.ctx), 1)
    const { ctx } = await host(root)
    expect(injected(ctx)[1]).toMatchObject({ value: { html: { id: BRAVE.id } } })
  })
})
