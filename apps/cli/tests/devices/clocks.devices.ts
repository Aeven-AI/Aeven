/**
 * Devices whose clocks differ, and computers that join an account later. "Which change wins" goes wrong there first:
 * with equal clocks and devices that were always together, a wrong rule gives the right answer. Each scenario is
 * named after the case of the plan for shared sync rules.
 */
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { expect } from 'vitest'
import { addSkill, bots, chat, holds, openProject, put, ratedAnswer, ratings, say, sidebar, skill } from './actions.ts'
import { onDevices, until, type Device } from './devices.ts'

/** Minutes the first computer's clock is ahead; more than any scenario takes. */
const AHEAD = 10

/** How a computer shows a project's name. */
const named = async (device: Device, id: string): Promise<string | undefined> =>
  (await sidebar(device)).items.find(item => item.workspaceId === id)?.title

/** The account's boards on a device. */
const boards = async (device: Device): Promise<readonly string[]> =>
  (await bots<{ boards: { id: string }[] }>(device, 'list')).boards.map(board => board.id)

const personalNotes = async (device: Device): Promise<string> => JSON.stringify(await device.call('personalization/get'))

onDevices('computers whose clocks differ, and computers that join later', {
  ahead: { kind: 'desktop', clock: AHEAD },
  laptop: { kind: 'desktop' },
  newcomer: { kind: 'desktop', joinsLater: true },
  latecomer: { kind: 'desktop', joinsLater: true },
}, {
  alone: {
    'slow-clock-rename-wins: a project renamed on one computer and then on the other keeps the last name': async ({ ahead, laptop }) => {
      put(join(ahead.home, 'code/bakery/notes.txt'), 'notes')
      const { id } = await openProject([ahead, laptop], join(ahead.home, 'code/bakery'), 'notes.txt')
      await ahead.call('workspace/rename', { request: { workspaceId: id, title: 'First name' } })
      await until('the laptop shows the first name', async () => await named(laptop, id) === 'First name')
      await laptop.call('workspace/rename', { request: { workspaceId: id, title: 'Last name' } })
      await until('the computer ahead shows the last name', async () => await named(ahead, id) === 'Last name')
      // Its next change of the project must not bring its own name back.
      await say(ahead, await chat(ahead, id), 'hello')
      await until('both show the last name and the chat', async () => {
        for (const device of [ahead, laptop]) {
          const row = (await sidebar(device)).items.find(item => item.workspaceId === id)
          expect([row?.title, row?.sessionIds.length]).toEqual(['Last name', 1])
        }
        return true
      })
    },
    'slow-clock-rating-wins: a rating changed on the other computer is the one both show': async ({ ahead, laptop }) => {
      const sessionId = await chat(ahead)
      await say(ahead, sessionId, 'rate me')
      await holds([ahead, laptop], sessionId, ['rate me'])
      const messageId = await ratedAnswer(ahead, sessionId)
      await ahead.call('messageFeedback/put', { request: { sessionId, messageId, rating: 'positive', ifVersion: null } })
      const first = await until('the laptop shows the rating', async () => (await ratings(laptop, sessionId))[0])
      await laptop.call('messageFeedback/put', { request: { sessionId, messageId, rating: 'negative', ifVersion: first.version } })
      await until('the computer ahead shows the changed rating', async () => (await ratings(ahead, sessionId))[0]?.rating === 'negative')
    },
    'slow-clock-board-removal-wins: a board removed on the other computer is gone on both': async ({ ahead, laptop }) => {
      const bot = await bots<{ id: string }>(ahead, 'create', { name: 'Baker', prompt: 'Bake.', triggers: [], permission: 'read-only' })
      const board = await bots<{ id: string }>(ahead, 'board-save', { board: { name: 'Ovens', members: [bot.id] } })
      await until('the laptop shows the board', async () => (await boards(laptop)).includes(board.id))
      await bots(laptop, 'board-remove', { id: board.id })
      await until('the board is gone on the computer ahead', async () => !(await boards(ahead)).includes(board.id))
      expect(await boards(laptop), 'the board on the laptop').not.toContain(board.id)
    },
    'later-edit-wins-apart: of two names given while the computers were apart, the later one stands on both': async ({ ahead, laptop }) => {
      put(join(ahead.home, 'code/florist/notes.txt'), 'notes')
      const { id } = await openProject([ahead, laptop], join(ahead.home, 'code/florist'), 'notes.txt')
      await laptop.leaveNetwork()
      await ahead.call('workspace/rename', { request: { workspaceId: id, title: 'Earlier name' } })
      await laptop.call('workspace/rename', { request: { workspaceId: id, title: 'Later name' } })
      await laptop.joinNetwork()
      for (const device of [laptop, ahead]) {
        await until(`${device.name} shows the later name`, async () => await named(device, id) === 'Later name')
      }
    },
    'joining-device-keeps-account-skill-choice: a computer that joins takes over what the account chose': async ({ laptop, newcomer }) => {
      const name = `skill-${randomUUID().slice(0, 8)}`
      for (const device of [newcomer, laptop]) await addSkill(device, name)
      await newcomer.call('accountIntegrations/setSkillEnabled', { name, enabled: true })
      await newcomer.switchOff()
      await newcomer.switchOn()
      await laptop.call('accountIntegrations/setSkillEnabled', { name, enabled: false })
      await newcomer.joinNetwork()
      // The newcomer's skill made before it joined arrives on the laptop, so both have exchanged what they had.
      const mark = await addSkill(newcomer)
      await until('the laptop has what the newcomer added', async () => await skill(laptop, mark) !== undefined)
      for (const device of [laptop, newcomer]) {
        await until(`the skill is off on ${device.name}`, async () => (await skill(device, name))?.enabled === false)
      }
    },
    'personalized-before-sync: notes written before a computer joined reach the account': async ({ ahead, laptop, latecomer }) => {
      const notes = `Call me by my first name ${randomUUID()}`
      await latecomer.call('personalization/update', { update: { notes } })
      await latecomer.switchOff()
      await latecomer.switchOn()
      expect(await personalNotes(latecomer), 'the notes on the computer they were written on').toContain(notes)
      await latecomer.joinNetwork()
      for (const device of [ahead, laptop]) {
        await until(`${device.name} shows the notes`, async () => (await personalNotes(device)).includes(notes))
      }
    },
  },
})
