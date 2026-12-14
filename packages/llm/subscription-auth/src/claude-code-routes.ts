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
  | ({ readonly available: true; readonly hosted?: boolean; readonly models: readonly ClaudeCodeModelView[] } & ClaudeCodeAccountStatus)

/** Claude card status. */
export const CLAUDE_CODE_STATUS_PATH = '/plugins/avn-grok-build/claude-code/status'
/** Install the pinned Claude Code CLI binary on demand. */
export const CLAUDE_CODE_INSTALL_PATH = '/plugins/avn-grok-build/claude-code/install'
/** Remove the Aeven-managed Claude Code CLI binary. */
export const CLAUDE_CODE_UNINSTALL_PATH = '/plugins/avn-grok-build/claude-code/uninstall'
/** Start the Claude browser sign-in. */
export const CLAUDE_CODE_LOGIN_PATH = '/plugins/avn-grok-build/claude-code/login'
/** Sign in on a hosted server with a pasted `claude setup-token` value. */
export const CLAUDE_CODE_LOGIN_TOKEN_PATH = '/plugins/avn-grok-build/claude-code/login/token'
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

function readToken(body: unknown): string {
  const token = typeof body === 'object' && body !== null ? (body as { token?: unknown }).token : undefined
  if (typeof token !== 'string' || token.trim().length === 0) {
    throw new TypeError('token must be a non-empty string')
  }
  return token
}

function resolveClaudeAccount(
  ctx: Context,
  req: IncomingMessage,
): { readonly account: ClaudeCodeAccount; readonly hosted: boolean } | undefined {
  const registry = ctx.get('claudeCodeAccounts')
  if (registry !== undefined) {
    const owner = ctx.get('identityUsers')?.resolve({ headers: req.headers })?.id
    if (owner === undefined) return undefined
    return { account: registry.forAccount(owner), hosted: registry.hosted }
  }
  const single = ctx.get('claudeCodeAccount')
  return single === undefined ? undefined : { account: single, hosted: false }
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
    action: (account: ClaudeCodeAccount, req: IncomingMessage, hosted: boolean) => Promise<ClaudeCodeAccountStatus>,
    options?: { readonly rejectHosted?: boolean },
  ) => ({
    kind: 'exact' as const,
    path,
    handler: async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
      if (req.method !== method) { json(res, 405, { error: 'method not allowed' }); return }
      if (!ownerRequestPolicy.authorize(req).authorized) { json(res, 403, { error: 'forbidden' }); return }
      const resolved = resolveClaudeAccount(ctx, req)
      if (resolved === undefined) {
        const unavailable: ClaudeCardStatus = { available: false }
        json(res, method === 'GET' ? 200 : 404, unavailable)
        return
      }
      if (resolved.hosted && options?.rejectHosted === true) {
        json(res, 403, { error: 'This CLI binary is managed by the Host.' })
        return
      }
      try {
        const status: ClaudeCardStatus = {
          available: true,
          ...resolved.hosted ? { hosted: true } : {},
          ...await action(resolved.account, req, resolved.hosted),
          models: resolved.account.models(),
        }
        json(res, 200, status)
      } catch (error: unknown) {
        json(res, error instanceof TypeError ? 400 : requestErrorStatus(error, 500), { error: safeMessage(error) })
      }
    },
  })
  ctx.effect(() => registerWebRoutesAtomically(ctx.webServer, [
    route(CLAUDE_CODE_STATUS_PATH, 'GET', account => account.status()),
    route(CLAUDE_CODE_INSTALL_PATH, 'POST', account => account.install(), { rejectHosted: true }),
    route(CLAUDE_CODE_UNINSTALL_PATH, 'POST', account => account.uninstall(), { rejectHosted: true }),
    route(CLAUDE_CODE_LOGIN_PATH, 'POST', account => account.signIn()),
    route(CLAUDE_CODE_LOGIN_TOKEN_PATH, 'POST', async (account, req) =>
      account.signInWithToken(readToken(await readJsonRequest(req)))),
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
        const resolved = resolveClaudeAccount(ctx, req)
        if (resolved === undefined) { json(res, 404, { error: 'Claude Code is not available on this Host.' }); return }
        try {
          const force = new URL(req.url ?? '/', 'http://127.0.0.1').searchParams.get('refresh') === '1'
          json(res, 200, await resolved.account.usage(force))
        } catch (error: unknown) {
          json(res, 424, { error: safeMessage(error) })
        }
      },
    },
  ]), 'avn-subscription-auth: Claude Code routes')
}
