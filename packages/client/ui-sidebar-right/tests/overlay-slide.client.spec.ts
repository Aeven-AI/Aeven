/** The right sidebar's motion where it overlays the conversation. */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const css = readFileSync(fileURLToPath(new URL('../src/client/SidebarRightRoot.module.css', import.meta.url)), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\s+/g, ' ')

describe('SidebarRightRoot.module.css, overlaying', () => {
  it('slides at its open width, and empties before a tenth of the way out', () => {
    const duration = 'var(--dsw-aeven-rightbar-transition-duration)'
    // Nothing changes width on the way, so nothing is laid out.
    expect(css).toContain(`:global([data-rightbar-overlay]) .root .content { width: var(--avn-frame-rightbar-open-width); transform: translateX(var(--avn-frame-rightbar-open-width)); transition: transform ${duration} var(--dsw-aeven-rightbar-transition-timing); }`)
    expect(css).toContain(':global([data-rightbar-overlay]) .root.visible .content { transform: translateX(0px); }')
    // The slide's curve has moved the edge a tenth of its way after 4.2% of its time; the body is gone by then.
    expect(css).toContain(`:global([data-rightbar-overlay]) .root .sideContent { width: 100%; transition: opacity calc(${duration} * 0.045) linear; }`)
  })
})
