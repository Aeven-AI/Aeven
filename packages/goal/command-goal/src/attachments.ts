/**
 * Objective reference images shared by the goal commands.
 * @module @aeven/command-goal/attachments
 */

import type { CommandInvocation } from '@aeven/commands'
import { createUserMessage } from '@aeven/llm'

/**
 * Submit the invocation's admitted composer images as one model-visible user
 * message ahead of the goal's next round. The images precede a fixed text
 * block naming their role, so a later goal round reads them from ordinary
 * session history without the goal domain storing attachment state.
 * @param invocation - the command invocation carrying the admitted images.
 */
export function submitObjectiveAttachments(invocation: CommandInvocation): void {
  if (invocation.attachments.length === 0) return
  invocation.agent.followup(createUserMessage({
    content: [...invocation.attachments, { type: 'text', text: 'Reference images for the goal objective.' }],
    source: { kind: 'user' },
  }))
}
