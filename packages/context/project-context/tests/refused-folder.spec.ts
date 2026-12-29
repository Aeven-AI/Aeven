/** A folder the system refuses to open: the step goes on without the orientation, and a later step gets it. */
import { describe, expect, it } from 'vitest'
import { agentFor, mountProjectContext, orientationOf, orientationText, preStep, projectSession } from './harness.ts'

const CWD = '/Users/ada/Documents/Finance'

describe('project-context in a folder the system refuses', () => {
  it('lets the step go on without an orientation when the README cannot be opened', async () => {
    const { ctx, fs } = await mountProjectContext()
    fs!.seed(CWD, { type: 'directory' })
    fs!.list(CWD, [])
    fs!.seed(`${CWD}/README.md`, { type: 'file', content: 'Field notes, indexed and published.' })
    fs!.refused.add(`${CWD}/README.md`)

    const decision = await preStep(ctx, agentFor(projectSession({ cwd: CWD })))

    expect(decision.kind).not.toBe('reject')
    expect(orientationOf(decision)).toBeUndefined()
  })

  it('lets the step go on when the folder cannot be listed', async () => {
    const { ctx, fs } = await mountProjectContext()
    fs!.seed(CWD, { type: 'directory' })
    fs!.refused.add(CWD)

    expect(orientationOf(await preStep(ctx, agentFor(projectSession({ cwd: CWD }))))).toBeUndefined()
  })

  it('gives the orientation at the next step once the folder is allowed', async () => {
    const { ctx, fs } = await mountProjectContext()
    fs!.seed(CWD, { type: 'directory' })
    fs!.list(CWD, [])
    fs!.seed(`${CWD}/README.md`, { type: 'file', content: 'Field notes, indexed and published.' })
    fs!.refused.add(`${CWD}/README.md`)
    const agent = agentFor(projectSession({ cwd: CWD }))
    await preStep(ctx, agent)

    fs!.refused.clear()

    expect(orientationText(await preStep(ctx, agent))).toContain('README summary:\nField notes, indexed and published.')
  })

  it('still fails on an error that is not a refusal', async () => {
    const { ctx, fs } = await mountProjectContext()
    fs!.seed(CWD, { type: 'directory' })
    fs!.listDir = async () => { throw Object.assign(new Error('EIO: i/o error'), { code: 'EIO' }) }

    await expect(preStep(ctx, agentFor(projectSession({ cwd: CWD })))).rejects.toThrow('EIO')
  })
})
