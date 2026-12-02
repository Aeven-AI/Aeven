/**
 * Web routes behind the Claude card of the Subscriptions group. The Claude
 * sign-in belongs to the Claude Code CLI that `avn-llm-claude-code` drives, so
 * these routes only relay its `claudeCodeAccount` service; a Host without that
 * route reports the card unavailable.
 *
 * @module @aeven/subscription-auth/claude-code-routes
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import type { ClaudeCodeAccount, ClaudeCodeAccountStatus, ClaudeCodeModelView } from '@aeven/llm-claude-code'
import { readJsonRequest, requestErrorStatus } from './http-json.ts'
import { safeMessage } from './redact.ts'
import type { OwnerRequestPolicy } from './web-origin.ts'
import { registerWebRoutesAtomically } from './web-routes.ts'

/** Status of the Claude card: hidden when the Host has no Claude Code route. */
export type ClaudeCardStatus =
  | { readonly available: false }
  | ({ readonly available: true; readonly models: readonly ClaudeCodeModelView[] } & ClaudeCodeAccountStatus)

/** Claude card status. */
export const CLAUDE_CODE_STATUS_PATH = '/plugins/avn-grok-build/claude-code/status'
/** Start the Claude browser sign-in. */
export const CLAUDE_CODE_LOGIN_PATH = '/plugins/avn-grok-build/claude-code/login'
/** Stop an open Claude sign-in. */
export const CLAUDE_CODE_LOGIN_CANCEL_PATH = '/plugins/avn-grok-build/claude-code/login/cancel'
/** Sign the Claude Code CLI out. */
export const CLAUDE_CODE_LOGOUT_PATH = '/plugins/avn-grok-build/claude-code/logout'
/** Replace the Claude model selection. */
export const CLAUDE_CODE_MODELS_PATH = '/plugins/avn-grok-build/claude-code/models'
/** Read the Claude plan limits; `?refresh=1` skips the cached reading. */
export const CLAUDE_CODE_USAGE_PATH = '/plugins/avn-grok-build/claude-code/usage'

/**
 * Read the model ids a selection request keeps on.
 * @param body - the parsed request body.
 * @returns the ids.
 * @throws {TypeError} when `selected` is not an array of strings.
 */
function selectedIds(body: unknown): string[] {
  const selected = typeof body === 'object' && body !== null ? (body as { selected?: unknown }).selected : undefined
  if (!Array.isArray(selected) || !selected.every(id => typeof id === 'string')) {
    throw new TypeError('selected must be an array of model ids')
  }
  return selected
}

function json(res: ServerResponse, status: number, value: unknown): void {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  })
  res.end(JSON.stringify(value))
}

/**
 * Register the Claude card routes.
 * @param ctx - plugin context carrying the web server.
 * @param ownerRequestPolicy - who may call the routes; the same policy as the other subscription routes.
 */
export function registerClaudeCodeRoutes(ctx: Context, ownerRequestPolicy: OwnerRequestPolicy): void {
  const route = (
    path: string,
    method: 'GET' | 'POST',
    action: (account: ClaudeCodeAccount, req: IncomingMessage) => Promise<ClaudeCodeAccountStatus>,
  ) => ({
    kind: 'exact' as const,
    path,
    handler: async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
      if (req.method !== method) { json(res, 405, { error: 'method not allowed' }); return }
      if (!ownerRequestPolicy.authorize(req).authorized) { json(res, 403, { error: 'forbidden' }); return }
      const account = ctx.get('claudeCodeAccount')
      if (account === undefined) {
        const unavailable: ClaudeCardStatus = { available: false }
        json(res, method === 'GET' ? 200 : 404, unavailable)
        return
      }
      try {
        const status: ClaudeCardStatus = { available: true, ...await action(account, req), models: account.models() }
        json(res, 200, status)
      } catch (error: unknown) {
        json(res, error instanceof TypeError ? 400 : requestErrorStatus(error, 500), { error: safeMessage(error) })
      }
    },
  })
  ctx.effect(() => registerWebRoutesAtomically(ctx.webServer, [
    route(CLAUDE_CODE_STATUS_PATH, 'GET', account => account.status()),
    route(CLAUDE_CODE_LOGIN_PATH, 'POST', account => account.signIn()),
    route(CLAUDE_CODE_LOGIN_CANCEL_PATH, 'POST', account => account.cancel()),
    route(CLAUDE_CODE_LOGOUT_PATH, 'POST', account => account.signOut()),
    route(CLAUDE_CODE_MODELS_PATH, 'POST', async (account, req) => {
      await account.selectModels(selectedIds(await readJsonRequest(req)))
      return account.status()
    }),
    {
      kind: 'exact' as const,
      path: CLAUDE_CODE_USAGE_PATH,
      handler: async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
        if (req.method !== 'GET') { json(res, 405, { error: 'method not allowed' }); return }
        if (!ownerRequestPolicy.authorize(req).authorized) { json(res, 403, { error: 'forbidden' }); return }
        const account = ctx.get('claudeCodeAccount')
        if (account === undefined) { json(res, 404, { error: 'Claude Code is not available on this Host.' }); return }
        try {
          const force = new URL(req.url ?? '/', 'http://127.0.0.1').searchParams.get('refresh') === '1'
          json(res, 200, await account.usage(force))
        } catch (error: unknown) {
          json(res, 424, { error: safeMessage(error) })
        }
      },
    },
  ]), 'avn-subscription-auth: Claude Code routes')
}
