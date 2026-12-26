import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

// A host that draws every tag with a component of its own, as the native app does, replaces this module.
vi.mock('../../src/engine/element-tag.ts', () => ({
  isTag: (type: unknown, tag: string) => type === tag || (tag === 'section' && type === Section),
}))

import Renderer from '../../src/engine/renderer.tsx'

function Section(props: { children?: ReactNode; className?: string }) {
  return <section className={props.className}>{props.children}</section>
}

describe('HyperMarkdown footnote section of a streamed reply', () => {
  it('is drawn when the host draws the section tag with its own component', () => {
    const renderer = new Renderer({ streaming: true, animation: false, components: { section: Section } })

    renderer.streamMd('Text[^1]\n\n', true, false, false)
    renderer.streamMd('[^1]: Note', true, false, true)

    const markup = renderToStaticMarkup(renderer.render())

    expect(markup).toContain('<section')
    expect(markup).toContain('Note')
  })

  it('draws the way back as the arrow in its text form, which a phone does not replace with an emoji', () => {
    const renderer = new Renderer({ streaming: true, animation: false, components: { section: Section } })

    renderer.streamMd('Text[^1]\n\n[^1]: Note', true, false, true)

    expect(renderToStaticMarkup(renderer.render())).toContain('\u21A9\uFE0E</a>')
  })
})
