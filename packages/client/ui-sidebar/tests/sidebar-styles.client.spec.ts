/** Sidebar shell style contracts shared with its slot-owned controls. */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const css = readFileSync(fileURLToPath(new URL('../src/client/SidebarRoot.module.css', import.meta.url)), 'utf8')

/**
 * Declarations of one exact selector at the sheet's top level, keyed by
 * property. Rules nested in an at-rule are skipped: the reduced-motion block
 * restates several of these selectors, and folding it in here would report the
 * override in place of the base value each test is asking about.
 * @param selector - exact selector text.
 * @returns the normalized declarations, or undefined when absent.
 */
function declarations(selector: string): Map<string, string> | undefined {
  const withoutComments = css
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/@media[^{]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, ' ')
  const found = new Map<string, string>()
  for (const [, selectorList = '', body = ''] of withoutComments.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!selectorList.split(',').map(value => value.trim()).includes(selector)) continue
    for (const part of body.split(';')) {
      const colon = part.indexOf(':')
      if (colon === -1) continue
      found.set(part.slice(0, colon).trim(), part.slice(colon + 1).trim().replace(/\s+/g, ' '))
    }
  }
  return found.size === 0 ? undefined : found
}

describe('SidebarRoot.module.css', () => {
  it('uses the Aeven panel and row geometry', () => {
    expect(declarations('.root')?.get('--avn-sidebar-inline-padding')).toBe('var(--dsw-aeven-sidebar-row-inset)')
    expect(declarations('.content')?.get('padding-top')).toBe('8px')
    const panel = declarations('.panel')
    expect(panel?.get('border-top-right-radius')).toBe('var(--dsw-aeven-sidebar-panel-radius)')
    expect(panel?.get('background')).toBe('var(--dsw-specific-sidebar-fill)')
    expect(panel?.get('opacity')).toBe('0')
    expect(declarations('.visible .panel')?.get('opacity')).toBe('1')
    // The opaque fill alone separates the panel from the conversation: the
    // drop shadow it carries is fully transparent.
    expect(panel?.get('filter')).toBe('drop-shadow(0 4px 16px rgba(0, 0, 0, 0))')
    expect(panel?.get('bottom')).toBe('-2px')
    // Rows take Aeven's control height and the shell's shared inline inset.
    expect(declarations('.newSession')?.get('height')).toBe('var(--dsw-aeven-control-size)')
    expect(declarations('.newSession')?.get('padding')).toBe('0 var(--avn-sidebar-inline-padding)')
    expect(declarations('.regionArea')?.get('margin')).toBe('0')
    expect(declarations('.regionArea')?.get('padding')).toBe('0')
  })

  it('collapses by clipping its seats in place, never repositioning them', () => {
    // The content column carries the whole collapse, and the column itself
    // travels with it, so nothing switches to fixed positioning mid-slide.
    expect(declarations('.content')?.get('position')).toBe('absolute')
    expect(declarations('.content')?.get('width')).toBe('var(--avn-sidebar-open-width)')
    expect(declarations('.root')?.get('--avn-sidebar-open-width')).toBe('0px')
    expect(declarations('.root')?.get('width')).toBe('0')
    expect(declarations('.root.visible')?.get('--avn-sidebar-open-width')).toBe('var(--dsw-aeven-sidebar-width)')
    expect(declarations('.root.visible')?.get('width')).toBe('var(--dsw-aeven-sidebar-width)')
    // Clipped, not unmounted or moved: the header row's seats shrink with the
    // column, and the row itself stays inert so no strip of it stands over the
    // conversation's own band while the column is folded away.
    expect(declarations('.header')?.get('pointer-events')).toBe('none')
    expect(declarations('.headerLeading')?.get('overflow')).toBe('hidden')
    expect(declarations('.headerActions')?.get('overflow')).toBe('hidden')
    expect(declarations('.headerLeading > *')?.get('pointer-events')).toBe('auto')
    expect(declarations('.headerActions > *')?.get('pointer-events')).toBe('auto')
    // The body clips; its inner column is the one scroller, so the New
    // Session link and the nav rows scroll with the browsing region under a
    // top fade pinned below the header row, and the foot stays at the bottom.
    expect(declarations('.sideContent')?.get('overflow')).toBe('hidden')
    expect(declarations('.sideContentInner')?.get('overflow-y')).toBe('auto')
    expect(declarations('.topFade')?.get('position')).toBe('sticky')
    expect(declarations('.topFade')?.get('top')).toBe('0')
    expect(declarations('.footArea')?.get('position')).toBe('sticky')
    expect(declarations('.footArea')?.get('bottom')).toBe('0')
  })

  it('animates every collapsing box on Aeven\'s single duration and curve', () => {
    const eased = 'width var(--dsw-aeven-sidebar-transition-duration) var(--dsw-aeven-sidebar-transition-timing)'
    expect(declarations('.root')?.get('transition')).toBe(eased)
    expect(declarations('.content')?.get('transition')).toBe(eased)
    expect(declarations('.panel')?.get('transition')).toBe(
      `${eased}, opacity var(--dsw-aeven-sidebar-transition-duration) var(--dsw-aeven-sidebar-transition-timing)`,
    )
    // Aeven fades the body linearly against the eased slide.
    expect(declarations('.sideContent')?.get('transition')).toBe(
      `${eased}, opacity var(--dsw-aeven-sidebar-transition-duration) linear`,
    )
    // The header's cluster fades with the body below it.
    // The header's search and controls fade with the rows below them.
    for (const seat of ['.headerLeading', '.headerActions']) {
      expect(declarations(seat)?.get('opacity')).toBe('0')
      expect(declarations(`.visible ${seat}`)?.get('opacity')).toBe('1')
      expect(declarations(seat)?.get('transition')).toBe('opacity var(--dsw-aeven-sidebar-transition-duration) linear')
    }
  })

  it('slides at its open width where it overlays the conversation, and empties before a tenth of the way out', () => {
    const start = css.lastIndexOf('@media screen and (max-width: 1024px) {')
    const overlay = css.slice(start, css.indexOf('@media', start + 1)).replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\s+/g, ' ')
    const duration = 'var(--dsw-aeven-sidebar-transition-duration)'
    const slide = `transform ${duration} var(--dsw-aeven-sidebar-transition-timing)`
    // Nothing changes width on the way, so nothing is laid out: the column moves and the rows move back inside it.
    expect(overlay).toContain(`.root .content { width: var(--dsw-aeven-sidebar-width); transform: translateX(calc(-1 * var(--dsw-aeven-sidebar-width))); transition: ${slide}; }`)
    expect(overlay).toContain(`.root .sideContentInner { transform: translateX(var(--dsw-aeven-sidebar-width)); transition: ${slide}; }`)
    // The slide's curve has moved the edge a tenth of its way after 4.2% of its time; the rows are gone by then.
    expect(overlay).toContain(`.root .sideContent { width: 100%; transition: opacity calc(${duration} * 0.045) linear; }`)
    // Folded, the header's seats stand unseen over the conversation's bar and take no press meant for it.
    expect(overlay).toContain('.root:not(.visible) .headerLeading > *, .root:not(.visible) .headerActions > * { pointer-events: none; }')
  })

  it('keeps the slotted brand row at the full artwork height', () => {
    expect(declarations('.brandIdentity')?.get('height')).toBe('24px')
    expect(declarations('.brandName')?.get('height')).toBe('24px')
    expect(declarations('.brandName')?.get('line-height')).toBe('1.5rem')
    expect(declarations('.brandName')?.get('font-size')).toBe('1.125rem')
  })
})
