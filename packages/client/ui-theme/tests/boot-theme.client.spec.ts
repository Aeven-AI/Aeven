// @vitest-environment jsdom
/** The theme bootstrap injection row and the resulting pre-plugin browser theme. */
import { runInNewContext } from 'node:vm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { bootThemeInjection } from '../src/boot-theme.ts'
import { MOBILE_DEVICE_QUERY, type ThemePreference } from '../src/theme-settings.ts'

const DARK_ATTRIBUTE = 'data-ds-dark-theme'

function mockSystemDark(matches: boolean): void {
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches }) as MediaQueryList))
}

function executeBootstrap(preference?: ThemePreference, fontSize?: number, mobileFontSize?: number): void {
  const row = bootThemeInjection(preference, fontSize, mobileFontSize)
  if (row.kind !== 'script') throw new Error('theme bootstrap row is not a script')
  runInNewContext(row.text, { document, matchMedia: globalThis.matchMedia, getComputedStyle })
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  document.documentElement.style.removeProperty('color-scheme')
  document.documentElement.style.removeProperty('background-color')
  document.getElementById('avn-theme-color')?.remove()
  document.body.removeAttribute(DARK_ATTRIBUTE)
  document.body.style.removeProperty('--avn-content-font-size')
  document.body.style.removeProperty('--avn-content-font-size-secondary')
})

describe('theme bootstrap row', () => {
  it('paints the document canvas and the browser chrome in the body background from first paint', () => {
    mockSystemDark(false)
    document.body.style.backgroundColor = 'rgb(17, 17, 17)'
    executeBootstrap('dark')
    expect(document.documentElement.style.backgroundColor).toBe('rgb(17, 17, 17)')
    const meta = document.getElementById('avn-theme-color')
    expect(meta?.getAttribute('name')).toBe('theme-color')
    expect(meta?.getAttribute('content')).toBe('rgb(17, 17, 17)')
    document.body.style.removeProperty('background-color')
  })

  it('is a body script row, so it runs before the shell mount', () => {
    mockSystemDark(false)
    const row = bootThemeInjection('dark')
    expect(row).toMatchObject({ kind: 'script', placement: 'body' })
    executeBootstrap('dark')
    expect(document.documentElement.style.colorScheme).toBe('dark')
    expect(document.body.hasAttribute(DARK_ATTRIBUTE)).toBe(true)
  })

  it('lets durable light override a dark OS and clears stale dark state', () => {
    document.body.setAttribute(DARK_ATTRIBUTE, '')
    mockSystemDark(true)
    executeBootstrap('light')
    expect(document.documentElement.style.colorScheme).toBe('light')
    expect(document.body.hasAttribute(DARK_ATTRIBUTE)).toBe(false)
  })

  it.each([
    [true, 'dark', true],
    [false, 'light', false],
  ] as const)('resolves system=%s to %s', (matches, colorScheme, dark) => {
    mockSystemDark(matches)
    executeBootstrap('system')
    expect(document.documentElement.style.colorScheme).toBe(colorScheme)
    expect(document.body.hasAttribute(DARK_ATTRIBUTE)).toBe(dark)
  })

  it('defaults to system and falls back to light when matchMedia is unavailable', () => {
    vi.stubGlobal('matchMedia', undefined)
    executeBootstrap()
    expect(document.documentElement.style.colorScheme).toBe('light')
    expect(document.body.hasAttribute(DARK_ATTRIBUTE)).toBe(false)
  })

  it('writes the durable content font size and defaults it to 16px', () => {
    mockSystemDark(false)
    executeBootstrap('light', 17)
    expect(document.body.style.getPropertyValue('--avn-content-font-size')).toBe('17px')
    executeBootstrap('light')
    expect(document.body.style.getPropertyValue('--avn-content-font-size')).toBe('16px')
  })

  it('writes the secondary size alongside it, so first paint already has both', () => {
    mockSystemDark(false)
    // 17 → 15px (two steps under); 14 → 14px, the floor where 13px would be.
    executeBootstrap('light', 17)
    expect(document.body.style.getPropertyValue('--avn-content-font-size-secondary')).toBe('15px')
    executeBootstrap('light', 14)
    expect(document.body.style.getPropertyValue('--avn-content-font-size-secondary')).toBe('14px')
  })

  it('writes the mobile size on a mobile device and defaults it to 17px', () => {
    vi.stubGlobal('matchMedia', vi.fn((query: string) => ({ matches: query === MOBILE_DEVICE_QUERY }) as MediaQueryList))
    executeBootstrap('light', 15, 20)
    expect(document.documentElement.style.fontSize).toBe('20px')
    expect(document.body.style.getPropertyValue('--avn-content-font-size')).toBe('20px')
    expect(document.body.style.getPropertyValue('--avn-content-font-size-secondary')).toBe('18px')
    executeBootstrap('light', 15)
    expect(document.body.style.getPropertyValue('--avn-content-font-size')).toBe('17px')
  })
})
