// @vitest-environment jsdom
/** The way the Telegram sign-in card opens: a code to scan on a computer, the phone number on a phone. */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TelegramAccounts, type TelegramAccountsProps } from '../src/client/TelegramAccounts.tsx'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

/** Press Add on the page, with a coarse primary pointer on a phone. */
function add(phone: boolean) {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(pointer: coarse)' && phone }))
  const startTelegramQrPairing = vi.fn(() => Promise.resolve({ state: 'qr' as const }))
  const props = {
    t: (key: string) => key, busy: false, connections: [], refresh: vi.fn(), toggle: () => null, startTelegramQrPairing,
  } as unknown as TelegramAccountsProps
  render(<TelegramAccounts {...props} />)
  fireEvent.click(screen.getByRole('button', { name: 'telegramAdd' }))
  return startTelegramQrPairing
}

describe('the Telegram sign-in card', () => {
  it('opens on a code to scan on a computer', () => {
    expect(add(false)).toHaveBeenCalledOnce()
    expect(screen.queryByLabelText('telegramPhoneLabel')).toBeNull()
  })

  it('opens on the phone number on a phone, and still offers the code', () => {
    const scanned = add(true)
    expect(screen.getByLabelText('telegramPhoneLabel')).toBeTruthy()
    expect(scanned).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'telegramUseQr' }))
    expect(scanned).toHaveBeenCalledOnce()
  })
})
