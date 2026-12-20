/** A Git project: what one device commits, or leaves uncommitted, is on the others, and nobody's stash is touched. */
import { existsSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { expect } from 'vitest'
import { chat, edit, git, holds, openProject, page, publish, live, put, repository, run, same, say, shows, text, type App } from './actions.ts'
import { MY_DEVICES, onDevices, until, type Device, type Devices } from './devices.ts'

type Mine = Devices<keyof typeof MY_DEVICES>

/** A repository with one commit and one uncommitted change, opened on the mac, on every device. */
async function project({ all, mac }: Mine, name: string): Promise<{ app: App; id: string; folders: Record<string, string> }> {
  const root = join(mac.home, 'code', name)
  repository(root, { 'index.html': page('one'), 'notes.txt': 'notes one\n', 'old.txt': 'old\n', '.gitignore': 'node_modules\n' })
  const { id, folders } = await openProject(all, root, '.git/HEAD')
  const sessionId = await chat(mac, id)
  await say(mac, sessionId, 'start')
  await holds(all, sessionId, ['start'])
  return { app: { sessionId, path: 'index.html' }, id, folders }
}

/** Every device stands on the same commit and branch, with the same uncommitted files. */
async function sameState(folders: Record<string, string>, from: string): Promise<void> {
  const state = (folder: string): string => [git(folder, 'rev-parse', 'HEAD'), git(folder, 'branch', '--show-current'), git(folder, 'status', '--porcelain')].join('\n')
  await Promise.all(Object.entries(folders).map(([name, folder]) => until(`${name} stands where ${from} does`, () => {
    expect(state(folder)).toBe(state(folders[from]!))
    return true
  })))
}

/** Have Æven look at the project, as any message in it does; the work of other devices is joined before it answers. */
const look = async (device: Device, id: string): Promise<void> => { await say(device, await chat(device, id), 'look', run('git status --short')) }

onDevices('a Git project on every device', MY_DEVICES, {
  together: {
    'uncommitted work goes from device to device, and a publish straight after a change takes it': async (devices) => {
      const { all, cloud, mac, laptop } = devices
      const { app, folders } = await project(devices, 'travels')
      let before = 'one'
      for (const [device, next] of [[mac, 'two'], [laptop, 'three'], [cloud, 'four'], [mac, 'five']] as const) {
        await say(device, app.sessionId, next, edit(device, app.path, `<h1>${before}`, `<h1>${next}`))
        await shows(all, app, next)
        before = next
      }
      await say(mac, app.sessionId, 'six', edit(mac, app.path, '<h1>five', '<h1>six'))
      await publish(laptop, app)
      expect(await live(laptop, app)).toBe('six')
      expect(git(folders.laptop!, 'status', '--porcelain')).toBe(' M index.html')
    },
    'a commit, a new file, a deleted file, a renamed file and another branch reach every device': async (devices) => {
      const { cloud, mac, laptop } = devices
      const { app, id, folders } = await project(devices, 'history')
      await say(laptop, app.sessionId, 'commit', [...edit(laptop, app.path, '<h1>one', '<h1>two'), ...run('git add -A && git commit -qm second')])
      await look(mac, id)
      await sameState(folders, 'laptop')
      await say(mac, app.sessionId, 'new, deleted and renamed', run('printf new > new.txt && rm old.txt && git mv notes.txt renamed.txt'))
      await same(folders, 'new.txt', 'new')
      await same(folders, 'old.txt', undefined)
      await same(folders, 'renamed.txt', 'notes one\n')
      await same(folders, 'notes.txt', undefined)
      await say(cloud, app.sessionId, 'commit all', run('git add -A && git commit -qm third'))
      await sameState(folders, 'cloud')
      await say(mac, app.sessionId, 'branch', run('git switch -qc idea && printf idea > idea.txt'))
      await same(folders, 'idea.txt', 'idea')
      await sameState(folders, 'mac')
      await say(laptop, app.sessionId, 'commit the idea', run('git add -A && git commit -qm idea && git switch -q main'))
      await sameState(folders, 'laptop')
      await same(folders, 'idea.txt', undefined)
    },
    'a person\'s own stash stays as it was, on the device it was made on': async (devices) => {
      const { mac, laptop } = devices
      const { app, folders } = await project(devices, 'stash')
      put(join(folders.mac!, 'notes.txt'), 'put aside\n')
      git(folders.mac!, 'stash', 'push', '--quiet', '-m', 'mine')
      const mine = git(folders.mac!, 'stash', 'list')
      await say(laptop, app.sessionId, 'two', edit(laptop, app.path, '<h1>one', '<h1>two'))
      await same(folders, 'index.html', page('two'))
      put(join(folders.mac!, 'notes.txt'), 'changed by hand\n')
      await say(mac, app.sessionId, 'three', edit(mac, app.path, '<h1>two', '<h1>three'))
      await same(folders, 'index.html', page('three'))
      await same(folders, 'notes.txt', 'changed by hand\n')
      expect(git(folders.mac!, 'stash', 'list')).toBe(mine)
      expect(git(folders.mac!, 'stash', 'show', '-p', 'stash@{0}')).toContain('+put aside')
      await Promise.all(['laptop', 'cloud'].map(name => until(`no stashes on ${name}`, () => {
        expect(git(folders[name]!, 'stash', 'list')).toBe('')
        return true
      })))
    },
    'a file renamed by hand leaves no old copy behind': async (devices) => {
      const { mac, laptop } = devices
      const { id, folders } = await project(devices, 'renames')
      put(join(folders.mac!, 'draft/first name.md'), 'draft')
      await look(mac, id)
      await same(folders, 'draft/first name.md', 'draft')
      renameSync(join(folders.mac!, 'draft/first name.md'), join(folders.mac!, 'draft/second name.md'))
      await look(mac, id)
      await same(folders, 'draft/second name.md', 'draft')
      await same(folders, 'draft/first name.md', undefined)
      await look(laptop, id)
      await look(mac, id)
      for (const [name, folder] of Object.entries(folders)) expect(existsSync(join(folder, 'draft/first name.md')), `the old copy on ${name}`).toBe(false)
    },
  },
  alone: {
    'both computers have uncommitted work after they were apart, and both keep it': async (devices) => {
      const { all, mac, laptop } = devices
      const { app, id, folders } = await project(devices, 'apart')
      await say(mac, app.sessionId, 'two', edit(mac, app.path, '<h1>one', '<h1>two'))
      await same(folders, 'index.html', page('two'))
      await laptop.leaveNetwork()
      await say(laptop, await chat(laptop, id), 'notes', edit(laptop, 'notes.txt', 'notes one', 'notes laptop'))
      await say(mac, app.sessionId, 'three', edit(mac, app.path, '<h1>two', '<h1>three'))
      await laptop.joinNetwork()
      await until('a message on the mac joins both', async () => {
        await look(mac, id)
        expect([text(join(folders.mac!, 'notes.txt')), text(join(folders.mac!, 'index.html'))]).toEqual(['notes laptop\n', page('three')])
        return true
      })
      await same(folders, 'notes.txt', 'notes laptop\n')
      await same(folders, 'index.html', page('three'))
      await shows(all, app, 'three')
      // Bringing work in uses a stash entry and drops it after the files are there.
      await Promise.all(Object.entries(folders).map(([name, folder]) => until(`no stashes on ${name}`, () => {
        expect(git(folder, 'stash', 'list')).toBe('')
        return true
      })))
    },
  },
})
