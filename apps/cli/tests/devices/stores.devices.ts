/** What an account keeps besides chats, files, projects and apps: changed on each device, and read on the others. */
import { randomUUID } from 'node:crypto'
import { addSkill, bots, chat, ignores, ratedAnswer, ratings, say, skill } from './actions.ts'
import { MY_DEVICES, onDevices, until, type Device, type Scenario } from './devices.ts'

/**
 * Change something on one device after another, and find each change on every device.
 * @param make - makes the change, as a page of the device does, and returns what to look for.
 * @param arrived - whether a device shows it; an error counts as not yet.
 * @returns the scenario.
 */
const everyWay = <Made>(
  make: (device: Device) => Promise<Made>, arrived: (device: Device, made: Made) => Promise<boolean>,
): Scenario<keyof typeof MY_DEVICES> => async ({ all }) => {
  for (const device of all) {
    const made = await make(device)
    await Promise.all(all.map(other => until(`${other.name} has what ${device.name} changed`, () => arrived(other, made))))
  }
}

onDevices('what an account keeps goes from each device to the others', MY_DEVICES, {
  together: {
    'a bot': everyWay(
      async device => (await bots<{ id: string }>(device, 'create', {
        name: `Bot of the ${device.name}`, prompt: 'Say hello.', triggers: [], permission: 'read-only',
      })).id,
      async (device, id) => (await bots<{ definitions: { id: string }[] }>(device, 'list')).definitions.some(bot => bot.id === id),
    ),
    'the list of devices': everyWay(
      async device => await Promise.resolve(device.name),
      async (device, name) => (await device.call<{ name: string }[]>('sync/devices')).some(listed => listed.name === name),
    ),
    'a rating with a note': everyWay(
      async (device) => {
        const sessionId = await chat(device)
        await say(device, sessionId, 'rate me')
        const messageId = await ratedAnswer(device, sessionId)
        await device.call('messageFeedback/put', { request: { sessionId, messageId, rating: 'positive', note: 'well said', ifVersion: null } })
        return { sessionId, messageId }
      },
      async (device, { sessionId, messageId }) =>
        (await ratings(device, sessionId)).some(item => item.messageId === messageId && item.note === 'well said'),
    ),
    'a fact to remember': everyWay(
      async (device) => {
        const text = `The ${device.name} was here ${randomUUID()}`
        await device.call('memoryManager/addInvariant', { text })
        return text
      },
      async (device, text) => JSON.stringify(await device.call('memoryManager/invariants')).includes(text),
    ),
    'personal notes': everyWay(
      async (device) => {
        const notes = `Written on the ${device.name} ${randomUUID()}`
        await device.call('personalization/update', { update: { notes } })
        return notes
      },
      async (device, notes) => JSON.stringify(await device.call('personalization/get')).includes(notes),
    ),
    'a recording': everyWay(
      async (device) => {
        const id = randomUUID()
        await device.call('speech/recordingSave', { request: {
          id, title: `From the ${device.name}`, startedAt: Date.now(), durationMs: 1000, segments: [{ speaker: 'me', offsetMs: 0, text: 'hello' }],
        } })
        return id
      },
      async (device, id) => (await device.call<{ id: string }[]>('speech/recordingsList')).some(recording => recording.id === id),
    ),
    'an account setting': everyWay(
      async (device) => {
        const pattern = `never-there-${randomUUID()}`
        const { revision, patterns } = await ignores(device)
        await device.call('settings/update', { ns: 'file-sync', patch: { ignores: [...patterns, pattern] }, expectedRevision: revision })
        return pattern
      },
      async (device, pattern) => (await ignores(device)).patterns.includes(pattern),
    ),
    'a skill of the person': everyWay(device => addSkill(device), async (device, name) => await skill(device, name) !== undefined),
    'a skill switched off': everyWay(
      async (device) => {
        const name = await addSkill(device)
        await device.call('accountIntegrations/setSkillEnabled', { name, enabled: false })
        return name
      },
      async (device, name) => (await skill(device, name))?.enabled === false,
    ),
  },
})
