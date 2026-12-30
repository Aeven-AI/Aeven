import React, { memo } from 'react'

import { isTag } from './element-tag.ts'
import * as runtime from './runtime.ts'

interface AnchorProps extends React.AnchorHTMLAttributes<HTMLAnchorElement> {
  renderer?: unknown
  scrollDown?: unknown
  // remark-rehype marks references with `true` and back-references with `''`.
  'data-footnote-ref'?: string | boolean
  'data-footnote-backref'?: string | boolean
}

interface FootnoteChildProps {
  children?: React.ReactNode
}

/**
 * Anchors rendered from markdown. Ordinary links open in a new tab; footnote
 * references and back-references stay in the page and jump by hash.
 */
function MarkdownLink(props: AnchorProps) {
  const { renderer: _renderer, scrollDown: _scrollDown, ...rest } = props
  const comProps: React.AnchorHTMLAttributes<HTMLAnchorElement> = { ...rest }

  const footnoteRef = isMarked(props['data-footnote-ref'])
  const footnoteBackref = isMarked(props['data-footnote-backref'])

  if (!footnoteRef && !footnoteBackref) {
    return (
      <a target="_blank" rel="noreferrer" {...comProps}>
        {comProps.children}
      </a>
    )
  }

  let children = comProps.children

  comProps.href = runtime.currentPath() + '/' + comProps.href

  if (footnoteRef) {
    children = footnoteLabel(comProps.id, children)
  }

  return (
    <a
      {...comProps}
      onClick={(event) => {
        event.preventDefault()
        event.stopPropagation()
        jump(event.currentTarget, props.href ?? '')
      }}
    >
      {children}
    </a>
  )
}

/**
 * Jump to a footnote or back to its reference. Every document on the page numbers
 * its footnotes from 1, so ids repeat, and a hash reaches only the first match:
 * a target of the link's own document that is not that one is scrolled to directly.
 */
function jump(link: HTMLAnchorElement, href: string): void {
  const own = [...link.closest('.hypermarkdown')?.querySelectorAll('[id]') ?? []]
    .find(element => `#${element.id}` === href || `#${encodeURIComponent(element.id)}` === href)

  if (own === undefined || own === document.getElementById(own.id)) {
    window.location.hash = href
  } else {
    own.scrollIntoView()
  }
}

/** A footnote marker attribute is present whether it carries `''` or `true`. */
function isMarked(value: string | boolean | undefined): boolean {
  return value !== undefined && value !== false
}

/**
 * A footnote reference shows its number. Streaming can leave the wrong text in
 * place, so it is replaced with the number carried by the element id.
 */
function footnoteLabel(
  id: string | undefined,
  children: React.ReactNode,
): React.ReactNode {
  let current
  let first

  if (typeof id !== 'string') {
    return children
  }

  const value = id.replace('user-content-fnref-', '')

  if (!React.isValidElement<FootnoteChildProps>(children)) {
    if (Array.isArray(children)) {
      first = children[0]

      if (
        React.isValidElement<FootnoteChildProps>(first) &&
        isTag(first.type, 'span')
      ) {
        current = first.props.children

        if (String(value) !== String(current)) {
          return [
            React.cloneElement(first, undefined, value),
            ...children.slice(1),
          ]
        }
      }
    }

    return String(value) === String(children) ? children : value
  }

  if (isTag(children.type, 'span')) {
    current = children.props.children
    return String(value) === String(current)
      ? children
      : React.cloneElement(children, undefined, value)
  }

  return children
}

// Re-renders only when the destination changes, as the class did.
const MemoMarkdownLink = memo(
  MarkdownLink,
  (prev, next) => prev.href === next.href,
)

MemoMarkdownLink.displayName = 'MarkdownLink'

export default MemoMarkdownLink
