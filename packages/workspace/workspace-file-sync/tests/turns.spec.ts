/**
 * Two devices of one account share a folder and a conversation. The conversation and the turns document arrive at
 * once, the files when the transport delivers them: the device that continues waits for the files in between.
 */
import type { Context } from '@deepseek-ai/cordis'
import { describe, expect, it } from 'vitest'
import { applyUpdate, Doc, encodeStateAsUpdate } from 'yjs'
import type { FileSyncMark, FileSyncPeerId } from '@aeven/file-sync'
import type { SessionId } from '@aeven/session'
import { TurnFiles } from '../src/turns.ts'

const WAIT_MS = 400
const chat = 'session-1' as SessionId
const never = new AbortController().signal

/** One device: its folder's files with the versions it holds, and its copy of the turns document. */
class Device {
  readonly files = new Map<string, Record<string, number>>()
  readonly doc = new Doc()
  readonly others: Device[] = []
  online = true
  readonly turns: TurnFiles

  constructor(readonly peer: string, options: { turnsKept?: number } = {}) {
    const ctx = {
      fileSync: {
        peerId: () => Promise.resolve(peer as FileSyncPeerId),
        folderAt: (path: string) => path === '/aeven' || path.startsWith('/aeven/')
          ? { id: 'folder', owner: 'account', relative: path.slice('/aeven/'.length) }
          : undefined,
        mark: (_id: string, _paths: readonly string[], since: number): Promise<FileSyncMark> => Promise.resolve({
          peer: peer as FileSyncPeerId, sequence: this.files.size,
          files: Object.fromEntries([...this.files].filter(([, version]) => (version[peer] ?? 0) >= since)),
        }),
        holds: (_id: string, mark: FileSyncMark) => Promise.resolve(Object.entries(mark.files ?? {})
          .every(([path, version]) => Object.entries(version).every(([by, count]) => (this.files.get(path)?.[by] ?? 0) >= count))),
        reachable: () => Promise.resolve(this.others.some(other => other.online)),
        connected: (other: string) => Promise.resolve(this.others.some(device => device.peer === other && device.online)),
      },
    } as unknown as Context
    this.turns = new TurnFiles(ctx, { turnWaitMs: WAIT_MS, readPollMs: 5, turnsKept: 200, ...options })
    this.doc.on('update', (update: Uint8Array, origin: unknown) => {
      if (origin !== 'remote') for (const other of this.others) applyUpdate(other.doc, update, 'remote')
    })
  }

  async open(): Promise<void> {
    await this.turns.attach('account', { doc: this.doc, close: () => {} })
  }

  write(path: string): void {
    this.files.set(path, { ...this.files.get(path), [this.peer]: Date.now() })
  }

  /** The transport brings everything this device holds to another. */
  deliver(to: Device): void {
    for (const [path, version] of this.files) to.files.set(path, { ...to.files.get(path), ...version })
  }
}

async function pair(): Promise<[Device, Device]> {
  const mac = new Device('mac'), laptop = new Device('laptop')
  mac.others.push(laptop)
  laptop.others.push(mac)
  await Promise.all([mac.open(), laptop.open()])
  return [mac, laptop]
}

const entry = (device: Device, session: string = chat) => device.doc.getMap<{ peer: string; running?: true }>('turns').get(session)

describe('the files a conversation\'s last turn left', () => {
  it('holds the next device back until they arrived', async () => {
    const [mac, laptop] = await pair()
    await mac.turns.began(chat, '/aeven/chats')
    mac.write('chats/app.html')
    await mac.turns.ended(chat)
    let here = false
    setTimeout(() => {
      mac.deliver(laptop)
      here = true
    }, 60)
    expect(await laptop.turns.missing(chat, never)).toBeUndefined()
    expect(here).toBe(true)
  })

  it('waits from the moment the turn runs, before its files are listed', async () => {
    const [mac, laptop] = await pair()
    await mac.turns.began(chat, '/aeven/chats')
    await expect.poll(() => entry(laptop)?.running).toBe(true)
    let ended = false
    setTimeout(() => {
      mac.write('chats/app.html')
      mac.deliver(laptop)
      ended = true
      void mac.turns.ended(chat)
    }, 60)
    expect(await laptop.turns.missing(chat, never)).toBeUndefined()
    expect(ended).toBe(true)
  })

  it('leaves the entry of a device that changed files while this one listed its own', async () => {
    const [mac, laptop] = await pair()
    await mac.turns.began(chat, '/aeven/chats')
    mac.write('chats/app.html')
    const listed = mac.turns.ended(chat)
    await laptop.turns.began(chat, '/aeven/chats')
    await listed
    expect(entry(mac)).toMatchObject({ peer: 'laptop', running: true })
    laptop.write('chats/app.html')
    await laptop.turns.ended(chat)
    expect(await mac.turns.missing(chat, never)).toBe('laptop')
  })

  it('covers a file written before the change was stated', async () => {
    const [mac, laptop] = await pair()
    const at = Date.now()
    mac.write('chats/app.html')
    await new Promise(resolve => setTimeout(resolve, 5))
    await mac.turns.began(chat, '/aeven/chats', at)
    expect(entry(laptop)?.running).toBe(true)
    await mac.turns.ended(chat)
    expect(await laptop.turns.missing(chat, never)).toBe('mac')
  })

  it('names the device whose files did not come, and waits for them only once', async () => {
    const [mac, laptop] = await pair()
    await mac.turns.began(chat, '/aeven/chats')
    mac.write('chats/app.html')
    await mac.turns.ended(chat)
    expect(await laptop.turns.missing(chat, never)).toBe('mac')
    const started = Date.now()
    expect(await laptop.turns.missing(chat, never)).toBe('mac')
    expect(Date.now() - started).toBeLessThan(WAIT_MS / 2)
  })

  it('names a device that is off at once when no device can bring its files', async () => {
    const [mac, laptop] = await pair()
    await mac.turns.began(chat, '/aeven/chats')
    mac.write('chats/app.html')
    await mac.turns.ended(chat)
    mac.online = false
    const started = Date.now()
    expect(await laptop.turns.missing(chat, never)).toBe('mac')
    expect(Date.now() - started).toBeLessThan(WAIT_MS / 2)
  })

  it('waits for a device that comes back after it was found off', async () => {
    const [mac, laptop] = await pair()
    await mac.turns.began(chat, '/aeven/chats')
    mac.write('chats/app.html')
    await mac.turns.ended(chat)
    mac.online = false
    expect(await laptop.turns.missing(chat, never)).toBe('mac')
    mac.online = true
    setTimeout(() => { mac.deliver(laptop) }, 60)
    expect(await laptop.turns.missing(chat, never)).toBeUndefined()
  })

  it('waits again for a device that connects after a wait on the others ran out', async () => {
    const [mac, laptop] = await pair()
    laptop.others.push(new Device('cloud'))
    await mac.turns.began(chat, '/aeven/chats')
    mac.write('chats/app.html')
    await mac.turns.ended(chat)
    mac.online = false
    expect(await laptop.turns.missing(chat, never)).toBe('mac')
    mac.online = true
    setTimeout(() => { mac.deliver(laptop) }, 60)
    expect(await laptop.turns.missing(chat, never)).toBeUndefined()
  })

  it('accepts the files from any device, so one that is off holds nothing back', async () => {
    const [mac, laptop] = await pair()
    await mac.turns.began(chat, '/aeven/chats')
    mac.write('chats/app.html')
    await mac.turns.ended(chat)
    mac.deliver(laptop)
    mac.online = false
    expect(await laptop.turns.missing(chat, never)).toBeUndefined()
  })

  it('keeps what an earlier device left when the next turn changes another file', async () => {
    const [mac, laptop] = await pair()
    const cloud = new Device('cloud')
    for (const device of [mac, laptop]) device.others.push(cloud)
    cloud.others.push(mac, laptop)
    await cloud.open()
    await mac.turns.began(chat, '/aeven/chats')
    mac.write('chats/one.html')
    await mac.turns.ended(chat)
    mac.deliver(laptop)
    await laptop.turns.began(chat, '/aeven/chats')
    laptop.write('chats/two.html')
    await laptop.turns.ended(chat)
    cloud.files.set('chats/two.html', { ...laptop.files.get('chats/two.html') })
    expect(await cloud.turns.missing(chat, never)).toBe('laptop')
  })

  it('lists a turn the device was switched off in when it starts again', async () => {
    const [mac, laptop] = await pair()
    await mac.turns.began(chat, '/aeven/chats')
    await expect.poll(() => entry(laptop)?.running).toBe(true)
    mac.write('chats/app.html')
    const restarted = new Device('mac')
    applyUpdate(restarted.doc, encodeStateAsUpdate(mac.doc))
    mac.deliver(restarted)
    restarted.others.push(laptop)
    await restarted.open()
    expect(entry(laptop)?.running).toBeUndefined()
    expect(await laptop.turns.missing(chat, never)).toBe('mac')
  })

  it('is nothing for a directory no folder sync carries, and is forgotten with the conversation', async () => {
    const [mac, laptop] = await pair()
    await mac.turns.began(chat, '/elsewhere')
    await mac.turns.ended(chat)
    expect(entry(laptop)).toBeUndefined()
    await mac.turns.began(chat, '/aeven/chats')
    mac.write('chats/app.html')
    await mac.turns.ended(chat)
    expect(entry(laptop)).toBeDefined()
    laptop.turns.erased(chat)
    expect(entry(mac)).toBeUndefined()
  })

  it('keeps the conversations whose turns ended last', async () => {
    const mac = new Device('mac', { turnsKept: 2 })
    await mac.open()
    for (const name of ['a', 'b', 'c']) {
      await mac.turns.began(name as SessionId, '/aeven/chats')
      await new Promise(resolve => setTimeout(resolve, 2))
      await mac.turns.ended(name as SessionId)
    }
    expect([...mac.doc.getMap('turns').keys()].sort()).toEqual(['b', 'c'])
  })
})
