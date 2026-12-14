/** Coding-subscription providers, rendered as a group of foldout cards on the Providers settings page. */

import { useCallback, useEffect, useRef, useState } from 'react'
import { SectionHeader, Spinner } from '@aeven/client-ui-primitives'
import { jsonRequest } from './api.ts'
import { AntigravityCard, loadAntigravityCardStatus } from './components/AntigravityCard.tsx'
import { ClaudeCodeCard, loadClaudeCardStatus } from './components/ClaudeCodeCard.tsx'
import { DesktopHandoffCard } from './components/DesktopHandoffCard.tsx'
import { ProviderFoldout } from './components/ProviderFoldout.tsx'
import {
  LOGIN_CANCEL_PATH,
  LOGIN_PATH,
  LOGOUT_PATH,
  MODELS_PATH,
  POLL_INTERVAL_MS,
  PROVIDERS,
  PROVIDERS_AFTER_CLAUDE,
  PROVIDERS_BEFORE_CLAUDE,
  STATUS_PATH,
  subscriptionUsagePath,
} from './constants.ts'
import { signInMethod } from './display.ts'
import { ensureMicroStyles } from './microStyles.ts'
import { parseUsage } from './parsers.ts'
import { bodyStyle, buttonStyle, cardListStyle, errorStyle, pageStyle, titleStyle } from './styles.ts'
import type {
  AntigravityCardStatusView,
  ClaudeCardStatusView,
  CodingOAuthStatus,
  DesktopsServing,
  GrokBuildSettingsProps,
  LoginChallenge,
  LoginMethod,
  ProviderCardDefinition,
  ProviderSlug,
  UsageSlotView,
} from './types.ts'

export type { GrokBuildSettingsInjected, GrokBuildSettingsProps } from './types.ts'

/** Subscription providers as Providers cards: sign-in, usage, and model selection. */
export function GrokBuildSettings({ t, offerDesktop, desktopsServing }: GrokBuildSettingsProps) {
  if (t === undefined) throw new Error('Coding OAuth settings requires its translation function')

  const [status, setStatus] = useState<CodingOAuthStatus | undefined>(undefined)
  // Loaded together with `status`, so every card appears at once.
  const [claude, setClaude] = useState<ClaudeCardStatusView | undefined>(undefined)
  const [antigravity, setAntigravity] = useState<AntigravityCardStatusView | undefined>(undefined)
  // Also loaded together with `status`, so a launcher card does not turn into a desktop's card under the pointer.
  const [desktops, setDesktops] = useState<DesktopsServing | undefined>(desktopsServing === undefined ? {} : undefined)
  const [requestError, setRequestError] = useState<string | undefined>(undefined)
  const [busyProvider, setBusyProvider] = useState<ProviderSlug | undefined>(undefined)
  const [savingModels, setSavingModels] = useState<ProviderSlug | undefined>(undefined)
  // A browser flow whose tab was blocked falls back to showing its link.
  const [popupBlocked, setPopupBlocked] = useState<Partial<Record<ProviderSlug, boolean>>>({})
  // Provider tabs this page opened for a browser sign-in, closed once that sign-in lands.
  const providerTabs = useRef(new Map<ProviderSlug, Window>())
  // Keyed by provider slug: every signed-in provider reports its own usage.
  const [usageBySlug, setUsageBySlug] = useState<Partial<Record<ProviderSlug, UsageSlotView>>>({})
  const remote = status?.accessMode === 'ssh-tunnel' || status?.accessMode === 'trusted-https-proxy'

  const refresh = useCallback(async () => {
    try {
      const next = await jsonRequest<CodingOAuthStatus>(STATUS_PATH)
      setStatus(next)
      setRequestError(undefined)
      return next
    } catch (error: unknown) {
      setRequestError(error instanceof Error ? error.message : t('requestFailed'))
      return undefined
    }
  }, [t])

  const refreshUsage = useCallback(
    async (slug: ProviderSlug, force = false) => {
      setUsageBySlug(current => ({ ...current, [slug]: { ...current[slug], loading: true } }))
      try {
        const path = force ? `${subscriptionUsagePath(slug)}?refresh=1` : subscriptionUsagePath(slug)
        const parsed = parseUsage(await jsonRequest<unknown>(path))
        setUsageBySlug(current => ({ ...current, [slug]: { usage: parsed, loading: false } }))
      } catch (error: unknown) {
        setUsageBySlug(current => ({
          ...current,
          [slug]: { loading: false, error: error instanceof Error ? error.message : t('usageUnavailable') },
        }))
      }
    },
    [t],
  )

  useEffect(() => {
    ensureMicroStyles()
    void refresh()
    void loadClaudeCardStatus(t('requestFailed')).then(setClaude)
    void loadAntigravityCardStatus(t('requestFailed')).then(setAntigravity)
    // An unreadable catalog leaves every such card a launcher for the desktop app.
    void desktopsServing?.().catch(() => ({})).then(setDesktops)
  }, [refresh, t, desktopsServing])

  useEffect(() => {
    const signingIn =
      status !== undefined && Object.values(status.providers).some(provider => provider.status === 'signing-in')
    if (!signingIn) return
    const timer = window.setInterval(() => {
      void refresh()
    }, POLL_INTERVAL_MS)
    return () => {
      window.clearInterval(timer)
    }
  }, [refresh, status])

  // The provider's own page stays open after it hands the code to the local
  // callback. The tab was opened by this page, so this page closes it once the
  // session is signed in. A provider page that severs its opener (COOP)
  // leaves nothing to close.
  useEffect(() => {
    if (status === undefined) return
    for (const [slug, tab] of providerTabs.current) {
      const providerStatus = status.providers[slug]?.status
      if (providerStatus === 'signing-in') continue
      if (providerStatus === 'signed-in') tab.close()
      providerTabs.current.delete(slug)
    }
  }, [status])

  // Usage follows sign-in alone: a plan that cannot use a provider is exactly
  // what the panel needs to report.
  const signedInSlugs = PROVIDERS.filter(definition => status?.providers[definition.slug]?.status === 'signed-in')
    .map(definition => definition.slug)
    .join(',')
  useEffect(() => {
    const slugs = signedInSlugs.length === 0 ? [] : (signedInSlugs.split(',') as ProviderSlug[])
    for (const slug of slugs) void refreshUsage(slug)
    setUsageBySlug((current) => {
      const kept: Partial<Record<ProviderSlug, UsageSlotView>> = {}
      for (const slug of slugs) if (current[slug] !== undefined) kept[slug] = current[slug]
      return kept
    })
  }, [refreshUsage, signedInSlugs])

  /**
   * Start one provider sign-in.
   *
   * Electron opens the default browser through its connector bridge. Web
   * opens a tab during the click to retain the browser's user gesture.
   * Device flows also show the code in the card.
   */
  const signIn = async (provider: ProviderSlug, method: LoginMethod): Promise<void> => {
    const desktop = (window as Window & { avnDesktop?: { browser?: { openExternal: (url: string) => Promise<void> } } }).avnDesktop?.browser
    const tab = desktop !== undefined ? null : window.open('about:blank', '_blank')
    if (tab !== null) tab.opener = null
    setBusyProvider(provider)
    setRequestError(undefined)
    setPopupBlocked(current => ({ ...current, [provider]: desktop === undefined && tab === null }))
    try {
      const challenge = await jsonRequest<LoginChallenge>(LOGIN_PATH, 'POST', { provider, method })
      if (desktop !== undefined) await desktop.openExternal(challenge.url)
      if (tab !== null) {
        tab.location.replace(challenge.url)
        providerTabs.current.set(provider, tab)
      }
      await refresh()
    } catch (error: unknown) {
      tab?.close()
      setRequestError(error instanceof Error ? error.message : t('requestFailed'))
      await refresh()
    } finally {
      setBusyProvider(undefined)
    }
  }

  const statusAction = async (provider: ProviderSlug, path: string): Promise<void> => {
    setBusyProvider(provider)
    try {
      setStatus(await jsonRequest<CodingOAuthStatus>(path, 'POST', { provider }))
    } catch (error: unknown) {
      setRequestError(error instanceof Error ? error.message : t('requestFailed'))
    } finally {
      setBusyProvider(undefined)
    }
  }

  /** Apply a model selection, showing it at once and settling on the Host's answer. */
  const selectModels = async (provider: ProviderSlug, selected: readonly string[]): Promise<void> => {
    const on = new Set(selected)
    setStatus((current) => {
      if (current === undefined) return current
      const entry = current.providers[provider]
      if (entry?.status !== 'signed-in') return current
      const models = entry.models.map(model => ({ ...model, selected: on.has(model.id) }))
      return { ...current, providers: { ...current.providers, [provider]: { ...entry, models } } }
    })
    setSavingModels(provider)
    try {
      setStatus(await jsonRequest<CodingOAuthStatus>(MODELS_PATH, 'POST', { provider, selected }))
    } catch (error: unknown) {
      setRequestError(error instanceof Error ? error.message : t('requestFailed'))
      await refresh()
    } finally {
      setSavingModels(undefined)
    }
  }

  if (status?.uiOwner === 'hub') {
    const signedInCount = Object.values(status.providers).filter(provider => provider.status === 'signed-in').length
    return (
      <section data-avn-coding-oauth="compact" style={pageStyle} aria-labelledby="coding-oauth-settings-title">
        <h2 id="coding-oauth-settings-title" style={titleStyle}>
          {t('coinstallTitle')}
        </h2>
        <p style={bodyStyle}>{t('coinstallSummary', { count: signedInCount })}</p>
        <button
          type="button"
          style={buttonStyle}
          onClick={() => window.dispatchEvent(new CustomEvent('usage-stats:open-dashboard'))}
        >
          {t('coinstallOpenHub')}
        </button>
      </section>
    )
  }

  const renderProvider = (definition: ProviderCardDefinition, providers: CodingOAuthStatus['providers']) => {
    const slug = definition.slug
    const providerStatus = providers[slug]
    // A provider the deployment does not offer is absent from the status. In a browser window Copilot's card
    // stays, as a launcher for the desktop app; any other absent provider gets no card.
    if (providerStatus === undefined) {
      if (slug !== 'copilot' || offerDesktop === undefined) return null
      return (
        <DesktopHandoffCard
          key={slug}
          t={t}
          titleKey={definition.titleKey}
          descriptionKey={definition.descriptionKey}
          desktop={desktops?.copilot}
          onOpen={() => { offerDesktop('copilot') }}
        />
      )
    }
    return (
      <ProviderFoldout
        key={slug}
        t={t}
        definition={definition}
        providerStatus={providerStatus}
        busy={busyProvider === slug}
        savingModels={savingModels === slug}
        popupBlocked={popupBlocked[slug] === true}
        usage={usageBySlug[slug]}
        onRefreshUsage={() => { void refreshUsage(slug, true) }}
        onSignIn={() => { void signIn(slug, signInMethod(definition, remote)) }}
        onSignOut={() => { void statusAction(slug, LOGOUT_PATH) }}
        onCancelLogin={() => { void statusAction(slug, LOGIN_CANCEL_PATH) }}
        onSelectModels={(selected) => { void selectModels(slug, selected) }}
        onOpenAuthUrl={(event, url) => {
          const desktop = (window as Window & {
            avnDesktop?: { browser?: { openExternal: (url: string) => Promise<void> } }
          }).avnDesktop?.browser
          if (desktop === undefined) return
          event.preventDefault()
          void desktop.openExternal(url).catch((error: unknown) => {
            setRequestError(error instanceof Error ? error.message : t('requestFailed'))
          })
        }}
      />
    )
  }

  return (
    <section
      data-avn-coding-oauth=""
      style={{ display: 'flex', flexDirection: 'column', gap: 12, marginTop: 24 }}
      aria-label={t('title')}
    >
      <SectionHeader title={t('title')} description={t('intro')} />
      {requestError === undefined ? null : (
        <div role="alert" style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
          <p style={errorStyle}>{requestError}</p>
          {status === undefined ? (
            <button type="button" style={buttonStyle} onClick={() => void refresh()}>
              {t('retry')}
            </button>
          ) : null}
        </div>
      )}
      {status === undefined || claude === undefined || antigravity === undefined || desktops === undefined ? (
        requestError === undefined ? <div role="status" aria-label={t('loadingAccount')}><Spinner /></div> : null
      ) : (
        <ul style={cardListStyle}>
          {PROVIDERS_BEFORE_CLAUDE.map(definition => renderProvider(definition, status.providers))}
          <ClaudeCodeCard
            t={t}
            status={claude}
            onStatus={setClaude}
            offerDesktop={offerDesktop === undefined ? undefined : () => { offerDesktop('claude') }}
            desktop={desktops.claude}
          />
          <AntigravityCard
            t={t}
            status={antigravity}
            onStatus={setAntigravity}
          />
          {PROVIDERS_AFTER_CLAUDE.map(definition => renderProvider(definition, status.providers))}
        </ul>
      )}
    </section>
  )
}
