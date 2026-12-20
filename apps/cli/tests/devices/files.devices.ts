/** Files a person changes by hand: in the Æven folder, in a project inside it, and while one device is off. */
import { readdirSync, renameSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { expect } from 'vitest'
import { chat, edit, live, make, openProject, page, publish, put, same, say, shows, text, type App } from './actions.ts'
import { MY_DEVICES, onDevices, until, type Device } from './devices.ts'

/** The Æven folder of every device, by device name. */
const foldersOf = (devices: readonly Device[]): Record<string, string> =>
  Object.fromEntries(devices.map(device => [device.name, device.folder]))

/** Create, change, rename and delete one file by hand on one device; every device follows each step. */
async function byHand(folders: Record<string, string>, from: string, folder: string): Promise<void> {
  const file = `${folder}/${from}.txt`
  const renamed = `${folder}/${from}-renamed.txt`
  const here = folders[from]!
  put(join(here, file), 'one')
  await same(folders, file, 'one')
  put(join(here, file), 'two, and longer')
  await same(folders, file, 'two, and longer')
  renameSync(join(here, file), join(here, renamed))
  await same(folders, renamed, 'two, and longer')
  await same(folders, file, undefined)
  rmSync(join(here, renamed))
  await same(folders, renamed, undefined)
}

/** No device keeps a second copy of a file beside the first. */
function noConflicts(folders: Record<string, string>): void {
  for (const [name, folder] of Object.entries(folders)) {
    const copies = readdirSync(folder, { recursive: true }).map(String).filter(file => file.includes('sync-conflict') && !file.includes('.stversions'))
    expect(copies, `conflict copies on ${name}`).toEqual([])
  }
}

onDevices('files on every device', MY_DEVICES, {
  together: {
    'files in the Æven folder are created, changed, renamed and deleted by hand on each device': async ({ all, mac }) => {
      // The folder is shared once Æven made something in it.
      await shows(all, await make(mac, 'opener', 'one'), 'one')
      const folders = foldersOf(all)
      await Promise.all(all.map(device => byHand(folders, device.name, 'chats/by hand')))
      noConflicts(folders)
    },
    'files of a project inside the Æven folder are changed by hand on each device and by Æven': async ({ all, cloud, mac, laptop }) => {
      put(join(mac.folder, 'chats/Bite/index.html'), page('one'))
      const { id, folders } = await openProject(all, join(mac.folder, 'chats/Bite'), 'index.html')
      await Promise.all(all.map(device => byHand(folders, device.name, 'notes')))
      const app: App = { sessionId: await chat(mac, id), path: 'index.html' }
      await say(mac, app.sessionId, 'two', edit(mac, app.path, '<h1>one', '<h1>two'))
      await same(folders, 'index.html', page('two'))
      await shows(all, app, 'two')
      // Changed by hand right after a turn, and the next turn on another device works on that change.
      put(join(folders.laptop!, 'index.html'), page('three'))
      await shows([cloud], app, 'three')
      await say(cloud, app.sessionId, 'four', edit(cloud, app.path, '<h1>three', '<h1>four'))
      await same(folders, 'index.html', page('four'))
      await say(laptop, app.sessionId, 'five', edit(laptop, app.path, '<h1>four', '<h1>five'))
      await publish(cloud, app)
      expect(await live(cloud, app), 'a publish straight after a change on another device').toBe('five')
      noConflicts(folders)
    },
    'a file saved in the Files pane of one device is what another publishes': async ({ all, mac, laptop }) => {
      const app = await make(mac, 'pane', 'one')
      await shows(all, app, 'one')
      const document = await laptop.call<{ text: string; version: string }>('workspaceFiles/open', { ...app })
      await laptop.call('workspaceFiles/write', { ...app, text: document.text.replace('<h1>one', '<h1>two'), base: document.version })
      // The laptop says at once that it holds a later file; whoever walks to the other computer comes after that left.
      await until('the laptop has sent that it saved', async () => {
        expect((await laptop.call<{ pending: number }>('sync/status')).pending).toBe(0)
        return true
      })
      await publish(mac, app)
      expect(await live(mac, app)).toBe('two')
      await shows(all, app, 'two')
    },
  },
  alone: {
    'files changed on both computers while one is off are all there after it is on again': async ({ all, mac, laptop }) => {
      const folders = foldersOf(all)
      put(join(mac.folder, 'chats/apart/changed on the laptop.txt'), 'one')
      put(join(mac.folder, 'chats/apart/deleted on the mac.txt'), 'one')
      put(join(mac.folder, 'chats/apart/changed on both.txt'), 'one')
      for (const name of ['changed on the laptop', 'deleted on the mac', 'changed on both']) await same(folders, `chats/apart/${name}.txt`, 'one')
      await laptop.switchOff()
      put(join(mac.folder, 'chats/apart/made on the mac.txt'), 'mac')
      put(join(laptop.folder, 'chats/apart/made on the laptop.txt'), 'laptop')
      put(join(laptop.folder, 'chats/apart/changed on the laptop.txt'), 'two, on the laptop')
      rmSync(join(mac.folder, 'chats/apart/deleted on the mac.txt'))
      put(join(laptop.folder, 'chats/apart/changed on both.txt'), 'first, on the laptop')
      put(join(mac.folder, 'chats/apart/changed on both.txt'), 'later, on the mac')
      await laptop.switchOn()
      await same(folders, 'chats/apart/made on the mac.txt', 'mac')
      await same(folders, 'chats/apart/made on the laptop.txt', 'laptop')
      await same(folders, 'chats/apart/changed on the laptop.txt', 'two, on the laptop')
      await same(folders, 'chats/apart/deleted on the mac.txt', undefined)
      await until('every device holds one and the same version of the file changed on both', () => {
        const versions = new Set(Object.values(folders).map(folder => text(join(folder, 'chats/apart/changed on both.txt'))))
        expect([...versions]).toEqual(['later, on the mac'])
        return true
      })
    },
  },
})
