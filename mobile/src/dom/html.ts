/** Markup given as a string (`dangerouslySetInnerHTML`), as the elements it describes. */

import { createElement, Fragment, type ReactNode } from 'react'
import { parseDocument } from 'htmlparser2'

interface MarkupNode { readonly type: string; readonly name?: string; readonly data?: string; readonly attribs?: Readonly<Record<string, string>>; readonly children?: readonly MarkupNode[] }
type ElementType = (tag: string) => (props: Record<string, unknown>) => ReactNode

function styleOf(text: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const entry of text.split(/;(?![^(]*\))/u)) {
    const at = entry.indexOf(':')
    if (at < 0) continue
    const name = entry.slice(0, at).trim()
    out[name.startsWith('--') ? name : name.replaceAll(/-([a-z])/gu, (_match, letter: string) => letter.toUpperCase())] = entry.slice(at + 1).trim()
  }
  return out
}

function build(nodes: readonly MarkupNode[], elementType: ElementType): ReactNode[] {
  return nodes.flatMap((node, index): ReactNode[] => {
    if (node.type === 'text') return [node.data ?? '']
    if (node.name === undefined || node.name === 'script') return []
    const { class: className, style, ...attributes } = node.attribs ?? {}
    const props = { ...attributes, ...className === undefined ? {} : { className }, ...style === undefined ? {} : { style: styleOf(style) }, key: index }
    return [createElement(elementType(node.name) as never, props as never, ...build(node.children ?? [], elementType))]
  })
}

const LIMIT = 300
const parsed = new Map<string, ReactNode>()

/** The markup's elements; the same markup gives the same elements, so nothing under them renders twice. */
export function markup(html: string, elementType: ElementType): ReactNode {
  let content = parsed.get(html)
  if (content === undefined) {
    // SVG names such as `viewBox` keep their case.
    const { children } = parseDocument(html, { lowerCaseTags: false, lowerCaseAttributeNames: false, recognizeSelfClosing: true }) as unknown as { children: readonly MarkupNode[] }
    const built = build(children, elementType)
    content = built.length === 1 ? built[0] : createElement(Fragment, null, ...built)
    if (parsed.size >= LIMIT) for (const key of [...parsed.keys()].slice(0, LIMIT / 2)) parsed.delete(key)
    parsed.set(html, content)
  }
  return content
}
