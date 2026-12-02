/**
 * The Claude card of the Subscriptions group: the Claude account the Claude
 * Code CLI is signed in with, its plan usage and model selection, and its
 * browser sign-in and sign-out. It shares the provider cards' layout, usage
 * section, and model list.
 */

import { useCallback, useEffect, useState } from 'react'
import { IconChevronDownOutline14, StateDot } from '@aeven/client-ui-primitives'
import { jsonRequest } from '../api.ts'
import {
  CLAUDE_CODE_LOGIN_CANCEL_PATH,
  CLAUDE_CODE_LOGIN_PATH,
  CLAUDE_CODE_LOGOUT_PATH,
  CLAUDE_CODE_MODELS_PATH,
  CLAUDE_CODE_STATUS_PATH,
  CLAUDE_CODE_USAGE_PATH,
  POLL_INTERVAL_MS,
} from '../constants.ts'
import {
  bodyStyle,
  cardBodyStyle,
  cardDescriptionStyle,
  cardFooterStyle,
  cardHeaderStyle,
  cardNameStyle,
  chevronStyle,
  errorStyle,
  foldoutStyle,
  primaryButtonStyle,
  secondaryButtonStyle,
  statusLabelStyle,
} from '../styles.ts'
import type {
  ClaudeCardStatusView,
  ClaudeUsageView,
  GrokBuildSettingsInjected,
  UsageSlotView,
  UsageView,
  UsageWindowView,
} from '../types.ts'
import { ModelsList } from './ModelsList.tsx'
import { SignOutDialog } from './SignOutDialog.tsx'
import { UsageSection } from './UsageSection.tsx'

/** Claude's page for usage credits, the one Claude Code's `/usage-credits` opens. */
const CLAUDE_USAGE_URL = 'https://claude.ai/settings/usage'

const CUSTOM_WINDOW: UsageWindowView['label'] = 'custom'

/** Claude Code's own window names that have a localized label; others keep Claude's wording. */
const WINDOW_LABELS: Readonly<Record<string, UsageWindowView['label']>> = {
  'Current session': 'session',
  'Current week (all models)': 'weekly',
}

/**
 * Project Claude Code's usage reading onto the shared usage view.
 * @param usage - the Host's reading.
 * @returns the view the usage section renders.
 */
function usageView(usage: ClaudeUsageView): UsageView {
  return {
    creditsManageUrl: CLAUDE_USAGE_URL,
    ...usage.credits === undefined ? {} : { spendCredits: usage.credits },
    entitlement: usage.windows.length === 0 ? 'unknown' : 'entitled',
    windows: usage.windows.map((window) => {
      const windowLabel = WINDOW_LABELS[window.label] ?? CUSTOM_WINDOW
      return {
        id: window.label,
        label: windowLabel,
        ...windowLabel === 'custom' ? { labelText: window.label } : {},
        remainingPercent: Math.max(0, Math.round(100 - window.usedPercent)),
        ...window.resetsAt === undefined ? {} : { resetsAt: window.resetsAt },
      }
    }),
    fetchedAt: usage.fetchedAt,
  }
}

/**
 * Show the Claude plan where the other cards show theirs: as the usage tier.
 * @param usage - the usage view, once read.
 * @param plan - the plan the CLI reports, such as `max`.
 * @returns the view with the capitalized plan as its tier.
 */
function withPlan(usage: UsageView | undefined, plan: string | undefined): UsageView | undefined {
  if (usage === undefined || plan === undefined) return usage
  return { ...usage, tier: `${plan.charAt(0).toUpperCase()}${plan.slice(1)}` }
}

/**
 * Read the Claude card's status. A Host older than the Claude routes answers
 * 404 and gets no card; any other failure shows on the card.
 * @param fallbackMessage - text for a failure without a message.
 * @returns the status to render.
 */
export async function loadClaudeCardStatus(fallbackMessage: string): Promise<ClaudeCardStatusView> {
  try {
    return await jsonRequest<ClaudeCardStatusView>(CLAUDE_CODE_STATUS_PATH)
  } catch (error: unknown) {
    if ((error as { status?: unknown }).status === 404) return { available: false }
    return { available: true, status: 'error', message: error instanceof Error ? error.message : fallbackMessage, models: [] }
  }
}

/** Props of {@link ClaudeCodeCard}. */
export interface ClaudeCodeCardProps {
  t: GrokBuildSettingsInjected['t']
  /** The status the Subscriptions group loaded together with the other providers. */
  status: ClaudeCardStatusView
  /** Replace the status after a refresh or an action. */
  onStatus: (status: ClaudeCardStatusView) => void
}

/**
 * Render the Claude card, or nothing on a Host without the Claude Code route.
 * @param props - the translation function, the loaded status, and its setter.
 * @returns the card, or `null` while unavailable.
 */
export function ClaudeCodeCard({ t, status, onStatus }: ClaudeCodeCardProps) {
  const [requestError, setRequestError] = useState<string | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  const [open, setOpen] = useState(false)
  const [usage, setUsage] = useState<UsageSlotView | undefined>(undefined)
  const [savingModels, setSavingModels] = useState(false)
  const [confirmSignOut, setConfirmSignOut] = useState(false)

  const refresh = useCallback(async () => {
    onStatus(await loadClaudeCardStatus(t('requestFailed')))
  }, [onStatus, t])

  const signingIn = status.available && status.status === 'signing-in'
  useEffect(() => {
    if (!signingIn) return
    setOpen(true)
    const timer = window.setInterval(() => { void refresh() }, POLL_INTERVAL_MS)
    return () => { window.clearInterval(timer) }
  }, [refresh, signingIn])

  const refreshUsage = useCallback(async (force: boolean) => {
    setUsage(current => ({ ...current, loading: true }))
    try {
      const reading = await jsonRequest<ClaudeUsageView>(force ? `${CLAUDE_CODE_USAGE_PATH}?refresh=1` : CLAUDE_CODE_USAGE_PATH)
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
      onStatus(await jsonRequest<ClaudeCardStatusView>(CLAUDE_CODE_MODELS_PATH, 'POST', { selected }))
    } catch (error: unknown) {
      setRequestError(error instanceof Error ? error.message : t('requestFailed'))
      await refresh()
    } finally {
      setSavingModels(false)
    }
  }

  const act = async (path: string): Promise<void> => {
    setBusy(true)
    try {
      onStatus(await jsonRequest<ClaudeCardStatusView>(path, 'POST', {}))
      setRequestError(undefined)
    } catch (error: unknown) {
      setRequestError(error instanceof Error ? error.message : t('requestFailed'))
    } finally {
      setBusy(false)
    }
  }

  if (!status.available) return null
  const title = t('claudeTitle')
  const label = status.status === 'signed-in'
    ? t('signedIn')
    : status.status === 'signing-in'
      ? t('signingIn')
      : status.status === 'error' ? t('requestFailed') : t('signedOut')

  return (
    <li style={foldoutStyle(open)}>
      <button
        type="button"
        style={cardHeaderStyle}
        aria-expanded={open}
        aria-label={`${t(open ? 'collapse' : 'expand')}: ${title}`}
        onClick={() => { setOpen(!open) }}
      >
        <span style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 4 }}>
          <span style={cardNameStyle}>{title}</span>
          <span style={cardDescriptionStyle}>{t('claudeDescription')}</span>
        </span>
        {status.status === 'signed-in'
          ? (
            <span style={statusLabelStyle} role="img" aria-label={label} title={label}>
              <StateDot state="done" />
            </span>
          )
          : status.status === 'signed-out'
            ? null
            : (
              <span style={statusLabelStyle}>
                {status.status === 'signing-in' ? <StateDot state="ongoing" /> : <StateDot state="error" />}
                {label}
              </span>
            )}
        <span style={chevronStyle(open)}><IconChevronDownOutline14 /></span>
      </button>
      {open ? (
        <div style={cardBodyStyle}>
          {requestError === undefined ? null : <p style={errorStyle} role="alert">{requestError}</p>}
          {status.status === 'error' ? <p style={errorStyle} role="alert">{status.message}</p> : null}
          {status.status === 'signed-out' ? <p style={bodyStyle}>{t('claudeSignInHint')}</p> : null}
          {status.status === 'signing-in' ? <p style={bodyStyle}>{t('claudeSigningInHint')}</p> : null}
          {status.status === 'signed-in' ? (
            <>
              {status.email === undefined ? null : <p style={bodyStyle}>{t('claudeSignedInAs', { email: status.email })}</p>}
              <UsageSection
                usage={withPlan(usage?.usage, status.plan)}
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
          <div style={cardFooterStyle}>
            {status.status === 'signed-in' ? (
              <button type="button" style={secondaryButtonStyle} disabled={busy} onClick={() => { setConfirmSignOut(true) }}>
                {t('logout')}
              </button>
            ) : null}
            {status.status === 'signing-in' ? (
              <button type="button" style={secondaryButtonStyle} disabled={busy} onClick={() => { void act(CLAUDE_CODE_LOGIN_CANCEL_PATH) }}>
                {t('cancelLogin')}
              </button>
            ) : null}
            {status.status === 'signed-out' || status.status === 'error' ? (
              <button type="button" style={primaryButtonStyle} disabled={busy} onClick={() => { void act(CLAUDE_CODE_LOGIN_PATH) }}>
                {busy ? t('working') : t('signIn')}
              </button>
            ) : null}
          </div>
        </div>
      ) : null}
      <SignOutDialog
        t={t}
        open={status.status === 'signed-in' && confirmSignOut}
        provider={title}
        busy={busy}
        onCancel={() => { setConfirmSignOut(false) }}
        onConfirm={() => { void act(CLAUDE_CODE_LOGOUT_PATH).finally(() => { setConfirmSignOut(false) }) }}
      />
    </li>
  )
}
