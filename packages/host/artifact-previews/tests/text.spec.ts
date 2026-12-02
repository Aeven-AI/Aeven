/**
 * The document page a Markdown or plain text file's card picture is drawn from: Markdown renders as a document, raw
 * HTML in it shows as text, and plain text keeps its lines.
 */

import { describe, expect, it } from 'vitest'
import { documentPage } from '../src/text.ts'

describe('documentPage', () => {
  it('renders Markdown as a complete, offline document', () => {
    const page = documentPage('# Plan\n\n- one\n- two', true)
    expect(page.startsWith('<!doctype html>')).toBe(true)
    expect(page).toContain('<h1>Plan</h1>')
    expect(page).toContain('<li>one</li>')
    expect(page).not.toMatch(/<(link|script)\b/u)
  })

  it('shows raw HTML in a Markdown file as text, so the picture never runs what the file embeds', () => {
    const page = documentPage('<script>alert(1)</script>\n\ntext', true)
    expect(page).not.toContain('<script>alert(1)</script>')
    expect(page).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
  })

  it('leaves a Markdown file\'s YAML front matter out, and keeps a plain text file\'s opening as written', () => {
    const page = documentPage('---\ntitle: The sidebar\ndescription: Workspaces\n---\n\n# The sidebar\n\n---\n\nrule above', true)
    expect(page).not.toContain('title: The sidebar')
    expect(page).toContain('<h1>The sidebar</h1>')
    expect(page).toContain('<hr>')
    expect(documentPage('---\ntitle: kept\n---\n', false)).toContain('title: kept')
  })

  it('keeps plain text\'s lines in a preformatted block, escaped', () => {
    const page = documentPage('a < b\nline two', false)
    expect(page).toContain('<pre class="plain">a &lt; b\nline two</pre>')
  })
})
