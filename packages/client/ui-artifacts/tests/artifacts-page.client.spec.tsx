// @vitest-environment jsdom
/**
 * The Created page: cards arrive page by page until the Host has read every conversation, a kind pill narrows them,
 * a card opens its artifact, a Host that cannot be reached offers a retry, a return to the page shows the last list
 * until the fresh read completes, the page's loader hides the cards while the page opens and while a search runs, and a
 * file with a public link shows the share mark unless it is a published page, which shows its site's.
 */
import { useState } from 'react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { makeTranslate } from '@aeven/client-test-runtime'
import { publishSafetyActions } from '@aeven/client-ui-primitives'
import type { Artifact, ArtifactCursor, ArtifactId, ArtifactListValue, ArtifactSearchValue } from '@aeven/host-artifacts/types'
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
  // jsdom runs no CSS transitions, so no fade of the page's loader reports its end: the specs run as with reduced
  // motion, where the loader shows at once.
  window.matchMedia ??= (query: string) => ({
    matches: query.includes('prefers-reduced-motion: reduce'),
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }) as unknown as MediaQueryList
})

afterEach(() => {
  cleanup()
  publishSafetyActions(undefined)
  history.replaceState(null, '', '/created')
})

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

function mount(
  list: (cursor?: ArtifactCursor) => Promise<ArtifactListValue | null>,
  lastList = keptList(),
  search: (query: string, signal: AbortSignal) => Promise<ArtifactSearchValue | null> = async () => null,
  previewUrls: (artifact: Artifact) => readonly string[] = () => [],
  prepareFilm: (artifact: Artifact) => void = () => {},
  shareLinks: () => unknown = () => undefined,
  originalUrl: (artifact: Artifact) => string | undefined = () => undefined,
) {
  const open = vi.fn()
  render(
    <Routed
      t={t}
      list={list}
      open={open}
      hrefOf={(item: Artifact) => `/c/x#file=${item.path}`}
      previewUrls={previewUrls}
      prepareFilm={prepareFilm}
      pictures={{ read: () => undefined, keep: () => {} }}
      search={search}
      lastList={lastList}
      shareLinks={shareLinks}
      originalUrl={originalUrl}
      openFile={() => {}}
      readText={async () => ''}
      lightboxLabels={() => ({})}
      markdownLabels={() => ({})}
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
    await waitFor(() => { expect(screen.queryByRole('status')).toBeNull() })
  })

  it('narrows the cards to the chosen kind and opens a card\'s popup', async () => {
    const deck = artifact('deck.pptx', 'slides')
    const { open } = mount(async () => ({ items: [artifact('plan.md', 'document'), deck], nextCursor: null, scanned: 1, total: 1 }))
    await waitFor(() => { expect(screen.getByRole('link', { name: 'Open plan.md' })).toBeTruthy() })

    fireEvent.click(screen.getByRole('button', { name: 'Slides' }))
    expect(screen.queryByRole('link', { name: 'Open plan.md' })).toBeNull()
    const card = screen.getByRole('link', { name: 'Open deck.pptx' })
    expect(card.getAttribute('href')).toBe('/c/x#file=/work/deck.pptx')
    // A modified click is the browser's: it opens the address in a new tab.
    fireEvent.click(card, { metaKey: true })
    expect(screen.queryByRole('button', { name: 'Open chat' })).toBeNull()
    // A plain click opens the file's popup, whose Open chat opens its conversation.
    fireEvent.click(card)
    fireEvent.click(await screen.findByRole('button', { name: 'Open chat' }))
    expect(open).toHaveBeenCalledWith(deck)

    fireEvent.click(screen.getByRole('button', { name: 'Videos' }))
    expect(await screen.findByText('Nothing of this kind yet.')).toBeTruthy()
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

describe('shared files', () => {
  type Lookup = { sessionId: string; path: string }
  const url = (item: Artifact) => `https://aeven.test/s/${item.name}`
  /** The share service: `linked` names the files that have a link, and the dialog closes from its one button. */
  function links(linked: () => readonly Artifact[]) {
    const fileLinks = vi.fn(async (files: readonly Lookup[]) => ({
      ok: true,
      value: {
        links: linked()
          .filter(item => files.some(file => file.path === item.path))
          .map(item => ({ sessionId: item.sessionId, path: item.path, link: { url: url(item) } })),
      },
    }))
    const FileShareDialog = ({ onClose }: { onClose: () => void }) => <button type="button" onClick={onClose}>Done sharing</button>
    return { fileLinks, FileShareDialog, prepare: vi.fn(async () => {}) }
  }
  const badge = (name: string) => within(screen.getByRole('link', { name: `Open ${name}` })).queryByRole('button', { name: 'View' })

  it('marks a file with a link, opens the link from the mark, and lets a published page show its site instead', async () => {
    const plan = artifact('plan.md', 'document')
    const site = { ...artifact('site.html', 'page'), publishedUrl: 'https://site.aeven.test/' }
    const deck = artifact('deck.pptx', 'slides')
    const service = links(() => [plan, site])
    const opened = vi.spyOn(window, 'open').mockReturnValue(null)
    const listed = async () => ({ items: [plan, site, deck], nextCursor: null, scanned: 1, total: 1 })
    mount(listed, keptList(), undefined, undefined, undefined, () => service)

    await waitFor(() => { expect(badge('plan.md')?.getAttribute('data-badge')).toBe('shared') })
    expect(badge('site.html')?.getAttribute('data-badge')).toBe('published')
    expect(badge('deck.pptx')).toBeNull()
    // A published page is never looked up.
    expect(service.fileLinks).toHaveBeenCalledTimes(1)
    expect(service.fileLinks.mock.calls[0]?.[0].map(file => file.path)).toEqual(['/work/plan.md', '/work/deck.pptx'])

    fireEvent.click(badge('plan.md') as HTMLElement)
    expect(opened).toHaveBeenLastCalledWith('https://aeven.test/s/plan.md', '_blank', 'noopener,noreferrer')
    fireEvent.click(badge('site.html') as HTMLElement)
    expect(opened).toHaveBeenLastCalledWith('https://site.aeven.test/', '_blank', 'noopener,noreferrer')
    opened.mockRestore()
  })

  it('looks the cards up again once the share dialog closes', async () => {
    const deck = artifact('deck.pptx', 'slides')
    let linked: readonly Artifact[] = []
    const service = links(() => linked)
    const listed = async () => ({ items: [deck], nextCursor: null, scanned: 1, total: 1 })
    mount(listed, keptList(), undefined, undefined, undefined, () => service)
    await waitFor(() => { expect(service.fileLinks).toHaveBeenCalledTimes(1) })
    expect(badge('deck.pptx')).toBeNull()

    fireEvent.click(screen.getByRole('link', { name: 'Open deck.pptx' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Share' }))
    linked = [deck]
    fireEvent.click(await screen.findByRole('button', { name: 'Done sharing' }))

    await waitFor(() => { expect(badge('deck.pptx')?.getAttribute('data-badge')).toBe('shared') })
    expect(service.fileLinks).toHaveBeenCalledTimes(2)
  })
})

describe('returning to the page', () => {
  it('shows the last list without waiting for the read and replaces it when the fresh read completes', async () => {
    let finish: (value: ArtifactListValue) => void = () => {}
    const list = vi.fn(() => new Promise<ArtifactListValue>((resolve) => { finish = resolve }))
    const kept = keptList([artifact('old.md', 'document')])
    mount(list, kept)
    await screen.findByRole('link', { name: 'Open old.md' })

    finish({ items: [artifact('new.md', 'document')], nextCursor: null, scanned: 1, total: 1 })
    await screen.findByRole('link', { name: 'Open new.md' })
    expect(screen.queryByRole('link', { name: 'Open old.md' })).toBeNull()
    expect(kept.read()?.map(item => item.name)).toEqual(['new.md'])
  })
})

describe('quick search', () => {
  const all = [artifact('bezwaar-ib.md', 'document'), artifact('oracle-application.md', 'document'), artifact('notes.md', 'document')]
  const listed = async (): Promise<ArtifactListValue> => ({ items: all, nextCursor: null, scanned: 1, total: 1 })

  it('hides the cards behind the page\'s loader while the Host searches, not in the search field', async () => {
    let answer: (value: ArtifactSearchValue) => void = () => {}
    const search = vi.fn(() => new Promise<ArtifactSearchValue>((resolve) => { answer = resolve }))
    mount(listed, keptList(), search)
    await screen.findByRole('link', { name: 'Open notes.md' })

    fireEvent.click(screen.getByRole('button', { name: 'Search' }))
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search' }), { target: { value: 'bezwaar' } })
    const loader = await screen.findByRole('status', { name: 'Loading what Æven created' })
    expect(loader.closest('label')).toBeNull()
    expect(loader.parentElement?.contains(screen.getByRole('link', { name: 'Open notes.md' }))).toBe(true)
    expect(loader.parentElement?.hasAttribute('data-covered')).toBe(true)
    expect(screen.getByRole('searchbox', { name: 'Search' }).closest('label')?.querySelector('[role="status"]')).toBeNull()

    answer({ ids: ['bezwaar-ib.md' as ArtifactId], complete: true })
    await waitFor(() => { expect(screen.queryByRole('status')).toBeNull() })
    expect(screen.getByRole('link', { name: 'Open bezwaar-ib.md' })).toBeTruthy()
    expect(screen.queryByRole('link', { name: 'Open notes.md' })).toBeNull()
  })

  it('opened on a search the address names, shows the files whose names match until the Host answers, and asks at once', async () => {
    history.replaceState(null, '', '/created#!q=bezwaar')
    let answer: (value: ArtifactSearchValue) => void = () => {}
    const search = vi.fn(() => new Promise<ArtifactSearchValue>((resolve) => { answer = resolve }))
    mount(async () => ({ items: all, nextCursor: null, scanned: 1, total: 1 }), keptList(all), search)

    await screen.findByRole('link', { name: 'Open bezwaar-ib.md' })
    expect(screen.queryByRole('link', { name: 'Open notes.md' })).toBeNull()
    await waitFor(() => { expect(search).toHaveBeenCalledWith('bezwaar', expect.any(AbortSignal)) })

    answer({ ids: ['bezwaar-ib.md' as ArtifactId, 'oracle-application.md' as ArtifactId], complete: true })
    await screen.findByRole('link', { name: 'Open oracle-application.md' })
  })
})

describe('video cards', () => {
  /** The card's picture element, once it is rendered. */
  const imageOf = (name: string) => waitFor(() => {
    const image = screen.getByRole('link', { name: `Open ${name}` }).querySelector('img')
    if (image === null) throw new Error(`${name} has no picture yet`)
    return image
  })
  const picture = (item: Artifact) => `http://host/api/artifact-preview?path=${item.path}`
  const listing = (items: Artifact[]) => async (): Promise<ArtifactListValue> => ({ items, nextCursor: null, scanned: 1, total: 1 })
  const cardOf = (name: string) => screen.getByRole('link', { name: `Open ${name}` })

  it('shows a video\'s Host picture as a still, and plays the clip only when the picture fails', async () => {
    const clip = artifact('clip.mp4', 'video')
    mount(listing([clip]), keptList(), undefined, item => [picture(item), 'http://host/api/attachment-file?id=clip'])
    await screen.findByRole('link', { name: 'Open clip.mp4' })
    await waitFor(() => { expect(cardOf('clip.mp4').querySelector('img')?.getAttribute('src')).toBe(picture(clip)) })
    expect(cardOf('clip.mp4').querySelector('video')).toBeNull()

    fireEvent.error(cardOf('clip.mp4').querySelector('img') as HTMLImageElement)
    await waitFor(() => { expect(cardOf('clip.mp4').querySelector('video')?.getAttribute('src')).toBe('http://host/api/attachment-file?id=clip') })
  })

  it('asks the Host for the video of a film whose call stored a page, and for no other card', async () => {
    const film = { ...artifact('film.mp4', 'video'), callId: 'c1', pending: true as const }
    const prepareFilm = vi.fn()
    mount(listing([film, artifact('clip.mp4', 'video')]), keptList(), undefined, () => [], prepareFilm)
    await screen.findByRole('link', { name: 'Open film.mp4' })
    await waitFor(() => { expect(prepareFilm).toHaveBeenCalledWith(film) })
    expect(prepareFilm).toHaveBeenCalledTimes(1)
  })

  it('plays a hovered clip over its picture and shows the picture again when the card is left', async () => {
    const clip = artifact('hover.mp4', 'video')
    mount(listing([clip]), keptList(), undefined, item => [picture(item), 'http://host/api/attachment-file?id=clip'])
    await screen.findByRole('link', { name: 'Open hover.mp4' })
    fireEvent.load(await imageOf('hover.mp4'))
    fireEvent.mouseEnter(cardOf('hover.mp4'))
    await waitFor(() => { expect(cardOf('hover.mp4').querySelector('video')?.getAttribute('src')).toBe('http://host/api/attachment-file?id=clip') })
    expect(cardOf('hover.mp4').querySelector('video')?.autoplay).toBe(true)
    fireEvent.mouseLeave(cardOf('hover.mp4'))
    await waitFor(() => { expect(cardOf('hover.mp4').querySelector('video')).toBeNull() })
    expect(cardOf('hover.mp4').querySelector('img')).not.toBeNull()
  })
})

describe('reporting a picture of the page', () => {
  it('offers Report in the viewer in the iPhone and iPad app only', async () => {
    const picture = artifact('vase.png', 'image')
    mount(
      async () => ({ items: [picture], nextCursor: null, scanned: 1, total: 1 }),
      undefined, undefined, undefined, undefined, undefined, () => 'https://aeven.test/vase.png',
    )
    fireEvent.click(await screen.findByRole('link', { name: 'Open vase.png' }))
    const viewer = await screen.findByRole('dialog')
    const before = viewer.innerHTML
    expect(within(viewer).queryByRole('button', { name: 'Report' })).toBeNull()

    const report = vi.fn()
    act(() => {
      publishSafetyActions({
        labels: { report: 'Report', block: '', blocked: '', more: () => '' }, blocked: new Set(), report, block: () => {},
      })
    })
    fireEvent.click(within(viewer).getByRole('button', { name: 'Report' }))
    expect(report).toHaveBeenCalledWith({
      kind: 'picture', subject: { sessionId: 'session-1' }, excerpt: 'vase.png', pictures: ['https://aeven.test/vase.png'],
    })

    act(() => { publishSafetyActions(undefined) })
    expect(viewer.innerHTML).toBe(before)
  })
})
