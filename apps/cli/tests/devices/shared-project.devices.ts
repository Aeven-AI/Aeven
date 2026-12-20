/** A project two people work on: each sees the other's chats, files and apps on their own devices. */
import { join } from 'node:path'
import { expect } from 'vitest'
import { chat, edit, events, holds, live, open, openProject, page, projectFolders, publish, publishedAs, put, same, say, send, shows, sidebar, typed, type App } from './actions.ts'
import { onDevices, until, type Device } from './devices.ts'

/** Call a project method, which answers with a code when it refuses. */
const people = async <T>(device: Device, method: string, request?: object): Promise<T> =>
  await device.call<T>(`projectOffer/${method}`, request === undefined ? {} : { request })

onDevices('a project two people share', { mac: { kind: 'desktop' }, cloud: { kind: 'cloud' }, theirs: { kind: 'desktop', person: 'friend' } }, {
  alone: {
    'a member sees the chat, the files and the app, and the owner sees what the member changes': async ({ mac, cloud, theirs }) => {
      const root = join(mac.folder, 'chats/Bakery')
      put(join(root, 'index.html'), page('one'))
      const mine = [mac, cloud]
      const { id } = await openProject(mine, root, 'index.html')
      const before: App = { sessionId: await chat(mac, id), path: 'index.html' }
      await say(mac, before.sessionId, 'hello', edit(mac, before.path, '<h1>one', '<h1>two'))
      await shows(mine, before, 'two')
      const ownChat = await chat(mac, id)
      await say(mac, ownChat, 'only for me')
      const { projectId } = await people<{ projectId: string }>(mac, 'share', { workspaceId: id })
      // A chat from before the project was shared stays its person's until they share it, which gives it a new id.
      const { sessionId } = await people<{ sessionId: string }>(mac, 'shareChat', { sessionId: before.sessionId, title: 'Bakery' })
      const app: App = { sessionId, path: 'index.html' }
      await people(mac, 'invite', { projectId, email: theirs.person.email, role: 'member' })
      const offerId = await until('the invitation arrives', async () => {
        const { items } = await people<{ items: { offerId?: string }[] }>(theirs, 'notifications')
        return items.find(item => item.offerId !== undefined)?.offerId
      })
      await until('the member joins', async () => await people(theirs, 'accept', { offerId }) !== undefined)
      const theirProject = await until('the member has the project', async () => {
        await Promise.all([people(mac, 'projects'), people(cloud, 'projects')])
        const { projects } = await people<{ projects: { projectId: string; linkedWorkspaceId: string | null }[] }>(theirs, 'projects')
        return projects.find(project => project.projectId === projectId)?.linkedWorkspaceId ?? undefined
      })
      const folders = { ...await projectFolders(mine, id, 'index.html'), ...await projectFolders([theirs], theirProject, 'index.html') }
      await same(folders, 'index.html', page('two'))
      const everyone = [mac, cloud, theirs]
      await until('the member sees the chat in the project', async () =>
        (await sidebar(theirs)).items.find(item => item.workspaceId === theirProject)?.sessionIds.includes(app.sessionId))
      await holds(everyone, app.sessionId, ['hello'])
      await shows(everyone, app, 'two')
      expect((await sidebar(theirs)).items.flatMap(item => item.sessionIds), 'the chats the member sees').not.toContain(ownChat)
      await send(theirs, app.sessionId, 'good morning')
      await Promise.all(everyone.map(device => until(`${device.name} shows the message between members`, async () =>
        (await events(device, app.sessionId)).some(event => event.type === 'group/message' && typed(event) === 'good morning'))))
      // Æven answers in a shared chat only when a message calls it.
      await say(theirs, app.sessionId, '@Æven from the member', edit(theirs, app.path, '<h1>two', '<h1>three'))
      await holds(everyone, app.sessionId, ['hello', '@Æven from the member'])
      await same(folders, 'index.html', page('three'))
      await shows(everyone, app, 'three')
      put(join(folders.theirs!, 'by hand.txt'), 'by hand')
      await same(folders, 'by hand.txt', 'by hand')
      await publish(mac, app)
      expect(await live(mac, app)).toBe('three')
      await publishedAs(everyone, app, (await open(mac, app)).name)
    },
    'restored-transfer-survives-second-device: a project given away and taken back from the Trash stays': async ({ mac, cloud, theirs }) => {
      put(join(mac.folder, 'chats/Given/notes.txt'), 'notes')
      const { id } = await openProject([mac, cloud], join(mac.folder, 'chats/Given'), 'notes.txt')
      const inTrash = async (device: Device): Promise<boolean> =>
        (await sidebar(device)).items.find(item => item.workspaceId === id)?.trashedAt != null
      await cloud.leaveNetwork()
      await people(mac, 'transfer', { workspaceId: id, email: theirs.person.email })
      const offerId = await until('the offer arrives', async () => {
        const { items } = await people<{ items: { kind: string; offerId?: string }[] }>(theirs, 'notifications')
        return items.find(item => item.kind === 'offer' && item.offerId !== undefined)?.offerId
      })
      await until('the friend takes it', async () => await people(theirs, 'accept', { offerId }) !== undefined)
      await until('the project goes to the Trash', async () => { await people(mac, 'notifications'); return await inTrash(mac) })
      await mac.call('workspace/restore', { request: { workspaceId: id } })
      // The other device reads its notifications before it hears that the project was given away and taken back.
      await people(cloud, 'notifications')
      await cloud.joinNetwork()
      await say(mac, await chat(mac, id), 'still here')
      await until('the other device has what happened meanwhile', async () =>
        (await sidebar(cloud)).items.find(item => item.workspaceId === id)?.sessionIds.length === 1)
      expect([await inTrash(mac), await inTrash(cloud)], 'in the Trash').toEqual([false, false])
    },
  },
})
