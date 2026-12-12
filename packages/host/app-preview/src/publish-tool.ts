/**
 * The `publish_app` tool: the agent replaces the published copy of an app the person already published, as the
 * preview's Update app button does, so visitors see the change it just made. The first publish, which gives the app a
 * public address, stays the person's: the tool refuses an app without a published copy and changes nothing.
 * @module
 */

import type { Context } from '@deepseek-ai/cordis'
import type { Session } from '@aeven/session'
import { defineTool } from '@aeven/tools'
import { assertNever } from '@aeven/util-values'

/** What one update of an app's published copy came to. */
export type AppPublishOutcome =
  /** The published copy is replaced; `url` is where visitors read it. */
  | { readonly kind: 'updated'; readonly url: string }
  /** The app has no published copy, so nothing was published. */
  | { readonly kind: 'not-published' }
  /** The publish was refused: `reason` says why, such as a project that did not build or a folder past the size cap. */
  | { readonly kind: 'refused'; readonly reason: string }

/** What the tool needs from the plugin that registers it. */
export interface AppPublishToolDeps {
  /**
   * Replace the published copy of an app folder the model names, when the app has one.
   * @param session - the calling conversation.
   * @param app - the folder as the model wrote it.
   * @param signal - aborts the publish.
   * @returns the outcome.
   */
  readonly update: (session: Session, app: string, signal: AbortSignal) => Promise<AppPublishOutcome>
}

/**
 * Register the `publish_app` tool.
 * @param ctx - a context holding the tool registry.
 * @param deps - the update of an app's published copy.
 */
export function registerAppPublishTool(ctx: Context, deps: AppPublishToolDeps): void {
  ctx.tools.register(defineTool({
    name: 'publish_app',
    description: 'Update the published site of an app made in this conversation, so visitors see its current version. '
      + 'Use it after you change an app the person has published, once your change works in the preview. A project '
      + 'is built first and its build is published. Building the app yourself does not change its published site, and '
      + 'nothing else updates it while you work: never wait for, poll or check the live site, call this tool. Only an '
      + 'app the person already published can be updated: the first publish, which gives the app its public address, '
      + 'is theirs to do from the app\'s preview.',
    parameters: {
      app: {
        type: 'string' as const,
        required: true,
        description: 'The app\'s folder: the folder holding its package.json or index.html.',
      },
    },
    output: {
      schema: { type: 'string' },
      render: (_args: unknown, value: string) => [{ type: 'text' as const, text: value }],
    },
    async execute(args, { agent, signal }) {
      if (agent === undefined) throw new Error('publish_app needs a conversation to act for')
      const outcome = await deps.update(agent.session, args.app, signal)
      switch (outcome.kind) {
        case 'updated':
          return `The app is updated: visitors see its current version at ${outcome.url}`
        case 'not-published':
          return 'The app is not published, so nothing changed. The person publishes it the first time from the '
            + 'app\'s preview; it has no public address until then.'
        case 'refused':
          throw new Error(`the app was not updated: ${outcome.reason}`)
        default:
          return assertNever(outcome)
      }
    },
  }))
}
