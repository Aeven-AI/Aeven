/** Where the draft's caret is drawn, also while the editor does not have the focus and the page has no selection in it. */

import { $getSelection, $isElementNode, $isRangeSelection } from 'lexical'
import type { LexicalEditor } from 'lexical'

/**
 * Measure the caret of an editor's own selection.
 * @param editor - the editor, bound to its root element.
 * @returns the caret's place in the window, or undefined where the document has no caret or it is not drawn.
 */
export function caretRect(editor: LexicalEditor): DOMRect | undefined {
  return editor.getEditorState().read(() => {
    const selection = $getSelection()
    if (!$isRangeSelection(selection)) return undefined
    const { key, offset } = selection.focus
    const host = editor.getElementByKey(key)
    if (host === null) return undefined
    const node = selection.focus.getNode()
    if (!$isElementNode(node)) {
      const text = host.ownerDocument.createTreeWalker(host, NodeFilter.SHOW_TEXT).nextNode()
      if (text === null) return host.getBoundingClientRect()
      const range = host.ownerDocument.createRange()
      range.setStart(text, Math.min(offset, text.textContent?.length ?? 0))
      const rect = range.getBoundingClientRect()
      // Some engines give a collapsed range no place at a line's edge.
      return rect.height === 0 ? host.getBoundingClientRect() : rect
    }
    // Between two children the caret stands on the line of the one after it; at the end of an empty last line that is
    // the line break the editor draws for it.
    const next = node.getChildAtIndex(offset)
    const line = next === null ? host.lastElementChild : editor.getElementByKey(next.getKey())
    return (line ?? host).getBoundingClientRect()
  })
}
