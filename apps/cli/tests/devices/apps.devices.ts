/** Apps: made on one device, opened, changed, published, renamed and thrown away on the others. */
import { expect } from 'vitest'
import { cards, change, chat, live, make, oneCard, open, page, publish, publishedAs, rename, row, say, shows, titled, trashed, unpublish, write } from './actions.ts'
import { MY_DEVICES, onDevices, until } from './devices.ts'

onDevices('apps on every device', MY_DEVICES, {
  together: {
    // The phone app shows Aeven Web, so what is made on a phone is made by the cloud Host.
    'an app made on the phone is changed on both computers and published from either side': async ({ all, cloud, mac, laptop }) => {
      const app = await make(cloud, 'salmon', 'one')
      await shows(all, app, 'one')
      await oneCard(all, app)
      await change(mac, app, 'one', 'two')
      await shows(all, app, 'two')
      await publish(cloud, app)
      const { name } = await open(cloud, app)
      expect(await live(cloud, app)).toBe('two')
      await publishedAs(all, app, name)
      await change(laptop, app, 'two', 'three')
      await publish(mac, app)
      expect(await live(mac, app), 'the version published straight after a change on another device').toBe('three')
      await publishedAs(all, app, name)
    },
    'an app made on a computer is published, renamed and unpublished from the phone and the other computer': async ({ all, cloud, mac, laptop }) => {
      const app = await make(mac, 'trout', 'one')
      await shows(all, app, 'one')
      await publish(mac, app)
      await publishedAs(all, app, (await open(mac, app)).name)
      for (const [device, name] of [[cloud, 'trout-river'], [laptop, 'trout-lake']] as const) {
        expect((await device.post('/api/app-preview/rename', { ...app, name })).status).toBe(200)
        await publishedAs(all, app, name)
      }
      await unpublish(cloud, app)
      await publishedAs(all, app, undefined)
      await publish(laptop, app)
      await publishedAs(all, app, 'trout-lake')
      await unpublish(mac, app)
      await publishedAs(all, app, undefined)
    },
    'an app with a build folder has one card, for the app itself': async ({ all, mac }) => {
      const app = { sessionId: await chat(mac), path: 'perch/perch.html' }
      await say(mac, app.sessionId, 'make and build perch', [
        ...write(mac, app.path, page('one'), true),
        ...write(mac, 'perch/dist/index.html', page('build')),
        ...write(mac, 'perch/dist/perch.html', page('build')),
      ])
      await oneCard(all, app)
      await publish(mac, app)
      await publishedAs(all, app, (await open(mac, app)).name)
      // An earlier link to the build's page opens the published app.
      await shows(all, { ...app, path: 'perch/dist/index.html' }, 'one')
    },
    'a chat with its app goes to the Trash, comes back, and is deleted for good': async ({ all, cloud, mac, laptop }) => {
      const app = await make(laptop, 'pike', 'one')
      await shows(all, app, 'one')
      await publish(laptop, app)
      await publishedAs(all, app, (await open(laptop, app)).name)
      await expect(mac.call('session/trash', { request: { sessionId: app.sessionId } }), 'a published app keeps its chat').rejects.toThrow('published app')
      await unpublish(mac, app)
      await publishedAs(all, app, undefined)
      await cloud.call('session/trash', { request: { sessionId: app.sessionId } })
      await trashed(all, app.sessionId, true)
      await mac.call('session/restore', { request: { sessionId: app.sessionId } })
      await trashed(all, app.sessionId, false)
      await shows(all, app, 'one')
      await rename(laptop, app.sessionId, 'Pike, restored')
      await titled(all, app.sessionId, 'Pike, restored')
      await cloud.call('session/delete', { request: { sessionId: app.sessionId } })
      await Promise.all(all.map(device => until(`${device.name} has neither the chat nor its card`, async () => {
        expect([await row(device, app.sessionId), await cards(device, app.sessionId)]).toEqual([undefined, []])
        return true
      })))
    },
  },
})
