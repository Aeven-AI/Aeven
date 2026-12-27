import type { AssistantBlock } from '@aeven/client-ui-conversation/client'

/**
 * Test whether Assistant blocks contain a user-facing reply rather than only
 * reasoning or Tool-call protocol material.
 * @param blocks - Assistant content blocks.
 * @returns whether the blocks contain visible reply content.
 */
export function hasAssistantReplyContent(blocks: readonly AssistantBlock[]): boolean {
  return blocks.some((block) => {
    if (block.kind === 'reasoning' || block.kind === 'tool-call') return false
    if (block.kind === 'text') return block.text.trim() !== ''
    return true
  })
}

/**
 * Count the characters of the reply text in Assistant blocks, for a client that reserves a row's room before drawing it.
 * @param blocks - Assistant content blocks.
 * @returns the length of the text blocks together.
 */
export function assistantReplyLength(blocks: readonly AssistantBlock[]): number {
  let length = 0
  for (const block of blocks) if (block.kind === 'text') length += block.text.length
  return length
}
