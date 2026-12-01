// @vitest-environment jsdom
/**
 * The Created page: cards arrive page by page until the Host has read every conversation, a kind pill narrows them,
 * a card opens its artifact, a Host that cannot be reached offers a retry, and a return to the page shows the last list
 * until the fresh read completes.
 */
import { useState } from 'react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { makeTranslate } from '@aeven/client-test-runtime'
import type { Artifact, ArtifactCursor, ArtifactId, ArtifactListValue } from '@aeven/host-artifacts/types'
import { ArtifactsPage } from '../src/client/ArtifactsPage.tsx'
import { en } from '../src/client/locales.ts'

const t = makeTranslate(en)

/** The page's last list, kept in memory; change notices never arrive in these specs, so `watch` registers nothing. */
function keptList(initial?: readonly Artifact[]) {
  let kept = initial
  return { read: () => kept, keep: (items: readonly Artifact[]) => { kept = items }, watch: () => () => {} }
}

beforeAll(() => {
  // The page measures its own width; jsdom has no layout to observe.
  globalThis.ResizeObserver ??= class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  } as unknown as typeof ResizeObserver
})

afterEach(() => { cleanup() })

function artifact(name: string, kind: Artifact['kind']): Artifact {
  return { id: name as ArtifactId, sessionId: 'session-1' as Artifact['sessionId'], path: `/work/${name}`, name, title: name, kind, createdAt: Date.now() }
}

/** The page called with the props its slot injects, which the slot's own prop type leaves out. */
const Page = ArtifactsPage as unknown as (props: Record<string, unknown>) => ReturnType<typeof ArtifactsPage>

/** The page with its kind held in state, as the plugin holds it in the start address. */
function Routed(props: Record<string, unknown>) {
  const [kind, setKind] = useState('all')
  return <Page {...props} kind={kind} showKind={setKind} />
}

function mount(list: (cursor?: ArtifactCursor) => Promise<ArtifactListValue | null>, lastList = keptList()) {
  const open = vi.fn()
  render(
    <Routed
      t={t}
      list={list}
      open={open}
      hrefOf={(item: Artifact) => `/c/x#file=${item.path}`}
      previewUrls={() => []}
      loadMotion={async () => undefined}
      pictures={{ read: () => undefined, keep: () => {} }}
      search={async () => null}
      lastList={lastList}
    />,
  )
  return { open }
}

describe('artifacts page', () => {
  it('reads every page and shows one card per artifact', async () => {
    const list = vi.fn(async (cursor?: ArtifactCursor): Promise<ArtifactListValue> => (cursor === undefined
      ? { items: [artifact('plan.md', 'document')], nextCursor: 'next' as ArtifactCursor, scanned: 1, total: 2 }
      : { items: [artifact('deck.pptx', 'slides')], nextCursor: null, scanned: 2, total: 2 }))
    mount(list)

    await waitFor(() => { expect(screen.getByRole('link', { name: 'Open deck.pptx' })).toBeTruthy() })
    expect(screen.getByRole('link', { name: 'Open plan.md' })).toBeTruthy()
    expect(list).toHaveBeenCalledTimes(2)
    expect(list).toHaveBeenLastCalledWith('next')
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('narrows the cards to the chosen kind and opens a card', async () => {
    const deck = artifact('deck.pptx', 'slides')
    const { open } = mount(async () => ({ items: [artifact('plan.md', 'document'), deck], nextCursor: null, scanned: 1, total: 1 }))
    await waitFor(() => { expect(screen.getByRole('link', { name: 'Open plan.md' })).toBeTruthy() })

    fireEvent.click(screen.getByRole('button', { name: 'Slides' }))
    expect(screen.queryByRole('link', { name: 'Open plan.md' })).toBeNull()
    const card = screen.getByRole('link', { name: 'Open deck.pptx' })
    expect(card.getAttribute('href')).toBe('/c/x#file=/work/deck.pptx')
    fireEvent.click(card)
    expect(open).toHaveBeenCalledWith(deck)
    // A modified click is the browser's: it opens the address in a new tab.
    open.mockClear()
    fireEvent.click(card, { metaKey: true })
    expect(open).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Videos' }))
    expect(screen.getByText('Nothing of this kind yet.')).toBeTruthy()
  })

  it('says so when nothing was made yet', async () => {
    mount(async () => ({ items: [], nextCursor: null, scanned: 0, total: 0 }))
    await waitFor(() => { expect(screen.getByText('Everything Æven makes shows up here.')).toBeTruthy() })
  })

  it('offers a retry when the Host cannot be reached', async () => {
    let reachable = false
    mount(async () => (reachable ? { items: [artifact('plan.md', 'document')], nextCursor: null, scanned: 1, total: 1 } : null))
    await waitFor(() => { expect(screen.getByText('Could not load what Æven created.')).toBeTruthy() })

    reachable = true
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(() => { expect(screen.getByRole('link', { name: 'Open plan.md' })).toBeTruthy() })
  })
})

describe('returning to the page', () => {
  it('shows the last list at once and replaces it when the fresh read completes', async () => {
    let finish: (value: ArtifactListValue) => void = () => {}
    const list = vi.fn(() => new Promise<ArtifactListValue>((resolve) => { finish = resolve }))
    const kept = keptList([artifact('old.md', 'document')])
    mount(list, kept)
    expect(screen.getByRole('link', { name: 'Open old.md' })).toBeTruthy()

    finish({ items: [artifact('new.md', 'document')], nextCursor: null, scanned: 1, total: 1 })
    await screen.findByRole('link', { name: 'Open new.md' })
    expect(screen.queryByRole('link', { name: 'Open old.md' })).toBeNull()
    expect(kept.read()?.map(item => item.name)).toEqual(['new.md'])
  })
})
