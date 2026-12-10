// @vitest-environment jsdom
/**
 * LoadingBlock: the content that takes the block's place fades in once, unless it arrived while hidden.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen } from '@testing-library/react'
import { LoadingBlock } from '../src/LoadingBlock.tsx'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

function Section({ loading, hidden }: { loading: boolean; hidden: boolean }) {
  return (
    <div data-testid="parent" data-hidden={hidden ? '' : undefined}>
      <h2>Heading</h2>
      {loading ? <LoadingBlock label="Loading" /> : <p>Loaded</p>}
    </div>
  )
}

/** jsdom lays nothing out; a parent without the hidden marker reports a box, as a rendered element does. */
function stubLayout(): void {
  vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(function (this: Element) {
    const rendered = this.closest('[data-hidden]') === null
    return (rendered ? [new DOMRect(0, 0, 10, 10)] : []) as unknown as DOMRectList
  })
}

async function load(hidden: boolean): Promise<void> {
  stubLayout()
  const view = render(<Section loading hidden={hidden} />)
  view.rerender(<Section loading={false} hidden={hidden} />)
  await act(async () => { await Promise.resolve() })
}

describe('LoadingBlock', () => {
  it('fades in the content that took its place, not what was already there', async () => {
    await load(false)
    expect(screen.getByText('Loaded').hasAttribute('data-loaded-in')).toBe(true)
    expect(screen.getByText('Heading').hasAttribute('data-loaded-in')).toBe(false)
  })

  it('shows content that loaded while hidden at once', async () => {
    await load(true)
    expect(screen.getByText('Loaded').hasAttribute('data-loaded-in')).toBe(false)
  })
})
