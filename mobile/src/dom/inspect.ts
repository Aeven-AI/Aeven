/** Development aid: writes the mounted element tree with sizes to the log, without any of its text. */

import { compute } from './computed'
import type { DomElement } from './document'

/** Log an element and its children down to a depth. */
export function logTree(element: DomElement, depth: number, indent = 0): void {
  const rect = element.getBoundingClientRect()
  const style = element.node === undefined ? undefined : compute(element.node)
  const box = style === undefined ? '' : ['display', 'position', 'flexDirection', 'flexGrow', 'flexShrink', 'flexBasis', 'width', 'height', 'minHeight', 'alignSelf', 'opacity']
    .map(name => name === 'display' ? style.display : style.box[name] === undefined ? '' : `${name}:${String(style.box[name])}`).filter(Boolean).join(' ')
  console.log(`TREE ${'.'.repeat(indent)}${element.localName}${element.className === '' ? '' : `.${element.className.split(' ').slice(0, 2).join('.')}`} [${[rect.x, rect.y, rect.width, rect.height].map(Math.round).join(',')}] ${box}`)
  if (depth > 0) for (const child of element.children) logTree(child, depth - 1, indent + 1)
}
