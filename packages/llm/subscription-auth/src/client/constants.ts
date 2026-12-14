/** Static tables for the Coding OAuth settings UI. */

import {
  CODING_OAUTH_LOGIN_CANCEL_PATH,
  CODING_OAUTH_LOGIN_CODE_PATH,
  CODING_OAUTH_LOGIN_PATH,
  CODING_OAUTH_LOGOUT_PATH,
  CODING_OAUTH_MODELS_PATH,
  CODING_OAUTH_STATUS_PATH,
} from 'dsh-coding-oauth-core/contracts'
import type { DesktopOnlySubscription, ProviderCardDefinition } from './types.ts'

/** Sign-in status for every provider. */
export const STATUS_PATH = CODING_OAUTH_STATUS_PATH
/** Start a sign-in for one provider and method. */
export const LOGIN_PATH = CODING_OAUTH_LOGIN_PATH
/** Finish a pending sign-in with the authorization code or redirect URL the user pasted. */
export const LOGIN_CODE_PATH = CODING_OAUTH_LOGIN_CODE_PATH
/** Cancel a provider's pending sign-in. */
export const LOGIN_CANCEL_PATH = CODING_OAUTH_LOGIN_CANCEL_PATH
/** Sign one provider out. */
export const LOGOUT_PATH = CODING_OAUTH_LOGOUT_PATH
/** Replace one provider's model selection. */
export const MODELS_PATH = CODING_OAUTH_MODELS_PATH

/**
 * Per-provider usage reads. Mirrors the Host `subscriptionUsagePath`; the
 * client bundle cannot import Host modules, so the one path rule is restated
 * rather than shared.
 */
export const SUBSCRIPTION_USAGE_PATH_PREFIX = '/plugins/avn-grok-build/usage/'

/**
 * Build the usage path for one provider slug.
 * @param slug - the provider slug as the status route spells it.
 * @returns the same-origin path to request.
 */
export function subscriptionUsagePath(slug: string): string {
  return `${SUBSCRIPTION_USAGE_PATH_PREFIX}${slug}`
}

/**
 * Claude card routes. Mirrors the Host `claude-code-routes` paths; the client
 * bundle cannot import Host modules, so the paths are restated rather than shared.
 */
export const CLAUDE_CODE_STATUS_PATH = '/plugins/avn-grok-build/claude-code/status'
/** Download and install the pinned Claude Code CLI binary on demand. */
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
 * Antigravity card routes. Mirrors the Host `antigravity-routes` paths; the
 * client bundle cannot import Host modules, so the paths are restated rather than shared.
 */
export const ANTIGRAVITY_STATUS_PATH = '/plugins/avn-grok-build/antigravity/status'
/** Download and install (or update) the optional Antigravity CLI runtime. */
export const ANTIGRAVITY_INSTALL_PATH = '/plugins/avn-grok-build/antigravity/install'
/** Remove the Aeven-managed Antigravity CLI runtime. */
export const ANTIGRAVITY_UNINSTALL_PATH = '/plugins/avn-grok-build/antigravity/uninstall'
/** Start the Antigravity Google sign-in. */
export const ANTIGRAVITY_LOGIN_PATH = '/plugins/avn-grok-build/antigravity/login'
/** Deliver a pasted authorization code to a `--no-browser` sign-in. */
export const ANTIGRAVITY_LOGIN_CODE_PATH = '/plugins/avn-grok-build/antigravity/login/code'
/** Cancel an open Antigravity sign-in. */
export const ANTIGRAVITY_LOGIN_CANCEL_PATH = '/plugins/avn-grok-build/antigravity/login/cancel'
/** Sign the Antigravity CLI out. */
export const ANTIGRAVITY_LOGOUT_PATH = '/plugins/avn-grok-build/antigravity/logout'
/** Replace the Antigravity model selection. */
export const ANTIGRAVITY_MODELS_PATH = '/plugins/avn-grok-build/antigravity/models'
/** Read Antigravity quota limits; `?refresh=1` skips the cached reading. */
export const ANTIGRAVITY_USAGE_PATH = '/plugins/avn-grok-build/antigravity/usage'

/** Status poll cadence while any provider is signing in, in milliseconds. */
export const POLL_INTERVAL_MS = 1_000

/** The provider cards drawn before the Claude card, in render order. */
export const PROVIDERS_BEFORE_CLAUDE: readonly ProviderCardDefinition[] = [
  {
    slug: 'grok',
    titleKey: 'grokTitle',
    descriptionKey: 'grokDescription',
    localMethod: 'pkce',
    remoteMethod: 'device',
  },
  {
    slug: 'codex',
    titleKey: 'codexTitle',
    descriptionKey: 'codexDescription',
    localMethod: 'browser',
    remoteMethod: 'device',
  },
]

/** The provider cards drawn after the Claude card, which close the group. */
export const PROVIDERS_AFTER_CLAUDE: readonly ProviderCardDefinition[] = [
  {
    slug: 'copilot',
    titleKey: 'copilotTitle',
    descriptionKey: 'copilotDescription',
    localMethod: 'device',
    remoteMethod: 'device',
  },
]

/** Every provider card this page draws itself, in render order around the Claude card. */
export const PROVIDERS: readonly ProviderCardDefinition[] = [...PROVIDERS_BEFORE_CLAUDE, ...PROVIDERS_AFTER_CLAUDE]

/**
 * The model route each desktop-only subscription is served under, as a desktop publishes it to the hosted model
 * catalog: the `avn-llm-claude-code` route and this package's Copilot route.
 */
export const DESKTOP_ROUTES: Readonly<Record<DesktopOnlySubscription, string>> = {
  claude: 'claude-code',
  copilot: 'copilot-oauth',
}
