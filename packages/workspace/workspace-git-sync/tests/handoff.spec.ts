/**
 * The handoff wait before a turn: a checkpoint is awaited only while the device that published it is connected, an
 * offline device's checkpoint costs the turn no wait, and a wait that ran out is not repeated.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { FileSyncFolder, FileSyncFolderStatus, FileSyncPeerId } from '@aeven/file-sync'
import type { DeviceId } from '@aeven/sync-vault'
import type { WorkspaceId } from '@aeven/workspace'
import { brandString } from '@aeven/brand'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import type { Git } from '../src/git.ts'
import { repositoryUnit } from '../src/nested.ts'
import { WorkState, type Checkpoint } from '../src/work-state.ts'

const WAIT_MS = 300
const workspace = brandString<WorkspaceId>('11111111-1111-4111-8111-111111111111')
const publisher = brandString<FileSyncPeerId>('PUBLISHER-PEER')
const syncing: FileSyncFolderStatus = { state: 'syncing', globalBytes: 1, globalFiles: 1, needBytes: 1, needFiles: 1, failedFiles: 0 }
const checkpoint: Checkpoint = {
  device: 'desktop',
  peer: publisher,
  folder: '22222222-2222-4222-8222-222222222222',
  id: 'a'.repeat(64),
  head: 'b'.repeat(40),
  branch: 'main',
  at: 1,
  work: true,
}

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

/** A work state whose only checkpoint comes from another device and never arrives. */
function fixture(connected: { value: boolean }) {
  const root = mkdtempSync(join(tmpdir(), 'avn-handoff-'))
  roots.push(root)
  const shared: FileSyncFolder[] = []
  const warnings: string[] = []
  const fileSync = {
    connected: (peer: FileSyncPeerId) => Promise.resolve(peer === publisher && connected.value),
    share: (folder: FileSyncFolder) => {
      shared.push(folder)
      return Promise.resolve()
    },
    status: () => syncing,
  }
  const ctx = {
    get: (name: string) => name === 'fileSync' ? fileSync : undefined,
    on: () => () => {},
    logger: () => ({ warn: (message: string) => { warnings.push(message) } }),
  } as unknown as Context
  const doc = new Y.Doc()
  const publish = (value: Checkpoint): void => { doc.getMap<Checkpoint>('checkpoints').set(`${workspace}/desktop`, value) }
  publish(checkpoint)
  const account = { device: brandString<DeviceId>('cloud'), document: { doc } }
  const state = new WorkState(ctx, {} as Git, {
    transferRoot: () => join(root, 'transfer'),
    confined: false,
    checkpointMaxBytes: 1024,
    checkpointFileConcurrency: 4,
    checkpointSkip: [],
    checkpointDebounceMs: 0,
    handoffWaitMs: WAIT_MS,
    // Longer than the wait, so these cases run the wait to its end.
    handoffStallMs: WAIT_MS * 10,
    stateFile: join(root, 'applied.json'),
  }, () => Promise.resolve(account as never))
  const apply = async (): Promise<number> => {
    const started = Date.now()
    await state.apply('owner', repositoryUnit(workspace), join(root, 'tree'), new AbortController().signal)
    return Date.now() - started
  }
  return { apply, publish, shared, warnings }
}

describe('handoff wait', () => {
  it('does not wait for a checkpoint whose publishing device is not connected', async () => {
    const { apply, shared, warnings } = fixture({ value: false })
    expect(await apply()).toBeLessThan(WAIT_MS)
    // The folder is still shared, so the checkpoint arrives once that device connects.
    expect(shared.map(folder => folder.peers)).toEqual([[publisher]])
    expect(warnings).toEqual([])
  })

  it('waits for a connected device up to handoffWaitMs, then runs later turns without waiting', async () => {
    const { apply, warnings } = fixture({ value: true })
    expect(await apply()).toBeGreaterThanOrEqual(WAIT_MS - 20)
    expect(warnings).toHaveLength(1)
    expect(await apply()).toBeLessThan(WAIT_MS)
    expect(warnings).toHaveLength(1)
  })

  it('ends once the device publishes again, for a checkpoint that then never arrives', async () => {
    const { apply, publish, shared, warnings } = fixture({ value: true })
    const applied = apply()
    await expect.poll(() => shared.length).toBe(1)
    publish({ ...checkpoint, id: 'c'.repeat(64), seen: {} })
    expect(await applied).toBeLessThan(WAIT_MS - 20)
    expect(warnings).toEqual([])
  })

  it('waits on the turn after an offline publishing device connects', async () => {
    const connected = { value: false }
    const { apply, warnings } = fixture(connected)
    expect(await apply()).toBeLessThan(WAIT_MS)
    connected.value = true
    expect(await apply()).toBeGreaterThanOrEqual(WAIT_MS - 20)
    expect(warnings).toHaveLength(1)
  })
})
