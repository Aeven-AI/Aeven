import { describe, expect, it } from 'vitest'
import type { AccountStore } from './account-stores.ts'
import { checkAccountStores, checkDeviceCases, findAccountStores, scanRepository, type SyncSources } from './verify-account-sync.ts'

const FILE = 'packages/host/notes/src/index.ts'
const ids = (text: string, file = FILE): string[] => findAccountStores(file, text).map(store => store.id)

const sources = (client: string): SyncSources => ({
  host: new Map([[FILE, "const DOCUMENT = 'notes'"]]),
  client: new Map([['packages/client/ui-notes/src/client/index.ts', client]]),
  forwarded: new Set(['sync/changed']),
})
const notes: AccountStore = { devices: { document: 'notes' }, pages: { event: 'sync/changed', kind: 'notes' } }
const LISTENS = "ctx.remote.$on('sync/changed', (_owner, kind) => { if (kind === 'notes') read() })"
const found = findAccountStores(FILE, "defineDomain({ name: 'notes', version: 0, tables: {} })")

describe('finding account stores', () => {
  it('finds each way a plugin keeps something for an account', () => {
    expect(ids(`
      const DOCUMENT = 'notes'
      export const spec = defineDomain({ name: 'notes', version: 0, tables: {} })
      scoped.accountData.register({ name: 'notes', export, erase })
      const records = new AccountRecords<Note>(ctx, { document: 'notes/records', kind: 'notes', local, apply })
      const handle = await this.ctx.sync.openDocument(owner, DOCUMENT)
      await ctx.fileSync.share({ id, owner, path })
      const file = join(root, encodeURIComponent(owner))
    `)).toEqual([
      'packages/host/notes: domain notes', 'packages/host/notes: account data notes', 'packages/host/notes: document notes/records',
      'packages/host/notes: document notes', 'packages/host/notes: shared folder', 'packages/host/notes: files by account',
    ])
  })

  it('leaves out the packages that provide synchronization', () => {
    expect(ids('sync.openDocument(owner, name)', 'packages/sync/sync/src/records.ts')).toEqual([])
  })
})

describe('checking descriptions', () => {
  const problems = (stores: Record<string, AccountStore>, client = LISTENS) => checkAccountStores(found, stores, sources(client))

  it('accepts a store whose document is opened and whose event a page listens to', () => {
    expect(problems({ 'packages/host/notes: domain notes': notes })).toEqual([])
  })

  it('rejects a store nobody described', () => {
    expect(problems({})).toEqual([expect.stringContaining('does not describe: "packages/host/notes: domain notes"')])
  })

  it('rejects a synchronized store no open page hears about', () => {
    expect(problems({ 'packages/host/notes: domain notes': notes }, '')).toEqual([expect.stringContaining('which no page listens to')])
  })

  it('rejects an event the Host does not send to pages', () => {
    expect(problems({ 'packages/host/notes: domain notes': { ...notes, pages: { event: 'notes/changed' } } }, "'notes/changed'"))
      .toEqual([expect.stringContaining('does not forward')])
  })

  it('rejects a document no source opens, and a description left behind', () => {
    expect(problems({
      'packages/host/notes: domain notes': { ...notes, devices: { document: 'gone' } },
      'packages/host/gone: domain gone': notes,
    })).toEqual([expect.stringContaining('which no source opens'), expect.stringContaining('no longer in source')])
  })
})

describe('the device test has a case for each synced document', () => {
  const stores = { 'packages/host/notes: domain notes': notes }
  const read = (file: string): string | undefined => file.endsWith('notes.devices.ts') ? "'a note reaches the phone': async () => {}" : undefined

  it('accepts a scenario that exists', () => {
    expect(checkDeviceCases(stores, { notes: { file: 'notes.devices.ts', scenario: 'a note reaches the phone' } }, read)).toEqual([])
  })

  it('rejects a document without a case', () => {
    expect(checkDeviceCases(stores, {}, read)).toEqual([expect.stringContaining('the synced document "notes" has no case')])
  })

  it('rejects a case whose scenario, spec, or document is gone', () => {
    expect(checkDeviceCases(stores, {
      notes: { file: 'notes.devices.ts', scenario: 'a note reaches the laptop' },
      gone: { spec: 'packages/host/gone/tests/gone.spec.ts', because: 'no device can' },
    }, read)).toEqual([
      expect.stringContaining('which notes.devices.ts does not have'), expect.stringContaining('which no store names'),
      expect.stringContaining('which does not exist'),
    ])
  })
})

// Parses every package's source, which a busy machine does not finish within the default limit.
it('describes every store in this repository', () => {
  expect(scanRepository()).toEqual([])
}, 60_000)
