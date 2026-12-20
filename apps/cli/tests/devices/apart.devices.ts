/** A device that crashes, is switched off, or has sync turned off: nothing is lost and nothing happens twice. */
import { randomBytes } from 'node:crypto'
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { expect } from 'vitest'
import { arrived, change, chat, events, holds, make, page, projectFolders, publish, publishedAs, open, put, repository, row, run, same, say, send, shows, sidebar, text } from './actions.ts'
import { MY_DEVICES, onDevices, until } from './devices.ts'

/** Files of about the size of a small web project with pictures. */
const bundle = (files: number, bytes: number): Record<string, string> =>
  Object.fromEntries(Array.from({ length: files }, (_, index) => [`picture-${String(index)}.txt`, randomBytes(bytes / 2).toString('hex')]))

onDevices('a device that crashes, is off, or has sync turned off', MY_DEVICES, {
  alone: {
    'a computer that crashes halfway through an answer keeps what it did, once': async ({ all, mac, laptop }) => {
      const id = await chat(mac)
      await say(mac, id, 'before')
      await holds(all, id, ['before'])
      const count = join(mac.temporary, 'steps.txt')
      const never = join(mac.temporary, 'never')
      await send(mac, id, 'halfway', [...run(`echo step >> '${count}'`), ...run(`until [ -e '${never}' ]; do sleep 0.05; done`)])
      await until('the laptop sees the second step', async () => (await events(laptop, id)).filter(event => event.type === 'tool/call').length === 2)
      await mac.crash()
      await mac.switchOn()
      await say(laptop, id, 'after the crash')
      await holds(all, id, ['before', 'halfway', 'after the crash'])
      expect(text(count), 'the finished step ran once').toBe('step\n')
    },
    'a computer that crashes while files arrive gets all of them, each once': async ({ all, mac, laptop }) => {
      await shows(all, await make(mac, 'opener', 'one'), 'one')
      const files = bundle(150, 400_000)
      for (const [file, value] of Object.entries(files)) put(join(mac.folder, 'chats/many', file), value)
      const arrived = (): number => {
        const folder = join(laptop.folder, 'chats/many')
        return existsSync(folder) ? readdirSync(folder).filter(file => file.startsWith('picture-')).length : 0
      }
      await until('some files are on the laptop', () => arrived() > 0)
      await laptop.crash()
      expect(arrived(), 'files on the laptop when it crashed').toBeLessThan(150)
      await laptop.switchOn()
      const folders = { mac: mac.folder, laptop: laptop.folder }
      await Promise.all(Object.entries(files).map(([file, value]) => same(folders, `chats/many/${file}`, value)))
      expect(readdirSync(join(laptop.folder, 'chats/many')).length).toBe(150)
    },
    'a computer that crashes while it receives a Git project takes it up again': async ({ mac, laptop }) => {
      const root = join(mac.home, 'code', 'heavy')
      repository(root, { 'index.html': page('one'), ...bundle(60, 1_000_000) })
      const { workspace } = await mac.call<{ workspace: { workspaceId: string } }>('workspace/create', { request: { path: root } })
      await until('the laptop lists the project', async () => {
        return (await sidebar(laptop)).items.some(item => item.workspaceId === workspace.workspaceId)
      })
      await laptop.crash()
      await laptop.switchOn()
      const folders = await projectFolders([mac, laptop], workspace.workspaceId, '.git/HEAD')
      await same(folders, 'index.html', page('one'))
      await same(folders, 'picture-59.txt', text(join(root, 'picture-59.txt')))
    },
    'both computers are off, the phone goes on, and they catch up': async ({ all, cloud, mac, laptop }) => {
      const app = await make(mac, 'alone', 'one')
      await shows(all, app, 'one')
      await arrived(all, app, 'one')
      await Promise.all([mac.switchOff(), laptop.switchOff()])
      await shows([cloud], app, 'one')
      await change(cloud, app, 'one', 'two')
      await publish(cloud, app)
      const { name } = await open(cloud, app)
      await Promise.all([mac.switchOn(), laptop.switchOn()])
      await shows(all, app, 'two')
      await publishedAs(all, app, name)
    },
    'the same app changed on two computers that were apart ends up the same everywhere, with both messages': async ({ all, mac, laptop }) => {
      const app = await make(mac, 'both', 'one')
      const other = await make(mac, 'other', 'one')
      await shows(all, app, 'one')
      await shows(all, other, 'one')
      await arrived(all, app, 'one')
      await arrived(all, other, 'one')
      await laptop.leaveNetwork()
      await change(laptop, other, 'one', 'two')
      await change(mac, app, 'one', 'from the mac')
      await change(laptop, app, 'one', 'from the laptop')
      await laptop.joinNetwork()
      await shows(all, other, 'two')
      await shows(all, app, 'from the laptop')
    },
    'sync is turned off on a computer, both sides go on, and it is turned on again': async ({ all, mac, laptop }) => {
      const app = await make(mac, 'switch', 'one')
      await shows(all, app, 'one')
      await arrived(all, app, 'one')
      await laptop.call('sync/setEnabled', { enabled: false })
      await change(laptop, app, 'one', 'two')
      const own = await make(laptop, 'private', 'one')
      const elsewhere = await chat(mac)
      await say(mac, elsewhere, 'meanwhile on the mac')
      expect(await row(mac, own.sessionId), 'a chat made with sync off leaves the computer').toBeUndefined()
      await laptop.call('sync/setEnabled', { enabled: true })
      await laptop.online()
      await shows(all, app, 'two')
      await shows(all, own, 'one')
      await holds(all, app.sessionId, ['make switch', 'one to two'])
      await holds(all, elsewhere, ['meanwhile on the mac'])
    },
  },
})
