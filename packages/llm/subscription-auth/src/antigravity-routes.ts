/**
 * Web routes behind the Antigravity card of the Subscriptions group. Relays
 * the `antigravityAccount` service provided by `@aeven/llm-antigravity`; a
 * Host without that route reports `{ available: false }`.
 *
 * @module @aeven/subscription-auth/antigravity-routes
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import type { AntigravityAccount, AntigravityAccountStatus, AntigravityModelView } from '@aeven/llm-antigravity'
import { readJsonRequest, requestErrorStatus } from './http-json.ts'
import { safeMessage } from './redact.ts'
import type { OwnerRequestPolicy } from './web-origin.ts'
import { registerWebRoutesAtomically } from './web-routes.ts'

/** Status of the Antigravity card: hidden when the Host has no Antigravity route. */
export type AntigravityCardStatus =
  | { readonly available: false }
  | ({ readonly available: true; readonly hosted?: boolean; readonly models: readonly AntigravityModelView[] } & AntigravityAccountStatus)

/** Antigravity card status. */
export const ANTIGRAVITY_STATUS_PATH = '/plugins/avn-grok-build/antigravity/status'
/** Install or update the optional Antigravity CLI runtime. */
export const ANTIGRAVITY_INSTALL_PATH = '/plugins/avn-grok-build/antigravity/install'
/** Uninstall the Aeven-managed Antigravity CLI runtime. */
export const ANTIGRAVITY_UNINSTALL_PATH = '/plugins/avn-grok-build/antigravity/uninstall'
/** Start Google sign-in via Antigravity CLI. */
export const ANTIGRAVITY_LOGIN_PATH = '/plugins/avn-grok-build/antigravity/login'
/** Deliver a pasted authorization code to a `--no-browser` sign-in. */
export const ANTIGRAVITY_LOGIN_CODE_PATH = '/plugins/avn-grok-build/antigravity/login/code'
/** Cancel an in-progress Antigravity sign-in. */
export const ANTIGRAVITY_LOGIN_CANCEL_PATH = '/plugins/avn-grok-build/antigravity/login/cancel'
/** Sign out of Antigravity CLI. */
export const ANTIGRAVITY_LOGOUT_PATH = '/plugins/avn-grok-build/antigravity/logout'
/** Replace the Antigravity model selection. */
export const ANTIGRAVITY_MODELS_PATH = '/plugins/avn-grok-build/antigravity/models'
/** Read Antigravity quota usage; `?refresh=1` bypasses the cache. */
export const ANTIGRAVITY_USAGE_PATH = '/plugins/avn-grok-build/antigravity/usage'

/* jscpd:ignore-start -- parallel to claude-code-routes: sibling agent-CLI account routes keep symmetric body parsing. */
function selectedIds(body: unknown): string[] {
  const selected = typeof body === 'object' && body !== null ? (body as { selected?: unknown }).selected : undefined
  if (!Array.isArray(selected) || !selected.every(id => typeof id === 'string')) {
    throw new TypeError('selected must be an array of model ids')
  }
  return selected
}
/* jscpd:ignore-end */

function readCode(body: unknown): string {
  const code = typeof body === 'object' && body !== null ? (body as { code?: unknown }).code : undefined
  if (typeof code !== 'string' || code.trim().length === 0) {
    throw new TypeError('code must be a non-empty string')
  }
  return code
}

function readNoBrowser(body: unknown): boolean {
  return typeof body === 'object' && body !== null && (body as { noBrowser?: unknown }).noBrowser === true
}

function json(res: ServerResponse, status: number, value: unknown): void {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  })
  res.end(JSON.stringify(value))
}

/* jscpd:ignore-start -- parallel to claude-code-routes:
   sibling agent-CLI account routes keep symmetric account resolution and handler shapes. */
function resolveAntigravityAccount(
  ctx: Context,
  req: IncomingMessage,
): { readonly account: AntigravityAccount; readonly hosted: boolean } | undefined {
  const registry = ctx.get('antigravityAccounts')
  if (registry !== undefined) {
    const owner = ctx.get('identityUsers')?.resolve({ headers: req.headers })?.id
    if (owner === undefined) return undefined
    return { account: registry.forAccount(owner), hosted: registry.hosted }
  }
  const single = ctx.get('antigravityAccount')
  return single === undefined ? undefined : { account: single, hosted: false }
}

/**
 * Register the Antigravity card web routes.
 * @param ctx - plugin context carrying the web server.
 * @param ownerRequestPolicy - authorization policy shared with the other subscription routes.
 */
export function registerAntigravityRoutes(ctx: Context, ownerRequestPolicy: OwnerRequestPolicy): void {
  const route = (
    path: string,
    method: 'GET' | 'POST',
    action: (account: AntigravityAccount, req: IncomingMessage, hosted: boolean) => Promise<AntigravityAccountStatus>,
    options?: { readonly rejectHosted?: boolean },
  ) => ({
    kind: 'exact' as const,
    path,
    handler: async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
      if (req.method !== method) { json(res, 405, { error: 'method not allowed' }); return }
      if (!ownerRequestPolicy.authorize(req).authorized) { json(res, 403, { error: 'forbidden' }); return }
      const resolved = resolveAntigravityAccount(ctx, req)
      if (resolved === undefined) {
        const unavailable: AntigravityCardStatus = { available: false }
        json(res, method === 'GET' ? 200 : 404, unavailable)
        return
      }
      if (resolved.hosted && options?.rejectHosted === true) {
        json(res, 403, { error: 'This CLI binary is managed by the Host.' })
        return
      }
      try {
        const status: AntigravityCardStatus = {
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
  /* jscpd:ignore-end */

  ctx.effect(() => registerWebRoutesAtomically(ctx.webServer, [
    route(ANTIGRAVITY_STATUS_PATH, 'GET', account => account.status()),
    route(ANTIGRAVITY_INSTALL_PATH, 'POST', account => account.install(), { rejectHosted: true }),
    route(ANTIGRAVITY_UNINSTALL_PATH, 'POST', account => account.uninstall(), { rejectHosted: true }),
    route(ANTIGRAVITY_LOGIN_PATH, 'POST', async (account, req, hosted) => {
      const body = await readJsonRequest(req).catch(() => ({}))
      return account.signIn(hosted || readNoBrowser(body))
    }),
    route(ANTIGRAVITY_LOGIN_CODE_PATH, 'POST', async (account, req) =>
      account.submitCode(readCode(await readJsonRequest(req)))),
    route(ANTIGRAVITY_LOGIN_CANCEL_PATH, 'POST', account => account.cancel()),
    route(ANTIGRAVITY_LOGOUT_PATH, 'POST', account => account.signOut()),
    route(ANTIGRAVITY_MODELS_PATH, 'POST', async (account, req) => {
      await account.selectModels(selectedIds(await readJsonRequest(req)))
      return account.status()
    }),
    {
      kind: 'exact' as const,
      path: ANTIGRAVITY_USAGE_PATH,
      handler: async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
        if (req.method !== 'GET') { json(res, 405, { error: 'method not allowed' }); return }
        if (!ownerRequestPolicy.authorize(req).authorized) { json(res, 403, { error: 'forbidden' }); return }
        const resolved = resolveAntigravityAccount(ctx, req)
        if (resolved === undefined) { json(res, 404, { error: 'Antigravity is not available on this Host.' }); return }
        /* jscpd:ignore-start -- parallel to claude-code-routes: sibling agent-CLI account routes keep symmetric usage handler. */
        try {
          const force = new URL(req.url ?? '/', 'http://127.0.0.1').searchParams.get('refresh') === '1'
          json(res, 200, await resolved.account.usage(force))
        } catch (error: unknown) {
          json(res, 424, { error: safeMessage(error) })
        }
      },
    },
  /* jscpd:ignore-end */
  ]), 'avn-subscription-auth: Antigravity routes')
}
