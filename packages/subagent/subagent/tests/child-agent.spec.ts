import { describe, expect, it } from 'vitest'
import type { Agent } from '@aeven/agent'
import { createUserMessage, ReasoningEffortId } from '@aeven/llm'
import { SESSION_FORMAT_VERSION, Session, SessionId } from '@aeven/session'
import { childTaskSource, resolveChildAgentOptions } from '../src/child-agent.ts'

function parentAgent(): Agent {
  const id = SessionId('parent')
  return {
    id,
    options: {
      provider: 'parent-provider',
      model: 'parent-model',
      reasoningEffort: ReasoningEffortId('high'),
      maxTokens: 512,
    },
    session: Session.create(id),
  } as Agent
}

describe('child Agent options', () => {
  it('inherits the parent effort while the exact route is unchanged', () => {
    expect(resolveChildAgentOptions(parentAgent(), undefined, 1)).toEqual({
      provider: 'parent-provider',
      model: 'parent-model',
      reasoningEffort: 'high',
      maxTokens: 512,
      subagentDepth: 1,
    })
  })

  it('clears an inherited effort when the child route changes', () => {
    expect(resolveChildAgentOptions(parentAgent(), { model: 'child-model' }, 1)).toEqual({
      provider: 'parent-provider',
      model: 'child-model',
      maxTokens: 512,
      subagentDepth: 1,
    })
  })

  it('keeps an explicit child effort when the child route changes', () => {
    expect(resolveChildAgentOptions(parentAgent(), {
      provider: 'child-provider',
      model: 'child-model',
      reasoningEffort: ReasoningEffortId('max'),
    }, 1)).toEqual({
      provider: 'child-provider',
      model: 'child-model',
      reasoningEffort: 'max',
      maxTokens: 512,
      subagentDepth: 1,
    })
  })

  it('inherits the latest logged request selection over creation-time values', () => {
    const parent = parentAgent()
    parent.session.append('request/header', {
      header: {
        config: {
          provider: 'current-provider',
          model: 'current-model',
          reasoningEffort: ReasoningEffortId('low'),
        },
      },
      reason: 'initial',
    })

    expect(resolveChildAgentOptions(parent, undefined, 1)).toEqual({
      provider: 'current-provider',
      model: 'current-model',
      reasoningEffort: 'low',
      maxTokens: 512,
      subagentDepth: 1,
    })
  })
})

describe('a child\'s task source', () => {
  const parent = (project?: string, clientApp?: 'ios'): Agent => {
    const id = SessionId('parent')
    const session = Session.create(id, undefined, {
      version: SESSION_FORMAT_VERSION, id, createdAt: 1, isSeeded: false, owner: 'alice', ...project === undefined ? {} : { project },
    })
    session.append('turn/start', { turn: 1 })
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'go' }], source: { kind: 'user', sender: { account: 'bob', name: 'Bob' }, ...clientApp === undefined ? {} : { clientApp } },
    }), { surfaceOp: 'append' })
    return { id, session } as unknown as Agent
  }

  it('names the member who started the parent\'s turn in a shared project, so the child acts for that member', () => {
    expect(childTaskSource(parent('project-1'))).toEqual({ kind: 'user', sender: { account: 'bob', name: 'Bob' } })
  })

  it('names nobody outside a shared project', () => {
    expect(childTaskSource(parent())).toEqual({ kind: 'user' })
  })

  it('names the client app the parent\'s turn answers, so what the child makes is made for that app', () => {
    expect(childTaskSource(parent(undefined, 'ios'))).toEqual({ kind: 'user', clientApp: 'ios' })
  })
})
