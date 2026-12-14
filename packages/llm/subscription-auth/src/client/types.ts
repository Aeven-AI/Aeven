/** Shared client types for the Coding OAuth settings UI; wire types mirror the Host status and usage routes. */

import type { GrokBuildSettingsKey } from './locales.ts'

/** A provider the settings page shows a card for. */
export type ProviderSlug = 'grok' | 'codex' | 'copilot'
/** How a sign-in completes: a browser redirect to the local callback (`pkce`, `browser`) or a device code. */
export type LoginMethod = 'pkce' | 'device' | 'browser'

/** Mirrors the Host `SubscriptionModelView`: one model and whether the user keeps it on. */
export interface ModelView {
  id: string
  name: string
  /** The model reads images in a conversation. */
  imageInput: boolean
  /** The model generates images. */
  imageOutput: boolean
  selected: boolean
}

/** Grok's sign-in state from the status route. */
export type GrokStatus =
	| { status: 'signed-out'; grokImportAvailable: boolean }
	| { status: 'signing-in'; method: 'pkce' | 'device'; url?: string; userCode?: string; grokImportAvailable: boolean }
	| {
	  status: 'signed-in'
	  models: ModelView[]
	  grokImportAvailable: boolean
	  accounts: readonly AccountSummary[]
	  activeAccountId: string
	}
	| { status: 'error'; message: string; grokImportAvailable: boolean }

/** A pi-ai subscription's (Codex, Copilot) sign-in state from the status route. */
export type SubscriptionStatus = {
  provider: Exclude<ProviderSlug, 'grok'>
  route: string
  displayName: string
  loginMethods: readonly ('browser' | 'device')[]
  recommendedLoginMethod: 'browser' | 'device'
  models: ModelView[]
} & (
	| { status: 'signed-out' }
	| { status: 'signing-in'; method: 'browser' | 'device'; url?: string; userCode?: string }
	| { status: 'signed-in'; expiresAt?: number; accounts: readonly AccountSummary[]; activeAccountId: string }
	| { status: 'error'; message: string; reason?: 'sign-in-expired' }
)

/** Token-free account row from AuthDocument v2 status. */
export interface AccountSummary {
  id: string
  label?: string
  expires: number
  accountId?: string
}

/** Any provider's sign-in state. */
export type ProviderStatus = GrokStatus | SubscriptionStatus

/** The status route's answer: how the page is being accessed, plugin compatibility, and every provider's state. */
export interface CodingOAuthStatus {
  accessMode: 'loopback' | 'ssh-tunnel' | 'trusted-https-proxy' | 'denied'
  uiOwner: 'standalone' | 'hub'
  compatibility: {
    coreAbi: string
    avnVersion: string | null
    status: 'healthy' | 'degraded' | 'incompatible'
    diagnostics: readonly unknown[]
  }
  providers: {
    grok: GrokStatus
    codex: SubscriptionStatus
    /** Present when the deployment offers GitHub Copilot. */
    copilot?: SubscriptionStatus
  }
}

/** The login route's answer: the provider page to open and, for a device flow, the code to enter there. */
export interface LoginChallenge {
  method: LoginMethod
  url: string
  userCode?: string
}

/**
 * One provider card: its copy keys and its two sign-in methods. The browser
 * method completes through the Host's local callback, so it is used when this
 * page runs on the Host's own machine; the device method shows a code instead
 * and is used when the page is opened from another machine.
 */
export interface ProviderCardDefinition {
  slug: ProviderSlug
  titleKey: GrokBuildSettingsKey
  descriptionKey: GrokBuildSettingsKey
  localMethod: LoginMethod
  remoteMethod: LoginMethod
}

/** Mirrors the Host `UsageEntitlement`; see `src/usage-view.ts` for what each means. */
export type UsageEntitlementView = 'entitled' | 'no-subscription' | 'not-entitled' | 'redirected' | 'unknown'

/** Mirrors the Host `UsageWindowLabel`. `custom` defers to `labelText`. */
export type UsageWindowLabelView =
	| 'fiveHour'
	| 'weekly'
	| 'monthly'
	| 'session'
	| 'codeReview'
	| 'usage'
	| 'custom'

/** Mirrors the Host `UsageWindow`: what is left of one quota window and when it resets (epoch seconds). */
export interface UsageWindowView {
  id: string
  label: UsageWindowLabelView
  labelText?: string
  remainingPercent: number
  resetsAt?: number
}

/** Mirrors the Host `UsageCredits`. */
export type UsageCreditsView =
  | { kind: 'count'; remaining: number; unlimited?: boolean }
  | { kind: 'money'; currency: string; remaining: number; unlimited?: boolean }

/** Mirrors the Host `UsageProductLabel`. `custom` defers to `labelText`. */
export type UsageProductLabelView = 'grokBuild' | 'chat' | 'imagine' | 'custom'

/** Mirrors the Host `UsageBreakdownEntry`: one product's share of a pooled allowance. */
export interface UsageBreakdownView {
  id: string
  label: UsageProductLabelView
  labelText?: string
  usedPercent: number
}

/** Mirrors the Host `UsageGate`: the provider's own refusal wording and link. */
export interface UsageGateView {
  message?: string
  url?: string
  label?: string
}

/** Mirrors the Host `ProviderUsage`: one provider's complete usage answer. */
export interface UsageView {
  entitlement: UsageEntitlementView
  windows: UsageWindowView[]
  credits?: UsageCreditsView
  breakdown?: UsageBreakdownView[]
  tier?: string
  gate?: UsageGateView
  redirectUrl?: string
  /** Where the provider manages its usage credits; shown as a link under the credit figures. */
  creditsManageUrl?: string
  /** Usage credits a provider bills on top of the plan, with their on/off state and period spend. */
  spendCredits?: { enabled: boolean; used: number; currency: string; limit?: number; balance?: number }
  fetchedAt?: number
}


/** Per-provider usage state held by the settings section. */
export interface UsageSlotView {
  usage?: UsageView
  error?: string
  loading: boolean
}

/** A failed plugin request: the Host's message plus its HTTP status and optional machine code. */
export interface PluginRequestError extends Error {
  status: number
  code?: string
}

/** What the settings shell injects into the section. */
export interface GrokBuildSettingsInjected {
  t: (key: GrokBuildSettingsKey, params?: Record<string, unknown>) => string
  /**
   * Open the desktop hand-off dialog for a subscription this Host does not serve. Given only in a browser
   * window, where a Host without the Claude Code route or without Copilot shows that card as this launcher.
   */
  offerDesktop?: (reason: DesktopOnlySubscription) => void
  /**
   * Read which desktop-only subscriptions a desktop of the account that is on serves, by that desktop's name (empty
   * when it never named itself). Given with `offerDesktop`; such a card names the desktop instead of opening the dialog.
   */
  desktopsServing?: () => Promise<DesktopsServing>
}

/** The name of the desktop that is on and serves each desktop-only subscription; absent where none does. */
export type DesktopsServing = Partial<Record<DesktopOnlySubscription, string>>

/** A subscription a Host may leave to the desktop app, named as the hand-off dialog's reason. */
export type DesktopOnlySubscription = 'claude' | 'copilot'

/** Props of the settings section; the shell may omit the injected translator. */
export type GrokBuildSettingsProps = Partial<GrokBuildSettingsInjected>

/** Mirrors the Host `ClaudeCodeModelView`. */
export interface ClaudeModelView {
  id: string
  name: string
  selected: boolean
}

/** Mirrors the Host `ClaudeCardStatus`: the Claude Code CLI's sign-in, or unavailable on a Host without the route. */
export type ClaudeCardStatusView =
  | { available: false }
  | ({ available: true; hosted?: boolean; models: ClaudeModelView[] } & (
    | { status: 'not-installed' }
    | { status: 'installing' }
    | { status: 'signed-in'; email?: string; plan?: string; managed?: boolean }
    | { status: 'signed-out'; managed?: boolean }
    | { status: 'signing-in'; managed?: boolean }
    | { status: 'error'; message: string; managed?: boolean }
  ))

/** Mirrors the Host `ClaudeCodeUsage`: the plan windows Claude Code's `/usage` reports. */
export interface ClaudeUsageView {
  windows: { label: string; usedPercent: number; resets?: string; resetsAt?: number }[]
  credits?: { enabled: boolean; used: number; currency: string; limit?: number; balance?: number; canPurchase: boolean }
  fetchedAt: number
}

/** Mirrors the Host `AntigravityModelView`. */
export interface AntigravityModelView {
  id: string
  name: string
  selected: boolean
}

/** Mirrors the Host `AntigravityInstallProgress`. */
export interface AntigravityInstallProgressView {
  phase: 'manifest' | 'downloading' | 'verifying' | 'extracting'
  downloadedBytes: number
  totalBytes?: number
  version?: string
}

/** Mirrors the Host `AntigravityCardStatus`. */
export type AntigravityCardStatusView =
  | { available: false }
  | ({ available: true; hosted?: boolean; models: AntigravityModelView[] } & (
    | { status: 'not-installed' }
    | { status: 'installing'; progress: AntigravityInstallProgressView }
    | { status: 'signed-in'; email?: string; authMethod?: string; version?: string; managed: boolean; updateAvailable?: string }
    | { status: 'signed-out'; version?: string; managed: boolean; updateAvailable?: string }
    | { status: 'signing-in'; authUrl?: string; version?: string; managed: boolean }
    | { status: 'error'; message: string; installed: boolean; version?: string; managed?: boolean }
  ))

/** Mirrors the Host `AntigravityUsage`. */
export interface AntigravityUsageView {
  windows: { label: string; usedPercent: number; resetsAt?: number }[]
  fetchedAt: number
}
