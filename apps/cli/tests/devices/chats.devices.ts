/** Chats: continued, renamed, filed and thrown away on any device, also while two devices are apart. */
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { expect } from 'vitest'
import { answered, chat, events, holds, messages, put, rename, row, run, say, send, sidebar, titled, trashed } from './actions.ts'
import { MY_DEVICES, onDevices, until, type Device } from './devices.ts'

/** Every device lists the chat as archived, or none does. */
const archived = async (devices: readonly Device[], sessionId: string, wanted: boolean): Promise<void> => {
  await Promise.all(devices.map(device => until(`${device.name} shows the chat ${wanted ? 'as archived' : 'among the others'}`, async () =>
    (await sidebar(device)).archivedSessionIds.includes(sessionId) === wanted)))
}

/** The model the next answer of a chat comes from, on every device. */
const answersWith = async (devices: readonly Device[], sessionId: string, model: string): Promise<void> => {
  await Promise.all(devices.map(device => until(`${device.name} answers with ${model}`, async () => {
    const chosen = (await events(device, sessionId)).filter(event => JSON.stringify(event.data).includes(`"${model}"`))
    expect(chosen.length, `events that name ${model}`).toBeGreaterThan(0)
    return true
  })))
}

/** A command that ends once a file is there, so a scenario decides when an answer ends. */
const waitFor = (file: string) => run(`until [ -e '${file}' ]; do sleep 0.05; done`)
const gate = (device: Device, name: string): string => join(device.home, 'work', name)

/** Wait until a device sees the command another device runs in a chat. */
const works = async (device: Device, runner: Device, sessionId: string): Promise<void> => {
  await until(`${device.name} sees the command ${runner.name} runs`, async () => {
    const here = (await events(device, sessionId)).map(event => event.type)
    if (here.at(-1) !== 'turn/end' && here.includes('tool/call')) return true
    throw new Error(`it shows ${here.join(', ')}; ${runner.name} shows ${(await events(runner, sessionId)).map(event => event.type).join(', ')}`)
  })
}

onDevices('chats on every device', MY_DEVICES, {
  together: {
    'a chat goes on from device to device': async ({ all, cloud, mac, laptop }) => {
      const id = await chat(mac)
      await say(mac, id, 'from the mac')
      await holds(all, id, ['from the mac'])
      await say(laptop, id, 'from the laptop')
      await holds(all, id, ['from the mac', 'from the laptop'])
      await say(cloud, id, 'from the phone')
      await holds(all, id, ['from the mac', 'from the laptop', 'from the phone'])
    },
    'a message sent while another device answers waits its turn': async ({ all, mac, laptop }) => {
      const id = await chat(mac)
      await say(mac, id, 'first')
      await holds(all, id, ['first'])
      const open = gate(mac, 'answer-ends')
      await send(mac, id, 'a long one', waitFor(open))
      await works(laptop, mac, id)
      await send(laptop, id, 'meanwhile')
      put(open, '')
      await answered(laptop, id, 'meanwhile')
      await holds(all, id, ['first', 'a long one', 'meanwhile'])
    },
    'two devices send at the same moment': async ({ all, mac, laptop }) => {
      const id = await chat(mac)
      await say(mac, id, 'first')
      await holds(all, id, ['first'])
      await Promise.all([say(mac, id, 'the mac too'), say(laptop, id, 'the laptop too')])
      await holds(all, id, ['first', 'the mac too', 'the laptop too'], 'in any order')
    },
    'Stop on one device ends the answer another device gives': async ({ all, mac, laptop }) => {
      const id = await chat(mac)
      await say(mac, id, 'first')
      await holds(all, id, ['first'])
      await send(mac, id, 'to be stopped', waitFor(gate(mac, 'never')))
      await works(laptop, mac, id)
      await laptop.call('session/cancel', { request: { sessionId: id } })
      await holds(all, id, ['first', 'to be stopped'])
      expect(existsSync(gate(mac, 'never'))).toBe(false)
    },
    'a chat is renamed, given another model, archived and brought back on any device': async ({ all, cloud, mac, laptop }) => {
      const id = await chat(laptop)
      await say(laptop, id, 'hello')
      await holds(all, id, ['hello'])
      for (const device of all) {
        await rename(device, id, `Named on the ${device.name}`)
        await titled(all, id, `Named on the ${device.name}`)
      }
      const models = await offered(mac)
      for (const [device, model] of [[mac, models[0]!], [cloud, models[1]!]] as const) {
        await device.call('session/selectModel', { request: { sessionId: id, ...model } })
        await say(device, id, `with ${model.model}`)
        await answersWith(all, id, model.model)
      }
      for (const [device, other] of [[mac, cloud], [cloud, laptop]] as const) {
        await device.call('workspace/archiveSession', { request: { sessionId: id } })
        await archived(all, id, true)
        await other.call('workspace/unarchiveSession', { request: { sessionId: id } })
        await archived(all, id, false)
      }
    },
    'a chat goes to the Trash on one device, comes back on another, and is deleted on a third': async ({ all, cloud, mac, laptop }) => {
      const id = await chat(cloud)
      await say(cloud, id, 'throw me away')
      await holds(all, id, ['throw me away'])
      for (const [away, back] of [[mac, cloud], [cloud, laptop], [laptop, mac]] as const) {
        await away.call('session/trash', { request: { sessionId: id } })
        await trashed(all, id, true)
        await back.call('session/restore', { request: { sessionId: id } })
        await trashed(all, id, false)
      }
      await holds(all, id, ['throw me away'])
      await laptop.call('session/delete', { request: { sessionId: id } })
      await Promise.all(all.map(device => until(`${device.name} no longer lists the chat`, async () => await row(device, id) === undefined)))
    },
  },
  alone: {
    'both computers go on with a chat while they are apart, and no message is lost': async ({ all, cloud, mac, laptop }) => {
      const id = await chat(mac)
      await say(mac, id, 'before')
      await holds(all, id, ['before'])
      await laptop.leaveNetwork()
      await say(laptop, id, 'laptop, apart 1')
      await say(laptop, id, 'laptop, apart 2')
      await say(mac, id, 'mac, apart')
      await laptop.joinNetwork()
      const apart = ['before', 'laptop, apart 1', 'laptop, apart 2', 'mac, apart']
      await everywhere(all, apart)
      const next = (await listed(cloud, 'mac, apart'))[0]!
      await say(cloud, next, 'after')
      await everywhere(all, [...apart, 'after'])
    },
    'renamed, archived, thrown away, restored and deleted while apart, the later change wins everywhere': async ({ all, mac, laptop }) => {
      const ids = await Promise.all(['title', 'archive', 'trash', 'restore', 'delete'].map(async (text) => {
        const id = await chat(mac)
        await say(mac, id, text)
        await holds(all, id, [text])
        return id
      })) as [string, string, string, string, string]
      const [title, archive, trash, restore, erase] = ids
      await mac.call('session/trash', { request: { sessionId: restore } })
      await trashed(all, restore, true)
      await laptop.leaveNetwork()
      await rename(laptop, title, 'Named first, on the laptop')
      await rename(mac, title, 'Named later, on the mac')
      await laptop.call('workspace/archiveSession', { request: { sessionId: archive } })
      await laptop.call('session/trash', { request: { sessionId: trash } })
      await mac.call('session/restore', { request: { sessionId: restore } })
      await laptop.call('session/delete', { request: { sessionId: erase } })
      await laptop.joinNetwork()
      await titled(all, title, 'Named later, on the mac')
      await archived(all, archive, true)
      await trashed(all, trash, true)
      await trashed(all, restore, false)
      await Promise.all(all.map(device => until(`${device.name} no longer lists the deleted chat`, async () => await row(device, erase) === undefined)))
    },
  },
})

/** The models this device offers for its own answers. */
async function offered(device: Device): Promise<{ provider: string; model: string }[]> {
  const { groups } = await device.call<{ groups: { id: string; desktop?: object; models: { id: string }[] }[] }>('session/modelCatalog')
  const models = groups.flatMap(({ id, desktop, models: listed }) =>
    desktop === undefined ? listed.map(({ id: model }) => ({ provider: id, model })) : [])
  expect(models.length, 'models to choose from').toBeGreaterThan(1)
  return models
}

/** The chats that hold a message, on one device. */
async function listed(device: Device, text: string): Promise<string[]> {
  const { items } = await device.call<{ items: { sessionId: string }[] }>('session/list', { _request: {} })
  const found = await Promise.all(items.map(async item => (await messages(device, item.sessionId)).includes(text) ? [item.sessionId] : []))
  return found.flat()
}

/** Every device shows each message once, in whichever chat it ended up: two devices that went on apart may leave two chats. */
async function everywhere(devices: readonly Device[], wanted: readonly string[]): Promise<void> {
  await Promise.all(devices.map(device => until(`${device.name} shows ${wanted.join(', ')}, each once`, async () => {
    expect(Object.fromEntries(await Promise.all(wanted.map(async text => [text, (await listed(device, text)).length] as const))))
      .toEqual(Object.fromEntries(wanted.map(text => [text, 1])))
    return true
  })))
}
