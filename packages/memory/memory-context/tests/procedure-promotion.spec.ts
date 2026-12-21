/**
 * A recalled candidate procedure becomes active only when the turn it informed read its full steps, completed, and
 * ended its work with a successful call, and the person's next message did not correct that turn. A status goes to the
 * revision that replaced the recalled procedure since, never to an archived one.
 */
import { describe, expect, it } from 'vitest'
import { brandString } from '@aeven/brand'
import { createToolResultMessage, ToolCallId } from '@aeven/llm'
import type { MemoryHit, MemoryItemId, ProcedureStatus } from '@aeven/memory'
import type { Session } from '@aeven/session'
import { harness } from './harness.ts'

const PROCEDURE_ID = brandString<MemoryItemId>('tr_deploy')

const PROCEDURE: MemoryHit = {
  kind: 'trace',
  id: PROCEDURE_ID,
  domain: 'experience',
  tier: 2,
  score: 1,
  snippet: 'Learned procedure deploy-site: run the build, upload lib/, check the health endpoint.',
  procedureStatus: 'candidate',
}

/** One tool call of turn 1 and its result. */
interface Call {
  readonly name: string
  readonly arguments: string
  readonly failed?: boolean
}

function work(session: Session, calls: readonly Call[]): void {
  session.append('turn/start', { turn: 1 })
  session.append('step/start', { turn: 1, step: 1 })
  calls.forEach((call, index) => {
    const callId = ToolCallId(`call-${index}`)
    session.append('tool/call', { turn: 1, step: 1, callId, name: call.name, arguments: call.arguments })
    session.append('tool/result', {
      turn: 1,
      step: 1,
      message: createToolResultMessage({ callId, content: [{ type: 'text', text: call.failed === true ? 'exit 1' : 'ok' }], isError: call.failed === true }),
    }, { surfaceOp: 'append' })
  })
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
}

const REPLACEMENT_ID = brandString<MemoryItemId>('tr_deploy_revised')

/** A stored learned procedure as the provider lists it. */
function record(id: MemoryItemId, status: ProcedureStatus, session: Session, replacedBy?: MemoryItemId) {
  return {
    id,
    domain: 'experience',
    time: 1,
    summary: PROCEDURE.snippet,
    userText: 'Learned procedure deploy-site: Deploy the site.\n\nSteps',
    agentText: '',
    sessionId: session.id,
    episodeId: 'episode',
    origin: { kind: 'conversation' },
    procedureStatus: status,
    ...replacedBy === undefined ? {} : { replacedBy },
  }
}

/**
 * Run turn 1 with the procedure recalled at `status` and the given calls, then turn 2 with `next`. With `replaced`,
 * learning has since archived the recalled procedure and stored a revision at `status` that replaces it.
 * @returns each procedure given a status, and that status.
 */
async function run(calls: readonly Call[], next: string, status: ProcedureStatus, replaced: boolean): Promise<string[]> {
  const { provider, session, step } = await harness()
  const set: string[] = []
  const records = replaced
    ? [record(PROCEDURE_ID, 'archived', session, REPLACEMENT_ID), record(REPLACEMENT_ID, status, session)]
    : [record(PROCEDURE_ID, status, session)]
  Object.assign(provider, {
    capture: () => {},
    list: () => Promise.resolve({ records, total: records.length }),
    setProcedureStatus: (request: { id: MemoryItemId; status: ProcedureStatus }) => {
      set.push(`${request.id} ${request.status}`)
      return Promise.resolve(true)
    },
  })
  provider.answer({ hits: [{ ...PROCEDURE, procedureStatus: status }], timedOut: false })
  await step(1, 'deploy the site')
  work(session, calls)
  await step(2, next)
  // The status is set in the background of the step.
  await new Promise(resolve => setTimeout(resolve, 20))
  return set
}

/** @returns the statuses set on the recalled procedure. */
async function promote(calls: readonly Call[], next = 'Thanks, that worked.', status: ProcedureStatus = 'candidate'): Promise<string[]> {
  const set = await run(calls, next, status, false)
  return set.map(entry => entry.slice(PROCEDURE_ID.length + 1))
}

const READ: Call = { name: 'memory_get', arguments: JSON.stringify({ id: PROCEDURE_ID }) }
const BUILD: Call = { name: 'bash', arguments: '{"command":"pnpm run build"}' }

describe('promoting a recalled candidate procedure', () => {
  it('promotes it when the turn read it in full and its work succeeded', async () => {
    expect(await promote([READ, BUILD])).toEqual(['active'])
  })

  it('leaves it a candidate when the turn did work without reading it', async () => {
    expect(await promote([BUILD])).toEqual([])
  })

  it('leaves it a candidate when the work ended with a failed call', async () => {
    expect(await promote([READ, { ...BUILD, failed: true }])).toEqual([])
  })

  it('returns an active one to candidate when the person corrects the turn that read it', async () => {
    expect(await promote([READ, BUILD], 'That is wrong, use the staging server', 'active')).toEqual(['candidate'])
  })

  it('leaves an active one alone when the person corrects a turn that never read it', async () => {
    expect(await promote([BUILD], 'That is wrong, use the staging server', 'active')).toEqual([])
  })

  it('promotes the revision that replaced it since, and never the archived one', async () => {
    expect(await run([READ, BUILD], 'Thanks, that worked.', 'candidate', true)).toEqual([`${REPLACEMENT_ID} active`])
  })
})
