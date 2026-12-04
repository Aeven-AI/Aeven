// @vitest-environment jsdom
/**
 * The composer's agent-switched reading follower while ui-chat's `useChat` Session seat is absent, appears,
 * or leaves under one mounted composer seat, as it does during a hot reload of ui-chat.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import type { SessionId } from '@aeven/session/types'
import { AgentReadAloud, type AgentReadAloudProps } from '../src/client/AgentReadAloud.tsx'
import {
  chatSnapshot, partialStep, readAloudState, toolResultNode, useChatOf, useReadAloudOf,
} from './harness.client.ts'

const SID = 's1' as SessionId

afterEach(cleanup)

/**
 * Follower props over a Session the agent switched reading on in, streaming one step.
 * @param withChat - whether ui-chat's `useChat` seat is present.
 * @returns the props and the stand-in engine operations.
 */
function followerProps(withChat: boolean) {
  const setEnabled = vi.fn()
  const sync = vi.fn()
  const finish = vi.fn()
  const snapshot = chatSnapshot(partialStep('Hello there.'), [toolResultNode(3, 'read_aloud', '{"enabled":true}')])
  const props = {
    sessionId: SID,
    ...(withChat ? { useChat: useChatOf(snapshot) } : {}),
    setEnabled,
    sync,
    finish,
    useReadAloud: useReadAloudOf(readAloudState({ enabled: [SID] })),
  } as unknown as AgentReadAloudProps
  return { props, setEnabled, sync, finish }
}

describe('without the useChat seat', () => {
  it('renders nothing and reaches no engine operation', () => {
    const { props, setEnabled, sync, finish } = followerProps(false)
    const { container } = render(<AgentReadAloud {...props} />)

    expect(container.innerHTML).toBe('')
    expect(setEnabled).not.toHaveBeenCalled()
    expect(sync).not.toHaveBeenCalled()
    expect(finish).not.toHaveBeenCalled()
  })
})

describe('the useChat seat changing under a mounted composer seat', () => {
  it('starts following once the seat appears', () => {
    const absent = followerProps(false)
    const view = render(<AgentReadAloud {...absent.props} />)
    const present = followerProps(true)
    view.rerender(<AgentReadAloud {...present.props} />)

    expect(present.setEnabled).toHaveBeenCalledWith(SID, true, '1.1', 'Hello there.')
    expect(present.sync).toHaveBeenCalledWith(SID, '1.1', 'Hello there.')
  })

  it('stops following without a render error once the seat leaves', () => {
    const present = followerProps(true)
    const view = render(<AgentReadAloud {...present.props} />)
    const absent = followerProps(false)

    expect(() => { view.rerender(<AgentReadAloud {...absent.props} />) }).not.toThrow()
    expect(view.container.innerHTML).toBe('')
    expect(absent.setEnabled).not.toHaveBeenCalled()
    expect(absent.sync).not.toHaveBeenCalled()
  })
})
