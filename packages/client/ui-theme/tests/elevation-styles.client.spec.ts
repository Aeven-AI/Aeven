/**
 * Elevation stylesheet contract, asserted against the CSS text on disk:
 * gradient-shadow-text.css composes the elevation tokens from a rebindable
 * 1px stroke plus soft layers, and no package rule pairs an
 * lv/elevation box-shadow with a neutral-border-token border — elevated
 * surfaces draw their neutral stroke inside the elevation shadow (border: 0),
 * never as a layout-consuming border beside it. State-colored borders (for
 * example the warn approval panels) stay real borders and are out of scope.
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { packageStylesheets, parseRules } from './stylesheet-scan.ts'

/** Stroke-color indirection components may rebind per surface or state. */
const STROKE_COLOR = '--dsw-elevation-stroke-color'
/** Shadow-token references that mark a rule as an elevated surface. */
const ELEVATED_SHADOW = /--dsw-(?:shadow-lv|elevation-)/
/** Neutral border tokens; the state palette (--dsw-alias-state-*) stays allowed. */
const NEUTRAL_BORDER = /--dsw-alias-border-/

const sheetCss = readFileSync(
  fileURLToPath(new URL('../src/styles/gradient-shadow-text.css', import.meta.url)), 'utf8')

describe('elevation tokens', () => {
  const rules = parseRules(sheetCss)
  const bodyOnly = new Map(rules
    .filter(rule => rule.selectors.length === 1 && rule.selectors[0] === 'body')
    .flatMap(rule => rule.declarations))
  const perElement = new Map(rules
    .filter(rule => rule.selectors.includes('body *'))
    .flatMap(rule => rule.declarations))

  it('defaults the stroke color on body alone, so a surface rebind inherits', () => {
    // Declared per element, `body *` would beat inheritance on every
    // descendant and a surface's rebind could not reach the box that carries
    // the shadow; declared on body alone, the rebind inherits down.
    expect(bodyOnly.get(STROKE_COLOR)).toBe('var(--dsw-alias-border-l4)')
    expect(perElement.has(STROKE_COLOR)).toBe(false)
  })

  it('declares the derived values per element, so a stroke rebind takes effect', () => {
    // A custom property computes with var() already substituted, and
    // descendants inherit that computed value: derived tokens declared only on
    // body would bake in body's stroke color, making every
    // --dsw-elevation-stroke-color rebind a no-op. Per-element declarations
    // re-substitute against the color each element sees (the same contract
    // scrollbar.css states for --avn-scrollbar-thumb).
    expect(perElement.get('--dsw-elevation-stroke')).toBe(`0 0 0 1px var(${STROKE_COLOR})`)
    for (const name of ['--dsw-elevation-panel', '--dsw-elevation-soft']) {
      expect(perElement.get(name), name).toMatch(/^var\(--dsw-elevation-stroke\), 0 /)
      expect(bodyOnly.has(name), name).toBe(false)
    }
  })

  it('separates popups and modals by shadow alone', () => {
    expect(perElement.get('--dsw-elevation-prominent')).toBe('0 3px 8px 0 rgba(0, 0, 0, 0.04), 0 0 20px 0 rgba(0, 0, 0, 0.05)')
  })
})

/**
 * Rules pairing an lv/elevation box-shadow with a neutral-border-token border.
 * @param css - stylesheet text.
 * @returns the offending selectors, in source order.
 */
function neutralBordersBesideElevation(css: string): string[] {
  return parseRules(css)
    .filter(rule => rule.declarations
      .some(([property, value]) => property === 'box-shadow' && ELEVATED_SHADOW.test(value)))
    .filter(rule => rule.declarations.some(([property, value]) =>
      property.startsWith('border') && !property.startsWith('border-radius') && NEUTRAL_BORDER.test(value)))
    .map(rule => rule.selectors.join(', '))
}

describe('elevated surfaces carry no neutral border', () => {
  it('rejects a rule that pairs the shadow with a neutral border', () => {
    expect(neutralBordersBesideElevation(
      '.a { box-shadow: var(--dsw-elevation-panel); border: 1px solid var(--dsw-alias-border-l2); }',
    )).toEqual(['.a'])
    expect(neutralBordersBesideElevation(
      '.a { box-shadow: var(--dsw-elevation-panel); border: 0; }',
    )).toEqual([])
  })

  it('never pairs an lv/elevation shadow with a neutral border token under packages/', () => {
    // A 1px border beside the elevation stroke double-draws the outline and
    // shifts layout by the border width; the stroke belongs to the shadow.
    const paired = packageStylesheets().flatMap(file =>
      neutralBordersBesideElevation(readFileSync(file, 'utf8'))
        .map(selectors => `${file} ${selectors}`))
    expect(paired).toEqual([])
  })
})

/** A length below one pixel, such as `0.5px` or `.5px`. */
const SUB_PIXEL = /^0?\.\d+px$/
/** Border and outline properties, whose values carry the line width. */
const LINE_PROPERTY = /^(?:border|outline)(?:-(?:top|bottom|left|right|block|inline)(?:-start|-end)?)?(?:-width)?$/
/** A box-shadow ring: no offset, no blur, a sub-pixel spread. */
const SUB_PIXEL_RING = /(?:^|[\s,(])0 0 0 0?\.\d+px/

/**
 * Lines drawn thinner than one pixel: a border or outline width, a box-shadow
 * ring (also through a custom property), or a line-sized height or width.
 * Offset drop shadows such as `0 0.5px 0.5px` are not lines and pass.
 * @param css - stylesheet text.
 * @returns `<selectors> <property>: <value>` for each offence, in source order.
 */
function subPixelLines(css: string): string[] {
  const found: string[] = []
  for (const rule of parseRules(css)) {
    for (const [property, value] of rule.declarations) {
      const line = (LINE_PROPERTY.test(property) && value.split(/[\s,()]+/).some(token => SUB_PIXEL.test(token)))
        || ((property === 'box-shadow' || property.startsWith('--')) && SUB_PIXEL_RING.test(value))
        || ((property === 'height' || property === 'width') && SUB_PIXEL.test(value))
      if (line) found.push(`${rule.selectors.join(', ')} ${property}: ${value}`)
    }
  }
  return found
}

describe('borders, rings, and divider lines are at least 1px', () => {
  it('rejects a sub-pixel border, ring, and divider and passes a drop shadow', () => {
    expect(subPixelLines('.a { border: 0.5px solid var(--dsw-alias-border-l2); }'))
      .toEqual(['.a border: 0.5px solid var(--dsw-alias-border-l2)'])
    expect(subPixelLines('.a { border-top: .5px solid red; outline: 0.5px solid red; }')).toHaveLength(2)
    expect(subPixelLines('.a { box-shadow: inset 0 0 0 0.5px red; --ring: 0 0 0 0.5px red; }')).toHaveLength(2)
    expect(subPixelLines('.a { background: var(--dsw-alias-border-l2); height: 0.5px; }')).toEqual(['.a height: 0.5px'])
    expect(subPixelLines('.a { border: 1px solid red; box-shadow: 0 0.5px 0.5px rgba(0, 0, 0, 0.08); }')).toEqual([])
  })

  it('draws no line thinner than 1px under packages/', () => {
    const thin = packageStylesheets().flatMap(file =>
      subPixelLines(readFileSync(file, 'utf8')).map(offence => `${file} ${offence}`))
    expect(thin).toEqual([])
  })
})
