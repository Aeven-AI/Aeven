// @vitest-environment jsdom
/**
 * The share dialog opens on what was already shared: it shows the existing link and the card stored for it without
 * drawing a new one, and its delete disc removes the link. Something not yet shared draws its card and shows no link;
 * a card drawn earlier in the page shows at once while it is drawn again.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { MessageShareId, MessageShareLink } from '@aeven/host-message-share/types'
import type { MessageId } from '@aeven/api-remotes/client'
import type { SessionId } from '@aeven/session/types'
import type { MessageSharePreview } from '@aeven/host-message-share/types'
import { DrawnCards } from '../src/client/drawn-cards.ts'
import { ShareDialog } from '../src/client/ShareDialog.tsx'
import { en } from '../src/client/locales.ts'

const t = ((key: keyof typeof en) => en[key]) as never

afterEach(() => { cleanup() })

const link: MessageShareLink = {
  shareId: 'abcdefghijklmnopqrstuv' as MessageShareId,
  url: 'https://aeven.test/s/abcdefghijklmnopqrstuv',
  card: 'https://aeven.test/s/abcdefghijklmnopqrstuv/og-v2.png',
  kind: 'message',
  title: 'The plan',
  sessionId: 'chat' as SessionId,
  messageId: 'message-1' as MessageId,
  createdAt: 1,
  updatedAt: 2,
}

const earlier: MessageSharePreview = { mediaType: 'image/png', data: 'ZWFybGllcg==' }

/** A promise the test settles by hand. */
function deferred<T>() {
  let settle!: (value: T) => void
  const promise = new Promise<T>((resolve) => { settle = resolve })
  return { promise, settle }
}

/** The dialog over verbs whose lookup answers `found`, whose last drawn card is `last`, and with `overrides` in place. */
function open(found: MessageShareLink | null, last?: MessageSharePreview, overrides: object = {}) {
  const verbs = {
    share: vi.fn(async () => ({ ok: true as const, value: link })),
    preview: vi.fn(async () => ({ ok: true as const, value: { mediaType: 'image/png' as const, data: 'ZHJhd24=' } })),
    drawn: vi.fn(() => last),
    existing: vi.fn(async () => ({ ok: true as const, value: found })),
    remove: vi.fn(async () => ({ ok: true as const, value: { removed: true as const } })),
    ...overrides,
  }
  render(
    <ShareDialog
      open
      {...verbs}
      title="Share message"
      description="Anyone with the link can view this response."
      failureText={() => 'refused'}
      onClose={() => {}}
      onManage={() => {}}
      t={t}
    />,
  )
  return verbs
}

describe('the share dialog', () => {
  it('shows an existing link with its stored card, and deletes it from its disc', async () => {
    const verbs = open(link)

    const field = await screen.findByLabelText(en['dialog.link'])
    expect((field as HTMLInputElement).value).toBe(link.url)
    expect(screen.getByAltText(en['dialog.preview']).getAttribute('src')).toBe(link.card)
    expect(verbs.preview).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: en['dialog.copy'] })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: en['manage.delete'] }))
    await waitFor(() => { expect(screen.queryByLabelText(en['dialog.link'])).toBeNull() })
    expect(verbs.remove).toHaveBeenCalledWith(link.shareId)
    expect(screen.getByRole('button', { name: en['dialog.share'] })).toBeTruthy()
  })

  it('draws the card of something not yet shared, and shows no link', async () => {
    const verbs = open(null)

    await waitFor(() => { expect(screen.getByAltText(en['dialog.preview']).getAttribute('src')).toBe('data:image/png;base64,ZHJhd24=') })
    expect(verbs.preview).toHaveBeenCalledTimes(1)
    expect(screen.queryByLabelText(en['dialog.link'])).toBeNull()
    expect(screen.getByRole('button', { name: en['dialog.manage'] })).toBeTruthy()
  })

  it('shows the card drawn earlier at once, and the one drawn now once it differs', async () => {
    const lookup = deferred<{ ok: true; value: MessageShareLink | null }>()
    const draw = deferred<{ ok: true; value: MessageSharePreview }>()
    const verbs = open(null, earlier, {
      existing: vi.fn(async () => await lookup.promise),
      preview: vi.fn(async () => await draw.promise),
    })

    expect(screen.getByAltText(en['dialog.preview']).getAttribute('src')).toBe('data:image/png;base64,ZWFybGllcg==')
    lookup.settle({ ok: true, value: null })
    await waitFor(() => { expect(verbs.preview).toHaveBeenCalledTimes(1) })
    expect(screen.getByAltText(en['dialog.preview']).getAttribute('src')).toBe('data:image/png;base64,ZWFybGllcg==')
    draw.settle({ ok: true, value: { mediaType: 'image/png', data: 'ZHJhd24=' } })
    await waitFor(() => { expect(screen.getByAltText(en['dialog.preview']).getAttribute('src')).toBe('data:image/png;base64,ZHJhd24=') })
  })

  it('keeps the card drawn earlier when drawing it again is refused', async () => {
    const verbs = open(null, earlier, { preview: vi.fn(async () => ({ ok: false as const, code: 'unavailable' as const })) })

    await waitFor(() => { expect(verbs.preview).toHaveBeenCalled() })
    expect(screen.getByAltText(en['dialog.preview']).getAttribute('src')).toBe('data:image/png;base64,ZWFybGllcg==')
  })
})

describe('the drawn cards', () => {
  it('keeps the most recently used cards up to its limit', () => {
    const cards = new DrawnCards(2)
    cards.keep('a', earlier)
    cards.keep('b', earlier)
    expect(cards.last('a')).toBe(earlier)
    cards.keep('c', earlier)

    expect(cards.last('b')).toBeUndefined()
    expect(cards.last('a')).toBe(earlier)
    expect(cards.last('c')).toBe(earlier)
  })
})
