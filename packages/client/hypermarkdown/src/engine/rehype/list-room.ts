import { visit } from 'unist-util-visit'

import type { Root as HastRoot } from 'hast'

/**
 * How many characters of room the markers of a numbered list need. The stylesheet's own room is for one digit and its
 * point; a list whose last number has more says so in `--max-digits`.
 * @param start - the list's first number.
 * @param count - how many items it has.
 * @returns the room in characters, or undefined while the stylesheet's own is enough.
 */
export function listRoom(start: number, count: number): number | undefined {
  const digits = String(start + count - 1).length
  return digits < 2 ? undefined : digits + 1
}

/**
 * State on each numbered list the room its longest number needs.
 * @returns The rehype transform; it belongs after sanitization, which drops styles.
 */
export function rehypeListRoom(): (tree: HastRoot) => void {
  return (tree) => {
    visit(tree, { tagName: 'ol' }, (node) => {
      if (node.type !== 'element') return
      const count = node.children.filter(child => child.type === 'element' && child.tagName === 'li').length
      const room = listRoom(Number(node.properties['start'] ?? 1), count)
      if (room !== undefined) node.properties['style'] = `--max-digits: ${String(room)}`
    })
  }
}
