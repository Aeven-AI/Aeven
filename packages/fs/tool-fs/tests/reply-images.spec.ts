/**
 * The local images a closing Turn's reply shows, over the real agent loop, local filesystem, and attachment store with
 * a scripted model: an image that exists is stored for the reply, and a reply that names an image that does not exist
 * is steered once to write the reply again.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import type { Fiber } from '@deepseek-ai/cordis'
import { createUserMessage } from '@aeven/llm'
import { SessionId } from '@aeven/session'
import type { SessionEvent } from '@aeven/session'
import AgentLoop from '@aeven/agent-loop'
import { mountAgentLoopTestDependencies } from '@aeven/agent-loop-testkit'
import SessionProjectionRegistry from '@aeven/session-projection'
import LocalFileSystem from '@aeven/fs-local'
import * as FsPolicy from '@aeven/fs-observation-policy'
import LocalAttachmentStore from '@aeven/attachment-local'
import * as ToolFs from '@aeven/tool-fs'
import type {} from '../src/types.ts'
import { missingImagesText } from '../src/reply-images.ts'
import { MockAdapter, textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'

/** A 1x1 PNG. */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64')

let dir: string
let home: string
const fibers: Fiber[] = []

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'reply-images-'))
  home = await mkdtemp(join(tmpdir(), 'reply-images-home-'))
})

afterEach(async () => {
  for (const fiber of fibers.splice(0).reverse()) await fiber.dispose()
  await rm(dir, { recursive: true, force: true })
  await rm(home, { recursive: true, force: true })
})

/**
 * Run one user turn whose model answers with the scripted replies.
 * @param replies - the model's replies in call order.
 * @returns the model's requests and the session log.
 */
async function turn(replies: readonly string[]): Promise<{ requests: number; events: readonly SessionEvent[]; notes: string[] }> {
  const ctx = new Context()
  await mountAgentLoopTestDependencies(ctx)
  fibers.push(
    await ctx.plugin(SessionProjectionRegistry),
    await ctx.plugin(AgentLoop, { agents: [] }),
    await ctx.plugin(LocalFileSystem, { cwd: dir }),
    await ctx.plugin(FsPolicy),
    await ctx.plugin(LocalAttachmentStore, { avnHome: home }),
    await ctx.plugin(ToolFs),
  )
  const adapter = new MockAdapter(replies.map(reply => textResponse(reply)))
  ctx.llm.registerAdapter(['mock'], adapter)
  const agent = ctx.agentLoop.create(SessionId('reply-images'), { provider: 'mock', model: 'mock' })
  agent.followup(createUserMessage({ content: [{ type: 'text', text: 'show me the menu' }], source: { kind: 'user' } }))
  await agent.whenIdle()
  const events = agent.session.snapshotEvents()
  const notes = events.flatMap(event => event.type === 'user/message' && event.data.source.kind === 'plugin'
    ? [event.data.content.map(block => block.type === 'text' ? block.text : '').join('')]
    : [])
  return { requests: adapter.requests.length, events, notes }
}

describe('a closing reply that shows local images', () => {
  it('is steered once to write the reply again when an image it shows does not exist', async () => {
    const invented = join(dir, 'shots', 'nav-tone.jpg')
    const result = await turn([`The menu is fixed. ![Top menu](${invented})`, `The menu is fixed. ![Top menu](${invented})`])

    expect(result.notes).toEqual([missingImagesText([invented])])
    expect(result.requests).toBe(2)
  })

  it('stores an image that exists and adds no note', async () => {
    await mkdir(join(dir, 'shots'))
    const shot = join(dir, 'shots', 'menu.png')
    await writeFile(shot, PNG)
    const result = await turn([`The menu is fixed. ![Top menu](${shot})`])

    expect(result.notes).toEqual([])
    expect(result.requests).toBe(1)
    const stored = result.events.flatMap(event => event.type === 'reply-images/stored' ? event.data.images : [])
    expect(stored.map(image => image.source)).toEqual([shot])
  })
})
