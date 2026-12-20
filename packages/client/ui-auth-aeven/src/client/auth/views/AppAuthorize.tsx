/**
 * The page an app site sends a reader to for signing in with their Aeven account.
 *
 * An app made in Aeven opens `/apps/authorize` with OAuth 2.0 authorization-code parameters: its database reference as
 * `client_id`, the address to return to as `redirect_uri`, a PKCE S256 `code_challenge`, and its `state`. The gate
 * shows this page once the reader has a session, signing them in or up first. The API checks that the return address
 * belongs to the app before the page shows anything; the first time a reader signs in to an app the page asks once,
 * naming the app and what it receives, and afterwards it returns to the app at once. The code it returns with buys the
 * app a token that only the app's own database accepts. With `scope` `ai` the question also covers the app asking
 * Aeven's model, which this account's plan pays for; `provider` is for the sign-in screen (`app-provider.ts`).
 * @module
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import type React from 'react'

import Button, { type ButtonHandle } from '../com/Button.tsx'

import * as api from '../services/api.ts'
import * as events from '../services/events.ts'
import { isSessionRefusal } from '../services/errors.ts'
import { leaveForSignIn } from '../services/watch.ts'
import { t } from '../../locales.ts'

/** The authorization request the app's address carries. */
interface AuthorizeRequest {
  readonly clientId: string
  readonly redirectUri: string
  readonly codeChallenge: string
  readonly codeChallengeMethod: string
  readonly state: string | null
  /** Whether the app asks to use AI on this account's plan. */
  readonly ai: boolean
}

/** What `/api/app-sign-in/describe` answers. */
interface AppDescription {
  readonly name: string
  readonly origin: string
  readonly consented: boolean
}

/** What the gate hands the page. */
export interface AppAuthorizeProps {
  /** The page's query string, as `window.location.search`. */
  readonly search: string
  /** Called when the page has something to show, so the gate lowers its cover. */
  readonly onShow: () => void
  /** Leaves for the app's return address; `window.location.replace` outside tests. */
  readonly leave?: (url: string) => void
}

/**
 * Read the authorization request from the query string.
 * @param search - the query string.
 * @returns the request, or undefined when a required parameter is missing.
 */
function requestOf(search: string): AuthorizeRequest | undefined {
  const query = new URLSearchParams(search)
  const clientId = query.get('client_id')
  const redirectUri = query.get('redirect_uri')
  const codeChallenge = query.get('code_challenge')
  if (clientId === null || redirectUri === null || codeChallenge === null) return undefined
  return {
    clientId,
    redirectUri,
    codeChallenge,
    codeChallengeMethod: query.get('code_challenge_method') ?? '',
    state: query.get('state'),
    ai: query.get('scope') === 'ai',
  }
}

/**
 * The app's return address with the answer's parameters added.
 * @param request - the authorization request; its return address was checked by the API.
 * @param answer - `code`, or `error`.
 * @returns the address to leave for.
 */
function returnAddress(request: AuthorizeRequest, answer: Readonly<Record<string, string>>): string {
  const url = new URL(request.redirectUri)
  for (const [name, value] of Object.entries(answer)) url.searchParams.set(name, value)
  if (request.state !== null) url.searchParams.set('state', request.state)
  return url.toString()
}

/** Leave this document for an address, keeping this page out of the history. */
function replaceLocation(url: string): void {
  window.location.replace(url)
}

/** Copy with `{name}`-style placeholders filled; a function replacement keeps `$` in a value literal. */
function fill(text: string, values: Readonly<Record<string, string>>): string {
  return Object.entries(values).reduce((out, [name, value]) => out.replace(`{${name}}`, () => value), text)
}

/**
 * Render the app sign-in page.
 * @param props - the query string, the cover callback, and the departure.
 * @returns nothing while it checks the request, the one-time question, or the notice for a request it refused.
 */
export function AppAuthorize({ search, onShow, leave = replaceLocation }: AppAuthorizeProps): React.JSX.Element | null {
  const request = useRef(requestOf(search)).current
  const allowButton = useRef<ButtonHandle>(null)
  const [view, setView] = useState<{ state: 'checking' } | { state: 'refused' } | { state: 'asking'; app: AppDescription }>(
    { state: 'checking' },
  )

  /** Show the notice for a request the API refused, or leave for sign-in when the session lapsed. */
  const refuse = useCallback((error: unknown): void => {
    if (isSessionRefusal(error)) {
      leaveForSignIn()
      return
    }
    setView({ state: 'refused' })
    onShow()
  }, [onShow])

  const allow = useCallback((): void => {
    if (request === undefined) return
    allowButton.current?.loadingStatus(true)
    void api.appSignIn<{ code: string }>('/authorize', {
      method: 'POST',
      body: JSON.stringify({
        client_id: request.clientId,
        redirect_uri: request.redirectUri,
        code_challenge: request.codeChallenge,
        code_challenge_method: request.codeChallengeMethod,
        ...request.ai ? { scope: 'ai' } : {},
      }),
    })
      .then((answer) => { leave(returnAddress(request, { code: answer.code })) })
      .catch((error: unknown) => {
        allowButton.current?.loadingStatus(false)
        if (isSessionRefusal(error)) {
          leaveForSignIn()
          return
        }
        // The page may still be under the gate's cover when an earlier consent continues at once.
        onShow()
        events.dispatchObjectEvent('show:modal', {
          header: t('modal.oops'),
          content: t('apps.failed'),
          buttonText: t('action.ok'),
        })
      })
  }, [request, leave, onShow])

  useEffect(() => {
    if (request === undefined) {
      setView({ state: 'refused' })
      onShow()
      return
    }
    const query = new URLSearchParams({ client_id: request.clientId, redirect_uri: request.redirectUri, ...request.ai ? { scope: 'ai' } : {} })
    let cancelled = false
    void api.appSignIn<AppDescription>(`/describe?${query.toString()}`)
      .then((app) => {
        if (cancelled) return
        if (app.consented) {
          allow()
          return
        }
        setView({ state: 'asking', app })
        onShow()
      })
      .catch((error: unknown) => { if (!cancelled) refuse(error) })
    return () => { cancelled = true }
  }, [request, allow, refuse, onShow])

  if (view.state === 'checking') return null

  if (view.state === 'refused') {
    return (
      <div className="init-check">
        <div className="content-container">
          <div className="form-container">
            <span className="header-text">{t('apps.invalidTitle')}</span>
            <span className="content-text">{t('apps.invalidBody')}</span>
          </div>
        </div>
      </div>
    )
  }

  const { app } = view
  return (
    <div className="init-check">
      <div className="content-container">
        <div className="form-container">
          <span className="header-text">{fill(t('apps.title'), { name: app.name })}</span>
          <span className="content-text">{fill(t('apps.body'), { name: app.name, origin: app.origin })}</span>
          {request?.ai === true && <span className="content-text">{fill(t('apps.ai'), { name: app.name })}</span>}
          <div className="button-container">
            <Button
              ref={allowButton}
              type={'loaderButton'}
              cssClass={'loader-button large center'}
              label={t('action.continue')}
              loading={false}
              onClick={() => { allow() }}
            />
          </div>
          <div className="button-container">
            <Button
              type={'loaderButton'}
              cssClass={'loader-button large center light'}
              label={t('action.cancel')}
              loading={false}
              onClick={() => {
                if (request !== undefined) leave(returnAddress(request, { error: 'access_denied' }))
              }}
            />
          </div>
        </div>
      </div>
    </div>
  )
}

export default AppAuthorize
