/** Recognizes the control messages the Electron shell sends its Host over Node IPC. */
import type { DesktopHostCommand } from './index.ts'
import { isProxyAnswer } from './system-proxy.ts'

/** Commands that carry nothing but their name. */
const NAMED: ReadonlySet<unknown> = new Set(['shutdown', 'activity', 'suspend', 'resume'])

/**
 * Whether an IPC message is a command this Host knows; anything else stops the Host.
 * @param message - the message as received.
 * @returns whether it is a command.
 */
export function isDesktopHostCommand(message: unknown): message is DesktopHostCommand {
  if (typeof message !== 'object' || message === null) return false
  return NAMED.has((message as { type?: unknown }).type) || isProxyAnswer(message)
}
