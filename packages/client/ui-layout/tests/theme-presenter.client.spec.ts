// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DEFAULT_FONT_SIZE, secondaryFontSize } from '@aeven/client-ui-theme/src/theme-settings.ts'
import type { ThemeSnapshot } from '@aeven/client-ui-theme/client'
import { DARK_ATTRIBUTE, ThemePresenter } from '@aeven/client-ui-layout/src/client/theme-presenter.ts'

const LIGHT_THEME_COLOR = 'rgb(255, 255, 255)'
const DARK_THEME_COLOR = 'rgb(21, 21, 23)'

function snapshot(
  colorScheme: 'light' | 'dark',
  tokens: Record<string, string> = {},
  fontSize = DEFAULT_FONT_SIZE,
): ThemeSnapshot {
  // The presenter must key off colorScheme, not the id — keep them distinct.
  const active = { id: `${colorScheme}-test`, colorScheme, tokens }
  // ui-theme resolves the secondary tier before publishing; mirror that here.
  return {
    preference: colorScheme, fontSize, regularFontSize: fontSize, mobileFontSize: fontSize,
    secondaryFontSize: secondaryFontSize(fontSize), active, themes: [active], revision: 1,
  }
}

function clearThemePresentation(): void {
  document.head.querySelectorAll('meta[name="theme-color"], style[data-theme-presenter-test]').forEach((node) => { node.remove() })
}

function themeColorMeta(): HTMLMetaElement | null {
  return document.head.querySelector<HTMLMetaElement>('meta[name="theme-color"]')
}

beforeEach(() => {
  clearThemePresentation()
  document.documentElement.style.removeProperty('color-scheme')
  document.documentElement.style.removeProperty('background-color')
  document.body.removeAttribute(DARK_ATTRIBUTE)
  document.body.removeAttribute('style')
  const style = document.createElement('style')
  style.dataset.themePresenterTest = ''
  style.textContent = `
    body { background-color: ${LIGHT_THEME_COLOR}; }
    body[${DARK_ATTRIBUTE}] { background-color: ${DARK_THEME_COLOR}; }
  `
  document.head.append(style)
})

afterEach(clearThemePresentation)

describe('ThemePresenter', () => {
  it('paints the document canvas in the palette and follows a theme switch', () => {
    const presenter = new ThemePresenter()
    presenter.apply(snapshot('dark'))
    expect(document.documentElement.style.backgroundColor).toBe(DARK_THEME_COLOR)
    presenter.apply(snapshot('light'))
    expect(document.documentElement.style.backgroundColor).toBe(LIGHT_THEME_COLOR)
    presenter.dispose()
    expect(document.documentElement.style.backgroundColor).toBe('')
  })

  it('adopts the theme-color meta the index bootstrap inserted instead of adding a second', () => {
    const booted = document.createElement('meta')
    booted.name = 'theme-color'
    booted.id = 'avn-theme-color'
    booted.content = LIGHT_THEME_COLOR
    document.head.append(booted)
    const presenter = new ThemePresenter()
    presenter.apply(snapshot('dark'))
    expect(document.head.querySelectorAll('meta[name="theme-color"]')).toHaveLength(1)
    expect(booted.content).toBe(DARK_THEME_COLOR)
  })

  it('light scheme sets root color-scheme and leaves the dark attribute absent', () => {
    const presenter = new ThemePresenter()
    presenter.apply(snapshot('light'))
    expect(document.documentElement.style.colorScheme).toBe('light')
    expect(document.body.hasAttribute(DARK_ATTRIBUTE)).toBe(false)
    expect(themeColorMeta()?.content).toBe(LIGHT_THEME_COLOR)
  })

  it('dark scheme sets root color-scheme, the attribute, and metadata; switching to light updates one node', () => {
    const presenter = new ThemePresenter()
    presenter.apply(snapshot('dark'))
    const meta = themeColorMeta()
    expect(document.documentElement.style.colorScheme).toBe('dark')
    expect(document.body.hasAttribute(DARK_ATTRIBUTE)).toBe(true)
    expect(meta?.content).toBe(DARK_THEME_COLOR)
    presenter.apply(snapshot('light'))
    expect(document.documentElement.style.colorScheme).toBe('light')
    expect(document.body.hasAttribute(DARK_ATTRIBUTE)).toBe(false)
    expect(themeColorMeta()).toBe(meta)
    expect(meta?.content).toBe(LIGHT_THEME_COLOR)
    expect(document.head.querySelectorAll('meta[name="theme-color"]')).toHaveLength(1)
  })

  it('applies tokens as inline variables and clears the previous set on theme change', () => {
    const presenter = new ThemePresenter()
    presenter.apply(snapshot('dark', { '--dsw-alias-bg': '#111', '--dsw-alias-fg': '#eee' }))
    expect(document.body.style.getPropertyValue('--dsw-alias-bg')).toBe('#111')
    expect(document.body.style.getPropertyValue('--dsw-alias-fg')).toBe('#eee')
    presenter.apply(snapshot('light', { '--dsw-alias-bg': '#fff' }))
    expect(document.body.style.getPropertyValue('--dsw-alias-bg')).toBe('#fff')
    // The old theme's extra variable is gone, not merged.
    expect(document.body.style.getPropertyValue('--dsw-alias-fg')).toBe('')
  })

  it('publishes the content font size and follows changes', () => {
    const presenter = new ThemePresenter()
    presenter.apply(snapshot('light'))
    expect(document.body.style.getPropertyValue('--avn-content-font-size'))
      .toBe(`${String(DEFAULT_FONT_SIZE)}px`)
    presenter.apply(snapshot('light', {}, 17))
    expect(document.body.style.getPropertyValue('--avn-content-font-size')).toBe('17px')
  })

  it('publishes the secondary size from the same snapshot, never landing on 13px', () => {
    const presenter = new ThemePresenter()
    presenter.apply(snapshot('light', {}, 16))
    expect(document.body.style.getPropertyValue('--avn-content-font-size-secondary')).toBe('14px')
    // 14 and 15 hold the floor: the tier's step under them would be 13px.
    presenter.apply(snapshot('light', {}, 14))
    expect(document.body.style.getPropertyValue('--avn-content-font-size-secondary')).toBe('14px')
    presenter.apply(snapshot('light', {}, 13))
    expect(document.body.style.getPropertyValue('--avn-content-font-size-secondary')).toBe('12px')
  })

  it('dispose removes color-scheme, the attribute, the font-size axis, and every applied variable, sparing foreign inline styles', () => {
    document.body.style.setProperty('--foreign', 'kept')
    const presenter = new ThemePresenter()
    presenter.apply(snapshot('dark', { '--dsw-alias-bg': '#111' }))
    const meta = themeColorMeta()
    presenter.dispose()
    expect(document.documentElement.style.colorScheme).toBe('')
    expect(document.body.hasAttribute(DARK_ATTRIBUTE)).toBe(false)
    expect(document.body.style.getPropertyValue('--dsw-alias-bg')).toBe('')
    expect(document.body.style.getPropertyValue('--avn-content-font-size')).toBe('')
    expect(document.body.style.getPropertyValue('--avn-content-font-size-secondary')).toBe('')
    expect(document.body.style.getPropertyValue('--foreign')).toBe('kept')
    expect(meta?.isConnected).toBe(false)
  })
})
