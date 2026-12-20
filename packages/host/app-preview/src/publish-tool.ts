/**
 * The `publish_app` tool: the agent replaces the published copy of an app the person already published, as the
 * preview's Update app button does, so visitors see the change it just made. The first publish, which gives the app a
 * public address, stays the person's: the tool refuses an app without a published copy and changes nothing. A tool
 * call that waits for one of the conversation's published sites to change is refused before it runs, since nothing
 * changes a published site but a publish, and each publish waits for the person's approval.
 * @module
 */

import type { Context } from '@deepseek-ai/cordis'
import type { Session, SessionId } from '@aeven/session'
import { defineTool, type PreToolDecision } from '@aeven/tools'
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
  /**
   * The hosts of the conversation's published sites.
   * @param sessionId - the calling conversation.
   * @returns each published site's host, such as `zenwax.aeven.app`.
   */
  readonly publishedHosts: (sessionId: SessionId) => readonly string[]
}

/** A construct that waits and tries again: a shell or script sleep, a watch, a timer, an until loop, or curl retries. */
const WAITS = /\b(?:sleep|watch|until)\b|setTimeout|setInterval|--retry\b/i

/**
 * Which published site a tool call waits on: its arguments name the site's host and wait to try again.
 * @param args - the call's arguments.
 * @param hosts - the hosts of the conversation's published sites.
 * @returns the host the call waits on, or undefined.
 */
export function pollsPublishedSite(args: unknown, hosts: readonly string[]): string | undefined {
  const text = JSON.stringify(args ?? '').toLowerCase()
  if (!WAITS.test(text)) return undefined
  return hosts.find(host => text.includes(host.toLowerCase()))
}

/**
 * Why a call that waits for a published site to change is refused.
 * @param host - the published site's host.
 * @returns the refusal the model reads.
 */
export function pollRefusal(host: string): string {
  return `This call waits for ${host} to change, which never happens on its own: there is no deploy pipeline, and the site `
    + 'serves the version last published until the person publishes again, from the app\'s preview or by asking you to. '
    + 'Check your changes in the preview, then finish your reply and say the live site shows them once it is published.'
}

/**
 * The approval every `publish_app` call asks for before it runs: visitors of the app's address see what it publishes,
 * so the person decides each publish: no grant is offered, and a `never` approval policy still asks.
 * @param args - the call's arguments.
 * @returns the ask.
 */
export function publishApproval(args: unknown): Extract<PreToolDecision, { kind: 'ask' }> {
  const app = typeof (args as { app?: unknown } | undefined)?.app === 'string' ? (args as { app: string }).app : ''
  return {
    kind: 'ask',
    reason: `Publish the app "${app}": everyone who opens its address sees this version.`,
    visibleToOthers: true,
  }
}

/**
 * Register the `publish_app` tool.
 * @param ctx - a context holding the tool registry.
 * @param deps - the update of an app's published copy.
 */
export function registerAppPublishTool(ctx: Context, deps: AppPublishToolDeps): void {
  ctx.on('tools/pre-execute', async (exec, next) => {
    const host = exec.agent === undefined ? undefined : pollsPublishedSite(exec.arguments, deps.publishedHosts(exec.agent.session.id))
    if (host !== undefined) return { kind: 'deny', reason: pollRefusal(host) }
    const decision = await next()
    return decision.kind === 'allow' && exec.name === 'publish_app' ? publishApproval(exec.arguments) : decision
  })
  ctx.tools.register(defineTool({
    name: 'publish_app',
    description: 'Update the published site of an app made in this conversation, so visitors see its current version. '
      + 'Call it only when the person asks to publish or update the live site; the person approves each call. '
      + 'A project is built first and its build is published. Building the app does not change its published site, and there is no deploy pipeline: nothing updates it on its own. Check '
      + 'your changes in the preview, and never wait for, poll or check the live site. Only an app the person already '
      + 'published can be updated: the first publish, which gives the app its public address, is theirs to do from '
      + 'the app\'s preview.',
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
