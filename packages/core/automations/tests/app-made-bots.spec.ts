/**
 * A bot made in the iPhone and iPad app: each of its runs names that app in its conversation before the turn opens, which
 * is what gives the run that app's content check. A bot made anywhere else leaves no record and its runs name none.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { SessionId } from '@aeven/session'
import { mountAutomations, QUIET_SCHEDULE, waitFor, type AutomationHarness } from './harness.ts'

const harnesses: AutomationHarness[] = []

afterEach(async () => {
  await Promise.all(harnesses.splice(0).map(harness => harness.dispose()))
})

/** Create a bot from a conversation whose running turn answers `app`, and run it once. */
async function madeIn(app: 'ios' | undefined) {
  const harness = await mountAutomations()
  harnesses.push(harness)
  const agent = { ctx: harness.ctx, session: { id: SessionId('root'), header: {}, turnClientApp: () => app } }
  const bot = await harness.automations.create({
    name: 'Poster', prompt: 'Make the poster.', triggers: [{ kind: 'schedule', schedule: QUIET_SCHEDULE }], permission: 'read-only',
  }, agent as never)
  await harness.automations.runNow(bot.id)
  const run = await waitFor(async () => harness.agents.conversations.find(({ agent: { sent } }) => sent.length > 0), 'the run\'s notice')
  return { harness, bot, recorded: run.session.appended.filter(event => event.type === 'client/app').map(event => event.data) }
}

describe('a bot made in the iPhone and iPad app', () => {
  it('names the app in each run, and forgets it when the bot is removed', async () => {
    const { harness, bot, recorded } = await madeIn('ios')
    expect(recorded).toEqual([{ app: 'ios' }])
    expect(harness.medium.table('automation_origins', 'origins')).toEqual({ [bot.id]: { clientApp: 'ios' } })
    expect(bot).not.toHaveProperty('clientApp')
    await harness.automations.remove(bot.id)
    expect(harness.medium.table('automation_origins', 'origins')).toEqual({})
  })

  it('leaves the runs of every other bot unmarked', async () => {
    const { harness, recorded } = await madeIn(undefined)
    expect(recorded).toEqual([])
    expect(harness.medium.table('automation_origins', 'origins')).toEqual({})
  })
})
