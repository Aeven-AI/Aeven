/** Session Controller adapter for Agent-scoped file-reference discovery. */

import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@aeven/agent'
import type {} from '@aeven/file-reference'
import type { FileReferenceCandidate } from '@aeven/file-reference/types'
import { Remote, TypertRemoteService } from '@aeven/typert-protocol'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Host owner of the `fileReferences` Remote namespace. */
    sessionFileReferences: SessionFileReferences
  }
}

/**
 * Host Remote adapter over the composed file-reference provider. A Host composed without one, such as Aeven Cloud,
 * still serves the namespace and finds no files, so a Client's `@` menu settles at once instead of waiting for a
 * Service that never starts.
 */
export class SessionFileReferences extends TypertRemoteService {
  static inject = ['typert']

  /** @param ctx - Host context that may carry a file-reference provider. */
  constructor(ctx: Context) {
    super(ctx, 'sessionFileReferences', { namespace: 'fileReferences' })
  }

  /**
   * List file and directory candidates for one Agent's working directory.
   * @param agent - target Agent resolved from the Session identity on the wire.
   * @param query - path text following `@` or `@"`.
   * @param signal - caller cancellation.
   * @returns deterministic path-only candidates from the composed provider, or none when the Host composes none.
   */
  @Remote
  list(
    agent: Agent,
    query: string,
    signal: AbortSignal,
  ): Promise<FileReferenceCandidate[]> {
    const provider = this.ctx.get('fileReferences')
    return provider === undefined ? Promise.resolve([]) : provider.list(agent, query, signal)
  }
}

export default SessionFileReferences
