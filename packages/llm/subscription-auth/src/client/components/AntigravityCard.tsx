/**
 * The Antigravity card at the end of the Subscriptions group: detects or
 * installs the optional `agy` CLI on demand, signs in with Google, displays
 * quota windows and reset times, and lets the user toggle models.
 */

import { useCallback, useEffect, useState } from 'react'
import { jsonRequest } from '../api.ts'
import {
  ANTIGRAVITY_INSTALL_PATH,
  ANTIGRAVITY_LOGIN_CANCEL_PATH,
  ANTIGRAVITY_LOGIN_CODE_PATH,
  ANTIGRAVITY_LOGIN_PATH,
  ANTIGRAVITY_LOGOUT_PATH,
  ANTIGRAVITY_MODELS_PATH,
  ANTIGRAVITY_STATUS_PATH,
  ANTIGRAVITY_UNINSTALL_PATH,
  ANTIGRAVITY_USAGE_PATH,
  POLL_INTERVAL_MS,
} from '../constants.ts'
import {
  bodyStyle,
  cardBodyStyle,
  cardFooterStyle,
  errorStyle,
  foldoutStyle,
  linkStyle,
  primaryButtonStyle,
  secondaryButtonStyle,
} from '../styles.ts'
import type {
  AntigravityCardStatusView,
  AntigravityUsageView,
  GrokBuildSettingsInjected,
  UsageSlotView,
  UsageView,
  UsageWindowView,
} from '../types.ts'
import { BusyLabel } from './BusyLabel.tsx'
import { CardFooter } from './CardFooter.tsx'
import { CardHeader } from './CardHeader.tsx'
import { ModelsList } from './ModelsList.tsx'
import { SignOutDialog } from './SignOutDialog.tsx'
import { UsageSection } from './UsageSection.tsx'

/** Antigravity names every quota window itself, so each one renders its own label text. */
const CUSTOM_WINDOW: UsageWindowView['label'] = 'custom'

/**
 * Project Antigravity's usage reading onto the shared usage view.
 * @param usage - the Host's reading.
 * @returns the view the usage section renders.
 */
function usageView(usage: AntigravityUsageView): UsageView {
  return {
    entitlement: usage.windows.length === 0 ? 'unknown' : 'entitled',
    windows: usage.windows.map(window => ({
      id: window.label,
      label: CUSTOM_WINDOW,
      labelText: window.label,
      remainingPercent: Math.max(0, Math.round(100 - window.usedPercent)),
      ...window.resetsAt === undefined ? {} : { resetsAt: window.resetsAt },
    })),
    fetchedAt: usage.fetchedAt,
  }
}

/**
 * Load the Antigravity card status from the Host. A Host without the
 * Antigravity routes answers 404 and hides the card.
 */
export async function loadAntigravityCardStatus(fallbackMessage: string): Promise<AntigravityCardStatusView> {
  try {
    return await jsonRequest<AntigravityCardStatusView>(ANTIGRAVITY_STATUS_PATH)
  } catch (error: unknown) {
    if ((error as { status?: unknown }).status === 404) return { available: false }
    return {
      available: true,
      status: 'error',
      installed: false,
      message: error instanceof Error ? error.message : fallbackMessage,
      models: [],
    }
  }
}

/** Props of {@link AntigravityCard}. */
export interface AntigravityCardProps {
  t: GrokBuildSettingsInjected['t']
  status: AntigravityCardStatusView
  onStatus: (status: AntigravityCardStatusView) => void
}

/** Render the Antigravity provider card at the end of Settings → Models / Subscriptions. */
export function AntigravityCard({ t, status, onStatus }: AntigravityCardProps) {
  /* jscpd:ignore-start -- parallel to ClaudeCodeCard:
     sibling agent-CLI settings cards keep symmetric state, polling, and status-label shapes. */
  const [requestError, setRequestError] = useState<string | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  const [open, setOpen] = useState(false)
  const [usage, setUsage] = useState<UsageSlotView | undefined>(undefined)
  const [savingModels, setSavingModels] = useState(false)
  const [confirmSignOut, setConfirmSignOut] = useState(false)
  const [codeInput, setCodeInput] = useState('')

  const refresh = useCallback(async () => {
    onStatus(await loadAntigravityCardStatus(t('requestFailed')))
  }, [onStatus, t])

  const polling = status.available && (status.status === 'signing-in' || status.status === 'installing')
  useEffect(() => {
    if (!polling) return
    setOpen(true)
    const timer = window.setInterval(() => { void refresh() }, POLL_INTERVAL_MS)
    return () => { window.clearInterval(timer) }
  }, [refresh, polling])

  const refreshUsage = useCallback(async (force: boolean) => {
    setUsage(current => ({ ...current, loading: true }))
    try {
      const reading = await jsonRequest<AntigravityUsageView>(force ? `${ANTIGRAVITY_USAGE_PATH}?refresh=1` : ANTIGRAVITY_USAGE_PATH)
      setUsage({ usage: usageView(reading), loading: false })
    } catch (error: unknown) {
      setUsage({ loading: false, error: error instanceof Error ? error.message : t('usageUnavailable') })
    }
  }, [t])

  const signedIn = status.available && status.status === 'signed-in'
  useEffect(() => {
    if (signedIn) void refreshUsage(false)
    else setUsage(undefined)
  }, [refreshUsage, signedIn])

  const selectModels = async (selected: readonly string[]): Promise<void> => {
    if (status.available) {
      const on = new Set(selected)
      onStatus({ ...status, models: status.models.map(model => ({ ...model, selected: on.has(model.id) })) })
    }
    setSavingModels(true)
    try {
      onStatus(await jsonRequest<AntigravityCardStatusView>(ANTIGRAVITY_MODELS_PATH, 'POST', { selected }))
    } catch (error: unknown) {
      setRequestError(error instanceof Error ? error.message : t('requestFailed'))
      await refresh()
    } finally {
      setSavingModels(false)
    }
  }

  const act = async (path: string, body: Record<string, unknown> = {}): Promise<void> => {
    setBusy(true)
    try {
      onStatus(await jsonRequest<AntigravityCardStatusView>(path, 'POST', body))
      setRequestError(undefined)
    } catch (error: unknown) {
      setRequestError(error instanceof Error ? error.message : t('requestFailed'))
    } finally {
      setBusy(false)
    }
  }

  if (!status.available) return null

  const title = t('antigravityTitle')
  const headerStatus = status.status === 'signed-in'
    ? 'signed-in'
    : status.status === 'installing'
      ? 'installing'
      : status.status === 'signing-in'
        ? 'signing-in'
        : status.status === 'error'
          ? 'error'
          : 'signed-out'
  const label = status.status === 'signed-in'
    ? t('signedIn')
    : status.status === 'signing-in'
      ? t('signingIn')
      : status.status === 'installing'
        ? t('antigravityInstalling')
        : status.status === 'not-installed'
          ? t('antigravityNotInstalled')
          : status.status === 'error'
            ? t('requestFailed')
            : t('signedOut')
  /* jscpd:ignore-end */

  const hosted = status.hosted === true
  const managed = !hosted && (status.status === 'signed-in' || status.status === 'signed-out' || status.status === 'signing-in'
    ? status.managed
    : status.status === 'error'
      ? status.managed === true
      : false)
  const updateAvailable = !hosted && (status.status === 'signed-in' || status.status === 'signed-out')
    ? status.updateAvailable
    : undefined

  const leadingActions = (
    <>
      {updateAvailable === undefined ? null : (
        <button
          type="button"
          style={secondaryButtonStyle}
          disabled={busy}
          onClick={() => { void act(ANTIGRAVITY_INSTALL_PATH) }}
        >
          {t('antigravityUpdateButton', { version: updateAvailable })}
        </button>
      )}
      {managed ? (
        <button
          type="button"
          style={secondaryButtonStyle}
          disabled={busy}
          onClick={() => { void act(ANTIGRAVITY_UNINSTALL_PATH) }}
        >
          {t('antigravityUninstallButton')}
        </button>
      ) : null}
    </>
  )

  return (
    <li style={foldoutStyle(open)}>
      <CardHeader
        t={t}
        title={title}
        description={t('antigravityDescription')}
        status={headerStatus}
        statusLabel={label}
        open={open}
        onToggle={() => { setOpen(!open) }}
      />
      {/* jscpd:ignore-start -- parallel to ClaudeCodeCard: sibling agent-CLI settings cards keep symmetric card body layouts. */}
      {open ? (
        <div style={cardBodyStyle}>
          {requestError === undefined ? null : <p style={errorStyle} role="alert">{requestError}</p>}
          {status.status === 'error' ? <p style={errorStyle} role="alert">{status.message}</p> : null}
          {status.status === 'not-installed' || status.status === 'installing' ? (
            <>
              <p style={bodyStyle}>{t('antigravityNotInstalledHint')}</p>
              <div style={cardFooterStyle}>
                <button
                  type="button"
                  style={primaryButtonStyle}
                  disabled={busy || status.status === 'installing'}
                  onClick={() => { void act(ANTIGRAVITY_INSTALL_PATH) }}
                >
                  <BusyLabel
                    busy={busy || status.status === 'installing'}
                    label={t('antigravityInstallButton')}
                    busyLabel={t('antigravityInstalling')}
                  />
                </button>
              </div>
            </>
          ) : null}
          {status.status === 'signed-out' ? <p style={bodyStyle}>{t('antigravitySignInHint')}</p> : null}
          {status.status === 'signing-in' && status.authUrl === undefined ? <p style={bodyStyle}>{t('antigravitySigningInHint')}</p> : null}
          {status.status === 'signing-in' && status.authUrl !== undefined ? (
            <>
              <p style={bodyStyle}>{t('antigravityHostedCodeHint')}</p>
              <a href={status.authUrl} target="_blank" rel="noreferrer" style={linkStyle}>
                {t('openAuthUrl')}
              </a>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <input
                  type="text"
                  value={codeInput}
                  placeholder={t('antigravityCodePlaceholder')}
                  disabled={busy}
                  onChange={(event) => { setCodeInput(event.target.value) }}
                  style={{
                    flex: 1,
                    height: 'var(--dsw-aeven-control-size)',
                    padding: '0 12px',
                    border: '1px solid var(--dsw-alias-border-l3)',
                    borderRadius: 'var(--dsw-aeven-radius-control)',
                    background: 'var(--dsw-alias-bg-layer-1)',
                    color: 'var(--dsw-alias-label-primary)',
                    fontSize: 14,
                  }}
                />
                <button
                  type="button"
                  style={primaryButtonStyle}
                  disabled={busy || codeInput.trim().length === 0}
                  onClick={() => {
                    const code = codeInput.trim()
                    void act(ANTIGRAVITY_LOGIN_CODE_PATH, { code }).then(() => { setCodeInput('') })
                  }}
                >
                  {t('antigravityCodeSubmit')}
                </button>
              </div>
            </>
          ) : null}
          {status.status === 'signed-in' ? (
            <>
              {status.email === undefined ? null : <p style={bodyStyle}>{t('antigravitySignedInAs', { email: status.email })}</p>}
              <UsageSection
                usage={usage?.usage}
                error={usage?.error}
                loading={usage?.loading === true}
                t={t}
                style={{ display: 'flex', flexDirection: 'column' }}
                onRefresh={() => { void refreshUsage(true) }}
              />
              <ModelsList
                t={t}
                models={status.models.map(model => ({ ...model, imageInput: true, imageOutput: false }))}
                busy={savingModels}
                onChange={(selected) => { void selectModels(selected) }}
              />
            </>
          ) : null}
          {status.status !== 'not-installed' && status.status !== 'installing' ? (
            <CardFooter
              t={t}
              status={status.status === 'signed-in' || status.status === 'signing-in' || status.status === 'error' ? status.status : 'signed-out'}
              busy={busy}
              leadingActions={leadingActions}
              onSignOut={() => { setConfirmSignOut(true) }}
              onCancelLogin={() => { void act(ANTIGRAVITY_LOGIN_CANCEL_PATH) }}
              onSignIn={() => { void act(ANTIGRAVITY_LOGIN_PATH) }}
            />
          ) : null}
        </div>
      ) : null}
      <SignOutDialog
        t={t}
        open={status.status === 'signed-in' && confirmSignOut}
        provider={title}
        busy={busy}
        onCancel={() => { setConfirmSignOut(false) }}
        onConfirm={() => { void act(ANTIGRAVITY_LOGOUT_PATH).finally(() => { setConfirmSignOut(false) }) }}
      />
      {/* jscpd:ignore-end */}
    </li>
  )
}
