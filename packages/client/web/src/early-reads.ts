/**
 * The reads a page sends before its client code has loaded, when its last visit began with them.
 *
 * Each changes nothing on the Host, so sending one whose answer nobody takes costs a request and nothing else. The
 * page build writes this list into the inline script, and the boot hands it to the authority that offers the answers.
 * @module @aeven/client-web/src/early-reads
 */
import type { EarlyRead } from '@aeven/client-ui-auth-aeven'

/** The Session list, the workspace list, and the first page of the chat the page address names. */
export const EARLY_READS: readonly EarlyRead[] = [
  { endpoint: 'session/list' },
  { endpoint: 'workspace/list' },
  { endpoint: 'session/opening', perAddress: true },
]
