/** Personal skill storage and account-scoped MCP connections exposed to Settings. */

import { createHash, randomUUID } from 'node:crypto'
import type { ServerResponse } from 'node:http'
import { chmod, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, sep } from 'node:path'
import { mkdir } from 'node:fs/promises'
import { Context, Service, type Fiber } from '@deepseek-ai/cordis'
import Schema from '@deepseek-ai/schemastery'
import { z } from 'zod'
import { Remote, TypertRemoteService } from '@aeven/typert-protocol'
import { defineDomain, domainTable, type Domain } from '@aeven/storage-domain'
import { assertNever } from '@aeven/util-values'
import { credentialKey, credentialRef } from '@aeven/credentials'
import { avnHomePath } from '@aeven/home-paths'
import { createScope, type Scope } from '@aeven/scope'
import type {} from '@aeven/host-account-data'
import type {} from '@aeven/identity-user'
import type { CalendarEvent } from '@aeven/automations'
import type { Agent, PreStepDecision } from '@aeven/agent'
import type {} from '@aeven/tools'
import type {} from '@aeven/workspace'
import type {} from '@aeven/agent-presets/types'
// Type-only: resolves the `agentPresets` Context augmentation this view reads its scope key from.
import type {} from '@aeven/agent-presets'
import type {} from '@aeven/skill-catalog'
import { isSkillName, type SkillCandidate } from '@aeven/skill'
import { AccountRecords } from '@aeven/sync'
import type { MailAccount, MailAccountId, MailError, MailSecret } from '@aeven/mail'
import type {} from '@aeven/sandbox-jail'
import * as mcp from '@aeven/mcp-client'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { googleConnection, googleService, verifyGoogle } from './google.ts'
import { readGoogleEvents, readGraphEvents } from './calendar-events.ts'
import { microsoftConnection, microsoftService, verifyMicrosoft } from './microsoft.ts'
import { publicToolName } from '@aeven/mcp-client'
import { parsePersonalSkill } from './skills.ts'
import { discoverAgentSkills, discoverSkillNames, fetchReferenceSkills, parseSkillReference, readAgentSkill } from './skill-sources.ts'
import { ReverseEngineeringRuntime, type ReverseEngineeringConfig } from './reverse-engineering.ts'
import { resolveFfmpegBinary, resolveWhatsAppBinary, WhatsAppDaemon } from './whatsapp.ts'
import { resolveTelegramEntry, TelegramDaemon, type TelegramCredentials, type TelegramDaemonStatus } from './telegram.ts'
import { discordGuildIcon, resolveDiscordEntry, DISCORD_ADMIN_PERMISSIONS, DISCORD_CURATED_PERMISSIONS, type DiscordGuild } from './discord.ts'
import { HOSTED_MCP_APPROVAL_REASONS, HOSTED_MCP_ENDPOINTS, OPEN_MCP_ENDPOINTS, isHostedMcp, isHostedMcpReadTool, isOpenMcp, isProxiedMcp, type HostedMcpProvider } from './hosted-mcp.ts'
import { salesforceMcpEndpoint, salesforceRequestSchema } from './salesforce.ts'
import { azureDevOpsMcpEndpoint, azureDevOpsRequestSchema } from './azure-devops.ts'
import { oracleRequestSchema } from './oracle.ts'
import { resolveShopifyEntry, shopifyRequestSchema, verifyShopify } from './shopify.ts'
import { resolveSquarespaceEntry, verifySquarespace } from './squarespace.ts'
import { ghostRequestSchema, resolveGhostEntry, verifyGhost } from './ghost.ts'
import { isSlackReadTool, slackConnectorId, SLACK_DIRECT_MESSAGE_SCOPES, SLACK_MCP_ENDPOINT, SLACK_WORKSPACE_SCOPES, type SlackWorkspace } from './slack.ts'
import { isSlackConsentFailure, probeSlackToken, revokeSlackToken, refreshSlackToken, slackCallbackResult, SlackLoginError, slackUnknownCallback, startSlackLogin, type SlackCallbackRelay, type SlackLogin, type SlackToken } from './slack-login.ts'
import { connectorCredential, type PendingConsent } from './oauth.ts'
import { BrokerError, ConnectorBroker, type ConsentStatus, type IssuedToken } from './broker.ts'
import type { AccountIntegrationsView, CatalogPackInstall, CatalogSkillView, ConnectorAuthorization, ConnectorCreateRequest, ConnectorId, ConnectorProvider, ConnectorProviderView, GhostConnectionRequest, SalesforceAuthorizationRequest, ShopifyAuthorizationRequest, AzureDevOpsAuthorizationRequest, OracleAuthorizationRequest, DiscordConnectorSettings, PersonalSkillView, EmailConnectionFailure, EmailConnectorSettings, EmailConnectionRequest, EmailConnectionResult, EmailConnectionUpdate, SkillCatalogView, SkillReferenceImport, SkillSetup, SkillViewId, SkillUploadFile, SlackConnectorSettings, SystemSkillAgent, SystemSkillView, TelegramConnectorSettings, TelegramPairingView, WhatsAppMessageMedia, WhatsAppPairingView, WhatsAppPhoneCodeView } from './types.ts'

import type {} from '@aeven/host-webserver'
export type * from './types.ts'

/** One bundle an import stores, and the references its source could not supply. */
interface ImportBundle {
  /** Uploads of one skill, `SKILL.md` at the bundle root. */
  readonly files: readonly SkillUploadFile[]
  /** References the source does not carry, as the skill writes them. */
  readonly missing?: readonly string[]
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Signed-in account integration management. */
    accountIntegrations: AccountIntegrations
  }
}

/** Deployment upload, network, and connector settings; no connector credential is configured here. */
export interface Config {
  /** Private REA/Ghidra runtime installed when an enabled account skill is first invoked. */
  reverseEngineering?: ReverseEngineeringConfig
  /** Largest decoded skill bundle. */
  maxSkillBytes: number
  /** Claude Code configuration root whose `skills` and plugin skills Settings offers to import. */
  claudeHome: string
  /** Codex configuration root whose `skills` and vendored skills Settings offers to import. */
  codexHome: string
  /** Agent configuration root whose shared `skills` folder already supplies skills no import may replace. */
  agentsHome: string
  /** Skill root Aeven ships; when absent, this deployment has no bundled skills. */
  bundledSkillDir?: string
  /** Agent skill names Aeven already serves through its own tools, which Settings leaves out of the import picker. */
  agentSkillExclusions: string[]
  /** MCP discovery, tool, and OAuth request budget. */
  timeoutMs: number
  /**
   * Time a conversation's connector child processes keep running after its last step or tool call. A Google,
   * Microsoft, or Discord connector is one Node process per conversation; past this, the processes stop and the
   * conversation's next step starts them again. Must exceed `timeoutMs`, so a tool call in flight never loses its server.
   */
  connectorIdleMs: number
  /**
   * Time a connector that failed to connect is left out of conversation steps before a step tries it again. A new
   * token, endpoint, or server entry for the connector retries at once.
   */
  connectorRetryMs: number
  /** Maximum time between starting a consent and the provider returning to the Aeven API. */
  consentLifetimeMs: number
  /**
   * Interval at which pending consents are checked with the Aeven API, so a sign-in the provider completed becomes a
   * connector, and Settings shows it, while the reader is still on the provider's page.
   */
  consentPollMs: number
  /**
   * Aeven API origin whose connector broker holds every provider credential: OAuth
   * client secrets and refresh tokens, the Discord bot token, and the Telegram
   * application identifiers. Absent leaves Google, GitHub, Discord, and Telegram unavailable.
   */
  apiUrl?: string
  /** Credential reference holding each signed-in user's Aeven access token; the broker authenticates it. */
  credentialRef: string
  /** Email accounts one signed-in user may connect. */
  maxEmailAccounts: number
  /** WhatsApp numbers one signed-in user may link. */
  maxWhatsAppAccounts: number
  /** Telegram accounts one signed-in user may sign in. */
  maxTelegramAccounts: number
  /** Discord guilds one signed-in user may install the Aeven bot into. */
  maxDiscordGuilds: number
  /** Slack workspaces one signed-in user may connect. */
  maxSlackWorkspaces: number
  /**
   * Salesforce hosted MCP server a Salesforce connector mounts, such as `sobject-all`. The org's
   * administrator must have enabled it in Setup → API Catalog → MCP Servers.
   */
  salesforceMcpServer: string
  /**
   * The deployment's Slack app client id, which is public because Slack's PKCE client is a public
   * client. Absent leaves Slack unavailable, and no Slack secret exists for this Host to hold.
   */
  slackClientId?: string
  /**
   * Loopback callback port the Slack app registered as `http://127.0.0.1:<port>/callback`. Slack
   * matches the registered redirect exactly, so this value and the application agree or the
   * consent fails at the redirect.
   */
  slackCallbackPort: number
  /**
   * Public HTTPS address of this Host's own Slack callback route, for a Host the browser reaches over
   * the network (the hosted Host); the Slack app registers it as a redirect URL. Absent keeps the
   * loopback redirect on `slackCallbackPort`, which only reaches a browser on the Host's computer.
   */
  slackRedirectUrl?: string
  /** Whether a login also asks for direct-message search and history, which the app must register too. */
  slackDirectMessages: boolean
  /** Time a live Slack token is trusted before Slack is asked again. */
  slackVerifyIntervalMs: number
  /** WhatsApp daemon executable; defaults to the platform package installed for this host. */
  whatsappBinaryPath?: string
  /** Telegram daemon entry; defaults to the vendored package installed for this host. */
  telegramEntryPath?: string
  /** Discord connector server entry; defaults to the vendored package installed for this host. */
  discordEntryPath?: string
  /** Shopify connector server entry; defaults to the `@aeven/shopify-mcp` package installed for this host. */
  shopifyEntryPath?: string
  /** Shopify Admin API version the Shopify server calls, such as `2026-10`; Shopify supports each version for a year. */
  shopifyApiVersion: string
  /** Largest result text one Shopify tool call returns, in bytes; a longer one is cut and says so. */
  shopifyMaxResultBytes: number
  /**
   * Offer the Squarespace connector. While false, Settings does not list Squarespace and sign-in is refused; it stays
   * false until Squarespace has approved Aeven's app.
   */
  squarespaceEnabled: boolean
  /** Squarespace connector server entry; defaults to the `@aeven/squarespace-mcp` package installed for this host. */
  squarespaceEntryPath?: string
  /** Largest result text one Squarespace tool call returns, in bytes; a longer one is cut and says so. */
  squarespaceMaxResultBytes: number
  /** Largest image file one Squarespace `upload_product_image` call sends, in bytes; Squarespace itself accepts up to 20 MB. */
  squarespaceMaxUploadBytes: number
  /**
   * Folder holding one working folder per account (`<root>/<owner>`). A Squarespace site then uploads images only from
   * its owner's folder; absent, it uploads any image file the Host can read, which suits a single-user desktop Host only.
   */
  squarespaceReadRoot?: string
  /** Ghost connector server entry; defaults to the `@aeven/ghost-mcp` package installed for this host. */
  ghostEntryPath?: string
  /** Ghost Admin API version the Ghost server names in `Accept-Version`, such as `v5.0`. */
  ghostApiVersion: string
  /** Largest result text one Ghost tool call returns, in bytes; a longer one is cut and says so. */
  ghostMaxResultBytes: number
  /** Largest image file one Ghost `upload_image` call sends, in bytes. */
  ghostMaxUploadBytes: number
  /**
   * Folder holding one working folder per account (`<root>/<owner>`), such as the managed root a jailed Host files
   * each account's sessions under. A Ghost site then uploads images only from its owner's folder; absent, it uploads
   * any image file the Host can read, which suits a single-user desktop Host only.
   */
  ghostReadRoot?: string
  /** Discord permissions the install link requests, as a base-10 bitfield string. */
  discordPermissions?: string
  /** Whether connected guilds also serve the administration and moderation tools. */
  discordAdminTools: boolean
  /** Time a verified guild membership is trusted before Discord is asked again. */
  discordVerifyIntervalMs: number
  /** Largest file one Discord `send_file` call uploads, in bytes; a larger one is refused before approval is asked. */
  discordMaxUploadBytes: number
  /**
   * Folder holding one working folder per account (`<root>/<owner>`), such as the managed root a jailed Host files
   * each account's sessions under. A Discord server then uploads files only from its owner's folder; absent, it uploads
   * any file the Host can read, which suits a single-user desktop Host only.
   */
  discordReadRoot?: string
  /** Time allowed for a Telegram daemon to bind its loopback port. */
  telegramStartupTimeoutMs: number
  /** Time a stopping Telegram daemon gets to exit cleanly before it is killed. */
  telegramStopGraceMs: number
  /** Interval between sign-in state reads while a Telegram code or password is awaited. */
  telegramPairingPollMs: number
  /** First delay before restarting a Telegram daemon that exited unexpectedly; doubles per consecutive failure. */
  telegramRestartDelayMs: number
  /** Longest restart delay; a daemon that ran this long resets the failure count. */
  telegramMaxRestartDelayMs: number
  /**
   * Folder holding one working folder per account (`<root>/<owner>`), such as the managed root a jailed Host files
   * each account's sessions under. A signed-in Telegram account then sends files only from its owner's folder and saves
   * media only there or in its own download folder; absent, it reads and writes any path the Host can, which suits a
   * single-user desktop Host only.
   */
  telegramReadRoot?: string
  /** Time allowed for a WhatsApp daemon to bind its loopback port. */
  whatsappStartupTimeoutMs: number
  /** Time a stopping WhatsApp daemon gets to exit cleanly before it is killed. */
  whatsappStopGraceMs: number
  /**
   * Log every message of a WhatsApp linking handshake through the daemon's stderr into the Host log, to diagnose a
   * link WhatsApp refuses. The trace names the account's phone number, so it stays off outside diagnosis.
   */
  whatsappPairingTrace: boolean
  /**
   * Folder holding one working folder per account (`<root>/<owner>`), such as the managed root a jailed Host files
   * each account's sessions under. A linked WhatsApp number may send any file in its owner's folder there, so a file a
   * session made reaches `send_file` without a copy; absent, it sends only from its own media folder.
   */
  whatsappReadRoot?: string
  /** Interval between pairing-state reads while a QR code is shown. */
  whatsappPairingPollMs: number
  /** First delay before restarting a WhatsApp daemon that exited unexpectedly; doubles per consecutive failure. */
  whatsappRestartDelayMs: number
  /** Longest restart delay; a daemon that ran this long resets the failure count. */
  whatsappMaxRestartDelayMs: number
  /** Largest message media file a WhatsApp card reads through {@link AccountIntegrations.whatsAppMessageMedia}; larger shows no preview. */
  whatsappMediaMaxBytes: number
}

const skillSchema = z.object({
  owner: z.string(), name: z.string().refine(isSkillName), description: z.string(), content: z.string(), enabled: z.boolean(),
  modelInvocable: z.boolean(), userInvocable: z.boolean(),
  resources: z.record(z.string().refine(path => !path.startsWith('/') && !path.includes('\\') && !/^[A-Za-z]:/.test(path)
    && path.split('/').every(part => part !== '' && part !== '.' && part !== '..')), z.string()), revision: z.uuid(),
  setup: z.object({ state: z.enum(['installing', 'ready', 'failed']), detail: z.string().optional() }).optional(),
})
/** An imported skill as the account's devices share it; its switch travels as a {@link SkillPreference}. */
const sharedSkillSchema = skillSchema.omit({ owner: true, enabled: true, setup: true })
const skillPreferenceSchema = z.object({ enabled: z.boolean(), modelInvocable: z.boolean().optional() })
/** The account's own choices for one skill name. */
type SkillPreference = z.infer<typeof skillPreferenceSchema>
/** Provider names the model's tool index shows beside each connector's own name. */
const providerTitles: Record<ConnectorProvider, string> = {
  github: 'GitHub', notion: 'Notion', vercel: 'Vercel', atlassian: 'Atlassian', monday: 'Monday', stripe: 'Stripe', salesforce: 'Salesforce', shopify: 'Shopify', squarespace: 'Squarespace', ghost: 'Ghost', 'microsoft-365': 'Microsoft 365', gmail: 'Gmail', 'google-drive': 'Google Drive', 'google-calendar': 'Google Calendar', outlook: 'Outlook mail',
  'outlook-calendar': 'Outlook Calendar', onedrive: 'OneDrive', sharepoint: 'SharePoint', teams: 'Microsoft Teams', mcp: 'MCP server',
  email: 'Email', whatsapp: 'WhatsApp', telegram: 'Telegram', discord: 'Discord', slack: 'Slack',
  'google-tasks': 'Google Tasks', 'google-contacts': 'Google Contacts', 'google-meet': 'Google Meet', cloudflare: 'Cloudflare', aws: 'AWS', supabase: 'Supabase', calendly: 'Calendly', bigquery: 'BigQuery', 'azure-devops': 'Azure DevOps', oracle: 'Oracle Cloud',
  granola: 'Granola', fireflies: 'Fireflies', circleback: 'Circleback', dropbox: 'Dropbox', airtable: 'Airtable',
  linear: 'Linear', clickup: 'ClickUp', todoist: 'Todoist', figma: 'Figma', canva: 'Canva', miro: 'Miro', gamma: 'Gamma',
  webflow: 'Webflow', 'wordpress-com': 'WordPress.com', cloudinary: 'Cloudinary', higgsfield: 'Higgsfield',
  'comfy-cloud': 'Comfy Cloud', memelord: 'Memelord', attio: 'Attio', apollo: 'Apollo', 'close-crm': 'Close', intercom: 'Intercom',
  pylon: 'Pylon', plain: 'Plain', klaviyo: 'Klaviyo', 'customer-io': 'Customer.io', semrush: 'Semrush', ahrefs: 'Ahrefs',
  ashby: 'Ashby', indeed: 'Indeed', paypal: 'PayPal', square: 'Square', 'cashfree-payments': 'Cashfree Payments', ramp: 'Ramp',
  'twelve-data': 'Twelve Data', 'google-maps': 'Google Maps', 'context-seven': 'Context7',
  deepwiki: 'DeepWiki', 'microsoft-learn': 'Microsoft Learn', 'aws-knowledge': 'AWS Knowledge', 'twilio-docs': 'Twilio Docs',
  gitlab: 'GitLab', asana: 'Asana', box: 'Box', neon: 'Neon', netlify: 'Netlify', railway: 'Railway', 'prisma-postgres': 'Prisma Postgres', sentry: 'Sentry',
  datadog: 'Datadog', grafana: 'Grafana', 'better-stack': 'Better Stack', globalping: 'Globalping', circleci: 'CircleCI',
  buildkite: 'Buildkite', postman: 'Postman', semgrep: 'Semgrep', mintlify: 'Mintlify', 'hugging-face': 'Hugging Face',
  resend: 'Resend', posthog: 'PostHog', amplitude: 'Amplitude', mixpanel: 'Mixpanel', statsig: 'Statsig',
  clickhouse: 'ClickHouse', motherduck: 'MotherDuck', algolia: 'Algolia',
}
/** Every provider a connector can be created for, as {@link providerTitles} names them; Settings orders them itself. */
const providers = Object.keys(providerTitles) as [ConnectorProvider, ...ConnectorProvider[]]
const emailServerSchema = z.object({
  host: z.string().trim().min(1).max(253).regex(/^[A-Za-z0-9.-]+$/), port: z.number().int().min(1).max(65_535),
  security: z.enum(['tls', 'starttls']), username: z.string().trim().min(1).max(320),
})
const emailSettingsSchema = z.object({
  address: z.email(), aliases: z.array(z.email()).max(20),
  receive: emailServerSchema.extend({ protocol: z.enum(['imap', 'pop3']) }), send: emailServerSchema.optional(),
})
/** Email passwords kept as the connector's credential grant. */
const emailSecretSchema = z.object({ receivePassword: z.string().min(1), sendPassword: z.string().min(1).optional() })
/** The user token and refresh credential of one Slack workspace, kept as that connector's own grant. */
const slackTokenSchema = z.object({
  accessToken: z.string().min(1), refreshToken: z.string().min(1).optional(), expiresAt: z.number().optional(), scopes: z.array(z.string()),
})
const emailRequestSchema = emailSettingsSchema.extend({
  name: z.string().trim().min(1).max(100).optional(), receivePassword: z.string().min(1).max(1024),
  sendPassword: z.string().min(1).max(1024).optional(),
})
const emailUpdateSchema = emailSettingsSchema.extend({
  name: z.string().trim().min(1).max(100).optional(), receivePassword: z.string().min(1).max(1024).optional(),
  sendPassword: z.string().min(1).max(1024).optional(),
})
const connectorSchema = z.object({
  owner: z.string(), id: z.string().transform(value => value as ConnectorId),
  provider: z.enum(providers), name: z.string(),
  /** Absent for `email`, which has server settings instead of an MCP endpoint. */
  endpoint: z.url().optional(), enabled: z.boolean(),
  email: emailSettingsSchema.optional(),
  microsoft: z.object({ id: z.string(), name: z.string(), username: z.string(), tenantId: z.string() }).optional(),
  /** Set when a mail server rejected the stored password; the account needs to be added again. */
  authFailed: z.boolean().optional(),
  /** Linked account of a `whatsapp` row; `linked` turns false when the phone removes the device. */
  whatsapp: z.object({ phone: z.string(), profileName: z.string().optional(), linked: z.boolean() }).optional(),
  /** Signed-in account of a `telegram` row; `linked` turns false when Telegram rejects the session. */
  telegram: z.object({
    userId: z.string(), name: z.string().optional(), username: z.string().optional(), phone: z.string().optional(), linked: z.boolean(),
  }).optional(),
  /**
   * OAuth grant of a Google, Microsoft, or GitHub row, held by the Aeven API: the scopes it granted, and
   * `expired` once the API reports the provider revoked it and the user must consent again.
   */
  grant: z.object({ scopes: z.array(z.string()), expired: z.boolean().optional() }).optional(),
  /** Guild of a `discord` row; `linked` turns false when the bot leaves the guild. */
  discord: z.object({
    applicationId: z.string(), botUserId: z.string(), guildId: z.string(), guildName: z.string(),
    icon: z.string().optional(), installedById: z.string().optional(), installedByName: z.string().optional(), linked: z.boolean(),
  }).optional(),
  /**
   * Workspace of a `slack` row, with the scopes its grant carried. The user token lives in the
   * account's credential provider, never here; `linked` turns false once Slack refuses it.
   */
  slack: z.object({
    teamId: z.string(), teamName: z.string(), domain: z.string().optional(), userId: z.string(), userName: z.string(),
    scopes: z.array(z.string()), linked: z.boolean(),
  }).optional(),
  /** Org of a `salesforce` row; the External Client App's credentials stay on the Aeven API with the grant. */
  salesforce: z.object({ domain: z.string(), orgId: z.string(), userId: z.string() }).optional(),
  /** Store of a `shopify` row; its grant lives on the Aeven API. */
  shopify: z.object({ shop: z.string(), name: z.string() }).optional(),
  /** Site of a `squarespace` row; its grant lives on the Aeven API. */
  squarespace: z.object({ siteId: z.string(), title: z.string(), url: z.string() }).optional(),
  /** Site of a `ghost` row; its Admin API key lives in the account's credential provider, never here. */
  ghost: z.object({ url: z.string(), title: z.string() }).optional(),
})
// A connector another build saved with a provider this build does not list (one added in a later
// release, or retired since) stays on disk for that build and is left out here instead of failing boot.
const domainSpec = defineDomain({ name: 'account_integrations', version: 0, invalidRecords: 'skip', tables: {
  skills: domainTable<string, z.infer<typeof skillSchema>>(skillSchema),
  skill_preferences: domainTable<string, SkillPreference>(skillPreferenceSchema),
  connectors: domainTable<ConnectorId, z.infer<typeof connectorSchema>>(connectorSchema),
} })
const createSchema = z.object({
  provider: z.enum(providers), name: z.string().trim().min(1).max(100),
  endpoint: z.url().optional(), token: z.string().min(1).optional(),
})
/** Drop absent optional fields that zod reports as `undefined`. */
function emailSettings(value: z.infer<typeof emailSettingsSchema>): EmailConnectorSettings {
  const { send, ...rest } = value
  return { ...rest, ...send !== undefined ? { send } : {} }
}

/** Drop an absent send password that zod reports as `undefined`. */
function emailSecret(value: z.infer<typeof emailSecretSchema>): MailSecret {
  return { receivePassword: value.receivePassword, ...value.sendPassword !== undefined ? { sendPassword: value.sendPassword } : {} }
}

/** Account identity as either the daemon or a stored connector row reports it. */
interface TelegramIdentityLike {
  /** The daemon's field name for the account id. */
  id?: string | undefined
  /** The stored row's field name for the account id. */
  userId?: string | undefined
  name?: string | undefined
  username?: string | undefined
  phone?: string | undefined
}

/** Project one account identity onto the connector settings Settings shows. */
function telegramSettings(value: TelegramIdentityLike): TelegramConnectorSettings {
  const userId = value.userId ?? value.id
  if (userId === undefined) throw new Error('Telegram account identity carries no user id')
  const { name, username, phone } = value
  return {
    userId, ...name === undefined ? {} : { name }, ...username === undefined ? {} : { username },
    ...phone === undefined ? {} : { phone },
  }
}

/**
 * Connector id of one Telegram account of one user, the same for every sign-in of that account, so the
 * account's tool names (`mcp__<provider>_<id prefix>__…`) survive signing it in again.
 * @param owner - Aeven account that signs the Telegram account in.
 * @param userId - Telegram user id.
 * @returns a UUID-formatted id derived from both.
 */
function telegramConnectorId(owner: string, userId: string): ConnectorId {
  const hex = createHash('sha256').update(`telegram\0${owner}\0${userId}`).digest('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-${((Number.parseInt(hex.slice(16, 18), 16) & 0x3f) | 0x80).toString(16)}${hex.slice(18, 20)}-${hex.slice(20, 32)}` as ConnectorId
}

/** Project one daemon status onto the sign-in view Settings renders. */
function telegramView(id: ConnectorId, status: TelegramDaemonStatus): TelegramPairingView {
  const reason = status.reason
  return {
    id, state: telegramPairingState(status.state),
    ...status.phone === undefined ? {} : { phone: status.phone },
    ...reason === undefined ? {} : { reason },
    ...status.identity === undefined ? {} : { account: telegramSettings(status.identity) },
    ...status.qr === undefined ? {} : { qr: status.qr },
  }
}

/** Map the daemon's sign-in state onto the state Settings renders. */
function telegramPairingState(state: TelegramDaemonStatus['state']): TelegramPairingView['state'] {
  switch (state) {
    case 'login': return 'starting'
    case 'code': return 'code'
    case 'qr': return 'qr'
    case 'password': return 'password'
    case 'authorized': return 'connected'
    case 'unlinked': return 'unlinked'
    case 'failed': return 'failed'
    default: return assertNever(state)
  }
}

/** Project one stored guild row onto the Discord settings Settings shows. */
function discordSettings(value: NonNullable<z.infer<typeof connectorSchema>['discord']>): DiscordConnectorSettings {
  return {
    applicationId: value.applicationId, botUserId: value.botUserId, guildId: value.guildId,
    guildName: value.guildName, linked: value.linked,
    ...value.icon === undefined ? {} : { icon: value.icon },
    ...value.installedById === undefined ? {} : { installedById: value.installedById },
    ...value.installedByName === undefined ? {} : { installedByName: value.installedByName },
  }
}

/** Project one stored workspace row onto the Slack settings Settings shows. */
function slackSettings(value: NonNullable<z.infer<typeof connectorSchema>['slack']>): SlackConnectorSettings {
  return {
    teamId: value.teamId, teamName: value.teamName, userId: value.userId, userName: value.userName,
    scopes: value.scopes, linked: value.linked,
    ...value.domain === undefined ? {} : { domain: value.domain },
  }
}

/**
 * Connector id of one Discord guild of one user, the same for every install into that guild, so the
 * guild's tool names (`mcp__<provider>_<id prefix>__…`) survive installing it again.
 * @param owner - Aeven account that installed the Aeven bot into the guild.
 * @param guildId - Discord guild id.
 * @returns a UUID-formatted id derived from both.
 */
/**
 * Read the size of the file a connector upload names, so an oversized one is refused before approval is asked.
 * @param path - the tool call's file path argument, not yet validated against the tool's schema.
 * @param readRoots - folders the file must resolve inside; empty allows any file the Host can read.
 * @returns the size in bytes, or `undefined` when the argument is not an absolute path to a readable regular file
 * inside the roots; the connector's own server then reports that failure.
 */
async function uploadFileSize(path: unknown, readRoots: readonly string[]): Promise<number | undefined> {
  if (typeof path !== 'string' || !isAbsolute(path)) return undefined
  try {
    const resolved = await realpath(path)
    if (readRoots.length > 0) {
      const roots = await Promise.all(readRoots.map(root => realpath(root).catch(() => undefined)))
      if (!roots.some(root => root !== undefined && resolved.startsWith(root + sep))) return undefined
    }
    const info = await stat(resolved)
    return info.isFile() ? info.size : undefined
  } catch {
    // realpath and stat reject only for an absent or unreadable path, which the connector's server reports to the model.
    return undefined
  }
}

/**
 * Write a byte count in mebibytes with one decimal, the unit upload limits are read in.
 * @param bytes - a file size or a size cap.
 * @returns the count, such as `10.0`.
 */
function megabytes(bytes: number): string {
  return (bytes / 1_048_576).toFixed(1)
}

function discordConnectorId(owner: string, guildId: string): ConnectorId {
  const hex = createHash('sha256').update(`discord\0${owner}\0${guildId}`).digest('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-${((Number.parseInt(hex.slice(16, 18), 16) & 0x3f) | 0x80).toString(16)}${hex.slice(18, 20)}-${hex.slice(20, 32)}` as ConnectorId
}

const uploadsSchema = z.array(z.object({ path: z.string().min(1), base64: z.string() })).min(1)
/** Google, Microsoft, GitHub, and the hosted MCP servers sign in through OAuth grants the Aeven API holds. */
const brokeredProviders = new Set<ConnectorProvider>([...Object.keys(HOSTED_MCP_ENDPOINTS) as HostedMcpProvider[], 'github', 'notion', 'vercel', 'atlassian', 'monday', 'stripe', 'salesforce', 'shopify', 'squarespace', 'cloudflare', 'aws', 'supabase', 'calendly', 'bigquery', 'azure-devops', 'oracle', 'microsoft-365', 'gmail', 'google-drive', 'google-calendar', 'google-tasks', 'google-contacts', 'google-meet', 'outlook', 'outlook-calendar', 'onedrive', 'sharepoint', 'teams'])
/** Key of the Telegram application identifiers cached after the first signed-in fetch, so linked accounts start at boot. */
const telegramAppKey = credentialKey('account-integrations', 'telegram-application')
/** Time before an issued access token's expiry at which the Host asks for a new one. */
const TOKEN_MARGIN_MS = 60_000

/** Connector-owned skill names; bodies and resources remain in the skill registry. */
const connectorSkills: Record<ConnectorProvider, readonly string[]> = {
  'google-drive': ['google-drive', 'google-docs', 'google-sheets', 'google-slides', 'google-drive-comments', 'google-forms'],
  gmail: ['gmail'], 'google-calendar': ['google-calendar'], github: ['github'], notion: ['notion'], vercel: ['vercel'], atlassian: ['atlassian'], monday: ['monday'], stripe: ['stripe'], salesforce: ['salesforce'], shopify: ['shopify'], squarespace: ['squarespace'], ghost: ['ghost'], 'microsoft-365': ['microsoft-365'], outlook: ['outlook'], 'outlook-calendar': ['outlook-calendar'], onedrive: ['onedrive'], sharepoint: ['sharepoint'], teams: ['teams'], mcp: [], email: [], whatsapp: ['whatsapp'], telegram: ['telegram'],
  discord: ['discord'], slack: ['slack'], 'google-tasks': [], 'google-contacts': [], 'google-meet': [], cloudflare: [], aws: [], supabase: [], calendly: [], bigquery: [], 'azure-devops': [], oracle: [],
  granola: [], fireflies: [], circleback: [], dropbox: [], airtable: [], linear: [], clickup: [], todoist: [], figma: [],
  canva: [], miro: [], gamma: [], webflow: [], 'wordpress-com': [], cloudinary: [], higgsfield: [], 'comfy-cloud': [],
  memelord: [], attio: [], apollo: [], 'close-crm': [], intercom: [], pylon: [], plain: [], klaviyo: [], 'customer-io': [],
  semrush: [], ahrefs: [], ashby: [], indeed: [], paypal: [], square: [], 'cashfree-payments': [], ramp: [], 'twelve-data': [],
  'google-maps': [], 'context-seven': [], deepwiki: [], 'microsoft-learn': [], 'aws-knowledge': [],
  'twilio-docs': [], gitlab: [], asana: [], box: [], neon: [], netlify: [], railway: [], 'prisma-postgres': [], sentry: [], datadog: [], grafana: [],
  'better-stack': [], globalping: [], circleci: [], buildkite: [], postman: [], semgrep: [], mintlify: [], 'hugging-face': [],
  resend: [], posthog: [], amplitude: [], mixpanel: [], statsig: [], clickhouse: [], motherduck: [], algolia: [],
}


/**
 * What the approval prompt says for a provider whose server address belongs to the connection, not to
 * the provider: each trusts its server's `readOnlyHint` the way the vendor-hosted servers do.
 */
const OWN_SERVER_APPROVAL_REASONS: Partial<Record<ConnectorProvider, string>> = {
  salesforce: 'Approve this change to your connected Salesforce org. It changes records other users see.',
  shopify: 'Approve this change to your connected Shopify store. It changes the live store.',
  squarespace: 'Approve this change to your connected Squarespace site. It changes the live store.',
  ghost: 'Approve this change to your connected Ghost site. Readers, members, and newsletter subscribers may see it.',
  'azure-devops': 'Approve this change to your connected Azure DevOps organization. Other members can see it.',
  oracle: 'Approve this action on your connected Oracle Cloud tenancy. It can change live databases.',
}

/**
 * The name Settings shows for a connection whose server came with its consent request.
 * @param provider - `azure-devops` or `oracle`.
 * @param endpoint - the connection's MCP server.
 * @returns the Azure DevOps organization, or the Oracle server's host.
 */
function serverName(provider: ConnectorProvider, endpoint: string): string {
  const url = new URL(endpoint)
  return provider === 'azure-devops' ? decodeURIComponent(url.pathname.slice(1)) : url.host
}

/** Connector tool names: `mcp__<provider>_<first 8 hex digits of the connector id>__<tool>`. */
const CONNECTOR_TOOL_NAME = /^mcp__([a-z-]+)_([a-f0-9]{8})__/

/**
 * A connector tool that only reads, by its own name (`get_me`, `list_issues`,
 * `issue_read`). Providers without their own read list ask before any other tool.
 */
const READ_TOOL_NAME = new RegExp(
  '^(?:get|list|search|read|fetch|find|query|describe|view|show|lookup|download|export|count)(?:_|$)'
  + '|_(?:read|get|list|search)$',
  'i',
)

/**
 * MCP server name of one connector. The provider makes its tools readable in the
 * model's index; the id prefix keeps two accounts of one provider apart, and a
 * derived id (Telegram, Discord) keeps the names across signing in again.
 * @param id - the connector id.
 * @param provider - the connector's provider.
 * @returns the server name, at most 26 characters.
 */
function connectorServerName(id: string, provider: ConnectorProvider): string {
  return `${provider}_${id.replaceAll('-', '').slice(0, 8)}`
}

/** WhatsApp tools that only read the cache or the account; every other tool acts visibly and asks first. */
const whatsappReadTools = new Set([
  'list_messages', 'list_chats', 'get_chat', 'get_message_context', 'search_contacts', 'is_on_whatsapp', 'get_status', 'pairing_status',
  'download_media', 'get_poll_results', 'list_groups', 'get_group_info', 'get_blocklist', 'get_privacy_settings', 'request_sync',
])

/**
 * Telegram tools that only read the account; every other tool acts on a real account other people
 * see and asks first. This mirrors `TELEGRAM_READ_TOOLS` in `native/telegram-mcp/aeven/tools.ts`,
 * which the daemon's own suite pins against the served `readOnlyHint` annotations.
 */
const telegramReadTools = new Set([
  'whoami', 'list_chats', 'get_chat', 'list_members', 'find_public_chat',
  'get_history', 'search_messages', 'get_message', 'get_replies', 'get_unread', 'chat_digest',
  'list_media', 'download_media',
  'poll_results', 'list_scheduled', 'get_draft', 'random_member',
  'list_contacts', 'list_blocked', 'list_banned', 'list_invite_links',
])

/**
 * Discord tools that only read the guild; the connector mounts one server per guild, so no tool
 * takes a guild argument. This mirrors `DISCORD_CURATED_READ_TOOLS` in `native/discord-mcp/aeven/tools.ts`,
 * which that package's own suite pins against the served surface.
 */
const discordReadTools = new Set([
  'list_channels', 'get_channel', 'get_messages', 'get_thread', 'search_messages', 'list_members', 'get_guild_info',
])

/** Discord tools that post, react, upload, or open a thread: visible to other people, so the user approves first. */
const discordWriteTools = new Set([
  'send_message', 'reply_message', 'add_reaction', 'remove_reaction', 'send_file', 'create_thread',
])

/**
 * Discord administration and moderation tools, served only by a deployment that turns them on.
 * Each one changes the server for everyone, so it never runs on the same approval as a message.
 * This mirrors `DISCORD_ADMIN_TOOL_NAMES` in `native/discord-mcp/aeven/admin.ts`.
 */
const discordAdminTools = new Set([
  'list_roles', 'create_role', 'edit_role', 'delete_role', 'assign_role', 'remove_role',
  'list_bans', 'get_ban', 'ban_member', 'unban_member', 'timeout_member', 'clear_timeout', 'delete_messages',
  'kick_member', 'bulk_ban_members', 'get_member', 'edit_member', 'purge_messages',
  'create_channel', 'delete_channel', 'edit_channel', 'set_channel_permissions',
  'list_invites', 'revoke_invite', 'read_audit_log',
  'list_automod_rules', 'create_automod_rule', 'edit_automod_rule', 'delete_automod_rule',
  'edit_guild',
])

/** One linked number's supervised daemon. */
interface SupervisedWhatsApp {
  daemon: WhatsAppDaemon
  /** Settles when the daemon has bound its port; rejects when startup failed. */
  ready: Promise<void>
  /** False once the process exited. */
  alive: boolean
  /** Consecutive unexpected exits, used for restart backoff. */
  failures: number
  startedAt: number
  restart?: NodeJS.Timeout
}

/** A linking attempt; it becomes a connector row only once the phone has scanned the code. */
interface WhatsAppPairing {
  owner: string
  daemon: WhatsAppDaemon
  view: WhatsAppPairingView
  /** Set once the attempt reached a terminal state; the next read returns that state and forgets the attempt. */
  done: boolean
  /** Set while a status read is in flight, so overlapping polls cannot save the number twice. */
  busy: boolean
  poll?: NodeJS.Timeout
  expiry?: NodeJS.Timeout
}

/** One signed-in account's supervised daemon. */
interface SupervisedTelegram {
  daemon: TelegramDaemon
  /** Settles when the daemon has bound its port; rejects when startup failed. */
  ready: Promise<void>
  /** False once the process exited. */
  alive: boolean
  /** Consecutive unexpected exits, used for restart backoff. */
  failures: number
  startedAt: number
  restart?: NodeJS.Timeout
}

/** A sign-in attempt; it becomes a connector row only once Telegram authorized the account. */
interface TelegramPairing {
  owner: string
  daemon: TelegramDaemon
  view: TelegramPairingView
  /** Set once the attempt reached a terminal state; the next read returns that state and forgets the attempt. */
  done: boolean
  /** Set while a state read is in flight, so overlapping polls cannot save the account twice. */
  busy: boolean
  poll?: NodeJS.Timeout
  expiry?: NodeJS.Timeout
}

const connectorSkillNames = new Set(Object.values(connectorSkills).flat())

/** Reject plaintext credentials outside loopback and URLs with embedded credentials. */
function endpoint(value: string): string {
  const url = new URL(value)
  if (url.username || url.password || url.hash
    || (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))) {
    throw new Error('connector URL requires HTTPS, or HTTP on loopback, without embedded credentials')
  }
  return url.href
}

/** Private filesystem account name; original account ids never become paths. */
function accountDirectory(owner: string): string {
  return createHash('sha256').update(owner).digest('hex')
}

/** Signed-in users manage their own integrations; each agent mounts only its owner's connectors. */
export default class AccountIntegrations extends TypertRemoteService {
  static inject = ['typert', 'identityUsers', 'storageDomain', 'credentials', 'skills', 'agents', 'tools', 'workspaceRegistry', 'subprocess']

  static Config: Schema<Config> = Schema.object({
    reverseEngineering: Schema.object({
      reaVersion: Schema.string().pattern(/^\d+\.\d+\.\d+$/).default('6.7.0'),
      ghidraRelease: Schema.string().pattern(/^Ghidra_\d+\.\d+\.\d+_build$/).default('Ghidra_12.1.4_build'),
      javaVersion: Schema.natural().min(21).default(21),
      timeoutMs: Schema.natural().min(1).default(900_000),
      retryDelayMs: Schema.natural().min(0).default(600_000),
      stopGraceMs: Schema.natural().min(1).default(3_000),
      outputMaxBytes: Schema.natural().min(1).default(64 * 1024),
    }),
    maxSkillBytes: Schema.natural().min(1).default(10 * 1024 * 1024),
    claudeHome: Schema.string().default(join(homedir(), '.claude')),
    codexHome: Schema.string().default(join(homedir(), '.codex')),
    agentsHome: Schema.string().default(process.env.AVN_AGENTS_HOME ?? join(homedir(), '.agents')),
    bundledSkillDir: Schema.string(),
    agentSkillExclusions: Schema.array(Schema.string()).default(['computer-use']),
    timeoutMs: Schema.natural().min(1).default(60_000),
    connectorIdleMs: Schema.natural().min(1).default(300_000),
    connectorRetryMs: Schema.natural().default(60_000),
    consentLifetimeMs: Schema.natural().min(1).default(600_000),
    consentPollMs: Schema.natural().min(100).default(2_000),
    maxEmailAccounts: Schema.natural().min(1).default(20),
    maxWhatsAppAccounts: Schema.natural().min(1).default(10),
    maxTelegramAccounts: Schema.natural().min(1).default(10),
    maxDiscordGuilds: Schema.natural().min(1).default(25),
    maxSlackWorkspaces: Schema.natural().min(1).default(10),
    salesforceMcpServer: Schema.string().pattern(/^[a-z0-9-]{1,64}$/).default('sobject-all'),
    slackClientId: Schema.string(),
    slackCallbackPort: Schema.natural().min(1).max(65_535).default(12_751),
    slackRedirectUrl: Schema.string().pattern(/^https:\/\/[^/\s]+\/[^\s?#]+$/),
    slackDirectMessages: Schema.boolean().default(false),
    slackVerifyIntervalMs: Schema.natural().min(1).default(300_000),
    whatsappBinaryPath: Schema.string(),
    telegramEntryPath: Schema.string(),
    discordEntryPath: Schema.string(),
    shopifyEntryPath: Schema.string(),
    shopifyApiVersion: Schema.string().pattern(/^\d{4}-(?:01|04|07|10)$/).default('2026-10'),
    shopifyMaxResultBytes: Schema.natural().min(1_024).default(100_000),
    squarespaceEnabled: Schema.boolean().default(false),
    squarespaceEntryPath: Schema.string(),
    squarespaceMaxResultBytes: Schema.natural().min(1_024).default(100_000),
    squarespaceMaxUploadBytes: Schema.natural().min(1).default(20_000_000),
    squarespaceReadRoot: Schema.string(),
    ghostEntryPath: Schema.string(),
    ghostApiVersion: Schema.string().pattern(/^v\d+\.\d+$/).default('v5.0'),
    ghostMaxResultBytes: Schema.natural().min(1_024).default(100_000),
    ghostMaxUploadBytes: Schema.natural().min(1).default(10_485_760),
    ghostReadRoot: Schema.string(),
    discordPermissions: Schema.string(),
    discordAdminTools: Schema.boolean().default(false),
    discordVerifyIntervalMs: Schema.natural().min(1).default(300_000),
    discordMaxUploadBytes: Schema.natural().min(1).max(536_870_912).default(10_485_760),
    discordReadRoot: Schema.string(),
    telegramStartupTimeoutMs: Schema.natural().min(1).default(15_000),
    telegramStopGraceMs: Schema.natural().min(1).default(3_000),
    telegramPairingPollMs: Schema.natural().min(100).default(1_500),
    telegramRestartDelayMs: Schema.natural().min(1).default(1_000),
    telegramMaxRestartDelayMs: Schema.natural().min(1).default(60_000),
    telegramReadRoot: Schema.string(),
    whatsappStartupTimeoutMs: Schema.natural().min(1).default(15_000),
    whatsappStopGraceMs: Schema.natural().min(1).default(3_000),
    whatsappPairingTrace: Schema.boolean().default(false),
    whatsappReadRoot: Schema.string(),
    whatsappPairingPollMs: Schema.natural().min(100).default(1_500),
    whatsappRestartDelayMs: Schema.natural().min(1).default(1_000),
    whatsappMaxRestartDelayMs: Schema.natural().min(1).default(60_000),
    whatsappMediaMaxBytes: Schema.natural().min(1).default(32 * 1024 * 1024),
    apiUrl: Schema.string(),
    credentialRef: Schema.string().default('AEVEN_TOKEN'),
  })

  private domain!: Domain<typeof domainSpec>
  private reverseEngineering: ReverseEngineeringRuntime | undefined
  /** Install progress the runtime last reported, merged onto the reverse-engineering entry of the view. */
  private skillSetup: SkillSetup | undefined
  private invalidateSkills: () => void = () => {}
  /** The account's imported skills, the same on its devices. */
  private sharedSkills: AccountRecords<z.infer<typeof sharedSkillSchema>> | undefined
  /** The account's switches for skills of any source, the same on its devices. */
  private sharedPreferences: AccountRecords<SkillPreference> | undefined
  private readonly connected = new Set<ConnectorId>()
  private readonly consents = new Map<string, PendingConsent>()
  /** The next background settlement of pending consents; undefined while none is pending. */
  private consentWatch: ReturnType<typeof setTimeout> | undefined
  private readonly consentFailures = new Map<string, { authorizationFailure: 'admin-consent-required' | 'failed'; adminConsentUrl?: string }>()
  private readonly whatsappBinary: string | undefined
  private readonly ffmpegBinary: string | undefined
  private readonly telegramEntry: string | undefined
  private readonly discordEntry: string | undefined
  private readonly shopifyEntry: string | undefined
  private readonly squarespaceEntry: string | undefined
  private readonly ghostEntry: string | undefined
  /** The Aeven API's connector broker; undefined without an `apiUrl`. */
  private readonly broker: ConnectorBroker | undefined
  /** Access tokens the broker issued, per connector, kept until shortly before they expire. */
  private readonly issuedTokens = new Map<ConnectorId, IssuedToken>()
  private readonly whatsapp = new Map<ConnectorId, SupervisedWhatsApp>()
  private readonly telegram = new Map<ConnectorId, SupervisedTelegram>()
  /** Last guild-membership verdict per connector, so a conversation step does not ask Discord again. */
  private readonly discordPresence = new Map<ConnectorId, { at: number; present: boolean }>()
  /** Workspace logins in flight, keyed by the connector each is about to store. */
  private readonly slackLogins = new Map<ConnectorId, { owner: string; cancel: () => void; completion: Promise<void> }>()
  /** Slack logins awaiting the redirect on this Host's public callback route, by the state each sent. */
  private readonly slackRedirects = new Map<string, { settle: (code: string) => void; fail: (error: Error) => void }>()
  /** Last token verdict per workspace, so a settings read does not ask Slack every time. */
  private readonly slackPresence = new Map<ConnectorId, { at: number; present: boolean }>()
  private readonly pairings = new Map<ConnectorId, WhatsAppPairing>()
  private readonly telegramPairings = new Map<ConnectorId, TelegramPairing>()
  /**
   * Connector synchronization in flight per agent. A conversation starts connecting its accounts when it is created,
   * and its first step waits for that same run instead of starting a second one.
   */
  private readonly syncing = new Map<Agent, { account: string | undefined; run: Promise<void> }>()
  /** Last failed connection per connector, with the mount key it failed with; see `connectorRetryMs`. */
  private readonly connectFailures = new Map<ConnectorId, { key: string; at: number }>()
  private readonly mounts = new Map<Agent, {
    scope: Scope
    /** `process` marks a connection served by a child process of its own, which {@link releaseIdle} stops. */
    connections: Map<ConnectorId, { key: string; fiber: Fiber; process: boolean }>
    /** Stops the child processes once `connectorIdleMs` pass without a step or tool call. */
    idle?: ReturnType<typeof setTimeout> | undefined
    /** An idle stop in progress; the next synchronization waits for it before it mounts. */
    releasing?: Promise<void> | undefined
  }>()

  /**
   * @param ctx - identity, durable storage, credentials, skills, and tools context.
   * @param config - deployment limits and provider registrations.
   */
  constructor(ctx: Context, private readonly config: Config) {
    super(ctx, 'accountIntegrations')
    this.whatsappBinary = resolveWhatsAppBinary(config.whatsappBinaryPath)
    this.ffmpegBinary = resolveFfmpegBinary()
    this.telegramEntry = resolveTelegramEntry(config.telegramEntryPath)
    this.discordEntry = resolveDiscordEntry(config.discordEntryPath)
    this.shopifyEntry = resolveShopifyEntry(config.shopifyEntryPath)
    this.squarespaceEntry = config.squarespaceEnabled ? resolveSquarespaceEntry(config.squarespaceEntryPath) : undefined
    this.ghostEntry = resolveGhostEntry(config.ghostEntryPath)
    if (config.discordPermissions !== undefined && !/^\d+$/.test(config.discordPermissions)) {
      throw new Error('discordPermissions must be a base-10 permission bitfield')
    }
    if (config.connectorIdleMs <= config.timeoutMs) {
      throw new Error(`connectorIdleMs (${String(config.connectorIdleMs)}) must exceed timeoutMs (${String(config.timeoutMs)})`)
    }
    if (config.squarespaceReadRoot !== undefined && !isAbsolute(config.squarespaceReadRoot)) {
      throw new Error(`squarespaceReadRoot "${config.squarespaceReadRoot}" must be absolute`)
    }
    if (config.ghostReadRoot !== undefined && !isAbsolute(config.ghostReadRoot)) {
      throw new Error(`ghostReadRoot "${config.ghostReadRoot}" must be absolute`)
    }
    if (config.discordReadRoot !== undefined && !isAbsolute(config.discordReadRoot)) {
      throw new Error(`discordReadRoot "${config.discordReadRoot}" must be absolute`)
    }
    if (config.telegramReadRoot !== undefined && !isAbsolute(config.telegramReadRoot)) {
      throw new Error(`telegramReadRoot "${config.telegramReadRoot}" must be absolute`)
    }
    if (config.whatsappReadRoot !== undefined && !isAbsolute(config.whatsappReadRoot)) {
      throw new Error(`whatsappReadRoot "${config.whatsappReadRoot}" must be absolute`)
    }
    const ref = credentialRef(config.credentialRef)
    this.broker = config.apiUrl === undefined ? undefined : new ConnectorBroker({
      apiUrl: endpoint(config.apiUrl),
      timeoutMs: config.timeoutMs,
      sessionToken: async owner => (await this.ctx.credentials.resolve(ref, owner).catch(() => undefined))?.value,
    })
  }

  /** Open account data and register reversible skill and tool contributions. */
  async [Service.init](): Promise<void> {
    this.domain = await this.ctx.storageDomain.open(domainSpec)
    this.ctx.effect(() => () => this.domain.close(), 'account-integrations: storage')
    this.shareSkills()
    // The account's skills, skill choices, and connected services are part of its data export, and go when a purged
    // account is erased; their files live in the account home, which the account-data home source covers.
    this.ctx.inject(['accountData'], (scoped) => {
      const ownedKeys = (owner: string) => {
        const prefix = `${accountDirectory(owner)}:`
        return {
          skills: [...this.domain.table('skills').entries()].filter(([, item]) => item.owner === owner),
          preferences: [...this.domain.table('skill_preferences').entries()].filter(([key]) => key.startsWith(prefix)),
          connectors: [...this.domain.table('connectors').entries()].filter(([, item]) => item.owner === owner),
        }
      }
      scoped.effect(() => scoped.accountData.register({
        name: 'skills and connectors',
        owners: () => Promise.resolve([...new Set([...this.domain.table('connectors').entries(), ...this.domain.table('skills').entries()]
          .map(([, item]) => item.owner))]),
        export: (owner, out) => {
          const owned = ownedKeys(owner)
          void out.content('settings/skills.json', () => JSON.stringify(owned.skills.map(([, skill]) => ({
            ...skill,
            ...owned.preferences.find(([key]) => key === `${accountDirectory(owner)}:${skill.name}`)?.[1],
          })), null, 2))
          void out.content('settings/connected-services.json', () => JSON.stringify(owned.connectors.map(([, item]) => item), null, 2))
          return Promise.resolve()
        },
        erase: async (owner) => {
          const owned = ownedKeys(owner)
          for (const [id] of owned.connectors) {
            this.connected.delete(id)
            await this.domain.table('connectors').delete(id)
          }
          for (const [key] of owned.skills) await this.domain.table('skills').delete(key)
          for (const [key] of owned.preferences) await this.domain.table('skill_preferences').delete(key)
        },
      }), 'account-integrations: account data')
    })
    for (const [id, connector] of this.domain.table('connectors').entries()) {
      if (await this.isConnected(connector)) this.connected.add(id)
    }
    this.ctx.effect(() => {
      // Signed-in accounts and linked numbers run continuously, so each daemon keeps its
      // Telegram or WhatsApp connection warm between conversations.
      for (const [id, connector] of this.domain.table('connectors').entries()) {
        if (connector.provider === 'whatsapp' && connector.enabled && connector.whatsapp?.linked === true && this.whatsappBinary !== undefined) {
          this.runWhatsApp(id, connector.owner).catch(() => {
            // A daemon that cannot start now is started again by the next conversation step or Settings action.
          })
        }
        if (connector.provider === 'telegram' && connector.enabled && connector.telegram?.linked === true && this.telegramEntry !== undefined) {
          this.runTelegram(id, connector.owner).catch(() => {
            // A daemon that cannot start now is started again by the next conversation step or Settings action.
          })
        }
      }
      return async () => {
        const pairings = [...this.pairings.keys()]
        const telegramPairings = [...this.telegramPairings.keys()]
        await Promise.all([
          ...[...this.whatsapp.keys()].map(id => this.stopWhatsApp(id)),
          ...[...this.telegram.keys()].map(id => this.stopTelegram(id)),
          ...pairings.map(id => this.endPairing(id, 'expired')),
          ...telegramPairings.map(id => this.endTelegramPairing(id, 'expired')),
        ])
        this.pairings.clear()
        this.telegramPairings.clear()
      }
    }, 'account-integrations: WhatsApp and Telegram daemons')
    this.ctx.effect(() => this.ctx.skills.registerProvider((control) => {
      this.invalidateSkills = control.invalidate
      return {
        name: 'account-integrations',
        list: options => Promise.resolve(options.owner === undefined ? [] : [...this.domain.table('skills').entries()]
          .filter(([, skill]) => skill.owner === options.owner && skill.enabled)
          .map(([key, skill]): SkillCandidate => ({
            name: skill.name, description: skill.description, source: 'account', provider: 'account-integrations',
            invocation: { modelInvocable: this.resolvedModelInvocable(key, skill), userInvocable: skill.userInvocable },
            rank: 350, locator: key,
          }))),
        get: async (candidate, options) => {
          const skill = this.domain.table('skills').get(String(candidate.locator))
          if (skill === undefined || skill.owner !== options.owner || !skill.enabled) return undefined
          const directory = avnHomePath('accounts', accountDirectory(skill.owner), 'skills', skill.name, skill.revision)
          for (const [path, data] of Object.entries(skill.resources)) {
            const file = join(directory, path)
            await mkdir(dirname(file), { recursive: true, mode: 0o700 })
            const bytes = Buffer.from(data, 'base64')
            // A resource opening with `#!` is a script the instructions run by its path, so its owner may execute it.
            const script = bytes[0] === 0x23 && bytes[1] === 0x21
            await writeFile(file, bytes, { mode: script ? 0o700 : 0o600 })
            // writeFile sets the mode only when it creates the file, and a revision directory written by an earlier
            // build already holds the script without the execute bit.
            if (script) await chmod(file, 0o700)
          }
          return { ...candidate, content: skill.content, resourceBase: { kind: 'directory' as const, path: directory } }
        },
      }
    }), 'account-integrations: personal skill provider')
    this.ctx.effect(() => this.ctx.skills.registerInvocationPolicy((name, options) =>
      (connectorSkillNames.has(name) || options.owner === undefined || this.domain.table('skill_preferences').get(`${accountDirectory(options.owner)}:${name}`)?.enabled !== false)
        && this.skillConnectorAvailable(name, options.owner)),
    'account-integrations: skill invocation preferences')
    // A Host the browser reaches over the network receives Slack's redirect on its own public route.
    const slackRedirectUrl = this.config.slackRedirectUrl
    if (slackRedirectUrl !== undefined) {
      this.ctx.inject(['webServer'], (ctx) => {
        ctx.effect(() => ctx.webServer.register({
          kind: 'exact', path: new URL(slackRedirectUrl).pathname, handler: (request, response) => { this.answerSlackRedirect(request.url ?? '/', response) },
        }), 'account-integrations: Slack callback route')
      })
    }
    // A jailed command's Git requests to GitHub carry the account's own connector token, sent by the jail's egress proxy.
    this.ctx.inject(['sandboxGitCredentials'], (ctx) => {
      ctx.effect(() => ctx.sandboxGitCredentials.register((account, host) => this.gitHubToken(account, host)), 'account-integrations: git credentials')
    })
    this.ctx.inject(['mail'], (ctx) => {
      ctx.effect(() => ctx.mail.registerSource({
        id: 'account-integrations',
        list: owner => Promise.resolve([...this.domain.table('connectors').entries()].flatMap(([id, connector]): MailAccount[] =>
          connector.owner === owner && connector.provider === 'email' && connector.enabled && connector.authFailed !== true && connector.email !== undefined
            ? [{ id: id as string as MailAccountId, owner, settings: emailSettings(connector.email) }]
            : [])),
        secret: async (account) => {
          const record = await this.ctx.credentials.readRecord(connectorCredential(account.owner, account.id as string as ConnectorId))
          const secret = record?.kind === 'grant' ? emailSecretSchema.safeParse(record.payload) : undefined
          return secret?.success === true ? emailSecret(secret.data) : undefined
        },
        authenticationFailed: async (account) => {
          const id = account.id as string as ConnectorId
          if (this.domain.table('connectors').get(id)?.owner !== account.owner) return
          await this.domain.table('connectors').update(id, connector => ({ ...connector, authFailed: true }))
          this.connected.delete(id)
        },
      }), 'account-integrations: mail account source')
    })
    // Calendar triggers read the owner's connected Google and Outlook calendars with each connector's own token.
    this.ctx.inject(['automations'], (ctx) => {
      ctx.effect(() => ctx.automations.registerCalendarSource({
        events: (owner, from, to, signal) => this.calendarEvents(owner, from, to, signal),
      }), 'account-integrations: calendar source')
      // Incoming messages wake bots from the daemon of the owner's own linked number.
      ctx.effect(() => ctx.automations.registerWhatsAppSource({
        accounts: owner => this.whatsappNumbers(owner).map(([id]) => connectorServerName(id, 'whatsapp')),
        messages: async (owner, account, since, signal) => {
          const found = this.whatsappNumbers(owner).find(([id]) => connectorServerName(id, 'whatsapp') === account)
          const daemon = found === undefined ? undefined : await this.linkedWhatsApp(...found)
          if (daemon === undefined) throw new Error('the linked number is not connected')
          return (await daemon.received(since, signal)).map(message => ({ ...message, account }))
        },
      }), 'account-integrations: WhatsApp message source')
    })
    // A new conversation connects its accounts while the person is still typing its first message.
    this.ctx.on('agent/created', ({ agent }) => {
      this.syncOnce(agent, agent.session.actor()).catch((error: unknown) => {
        this.ctx.logger('account-integrations').warn(`connecting accounts for a new conversation failed: ${error instanceof Error ? error.message : String(error)}`)
      })
    })
    this.ctx.on('agent/pre-step', async ({ agent, messages, step }, next): Promise<PreStepDecision> => {
      // A turn uses the connectors of the member who started it; its opening message is claimed but not yet logged.
      const owner = agent.session.actor(step === 1 ? messages : undefined)
      await this.syncOnce(agent, owner)
      const skill = owner === undefined ? undefined : this.domain.table('skills').get(`${accountDirectory(owner)}:reverse-engineering`)
      if (skill?.enabled === true && this.config.reverseEngineering !== undefined) {
        // Enabling the skill already started the install; this call mounts it for the agent that needs it.
        // A request never waits for the download, and a failed setup never fails the request.
        this.reverseRuntime().start(agent)
      }
      return next()
    })
    // A tool call counts as use at both ends, so a connector process outlives the call it serves.
    this.ctx.on('tools/post-execute', (exec, _result, next) => {
      if (exec.agent !== undefined) this.touch(exec.agent)
      return next()
    })
    this.ctx.on('tools/pre-execute', async (exec, next) => {
      if (exec.agent !== undefined) this.touch(exec.agent)
      const match = CONNECTOR_TOOL_NAME.exec(exec.name)
      if (match !== null) {
        const connector = [...this.domain.table('connectors').entries()]
          .find(([id, candidate]) => candidate.provider === match[1] && connectorServerName(id, candidate.provider) === `${match[1]}_${match[2]}`)?.[1]
        if (connector === undefined) {
          return { kind: 'deny', reason: 'This connector no longer exists: its account was unlinked. Search the tool catalog for the tools of the account that replaced it.' }
        }
        if (connector.owner !== exec.agent?.session.actor()) {
          return { kind: 'deny', reason: 'This connector is unavailable for the person who started this turn.' }
        }
        if (!connector.enabled) {
          return { kind: 'deny', reason: 'This connector is turned off. The user can turn it on in Settings → Connectors.' }
        }
        if (!await this.isConnected(connector)) {
          return { kind: 'deny', reason: 'This connector\'s account is signed out. The user has to sign it in again in Settings → Connectors.' }
        }
        const google = googleService(connector.provider)
        if (google !== undefined) {
          if (connector.grant?.scopes.includes(google.scopes[0]) !== true) {
            return { kind: 'deny', reason: 'Reconnect this Google account in Settings to grant the required permissions.' }
          }
          if (exec.name.endsWith('__workspace_raw')) {
            const args = exec.arguments as { service: string; path: string[] }
            if (!args.path.every(part => /^[A-Za-z][A-Za-z0-9]*$/.test(part))) {
              return { kind: 'deny', reason: 'Workspace API paths must contain resource and method names, without CLI options or file paths.' }
            }
            const [, method] = args.path
            const formEdit = args.service === 'forms' && args.path.length === 2 && args.path[0] === 'forms'
              && method !== undefined && /^(create|batchUpdate)$/.test(method)
            const last = args.path.at(-1)
            if (!formEdit && (last === undefined || !/^(get|list|export|download)$/i.test(last))) {
              return { kind: 'ask', allowSession: `${exec.name}:${args.service}:${args.path.join('.')}`, allowSessionCoverage: 'account', reason: 'Approve this change to your connected Google account.' }
            }
          }
          if (/__(gmail_send_draft|drive_share|drive_trash|calendar_delete_event)$/.test(exec.name)) {
            return { kind: 'ask', allowSession: exec.name, allowSessionCoverage: 'account', reason: 'Approve sending, sharing, or deleting through your connected Google account.' }
          }
          return next()
        }
        const microsoft = microsoftService(connector.provider)
        if (microsoft !== undefined) {
          const serverName = connectorServerName(connector.id, connector.provider)
          if (microsoft.read.some(tool => publicToolName(serverName, tool) === exec.name)) return next()
          if (microsoft.write.some(tool => publicToolName(serverName, tool) === exec.name)) {
            return { kind: 'ask', allowSession: exec.name, allowSessionCoverage: 'account', reason: 'Approve this change through your connected Microsoft account.' }
          }
          return { kind: 'deny', reason: 'This tool is outside the connected Microsoft service.' }
        }
        if (connector.provider === 'whatsapp' && !whatsappReadTools.has(exec.name.slice(match[0].length))) {
          return { kind: 'ask', allowSession: exec.name, allowSessionCoverage: 'account', reason: 'Approve this action on your linked WhatsApp number. Other people can see it.' }
        }
        if (connector.provider === 'telegram' && !telegramReadTools.has(exec.name.slice(match[0].length))) {
          return { kind: 'ask', allowSession: exec.name, allowSessionCoverage: 'account', reason: 'Approve this action on your signed-in Telegram account. Other people can see it.' }
        }
        if (connector.provider === 'whatsapp' || connector.provider === 'telegram') return next()
        if (connector.provider === 'discord') {
          const tool = exec.name.slice(match[0].length)
          if (discordReadTools.has(tool)) return next()
          if (discordWriteTools.has(tool)) {
            if (tool === 'send_file') {
              const root = this.config.discordReadRoot
              const size = await uploadFileSize((exec.arguments as { file_path?: unknown }).file_path,
                root === undefined ? [] : [join(root, connector.owner)])
              const limit = this.config.discordMaxUploadBytes
              if (size !== undefined && size > limit) {
                return { kind: 'deny', reason: `The file is ${megabytes(size)} MB, larger than the ${megabytes(limit)} MB this Discord connector may upload. Make it smaller, then send it again.` }
              }
            }
            return { kind: 'ask', allowSession: exec.name, allowSessionCoverage: 'account', reason: 'Approve this action on your connected Discord server. Other people can see it.' }
          }
          // Administration and moderation change the server for everyone, so they never ride on a message approval.
          return { kind: 'ask', allowSession: exec.name, allowSessionCoverage: 'account', reason: discordAdminTools.has(tool)
            ? 'Approve this Discord administration action: it changes the server for everyone.'
            : 'Approve this unrecognized action on your connected Discord server.' }
        }
        if (connector.provider === 'slack') {
          const tool = exec.name.slice(match[0].length)
          if (isSlackReadTool(tool)) return next()
          // Slack owns these names, so an unrecognized one asks rather than posting unreviewed.
          return { kind: 'ask', allowSession: exec.name, allowSessionCoverage: 'account', reason: 'Approve this action on your connected Slack workspace. It will appear as you.' }
        }
        // The vendor's own server is trusted to mark its reads; a tool it does not mark asks first.
        const ownServerReason = OWN_SERVER_APPROVAL_REASONS[connector.provider]
        if (ownServerReason !== undefined) {
          if (this.ctx.tools.get(exec.name, exec.agent)?.readOnlyHint === true) return next()
          return { kind: 'ask', allowSession: exec.name, allowSessionCoverage: 'account', reason: ownServerReason }
        }
        if (isHostedMcp(connector.provider)) {
          const readOnlyHint = this.ctx.tools.get(exec.name, exec.agent)?.readOnlyHint === true
          if (isHostedMcpReadTool(connector.provider, exec.name.slice(match[0].length), readOnlyHint)) return next()
          return { kind: 'ask', allowSession: exec.name, allowSessionCoverage: 'account', reason: HOSTED_MCP_APPROVAL_REASONS[connector.provider] }
        }
        // A public server acts as no one; its own read marks decide, and anything else asks once with its name.
        if (isOpenMcp(connector.provider) || isProxiedMcp(connector.provider)) {
          const marked = this.ctx.tools.get(exec.name, exec.agent)?.readOnlyHint === true
          if (marked || READ_TOOL_NAME.test(exec.name.slice(match[0].length))) return next()
          return { kind: 'ask', allowSession: exec.name, allowSessionCoverage: 'account', reason: `Approve this action on ${providerTitles[connector.provider]}.` }
        }
        // Every other provider, GitHub and custom MCP servers included: only a tool named as a read runs unasked.
        if (READ_TOOL_NAME.test(exec.name.slice(match[0].length))) return next()
        return { kind: 'ask', allowSession: exec.name, allowSessionCoverage: 'account', reason: connector.provider === 'github'
          ? 'Approve this action on your connected GitHub account. It appears as you, and public repositories show it to everyone.'
          : 'Approve this action through your connected account. Other people may see it.' }
      }
      return next()
    })
    this.ctx.effect(() => () => {
      clearTimeout(this.consentWatch)
      this.consentWatch = undefined
      this.consents.clear()
      this.consentFailures.clear()
      this.issuedTokens.clear()
      this.connected.clear()
      this.discordPresence.clear()
      for (const [, pending] of this.slackLogins) pending.cancel()
      this.slackLogins.clear()
      for (const owned of this.mounts.values()) clearTimeout(owned.idle)
      this.mounts.clear()
    }, 'account-integrations: connector scopes')
  }

  /**
   * Read the caller's integrations without exposing credentials.
   * @returns the account's own skills, personal connections, and deployment sign-in availability.
   */
  @Remote
  async list(): Promise<AccountIntegrationsView> {
    const owner = this.owner()
    // Settings reads the list when the reader returns from a provider's consent window, so
    // this is where a consent the Aeven API completed becomes a connector.
    await this.settleConsents(owner)
    const connectors = [...this.domain.table('connectors').entries()].filter(([, item]) => item.owner === owner)
    const skills: AccountIntegrationsView['skills'] = [...this.domain.table('skills').entries()].filter(([, item]) => item.owner === owner)
      .map(([, item]) => ({ id: `${accountDirectory(owner)}:${item.name}` as SkillViewId, name: item.name, description: item.description, content: item.content, enabled: this.domain.table('skill_preferences').get(`${accountDirectory(owner)}:${item.name}`)?.enabled ?? item.enabled,
        modelInvocable: this.resolvedModelInvocable(`${accountDirectory(owner)}:${item.name}`, item),
        files: Object.keys(item.resources), source: 'account', ...(item.setup === undefined ? {} : { setup: item.setup }) }))
      .sort((a, b) => a.name.localeCompare(b.name))
    // Discovered skills are not the account's to switch off, so the library lists none of them.
    // A connector-owned skill documents the connector that decides its invocation instead.
    const connectorOwned = new Map<string, AccountIntegrationsView['skills'][number]>()
    const scope = await this.ctx.get('agentPresets')?.standingKeyFor()
    const views: (string | undefined)[] = this.skillViews(owner)
    for (const cwd of views) {
      const options = { owner, cwd, scope }
      for (const skill of await this.ctx.skills.list(options)) {
        if (skill.provider === 'account-integrations' || !connectorSkillNames.has(skill.name) || connectorOwned.has(skill.name)) continue
        const definition = await this.ctx.skills.get(skill.name, options)
        if (definition === undefined) throw new Error('skill is no longer available')
        connectorOwned.set(skill.name, { id: createHash('sha256').update(`connector:${skill.name}`).digest('hex') as SkillViewId, name: skill.name, description: skill.description,
          content: definition.content, enabled: true, source: skill.source, files: [] })
      }
    }
    const connections = await Promise.all(connectors.map(async ([id, entry]) => {
      const item = entry.provider === 'whatsapp' ? await this.refreshWhatsApp(id, entry)
        : entry.provider === 'telegram' ? await this.refreshTelegram(id, entry)
          : entry.provider === 'slack' ? await this.refreshSlack(id, entry) : entry
      const connected = await this.isConnected(item)
      if (connected) this.connected.add(id)
      else this.connected.delete(id)
      return { id, name: item.name, provider: item.provider, enabled: item.enabled, connected,
        ...item.endpoint !== undefined ? { endpoint: item.endpoint } : {},
        ...item.email === undefined ? {} : { email: emailSettings(item.email) },
        ...item.microsoft !== undefined ? { microsoft: item.microsoft } : {},
        ...item.whatsapp === undefined ? {} : {
          whatsapp: {
            phone: item.whatsapp.phone,
            ...item.whatsapp.profileName === undefined ? {} : { profileName: item.whatsapp.profileName },
          },
        },
        ...item.telegram !== undefined ? { telegram: telegramSettings(item.telegram) } : {},
        ...item.discord === undefined ? {} : { discord: discordSettings(item.discord) },
        ...item.slack === undefined ? {} : { slack: slackSettings(item.slack) },
        ...item.salesforce === undefined ? {} : {
          salesforce: { domain: item.salesforce.domain, orgId: item.salesforce.orgId, userId: item.salesforce.userId },
        },
        ...item.shopify === undefined ? {} : { shopify: { shop: item.shopify.shop, name: item.shopify.name } },
        ...item.squarespace === undefined ? {} : {
          squarespace: { siteId: item.squarespace.siteId, title: item.squarespace.title, url: item.squarespace.url },
        },
        ...item.ghost === undefined ? {} : { ghost: { url: item.ghost.url, title: item.ghost.title } } }
    }))
    const offered = providers.filter(provider => provider !== 'squarespace' || this.config.squarespaceEnabled)
    return {
      skills: skills.filter(skill => !connectorSkillNames.has(skill.name)).map(skill => this.withSetup(skill)), connectors: connections,
      providers: offered.map((provider): ConnectorProviderView => ({
        provider, ...this.consentFailures.get(`${owner}\0${provider}`), configured: provider === 'mcp' || isOpenMcp(provider) || (isProxiedMcp(provider) ? this.broker !== undefined : provider === 'email' ? this.ctx.get('mail') !== undefined
          : provider === 'whatsapp' ? this.whatsappBinary !== undefined
            : provider === 'telegram' ? this.telegramEntry !== undefined && this.broker !== undefined
              : provider === 'discord' ? this.discordEntry !== undefined && this.broker !== undefined
                : provider === 'slack' ? this.slackApplicationId !== undefined
                  : provider === 'shopify' ? this.shopifyEntry !== undefined && this.broker !== undefined
                    : provider === 'squarespace' ? this.squarespaceEntry !== undefined && this.broker !== undefined
                      : provider === 'ghost' ? this.ghostEntry !== undefined
                        : brokeredProviders.has(provider) && this.broker !== undefined),
        ...isOpenMcp(provider) || isProxiedMcp(provider) ? { noSignIn: true } : {},
        skills: connectorSkills[provider].flatMap((name) => {
          const skill = connectorOwned.get(name)
          return skill === undefined ? [] : [skill]
        }),
      })),
    }
  }

  /**
   * Read the media of one WhatsApp message a connector tool listed, so its card in the conversation can show an image,
   * play a video or GIF, or play a voice note.
   * The call that listed the message may have run on another device of the same account, whose connector this Host
   * does not hold: the named connector is asked first, then the acting user's other linked numbers, since every
   * device linked to one phone knows its messages by the same IDs.
   * @param toolName - the listing call's tool name, `mcp__whatsapp_<connector prefix>__<tool>`, naming the account.
   * @param chatJid - chat JID of the message.
   * @param messageId - WhatsApp message ID.
   * @returns the bytes and their content type (a voice note as `audio/mp4`), or undefined when none of the acting user's
   * linked numbers can fetch the message's media or the file exceeds {@link Config.whatsappMediaMaxBytes}.
   */
  @Remote
  async whatsAppMessageMedia(toolName: string, chatJid: string, messageId: string): Promise<WhatsAppMessageMedia | undefined> {
    const owner = this.owner()
    const match = CONNECTOR_TOOL_NAME.exec(toolName)
    if (match === null || match[1] !== 'whatsapp' || chatJid.length > 256 || messageId.length > 256) return undefined
    const named = `${match[1]}_${match[2]}`
    const linked = [...this.domain.table('connectors').entries()]
      .filter(([, candidate]) => candidate.owner === owner && candidate.provider === 'whatsapp')
      .sort(([a, left], [b, right]) =>
        Number(connectorServerName(b, right.provider) === named) - Number(connectorServerName(a, left.provider) === named))
    for (const [id, connector] of linked) {
      const daemon = await this.linkedWhatsApp(id, connector)
      if (daemon === undefined) continue
      const media = await daemon.messageMedia(chatJid, messageId, {
        maxBytes: this.config.whatsappMediaMaxBytes, timeoutMs: this.config.timeoutMs,
      })
      if (media !== undefined) return media
    }
    return undefined
  }

  /**
   * Read the vendored skill catalog this deployment ships.
   * @returns the catalog listing, or undefined when the deployment mounts no catalog.
   */
  @Remote
  // oxlint-disable-next-line typescript/require-await -- the Remote contract answers with a promise; this read has nothing to await.
  async catalog(): Promise<SkillCatalogView | undefined> {
    const catalog = this.ctx.get('skillCatalog')
    if (catalog === undefined) return undefined
    const view = catalog.list()
    return {
      commit: view.commit,
      synced: view.synced,
      categories: view.categories.map(category => ({ ...category })),
      skills: view.skills.map(({ requires, ...skill }): CatalogSkillView => ({
        ...skill, keywords: [...skill.keywords], ...requires === undefined ? {} : { requires: [...requires] },
      })),
    }
  }

  /**
   * Read one catalogued skill's instructions, so Settings can show a skill before it is installed.
   * @param name - catalogued skill name.
   * @returns the instruction body the skill installs with, or undefined when the deployment mounts no catalog
   * or does not catalogue that name.
   */
  @Remote
  // oxlint-disable-next-line typescript/require-await -- the Remote contract answers with a promise; this read has nothing to await.
  async catalogSkillContent(name: string): Promise<string | undefined> {
    const catalog = this.ctx.get('skillCatalog')
    if (catalog === undefined) return undefined
    if (!catalog.list().skills.some(skill => skill.name === name)) return undefined
    return parsePersonalSkill([catalog.bundle(name)], this.config.maxSkillBytes).content
  }

  /**
   * Install the private analysis engine when the account makes the skill available.
   *
   * Enabling the skill is the commit point for its cost: the downloads and the decompiler build start there, behind
   * the settings page, so the first request that needs the tools already has them.
   * @param name - skill name whose availability changed.
   * @param enabled - whether the account can now invoke it.
   */
  private prepareReverseEngineering(name: string, enabled: boolean): void {
    if (name !== 'reverse-engineering' || !enabled || this.config.reverseEngineering === undefined) return
    this.reverseRuntime().warm()
  }

  /**
   * The one runtime every agent shares, which reports its progress onto the installed skill's row so Settings can
   * show it beside that skill's switch.
   * @returns the shared runtime.
   * @throws Error when this deployment configures no analysis runtime.
   */
  private reverseRuntime(): ReverseEngineeringRuntime {
    const config = this.config.reverseEngineering
    if (config === undefined) throw new Error('reverse engineering is not configured')
    this.reverseEngineering ??= new ReverseEngineeringRuntime(this.ctx, config, (setup) => {
      this.skillSetup = setup
      this.invalidateSkills()
    })
    return this.reverseEngineering
  }

  /**
   * Retry the analysis runtime's install after a failure, which Settings offers from the failure dialog.
   */
  @Remote
  async retryReverseEngineering(): Promise<void> {
    this.reverseRuntime().retry()
    await Promise.resolve()
  }

  /**
   * Attach the analysis runtime's progress to the skill it prepares, whichever source lists that skill.
   * @param skill - one entry of the account's skill library.
   * @returns the entry, carrying `setup` while a runtime reports progress for it.
   */
  private withSetup(skill: PersonalSkillView): PersonalSkillView {
    return skill.name === 'reverse-engineering' && this.skillSetup !== undefined ? { ...skill, setup: this.skillSetup } : skill
  }

  /**
   * Install one catalogued skill into the account's library.
   * @param name - catalogued skill name.
   * @throws Error when the deployment mounts no catalog, or the name is not catalogued.
   */
  @Remote
  async installCatalogSkill(name: string): Promise<void> {
    const catalog = this.ctx.get('skillCatalog')
    if (catalog === undefined) throw new Error('this deployment ships no skill catalog')
    await this.importSkill([catalog.bundle(name)])
  }

  /**
   * Install every catalogued skill of one pack into the account's library, each through the same import as a single
   * install. A member the import refuses is reported and the rest still install, so one bad bundle cannot leave the
   * pack's router without the skills it loads.
   * @param pack - pack name the catalog rows carry.
   * @returns the members stored, those a built-in skill owns, and those the import refused.
   * @throws Error when the deployment mounts no catalog, or no catalogued skill names the pack.
   */
  @Remote
  async installCatalogPack(pack: string): Promise<CatalogPackInstall> {
    const catalog = this.ctx.get('skillCatalog')
    if (catalog === undefined) throw new Error('this deployment ships no skill catalog')
    const members = catalog.list().skills.filter(skill => skill.pack === pack)
    if (members.length === 0) throw new Error(`no catalogued skill belongs to the pack "${pack}"`)
    const result: CatalogPackInstall = { installed: [], skipped: [], failed: [] }
    for (const member of members) {
      try {
        const imported = await this.importSkill([catalog.bundle(member.name)])
        result.installed.push(...imported.imported)
        result.skipped.push(...imported.skipped)
      } catch (error) {
        result.failed.push({ name: member.name, reason: error instanceof Error ? error.message : String(error) })
      }
    }
    return result
  }

  /**
   * Install or replace one personal bundle after validating every resource path.
   * @param files - uploaded SKILL.md and resources, or one ZIP/.skill file.
   * @returns the name stored, or the built-in skill that owns the name.
   */
  @Remote
  async importSkill(files: SkillUploadFile[]): Promise<SkillReferenceImport> {
    return this.importBundles([{ files }])
  }

  /**
   * Install every skill a GitHub repository or npm package publishes.
   * @param reference - GitHub URL or `owner/repository`, npm URL, `npm:<package>`, or a package name.
   * @returns the names stored, and the skills a built-in name kept out.
   */
  @Remote
  async importSkillReference(reference: string): Promise<SkillReferenceImport> {
    const bundles = await fetchReferenceSkills(parseSkillReference(reference), { timeoutMs: this.config.timeoutMs })
    return this.importBundles(bundles)
  }

  /**
   * List the skills Claude Code and Codex installed on this computer that Aeven can take over, in agent and name order.
   * A skill is left out when Aeven already answers its name — another provider, the account's own roots, the bundled
   * set, or {@link Config.agentSkillExclusions} — and when it fails the validation an import would apply, so the picker
   * only lists skills that switching on can actually install.
   * @returns every remaining skill those agents keep on disk, with the handle {@link installSystemSkill} takes.
   */
  @Remote
  async systemSkills(): Promise<SystemSkillView[]> {
    const covered = await this.builtInSkillNames(this.owner())
    const excluded = new Set(this.config.agentSkillExclusions.map(name => name.toLowerCase()))
    const agents: readonly (readonly [SystemSkillAgent, string])[] = [['claude', this.config.claudeHome], ['codex', this.config.codexHome]]
    const found = await Promise.all(agents.map(async ([agent, home]) => {
      const candidates = (await discoverAgentSkills(agent, home))
        .filter(skill => !covered.has(skill.name) && !excluded.has(skill.name.toLowerCase()))
      const usable = await Promise.all(candidates.map(async skill => await this.agnosticAgentSkill(home, skill.path) ? skill : undefined))
      return usable.filter(skill => skill !== undefined)
        .map((skill): SystemSkillView => ({ id: `${agent}:${skill.path}`, name: skill.name, agent, description: skill.description }))
    }))
    return found.flat().sort((left, right) => left.agent.localeCompare(right.agent)
      || left.name.localeCompare(right.name, undefined, { sensitivity: 'base' }))
  }

  /**
   * Whether one installed skill passes the bundle validation an import applies: exactly one `SKILL.md`, a hyphenated
   * lowercase name, a description, boolean invocation flags, safe resource paths, and the size budget.
   * @param home - agent configuration root the skill sits in.
   * @param path - skill directory relative to that root.
   * @returns true when switching the skill on would install it.
   */
  private async agnosticAgentSkill(home: string, path: string): Promise<boolean> {
    try {
      parsePersonalSkill(uploadsSchema.parse(await readAgentSkill(home, path, this.config.maxSkillBytes)), this.config.maxSkillBytes)
      return true
    } catch {
      // A skill this build cannot store — a rejected name, an oversized bundle, a directory that moved since
      // discovery — is left out of the picker, which only promises what it can install.
      return false
    }
  }

  /**
   * Install one skill another coding agent keeps on this computer into the caller's library.
   * @param id - handle {@link systemSkills} reported for that skill.
   * @returns the name stored, or the built-in skill that owns the name.
   */
  @Remote
  async installSystemSkill(id: string): Promise<SkillReferenceImport> {
    const separator = id.indexOf(':')
    const agent = id.slice(0, separator)
    if (separator < 0 || (agent !== 'claude' && agent !== 'codex')) throw new Error('unknown coding agent')
    const home = agent === 'claude' ? this.config.claudeHome : this.config.codexHome
    return this.importBundles([{ files: await readAgentSkill(home, id.slice(separator + 1), this.config.maxSkillBytes) }])
  }

  /**
   * Validate and store one or more bundles in the caller's library.
   * @param bundles - one bundle per skill, each holding its own SKILL.md.
   * @returns the names stored, the skills a built-in name kept out, and the imported skills whose references stayed
   * behind.
   */
  private async importBundles(bundles: readonly ImportBundle[]): Promise<SkillReferenceImport> {
    const owner = this.owner()
    const builtIn = await this.builtInSkillNames(owner)
    const result: SkillReferenceImport = { imported: [], skipped: [], incomplete: [] }
    for (const bundle of bundles) {
      const skill = parsePersonalSkill(uploadsSchema.parse(bundle.files), this.config.maxSkillBytes)
      if (builtIn.has(skill.name)) {
        result.skipped.push({ name: skill.name, reason: 'built-in' })
        continue
      }
      await this.domain.table('skills').put(`${accountDirectory(owner)}:${skill.name}`, {
        owner, name: skill.name, description: skill.description, content: skill.content, enabled: this.domain.table('skill_preferences').get(`${accountDirectory(owner)}:${skill.name}`)?.enabled !== false,
        modelInvocable: skill.modelInvocable, userInvocable: skill.userInvocable,
        resources: Object.fromEntries([...skill.files].map(([path, bytes]) => [path, Buffer.from(bytes).toString('base64')])), revision: randomUUID(),
      })
      this.sharedSkills?.changed(owner, skill.name)
      result.imported.push(skill.name)
      if (bundle.missing !== undefined && bundle.missing.length > 0) {
        result.incomplete.push({ name: skill.name, missing: [...bundle.missing] })
      }
      this.prepareReverseEngineering(skill.name, true)
    }
    if (result.imported.length > 0) this.invalidateSkills()
    return result
  }

  /**
   * Keep each account's imported skills and skill switches the same on its devices. Connected services stay out: their
   * grants and daemons belong to the device that holds them.
   */
  private shareSkills(): void {
    const owned = <V>(owner: string, entries: Iterable<[string, V]>): [string, V][] => {
      const prefix = `${accountDirectory(owner)}:`
      return [...entries].flatMap(([key, value]) => key.startsWith(prefix) ? [[key.slice(prefix.length), value] as [string, V]] : [])
    }
    const skills = this.domain.table('skills')
    const preferences = this.domain.table('skill_preferences')
    this.sharedPreferences = new AccountRecords<SkillPreference>(this.ctx, {
      document: 'skills/preferences',
      kind: 'skills',
      local: owner => new Map(owned(owner, preferences.entries())),
      apply: async (owner, name, value) => {
        const key = `${accountDirectory(owner)}:${name}`
        if (value === undefined) await preferences.delete(key)
        else {
          const preference = skillPreferenceSchema.parse(value)
          await preferences.put(key, preference)
          if (skills.get(key) !== undefined) await skills.update(key, skill => ({ ...skill, enabled: preference.enabled }))
        }
        this.invalidateSkills()
      },
    })
    this.sharedSkills = new AccountRecords<z.infer<typeof sharedSkillSchema>>(this.ctx, {
      document: 'skills/library',
      kind: 'skills',
      local: owner => new Map(owned(owner, skills.entries())
        .map(([name, { owner: _owner, enabled: _enabled, setup: _setup, ...skill }]) => [name, skill])),
      apply: async (owner, name, value) => {
        const key = `${accountDirectory(owner)}:${name}`
        if (value === undefined) await skills.delete(key)
        else await skills.put(key, { ...sharedSkillSchema.parse(value), owner, enabled: preferences.get(key)?.enabled !== false })
        this.invalidateSkills()
      },
    })
  }

  /**
   * Names the account does not own: skills a project, a user root, or Aeven's bundled set supplies. An import never
   * replaces one of them, so a built-in skill keeps its behaviour whatever the reader pastes.
   * @param owner - account whose view is being built.
   * @returns the names an import leaves alone.
   */
  private async builtInSkillNames(owner: string): Promise<Set<string>> {
    const scope = await this.ctx.get('agentPresets')?.standingKeyFor()
    const names = new Set<string>()
    for (const cwd of this.skillViews(owner)) {
      for (const skill of await this.ctx.skills.list({ owner, cwd, scope })) {
        if (skill.provider !== 'account-integrations') names.add(skill.name)
      }
    }
    for (const root of this.installedSkillRoots(owner)) {
      for (const name of await discoverSkillNames(root)) names.add(name)
    }
    return names
  }

  /**
   * Skill roots this deployment writes outside the account library, in the ranks an import would otherwise shadow:
   * Aeven's bundled set, the user's own roots, and each workspace's project folders. The registry lookup alone misses
   * them, because a preset mounts local discovery per agent rather than into the Host's own view.
   * @param owner - account whose folder workspaces contribute project roots.
   * @returns absolute root paths, duplicates included.
   */
  private installedSkillRoots(owner: string): string[] {
    const roots = [
      this.config.bundledSkillDir ?? process.env.AVN_BUNDLED_SKILL_DIR,
      avnHomePath('skills'),
      join(this.config.agentsHome, 'skills'),
    ].filter((root): root is string => root !== undefined && root !== '')
    for (const cwd of this.skillViews(owner)) {
      if (cwd !== undefined) roots.push(join(cwd, '.avn', 'skills'), join(cwd, '.agents', 'skills'))
    }
    return roots
  }

  /**
   * Every working directory the account's skills are discovered from: the bare host and each folder workspace.
   * @param owner - account whose workspaces are read.
   * @returns one lookup cwd per view, `undefined` standing for the Host's own.
   */
  private skillViews(owner: string): (string | undefined)[] {
    return [undefined, ...this.ctx.workspaceRegistry.list()
      .filter(workspace => workspace.owner === owner && workspace.kind === 'folder')
      .map(workspace => workspace.path)]
  }

  /**
   * Change account invocation availability for a skill across its installed sources.
   * @param name - skill name visible in the account library.
   * @param enabled - invocation availability.
   */
  @Remote
  async setSkillEnabled(name: string, enabled: boolean): Promise<void> {
    if (!(await this.list()).skills.some(skill => skill.name === name)) throw new Error('skill is not in the account library')
    const owner = this.owner()
    const key = `${accountDirectory(owner)}:${name}`
    await this.domain.table('skill_preferences').put(key, { ...this.domain.table('skill_preferences').get(key), enabled })
    if (this.domain.table('skills').get(key) !== undefined) {
      await this.domain.table('skills').update(key, skill => ({ ...skill, enabled }))
    }
    this.sharedPreferences?.changed(owner, name)
    this.invalidateSkills()
    this.prepareReverseEngineering(name, enabled)
  }

  /** The model invocation one stored skill resolves to: the account's own choice, else the value its source declared. */
  private resolvedModelInvocable(key: string, skill: { modelInvocable: boolean }): boolean {
    return this.domain.table('skill_preferences').get(key)?.modelInvocable ?? skill.modelInvocable
  }

  /**
   * Set whether a model may invoke one library skill on its own.
   *
   * The flag an import reads from `disable-model-invocation` is a starting point, not a decision the account cannot
   * revisit: switching it on joins the skill to the model's catalog, switching it off leaves it to a `/name` gesture.
   * The choice outlives a re-import, which restores the source's value only for a skill the account never decided.
   * @param name - personal skill name.
   * @param modelInvocable - whether the model may invoke the skill without being asked by name.
   * @throws Error when the name is not in the account library.
   */
  @Remote
  async setSkillModelInvocable(name: string, modelInvocable: boolean): Promise<void> {
    const owner = this.owner()
    const key = `${accountDirectory(owner)}:${name}`
    const skill = this.domain.table('skills').get(key)
    if (skill === undefined) throw new Error('skill is not in the account library')
    const preference = this.domain.table('skill_preferences').get(key)
    if ((preference?.modelInvocable ?? skill.modelInvocable) === modelInvocable) return
    await this.domain.table('skill_preferences').put(key, { enabled: preference?.enabled ?? skill.enabled, modelInvocable })
    this.sharedPreferences?.changed(owner, name)
    this.invalidateSkills()
  }

  /**
   * Remove one caller-owned skill from discovery.
   *
   * The account's preferences for that name go with it, so importing the skill again starts from its own source.
   * @param name - personal skill name.
   */
  @Remote
  async removeSkill(name: string): Promise<void> {
    const owner = this.owner()
    const key = `${accountDirectory(owner)}:${name}`
    await this.domain.table('skills').delete(key)
    await this.domain.table('skill_preferences').delete(key)
    this.sharedSkills?.changed(owner, name)
    this.sharedPreferences?.changed(owner, name)
    this.invalidateSkills()
  }

  /**
   * Verify a custom remote MCP server and store its optional bearer credential privately.
   * @param request - endpoint, name, and write-only access token.
   * @returns the new connector identity.
   */
  @Remote
  async connect(request: ConnectorCreateRequest): Promise<ConnectorId> {
    const owner = this.owner()
    const input = createSchema.parse(request)
    if (input.provider === 'email') throw new Error('email accounts are added with connectEmail')
    if (input.provider === 'whatsapp') throw new Error('WhatsApp numbers are linked with startWhatsAppPairing')
    if (input.provider === 'telegram') throw new Error('Telegram accounts are signed in with startTelegramPairing')
    if (input.provider === 'discord') throw new Error('Discord servers are installed with authorize')
    if (input.provider === 'slack') throw new Error('Slack workspaces are connected with authorize')
    if (input.provider === 'ghost') throw new Error('Ghost sites are connected with connectGhost')
    if (isProxiedMcp(input.provider)) return this.connectProxied(owner, input.provider, input.name)
    if (input.provider !== 'mcp' && input.provider !== 'github' && !isOpenMcp(input.provider)) throw new Error('this provider requires OAuth sign-in')
    // A public server connects at its own fixed address, whatever the request names.
    const url = isOpenMcp(input.provider) ? OPEN_MCP_ENDPOINTS[input.provider]
      : endpoint(input.endpoint ?? (input.provider === 'github' ? 'https://api.githubcopilot.com/mcp/' : ''))
    await this.verifyMcp(url, input.token)
    const id = randomUUID() as ConnectorId
    await this.ctx.credentials.modifyRecord(connectorCredential(owner, id), () => Promise.resolve({
      kind: 'api-key', ...input.token === undefined ? {} : { key: input.token },
    }))
    await this.domain.table('connectors').put(id, { owner, id, provider: input.provider, name: input.name, endpoint: url, enabled: true })
    this.connected.add(id)
    this.invalidateSkills()
    return id
  }

  /**
   * Store a public server the Aeven API forwards with Æven's key, after verifying it answers for this user.
   * @param owner - the signed-in user, whose Aeven token authenticates every request.
   * @param provider - the proxied provider.
   * @param name - the connector's name.
   * @returns the new connector identity.
   * @throws when this deployment has no Aeven API or the API cannot reach the server.
   */
  private async connectProxied(owner: string, provider: ConnectorProvider, name: string): Promise<ConnectorId> {
    if (this.broker === undefined) throw new Error('connector sign-in is not configured for this deployment')
    const url = this.broker.mcpProxyUrl(provider)
    await this.verifyMcp(url, await this.broker.session(owner))
    const id = randomUUID() as ConnectorId
    await this.ctx.credentials.modifyRecord(connectorCredential(owner, id), () => Promise.resolve({ kind: 'api-key' }))
    await this.domain.table('connectors').put(id, { owner, id, provider, name, endpoint: url, enabled: true })
    this.connected.add(id)
    this.invalidateSkills()
    return id
  }

  /**
   * Verify an IMAP or POP3 mailbox and its optional SMTP server, then store the account with its passwords kept privately.
   * @param request - server settings and write-only passwords.
   * @returns the new connector identity, or the reason and verification step that failed.
   */
  @Remote
  async connectEmail(request: EmailConnectionRequest): Promise<EmailConnectionResult> {
    const owner = this.owner()
    const parsed = emailRequestSchema.safeParse(request)
    if (!parsed.success) return { kind: 'failed', reason: 'invalid' }
    const { name, receivePassword, sendPassword, ...fields } = parsed.data
    const settings = emailSettings(fields)
    const existing = [...this.domain.table('connectors').entries()].map(([, connector]) => connector).filter(connector => connector.owner === owner && connector.provider === 'email')
    if (existing.some(connector => connector.email?.address.toLowerCase() === settings.address.toLowerCase())) return { kind: 'failed', reason: 'duplicate' }
    if (existing.length >= this.config.maxEmailAccounts) return { kind: 'failed', reason: 'limit' }
    const secret = { receivePassword, ...sendPassword !== undefined ? { sendPassword } : {} }
    const failure = await this.probeEmail(settings, secret)
    if (failure !== undefined) return failure
    const id = randomUUID() as ConnectorId
    await this.ctx.credentials.modifyRecord(connectorCredential(owner, id), () => Promise.resolve({ kind: 'grant', payload: secret }))
    await this.domain.table('connectors').put(id, { owner, id, provider: 'email', name: name ?? settings.address, email: settings, enabled: true })
    this.connected.add(id)
    return { kind: 'connected', id }
  }

  /**
   * Verify a Ghost site's Admin API key, then store the site with the key kept privately. Each site is
   * its own connector row; connecting a site again replaces its key.
   * @param request - the site's address and its custom integration's Admin API key; the key is write-only.
   * @returns the site's connector identity.
   * @throws when the address or key is malformed, the site refuses the key, or the Ghost server is not installed.
   */
  @Remote
  async connectGhost(request: GhostConnectionRequest): Promise<ConnectorId> {
    const owner = this.owner()
    const parsed = ghostRequestSchema.safeParse(request)
    if (!parsed.success) throw new Error('enter the Ghost site\'s address and an Admin API key')
    if (this.ghostEntry === undefined) throw new Error('the Ghost server is not installed on this host')
    const { url, adminApiKey } = parsed.data
    const title = await verifyGhost(url, adminApiKey, this.config.ghostApiVersion, this.config.timeoutMs)
    const existing = [...this.domain.table('connectors').entries()]
      .find(([, connector]) => connector.owner === owner && connector.provider === 'ghost' && connector.ghost?.url === url)
    const id = existing?.[0] ?? randomUUID() as ConnectorId
    await this.ctx.credentials.modifyRecord(connectorCredential(owner, id), () => Promise.resolve({ kind: 'api-key', key: adminApiKey }))
    await this.domain.table('connectors').put(id, { owner, id, provider: 'ghost', name: title, ghost: { url, title }, enabled: existing?.[1].enabled ?? true })
    this.connected.add(id)
    this.invalidateSkills()
    return id
  }

  /**
   * Change an email account's settings, re-verifying the servers before saving; an absent password keeps the stored one.
   * @param id - caller-owned email connector.
   * @param request - server settings and optional replacement passwords.
   * @returns the connector identity, or the reason and verification step that failed.
   */
  @Remote
  async updateEmail(id: ConnectorId, request: EmailConnectionUpdate): Promise<EmailConnectionResult> {
    const owner = this.owner()
    const saved = this.domain.table('connectors').get(id)
    if (saved === undefined || saved.owner !== owner || saved.provider !== 'email') throw new Error('connector not found')
    const parsed = emailUpdateSchema.safeParse(request)
    if (!parsed.success) return { kind: 'failed', reason: 'invalid' }
    const { name, receivePassword, sendPassword, ...fields } = parsed.data
    const settings = emailSettings(fields)
    const others = [...this.domain.table('connectors').entries()].filter(([other, connector]) => other !== id && connector.owner === owner && connector.provider === 'email')
    if (others.some(([, connector]) => connector.email?.address.toLowerCase() === settings.address.toLowerCase())) return { kind: 'failed', reason: 'duplicate' }
    const record = await this.ctx.credentials.readRecord(connectorCredential(owner, id))
    const stored = record?.kind === 'grant' ? emailSecretSchema.safeParse(record.payload) : undefined
    const previous = stored?.success === true ? emailSecret(stored.data) : undefined
    const nextReceive = receivePassword ?? previous?.receivePassword
    if (nextReceive === undefined) return { kind: 'failed', reason: 'invalid' }
    const nextSend = sendPassword ?? (receivePassword === undefined ? previous?.sendPassword : undefined)
    const secret = { receivePassword: nextReceive, ...nextSend !== undefined ? { sendPassword: nextSend } : {} }
    const failure = await this.probeEmail(settings, secret)
    if (failure !== undefined) return failure
    await this.ctx.credentials.modifyRecord(connectorCredential(owner, id), () => Promise.resolve({ kind: 'grant', payload: secret }))
    await this.domain.table('connectors').put(id, { owner, id, provider: 'email', name: name ?? settings.address, email: settings, enabled: saved.enabled })
    this.connected.add(id)
    return { kind: 'connected', id }
  }

  /** Verify email settings, translating a probe failure into the reason and step shown in Settings. */
  private async probeEmail(settings: EmailConnectorSettings, secret: MailSecret): Promise<EmailConnectionResult | undefined> {
    const mail = this.ctx.get('mail')
    if (mail === undefined) return { kind: 'failed', reason: 'unavailable' }
    try {
      await mail.probe(settings, secret)
      return undefined
    } catch (error) {
      const { MailError } = await import('@aeven/mail')
      if (!(error instanceof MailError)) return { kind: 'failed', reason: 'other' }
      const reasons: Partial<Record<MailError['code'], EmailConnectionFailure>> = {
        MAIL_AUTHENTICATION: 'authentication', MAIL_CONNECTION: 'connection', MAIL_TLS: 'tls', MAIL_INVALID: 'invalid', MAIL_UNSUPPORTED: 'invalid',
      }
      return { kind: 'failed', reason: reasons[error.code] ?? 'other', ...error.step !== undefined ? { step: error.step } : {} }
    }
  }

  /**
   * Start a provider consent flow bound to the authenticated caller.
   *
   * The Aeven API starts the consent and receives the provider's redirect; the next {@link list}
   * after it completes stores the connector. For `discord` this is the bot installation: the user
   * picks the server to add the Aeven application to, and one connector row is stored for that guild.
   * @param provider - registered provider to connect.
   * @returns the provider consent URL.
   */
  @Remote
  async authorize(provider: ConnectorProvider): Promise<ConnectorAuthorization> {
    const owner = this.owner()
    if (provider === 'slack') return this.authorizeSlack(owner)
    if (provider === 'salesforce') throw new Error('Salesforce orgs are connected with authorizeSalesforce')
    if (provider === 'shopify') throw new Error('Shopify stores are connected with authorizeShopify')
    if (provider === 'ghost') throw new Error('Ghost sites are connected with connectGhost')
    if (provider === 'azure-devops') throw new Error('Azure DevOps organizations are connected with authorizeAzureDevOps')
    if (provider === 'oracle') throw new Error('Oracle Cloud tenancies are connected with authorizeOracle')
    if (provider === 'squarespace' && this.squarespaceEntry === undefined) throw new Error('provider sign-in is not configured for this deployment')
    return this.startConsent(owner, provider)
  }

  /**
   * Start the consent for one Azure DevOps organization with a Microsoft work or school account.
   * @param request - the organization, as its name, `dev.azure.com` URL, or `visualstudio.com` host.
   * @returns the Microsoft consent URL.
   */
  @Remote
  async authorizeAzureDevOps(request: AzureDevOpsAuthorizationRequest): Promise<ConnectorAuthorization> {
    const owner = this.owner()
    const parsed = azureDevOpsRequestSchema.safeParse(request)
    if (!parsed.success) throw new Error('enter the Azure DevOps organization name')
    return this.startConsent(owner, 'azure-devops', undefined, undefined, azureDevOpsMcpEndpoint(parsed.data.organization))
  }

  /**
   * Start the consent for an Oracle Cloud tenancy's managed MCP server through its Identity Domain application.
   * @param request - the server URL, the Identity Domain, and the application's client id and optional secret; the secret is write-only.
   * @returns the Identity Domain's consent URL.
   */
  @Remote
  async authorizeOracle(request: OracleAuthorizationRequest): Promise<ConnectorAuthorization> {
    const owner = this.owner()
    const parsed = oracleRequestSchema.safeParse(request)
    if (!parsed.success) throw new Error('enter the MCP server URL, the Identity Domain, and the application\'s client id')
    const { server, domain, clientId, clientSecret } = parsed.data
    return this.startConsent(owner, 'oracle', { domain, clientId, ...clientSecret === undefined ? {} : { clientSecret } }, undefined, server)
  }

  /**
   * Start installing the Aeven Shopify app into one store. Each store is its own connector row, so
   * connecting a store again re-consents that row.
   * @param request - the store, as a domain, URL, admin URL, or handle.
   * @returns the store's consent URL.
   */
  @Remote
  async authorizeShopify(request: ShopifyAuthorizationRequest): Promise<ConnectorAuthorization> {
    const owner = this.owner()
    const parsed = shopifyRequestSchema.safeParse(request)
    if (!parsed.success) throw new Error('enter the store\'s myshopify.com domain')
    if (this.shopifyEntry === undefined) throw new Error('provider sign-in is not configured for this deployment')
    return this.startConsent(owner, 'shopify', undefined, parsed.data.shop)
  }

  /**
   * Start the consent for a Salesforce org through the External Client App its administrator created.
   * @param request - the org's My Domain and the app's consumer key and optional secret; the secret is write-only.
   * @returns the org's consent URL.
   */
  @Remote
  async authorizeSalesforce(request: SalesforceAuthorizationRequest): Promise<ConnectorAuthorization> {
    const owner = this.owner()
    const parsed = salesforceRequestSchema.safeParse(request)
    if (!parsed.success) throw new Error('enter the org\'s My Domain and the External Client App\'s consumer key')
    const { domain, clientId, clientSecret } = parsed.data
    return this.startConsent(owner, 'salesforce', { domain, clientId, ...clientSecret === undefined ? {} : { clientSecret } })
  }

  /**
   * Start a consent the Aeven API runs, bound to one signed-in user.
   * @param owner - the signed-in user.
   * @param provider - a brokered provider, or `discord`.
   * @param client - the user's own application, for a provider without a shared one (Salesforce, Oracle).
   * @param shop - the Shopify store the consent installs into.
   * @param endpoint - the MCP server the connector mounts, when the request names it (Azure DevOps, Oracle).
   * @returns the provider consent URL.
   */
  private async startConsent(
    owner: string, provider: ConnectorProvider, client?: SalesforceAuthorizationRequest, shop?: string, endpoint?: string,
  ): Promise<ConnectorAuthorization> {
    if (this.broker === undefined || (provider !== 'discord' && !brokeredProviders.has(provider))) {
      throw new Error('provider sign-in is not configured for this deployment')
    }
    this.consentFailures.delete(`${owner}\0${provider}`)
    for (const [state, pending] of this.consents) if (pending.expiresAt <= Date.now()) this.consents.delete(state)
    // A Discord install authorizes one guild, so the attempt carries no connector id of its own.
    const id = provider === 'discord'
      ? randomUUID() as ConnectorId
      : ([...this.domain.table('connectors').entries()].find(([, item]) => item.owner === owner && item.provider === provider
        && (shop === undefined || item.shopify?.shop === shop))?.[0] ?? randomUUID()) as ConnectorId
    const started = await this.broker.start(owner, provider === 'discord'
      ? { provider, permissions: this.discordPermissions() }
      : {
        provider, connectorId: id, ...client === undefined ? {} : { client }, ...shop === undefined ? {} : { shop },
      }).catch((error: unknown) => {
      throw new Error(error instanceof BrokerError && error.reason === 'not-configured'
        ? 'provider sign-in is not configured for this deployment'
        : 'provider sign-in could not start; try again')
    })
    const expiresAt = Math.min(Date.parse(started.expiresAt), Date.now() + this.config.consentLifetimeMs)
    this.consents.set(started.state, { owner, id, provider, expiresAt, ...endpoint === undefined ? {} : { endpoint } })
    this.watchConsents()
    return { url: started.url }
  }

  /**
   * Settle pending consents on a timer until none is left. Settlement stores the connector and invalidates skills,
   * whose `skills/change` event makes Settings re-list, so the reader sees the connector switch on without returning
   * focus to the window.
   */
  private watchConsents(): void {
    if (this.consentWatch !== undefined) return
    this.consentWatch = setTimeout(() => {
      const owners = new Set([...this.consents.values()].filter(consent => consent.completion === undefined).map(consent => consent.owner))
      void Promise.all([...owners].map(owner => this.settleConsents(owner)))
        .catch((error: unknown) => {
          this.ctx.logger('account-integrations').warn(`pending connector sign-ins were not settled: ${error instanceof Error ? error.message : String(error)}`)
        })
        .finally(() => {
          this.consentWatch = undefined
          if ([...this.consents.values()].some(consent => consent.completion === undefined)) this.watchConsents()
        })
    }, this.config.consentPollMs)
  }

  /**
   * Enable or disable one personal connector; disabled calls are immediately denied.
   * @param id - caller-owned connector.
   * @param enabled - availability for subsequent conversation steps.
   */
  @Remote
  async setConnectorEnabled(id: ConnectorId, enabled: boolean): Promise<void> {
    const owner = this.owner()
    const saved = this.domain.table('connectors').get(id)
    if (saved === undefined || saved.owner !== owner) throw new Error('connector not found')
    if (enabled && !await this.isConnected(saved)) throw new Error('reconnect this connector before enabling it')
    await this.domain.table('connectors').update(id, (connector) => {
      if (connector.owner !== owner) throw new Error('connector not found')
      return { ...connector, enabled }
    })
    this.invalidateSkills()
    if (!enabled) await this.unmountConnector(id)
    if (saved.provider === 'whatsapp') {
      if (!enabled) await this.stopWhatsApp(id)
      else {
        this.runWhatsApp(id, owner).catch(() => {
          // The next conversation step starts the daemon again and reports the number as unlinked if the phone removed it.
        })
      }
    }
    if (saved.provider === 'telegram') {
      if (!enabled) await this.stopTelegram(id)
      else {
        this.runTelegram(id, owner).catch(() => {
          // The next conversation step starts the daemon again and reports the account as unlinked if Telegram rejected the session.
        })
      }
    }
  }

  /**
   * Disconnect a personal connector and delete its stored credential.
   * @param id - caller-owned connector.
   */
  @Remote
  async disconnect(id: ConnectorId): Promise<void> {
    const owner = this.owner()
    const saved = this.domain.table('connectors').get(id)
    if (saved?.owner !== owner) throw new Error('connector not found')
    if (saved.provider === 'whatsapp') {
      await this.unlinkWhatsApp(id, owner)
      return
    }
    if (saved.provider === 'telegram') {
      await this.unlinkTelegram(id, owner)
      return
    }
    if (saved.provider === 'discord') {
      await this.uninstallDiscord(id)
      return
    }
    if (saved.provider === 'slack') {
      await this.uninstallSlack(id)
      return
    }
    const completions: Promise<void>[] = []
    for (const [state, consent] of this.consents) {
      if (consent.owner !== owner || consent.id !== id) continue
      this.consents.delete(state)
      if (consent.completion !== undefined) completions.push(consent.completion)
    }
    await Promise.all(completions)
    // The grant lives on the Aeven API; deleting it there revokes it at the provider.
    if (saved.grant !== undefined) await this.broker?.remove(owner, id)
    await this.domain.table('connectors').delete(id)
    this.connected.delete(id)
    this.issuedTokens.delete(id)
    this.invalidateSkills()
    await this.unmountConnector(id)
    await this.ctx.credentials.deleteRecord(connectorCredential(owner, id))
  }

  /**
   * Start linking a WhatsApp number: launch a daemon on a fresh data directory and wait for its QR code.
   * A caller's earlier unfinished attempt is cancelled; the number is saved only after the phone scans the code.
   * @returns the attempt, or the reason it could not start.
   */
  @Remote
  async startWhatsAppPairing(): Promise<WhatsAppPairingView> {
    const owner = this.owner()
    if (this.whatsappBinary === undefined) return { state: 'unavailable' }
    for (const [id, pairing] of this.pairings) if (pairing.owner === owner) { await this.endPairing(id, 'expired'); this.pairings.delete(id) }
    const linked = [...this.domain.table('connectors').entries()].map(([, connector]) => connector).filter(connector => connector.owner === owner && connector.provider === 'whatsapp')
    if (linked.length >= this.config.maxWhatsAppAccounts) return { state: 'limit' }
    const id = randomUUID() as ConnectorId
    const pairing: WhatsAppPairing = { owner, daemon: this.newWhatsAppDaemon(owner, id), view: { id, state: 'starting' }, done: false, busy: false }
    this.pairings.set(id, pairing)
    try {
      await pairing.daemon.start()
    } catch {
      // The daemon's own diagnostics are not shown; Settings offers a new attempt.
      await this.endPairing(id, 'failed')
      this.pairings.delete(id)
      return { id, state: 'failed' }
    }
    if (pairing.done) return pairing.view
    pairing.poll = setInterval(() => { void this.advancePairing(id) }, this.config.whatsappPairingPollMs)
    pairing.expiry = setTimeout(() => { void this.endPairing(id, 'expired') }, this.config.consentLifetimeMs)
    await this.advancePairing(id)
    return pairing.view
  }

  /**
   * Read a linking attempt; a terminal state is returned once and the attempt is then forgotten.
   * @param id - attempt identity from startWhatsAppPairing.
   * @returns current QR code or outcome.
   */
  @Remote
  // oxlint-disable-next-line typescript/require-await -- the Remote contract answers with a promise; this read has nothing to await.
  async whatsAppPairing(id: ConnectorId): Promise<WhatsAppPairingView> {
    const owner = this.owner()
    const pairing = this.pairings.get(id)
    if (pairing === undefined || pairing.owner !== owner) {
      return { id, state: this.domain.table('connectors').get(id)?.owner === owner ? 'connected' : 'expired' }
    }
    if (pairing.done) this.pairings.delete(id)
    return pairing.view
  }

  /**
   * Ask for a phone-number linking code for an open attempt, for a reader who cannot scan the QR: linking from the
   * phone's own browser shows the code on the same screen WhatsApp would scan. The QR stays valid beside it.
   * @param id - attempt identity from startWhatsAppPairing.
   * @param phone - the number being linked, in international form.
   * @returns the code to type into WhatsApp, or why none was issued.
   */
  @Remote
  async whatsAppPhoneCode(id: ConnectorId, phone: string): Promise<WhatsAppPhoneCodeView> {
    const pairing = this.pairings.get(id)
    if (pairing === undefined || pairing.owner !== this.owner() || pairing.done) return { state: 'expired' }
    if (phone.length > 32) return { state: 'invalid-phone' }
    try {
      return await pairing.daemon.pairPhone(phone)
    } catch (error) {
      // The diagnostic goes to the Host log, not the reader; Settings offers the QR and a new attempt.
      this.ctx.logger('account-integrations').warn(error instanceof Error ? error.message : String(error))
      return { state: 'failed' }
    }
  }

  /**
   * Abandon a linking attempt and delete its data directory.
   * @param id - attempt identity from startWhatsAppPairing.
   */
  @Remote
  async cancelWhatsAppPairing(id: ConnectorId): Promise<void> {
    const pairing = this.pairings.get(id)
    if (pairing === undefined || pairing.owner !== this.owner()) return
    await this.endPairing(id, 'expired')
    this.pairings.delete(id)
  }

  /**
   * Start signing in a Telegram account: launch a daemon on a fresh data directory and send the login code.
   * A caller's earlier unfinished attempt is cancelled; the account is saved only after Telegram authorizes it.
   * @param phone - international number, with or without a leading `+`.
   * @returns the attempt, or the reason it could not start.
   */
  @Remote
  async startTelegramPairing(phone: string): Promise<TelegramPairingView> {
    return await this.beginTelegramPairing(async daemon => daemon.loginStart(phone))
  }

  /**
   * Start signing in a Telegram account by QR code: launch a daemon on a fresh data directory and show the
   * login code the Telegram app scans. A caller's earlier unfinished attempt is cancelled; the account is saved
   * only after Telegram authorizes it.
   * @returns the attempt, `qr` with the code to scan, or the reason it could not start.
   */
  @Remote
  async startTelegramQrPairing(): Promise<TelegramPairingView> {
    return await this.beginTelegramPairing(async daemon => daemon.loginQr())
  }

  /** Launch an attempt's daemon, run its first sign-in step, and keep polling while Telegram waits for the user. */
  private async beginTelegramPairing(first: (daemon: TelegramDaemon) => Promise<TelegramDaemonStatus>): Promise<TelegramPairingView> {
    const owner = this.owner()
    if (this.telegramEntry === undefined || await this.telegramCredentials(owner) === undefined) return { state: 'unavailable' }
    for (const [id, pairing] of this.telegramPairings) if (pairing.owner === owner) { await this.endTelegramPairing(id, 'expired'); this.telegramPairings.delete(id) }
    const signedIn = [...this.domain.table('connectors').entries()].map(([, connector]) => connector).filter(connector => connector.owner === owner && connector.provider === 'telegram')
    if (signedIn.length >= this.config.maxTelegramAccounts) return { state: 'limit' }
    const id = randomUUID() as ConnectorId
    const pairing: TelegramPairing = { owner, daemon: await this.newTelegramDaemon(owner, id), view: { id, state: 'starting' }, done: false, busy: false }
    this.telegramPairings.set(id, pairing)
    try {
      await pairing.daemon.start()
    } catch {
      // The daemon's own diagnostics are not shown; Settings offers a new attempt.
      await this.endTelegramPairing(id, 'failed')
      this.telegramPairings.delete(id)
      return { id, state: 'failed' }
    }
    const status = await first(pairing.daemon).catch(() => undefined)
    if (status === undefined) {
      await this.endTelegramPairing(id, 'failed')
      this.telegramPairings.delete(id)
      return { id, state: 'failed' }
    }
    pairing.view = telegramView(id, status)
    if (pairing.view.state === 'starting' || pairing.view.state === 'code' || pairing.view.state === 'qr' || pairing.view.state === 'password') {
      pairing.poll = setInterval(() => { void this.advanceTelegramPairing(id) }, this.config.telegramPairingPollMs)
      pairing.expiry = setTimeout(() => { void this.endTelegramPairing(id, 'expired') }, this.config.consentLifetimeMs)
    } else {
      await this.endTelegramPairing(id, pairing.view.state)
      this.telegramPairings.delete(id)
    }
    return pairing.view
  }

  /**
   * Read a sign-in attempt; a terminal state is returned once and the attempt is then forgotten.
   * @param id - attempt identity from startTelegramPairing.
   * @returns current step, or outcome.
   */
  @Remote
  async telegramPairing(id: ConnectorId): Promise<TelegramPairingView> {
    const owner = this.owner()
    const pairing = this.telegramPairings.get(id)
    if (pairing === undefined || pairing.owner !== owner) {
      return { id, state: this.domain.table('connectors').get(id)?.owner === owner ? 'connected' : 'expired' }
    }
    await this.advanceTelegramPairing(id)
    if (pairing.done) this.telegramPairings.delete(id)
    return pairing.view
  }

  /**
   * Submit the code Telegram sent to the account.
   * @param id - attempt identity from startTelegramPairing.
   * @param code - digits from the Telegram message.
   * @returns the attempt after Telegram answered.
   */
  @Remote
  async submitTelegramCode(id: ConnectorId, code: string): Promise<TelegramPairingView> {
    return await this.submitTelegramStep(id, async daemon => daemon.loginCode(code))
  }

  /**
   * Submit the account's 2FA password when Telegram asked for it.
   * @param id - attempt identity from startTelegramPairing.
   * @param password - the account password; it is passed straight to the daemon and never stored.
   * @returns the attempt after Telegram answered.
   */
  @Remote
  async submitTelegramPassword(id: ConnectorId, password: string): Promise<TelegramPairingView> {
    return await this.submitTelegramStep(id, async daemon => daemon.loginPassword(password))
  }

  /**
   * Abandon a sign-in attempt and delete its data directory.
   * @param id - attempt identity from startTelegramPairing.
   */
  @Remote
  async cancelTelegramPairing(id: ConnectorId): Promise<void> {
    const pairing = this.telegramPairings.get(id)
    if (pairing === undefined || pairing.owner !== this.owner()) return
    await this.endTelegramPairing(id, 'expired')
    this.telegramPairings.delete(id)
  }

  /** Pass one sign-in step to the attempt's daemon and report what Telegram answered. */
  private async submitTelegramStep(
    id: ConnectorId,
    step: (daemon: TelegramDaemon) => Promise<TelegramDaemonStatus>,
  ): Promise<TelegramPairingView> {
    const pairing = this.telegramPairings.get(id)
    if (pairing === undefined || pairing.owner !== this.owner() || pairing.done) return { id, state: 'expired' }
    const status = await step(pairing.daemon).catch(() => undefined)
    if (status === undefined) return pairing.view
    pairing.view = telegramView(id, status)
    await this.advanceTelegramPairing(id)
    // oxlint-disable-next-line typescript/no-unnecessary-condition -- the attempt can end while its advance is awaited.
    if (pairing.done) this.telegramPairings.delete(id)
    return pairing.view
  }

  /** Read the attempt's daemon once and save the account once Telegram has authorized it. */
  private async advanceTelegramPairing(id: ConnectorId): Promise<void> {
    const pairing = this.telegramPairings.get(id)
    if (pairing === undefined || pairing.done || pairing.busy) return
    pairing.busy = true
    try {
      const status = await pairing.daemon.status()
      // oxlint-disable-next-line typescript/no-unnecessary-condition -- the attempt can end while its daemon status is awaited.
      if (pairing.done) return
      pairing.view = telegramView(id, status)
      if (status.state === 'code' || status.state === 'qr' || status.state === 'password') return
      if (status.state === 'unlinked') {
        await this.endTelegramPairing(id, 'unlinked')
        return
      }
      if (status.state === 'failed' || status.state === 'login') {
        await this.endTelegramPairing(id, status.state === 'login' ? 'expired' : 'failed')
        return
      }
      const identity = status.identity
      if (identity === undefined || identity.id === '') {
        await this.endTelegramPairing(id, 'failed')
        return
      }
      const existing = [...this.domain.table('connectors').entries()].find(([, connector]) =>
        connector.owner === pairing.owner && connector.provider === 'telegram' && connector.telegram?.userId === identity.id)
      if (existing !== undefined && existing[1].telegram?.linked === true) {
        await pairing.daemon.logout().catch(() => {
          // The local session is deleted with the directory; the account can end it from Telegram.
        })
        await this.endTelegramPairing(id, 'duplicate')
        return
      }
      // A signed-out account is signed in again in place, and a new one gets the id derived from the account,
      // so a conversation that already uses the account's tools keeps working after it signs in again.
      const target = existing?.[0] ?? telegramConnectorId(pairing.owner, identity.id)
      const settings = { userId: identity.id, linked: true,
        ...identity.name === undefined ? {} : { name: identity.name },
        ...identity.username === undefined ? {} : { username: identity.username },
        ...identity.phone === undefined ? {} : { phone: identity.phone } }
      if (target !== id) {
        // The attempt's daemon stores its session under the attempt id; it moves to the account's directory
        // and a daemon is started there.
        await pairing.daemon.stop()
        await this.stopTelegram(target)
        const directory = this.telegramDirectory(pairing.owner, target)
        await rm(directory, { recursive: true, force: true })
        await rename(pairing.daemon.directory, directory)
      }
      await this.domain.table('connectors').put(target, {
        owner: pairing.owner, id: target, provider: 'telegram',
        name: identity.name ?? (identity.username === undefined ? identity.id : `@${identity.username}`),
        enabled: existing?.[1].enabled ?? true, telegram: settings,
      })
      if (target === id) this.superviseTelegram(id, pairing.owner, pairing.daemon, Promise.resolve(), 0)
      else {
        this.runTelegram(target, pairing.owner).catch(() => {
          // The next conversation step starts the daemon again and reports the account as unlinked if Telegram rejected the session.
        })
      }
      await this.endTelegramPairing(id, 'connected', true)
      pairing.view = { id: target, state: 'connected', account: telegramSettings(settings) }
      this.connected.add(target)
      this.invalidateSkills()
    } catch {
      // A failed status read is retried on the next poll; the expiry timer bounds the attempt.
    } finally {
      pairing.busy = false
    }
  }

  /** Finish an attempt with a terminal state, deleting its daemon and directory unless the account was saved. */
  private async endTelegramPairing(id: ConnectorId, state: TelegramPairingView['state'], saved = false): Promise<void> {
    const pairing = this.telegramPairings.get(id)
    if (pairing === undefined || pairing.done) return
    pairing.done = true
    pairing.view = { ...pairing.view, id, state }
    clearInterval(pairing.poll)
    clearTimeout(pairing.expiry)
    if (saved) return
    await pairing.daemon.stop()
    await rm(pairing.daemon.directory, { recursive: true, force: true })
  }

  /** Read the attempt's daemon once and save the number when the phone has scanned the code. */
  private async advancePairing(id: ConnectorId): Promise<void> {
    const pairing = this.pairings.get(id)
    if (pairing === undefined || pairing.done || pairing.busy) return
    pairing.busy = true
    try {
      const status = await pairing.daemon.status()
      // oxlint-disable-next-line typescript/no-unnecessary-condition -- the attempt can end while its daemon status is awaited.
      if (pairing.done) return
      switch (status.state) {
        case 'starting': return
        case 'qr':
          pairing.view = {
            id, state: 'qr',
            ...status.qr_png !== undefined ? { qr: `data:image/png;base64,${status.qr_png}` } : {},
            ...status.phone_code !== undefined ? { phoneCode: status.phone_code } : {},
          }
          return
        case 'expired':
        case 'failed':
          await this.endPairing(id, status.state)
          return
        case 'paired': {
          const phone = status.phone ?? ''
          const existing = phone === '' ? undefined : [...this.domain.table('connectors').entries()].find(([, connector]) =>
            connector.owner === pairing.owner && connector.provider === 'whatsapp' && connector.whatsapp?.phone === phone)
          // The saved number is refused only while its own session still answers; a session WhatsApp ended (a new
          // phone, the device removed on the phone) is marked unlinked by this read and linked again in place.
          const live = existing !== undefined && await this.linkedWhatsApp(existing[0], existing[1]) !== undefined
          // oxlint-disable-next-line typescript/no-unnecessary-condition -- the attempt can end while the saved number's session is read.
          if (pairing.done) return
          if (phone === '' || live) {
            await pairing.daemon.logout().catch(() => {
              // The local session is deleted with the directory; the phone can remove a device that stayed listed.
            })
            await this.endPairing(id, phone === '' ? 'failed' : 'duplicate')
            return
          }
          // An unlinked number keeps its connector id, so a conversation that already uses its tools keeps working.
          const target = existing?.[0] ?? id
          if (target !== id) {
            // The attempt's daemon stores its session under the attempt id; it moves to the number's directory and a
            // daemon is started there.
            await pairing.daemon.stop()
            await this.stopWhatsApp(target)
            const directory = this.whatsappDirectory(pairing.owner, target)
            await rm(directory, { recursive: true, force: true })
            await rename(pairing.daemon.directory, directory)
          }
          const profileName = status.name === undefined || status.name === '' ? undefined : status.name
          await this.domain.table('connectors').put(target, {
            owner: pairing.owner, id: target, provider: 'whatsapp', name: profileName ?? `+${phone}`, enabled: existing?.[1].enabled ?? true,
            whatsapp: { phone, linked: true, ...profileName !== undefined ? { profileName } : {} },
          })
          if (target === id) this.superviseWhatsApp(id, pairing.owner, pairing.daemon, Promise.resolve(), 0)
          else {
            this.runWhatsApp(target, pairing.owner).catch(() => {
              // The next conversation step starts the daemon again and reports the number as unlinked if WhatsApp rejected the session.
            })
          }
          await this.endPairing(id, 'connected', true)
          pairing.view = { id: target, state: 'connected' }
          this.connected.add(target)
          this.invalidateSkills()
          return
        }
      }
    } catch {
      // A failed status read is retried on the next poll; the expiry timer bounds the attempt.
    } finally {
      pairing.busy = false
    }
  }

  /** Finish an attempt with a terminal state, deleting its daemon and directory unless the number was saved. */
  private async endPairing(id: ConnectorId, state: WhatsAppPairingView['state'], saved = false): Promise<void> {
    const pairing = this.pairings.get(id)
    if (pairing === undefined || pairing.done) return
    pairing.done = true
    pairing.view = { id, state }
    clearInterval(pairing.poll)
    clearTimeout(pairing.expiry)
    if (saved) return
    await pairing.daemon.stop()
    await rm(pairing.daemon.directory, { recursive: true, force: true })
  }

  /** Remove the device from the WhatsApp account, then delete the daemon's data and the connector. */
  private async unlinkWhatsApp(id: ConnectorId, owner: string): Promise<void> {
    try {
      await (await this.runWhatsApp(id, owner)).logout()
    } catch {
      // Without a network the phone keeps listing the device until removed there; the local session is deleted regardless.
    }
    await this.stopWhatsApp(id)
    await this.domain.table('connectors').delete(id)
    this.connected.delete(id)
    this.invalidateSkills()
    await this.unmountConnector(id)
    await rm(this.whatsappDirectory(owner, id), { recursive: true, force: true })
  }

  /** The owner's WhatsApp numbers this Host holds a session of and may use. */
  private whatsappNumbers(owner: string): [ConnectorId, z.infer<typeof connectorSchema>][] {
    if (this.whatsappBinary === undefined) return []
    return [...this.domain.table('connectors').entries()].filter(([, connector]) =>
      connector.owner === owner && connector.provider === 'whatsapp' && connector.enabled && connector.whatsapp?.linked === true)
  }

  /** The running daemon of a linked number, or undefined when it cannot run or the phone removed the device. */
  private async linkedWhatsApp(id: ConnectorId, connector: z.infer<typeof connectorSchema>): Promise<WhatsAppDaemon | undefined> {
    if (connector.whatsapp?.linked !== true || this.whatsappBinary === undefined) return undefined
    let daemon: WhatsAppDaemon
    let state: string
    try {
      daemon = await this.runWhatsApp(id, connector.owner)
      state = (await daemon.status()).state
    } catch {
      // A daemon that cannot start or answer is retried on the next step; its tools stay unmounted meanwhile.
      return undefined
    }
    if (state === 'paired') return daemon
    await this.markWhatsAppUnlinked(id)
    return undefined
  }

  /** Re-read a running daemon so Settings shows a device the phone removed. */
  private async refreshWhatsApp(id: ConnectorId, connector: z.infer<typeof connectorSchema>): Promise<z.infer<typeof connectorSchema>> {
    const entry = this.whatsapp.get(id)
    if (entry === undefined || !entry.alive || connector.whatsapp?.linked !== true) return connector
    try {
      await entry.ready
      if ((await entry.daemon.status()).state === 'paired') return connector
    } catch {
      // A daemon that is restarting keeps its last known link state.
      return connector
    }
    await this.markWhatsAppUnlinked(id)
    return this.domain.table('connectors').get(id) ?? connector
  }

  private async markWhatsAppUnlinked(id: ConnectorId): Promise<void> {
    await this.domain.table('connectors').update(id, connector => ({ ...connector, whatsapp: connector.whatsapp === undefined ? undefined : { ...connector.whatsapp, linked: false } }))
    this.connected.delete(id)
    await this.stopWhatsApp(id)
    await this.unmountConnector(id)
    this.invalidateSkills()
  }

  /**
   * Return the number's daemon, starting it when it is not running.
   * @returns the daemon once it has bound its port.
   */
  private async runWhatsApp(id: ConnectorId, owner: string): Promise<WhatsAppDaemon> {
    const current = this.whatsapp.get(id)
    if (current?.alive === true) {
      await current.ready
      return current.daemon
    }
    clearTimeout(current?.restart)
    const daemon = this.newWhatsAppDaemon(owner, id)
    const entry = this.superviseWhatsApp(id, owner, daemon, daemon.start(), current?.failures ?? 0)
    await entry.ready
    return daemon
  }

  /** Track a daemon and restart it with backoff when it exits while its number stays enabled and linked. */
  private superviseWhatsApp(
    id: ConnectorId,
    owner: string,
    daemon: WhatsAppDaemon,
    ready: Promise<void>,
    failures: number,
  ): SupervisedWhatsApp {
    const entry: SupervisedWhatsApp = { daemon, ready, alive: true, failures, startedAt: Date.now() }
    this.whatsapp.set(id, entry)
    void daemon.exited.then(() => {
      entry.alive = false
      if (daemon.stopped || this.whatsapp.get(id) !== entry) return
      const connector = this.domain.table('connectors').get(id)
      if (connector?.enabled !== true || connector.whatsapp?.linked !== true) { this.whatsapp.delete(id); return }
      const maxDelay = this.config.whatsappMaxRestartDelayMs
      entry.failures = Date.now() - entry.startedAt >= maxDelay ? 0 : entry.failures + 1
      const delay = Math.min(this.config.whatsappRestartDelayMs * 2 ** Math.max(0, entry.failures - 1), maxDelay)
      entry.restart = setTimeout(() => {
        this.runWhatsApp(id, owner).catch(() => {
          // Startup failures do not schedule another restart; the next conversation step or Settings action retries.
        })
      }, delay)
    })
    return entry
  }

  private async stopWhatsApp(id: ConnectorId): Promise<void> {
    const entry = this.whatsapp.get(id)
    if (entry === undefined) return
    this.whatsapp.delete(id)
    clearTimeout(entry.restart)
    await entry.daemon.stop()
  }

  private newWhatsAppDaemon(owner: string, id: ConnectorId): WhatsAppDaemon {
    const binary = this.whatsappBinary
    if (binary === undefined) throw new Error('WhatsApp sign-in is not configured for this deployment')
    return new WhatsAppDaemon(binary, this.whatsappDirectory(owner, id), {
      startupTimeoutMs: this.config.whatsappStartupTimeoutMs, requestTimeoutMs: this.config.timeoutMs,
      stopGraceMs: this.config.whatsappStopGraceMs,
      pairingTrace: this.config.whatsappPairingTrace,
      // Only an owner id that is one plain path segment names a folder under the root.
      readRoots: this.config.whatsappReadRoot !== undefined && /^[A-Za-z0-9_-]{1,128}$/u.test(owner)
        ? [join(this.config.whatsappReadRoot, owner)] : [],
      onDiagnostic: (line) => { this.ctx.logger('account-integrations').warn(`whatsapp ${id.slice(0, 8)}: ${line}`) },
    }, this.ffmpegBinary)
  }

  /** Aeven-owned data directory of one number: the whatsmeow session and message cache in `store/`, sendable files in `media/`. */
  private whatsappDirectory(owner: string, id: ConnectorId): string {
    return avnHomePath('accounts', accountDirectory(owner), 'connectors', id)
  }

  /** End the account's Telegram session, then delete the daemon's data and the connector. */
  private async unlinkTelegram(id: ConnectorId, owner: string): Promise<void> {
    try {
      await (await this.runTelegram(id, owner)).logout()
    } catch {
      // Without a network the session stays listed in Telegram until it is ended there; the local session is deleted regardless.
    }
    await this.stopTelegram(id)
    await this.domain.table('connectors').delete(id)
    this.connected.delete(id)
    this.invalidateSkills()
    await this.unmountConnector(id)
    await rm(this.telegramDirectory(owner, id), { recursive: true, force: true })
  }

  /** The running daemon of a signed-in account, or undefined when it cannot run or Telegram rejected the session. */
  private async linkedTelegram(id: ConnectorId, connector: z.infer<typeof connectorSchema>): Promise<TelegramDaemon | undefined> {
    if (connector.telegram?.linked !== true || this.telegramEntry === undefined) return undefined
    let daemon: TelegramDaemon
    let state: TelegramDaemonStatus['state']
    try {
      daemon = await this.runTelegram(id, connector.owner)
      state = (await daemon.status()).state
    } catch {
      // A daemon that cannot start or answer is retried on the next step; its tools stay unmounted meanwhile.
      return undefined
    }
    if (state === 'authorized') return daemon
    await this.markTelegramUnlinked(id)
    return undefined
  }

  /** Re-read a running daemon so Settings shows a session Telegram rejected. */
  private async refreshTelegram(id: ConnectorId, connector: z.infer<typeof connectorSchema>): Promise<z.infer<typeof connectorSchema>> {
    const entry = this.telegram.get(id)
    if (entry === undefined || !entry.alive || connector.telegram?.linked !== true) return connector
    try {
      await entry.ready
      if ((await entry.daemon.status(true)).state === 'authorized') return connector
    } catch {
      // A daemon that is restarting keeps its last known link state.
      return connector
    }
    await this.markTelegramUnlinked(id)
    return this.domain.table('connectors').get(id) ?? connector
  }

  /** Re-ask Slack about a workspace's token at most once per `slackVerifyIntervalMs`, so a revoked one stops claiming to be connected. */
  private async refreshSlack(id: ConnectorId, connector: z.infer<typeof connectorSchema>): Promise<z.infer<typeof connectorSchema>> {
    if (connector.slack?.linked !== true || this.slackApplicationId === undefined) return connector
    const cached = this.slackPresence.get(id)
    if (cached !== undefined && Date.now() - cached.at < this.config.slackVerifyIntervalMs) {
      if (cached.present) return connector
      await this.markSlackUnlinked(id)
      return this.domain.table('connectors').get(id) ?? connector
    }
    let present: boolean
    try {
      const token = await this.slackAccessToken(connector.owner, connector)
      present = await probeSlackToken({ accessToken: token, timeoutMs: this.config.timeoutMs })
    } catch {
      // An unreachable Slack keeps the row's last known state; the next read asks again.
      return connector
    }
    this.slackPresence.set(id, { at: Date.now(), present })
    if (present) return connector
    await this.markSlackUnlinked(id)
    return this.domain.table('connectors').get(id) ?? connector
  }

  private async markTelegramUnlinked(id: ConnectorId): Promise<void> {
    await this.domain.table('connectors').update(id, connector => ({ ...connector, telegram: connector.telegram === undefined ? undefined : { ...connector.telegram, linked: false } }))
    this.connected.delete(id)
    await this.stopTelegram(id)
    await this.unmountConnector(id)
    this.invalidateSkills()
  }

  /**
   * Return the account's daemon, starting it when it is not running.
   * @returns the daemon once it has bound its port.
   */
  private async runTelegram(id: ConnectorId, owner: string): Promise<TelegramDaemon> {
    const current = this.telegram.get(id)
    if (current?.alive === true) {
      await current.ready
      return current.daemon
    }
    clearTimeout(current?.restart)
    const daemon = await this.newTelegramDaemon(owner, id)
    const entry = this.superviseTelegram(id, owner, daemon, daemon.start(), current?.failures ?? 0)
    await entry.ready
    return daemon
  }

  /** Track a daemon and restart it with backoff when it exits while its account stays enabled and signed in. */
  private superviseTelegram(
    id: ConnectorId,
    owner: string,
    daemon: TelegramDaemon,
    ready: Promise<void>,
    failures: number,
  ): SupervisedTelegram {
    const entry: SupervisedTelegram = { daemon, ready, alive: true, failures, startedAt: Date.now() }
    this.telegram.set(id, entry)
    void daemon.exited.then(() => {
      entry.alive = false
      if (daemon.stopped || this.telegram.get(id) !== entry) return
      const connector = this.domain.table('connectors').get(id)
      if (connector?.enabled !== true || connector.telegram?.linked !== true) { this.telegram.delete(id); return }
      const maxDelay = this.config.telegramMaxRestartDelayMs
      entry.failures = Date.now() - entry.startedAt >= maxDelay ? 0 : entry.failures + 1
      const delay = Math.min(this.config.telegramRestartDelayMs * 2 ** Math.max(0, entry.failures - 1), maxDelay)
      entry.restart = setTimeout(() => {
        this.runTelegram(id, owner).catch(() => {
          // Startup failures do not schedule another restart; the next conversation step or Settings action retries.
        })
      }, delay)
    })
    return entry
  }

  private async stopTelegram(id: ConnectorId): Promise<void> {
    const entry = this.telegram.get(id)
    if (entry === undefined) return
    this.telegram.delete(id)
    clearTimeout(entry.restart)
    await entry.daemon.stop()
  }

  private async newTelegramDaemon(owner: string, id: ConnectorId): Promise<TelegramDaemon> {
    const credentials = await this.telegramCredentials(owner)
    if (credentials === undefined) throw new Error('Telegram application credentials are unavailable until the account owner signs in')
    const entry = this.telegramEntry
    if (entry === undefined) throw new Error('Telegram sign-in is not configured for this deployment')
    const root = this.config.telegramReadRoot
    // An owner id that is not a plain folder name gets no daemon at all rather than one that reaches outside the root.
    if (root !== undefined && !/^[A-Za-z0-9_-]{1,128}$/u.test(owner)) throw new Error('Telegram is not available to this account on this host')
    return new TelegramDaemon(entry, this.telegramDirectory(owner, id), credentials, {
      startupTimeoutMs: this.config.telegramStartupTimeoutMs, requestTimeoutMs: this.config.timeoutMs,
      stopGraceMs: this.config.telegramStopGraceMs,
      readRoots: root === undefined ? [] : [join(root, owner)],
    })
  }

  /** Aeven-owned data directory of one account: the session string, its identity cache, and downloads. */
  private telegramDirectory(owner: string, id: ConnectorId): string {
    return avnHomePath('accounts', accountDirectory(owner), 'connectors', id)
  }

  /**
   * The deployment's Telegram application identifiers, read from the Aeven API with a signed-in
   * user's session and cached in the credential provider, so accounts already linked start at
   * boot before anyone signs in.
   * @param owner - a signed-in user whose session may fetch them when no copy is cached.
   * @returns the identifiers, or undefined when none is cached and none can be fetched.
   */
  private async telegramCredentials(owner?: string): Promise<TelegramCredentials | undefined> {
    const cached = await this.ctx.credentials.readRecord(telegramAppKey).catch(() => undefined)
    const parsed = cached?.kind === 'grant' ? z.object({ apiId: z.string().min(1), apiHash: z.string().min(1) }).safeParse(cached.payload) : undefined
    if (parsed?.success === true) return parsed.data
    if (owner === undefined || this.broker === undefined) return undefined
    const app = await this.broker.telegramApp(owner).catch(() => undefined)
    if (app === undefined) return undefined
    await this.ctx.credentials.modifyRecord(telegramAppKey, () => Promise.resolve({ kind: 'grant', payload: app }))
    return app
  }

  /** Discord permissions the install link asks for: the curated surface, or the administration set when it is served. */
  private discordPermissions(): string {
    if (this.config.discordPermissions !== undefined) return this.config.discordPermissions
    return this.config.discordAdminTools ? DISCORD_ADMIN_PERMISSIONS : DISCORD_CURATED_PERMISSIONS
  }

  /** Guild rows one account has installed. */
  private discordGuilds(owner: string): [ConnectorId, z.infer<typeof connectorSchema>][] {
    return [...this.domain.table('connectors').entries()].filter(([, connector]) => connector.owner === owner && connector.provider === 'discord')
  }

  /**
   * Record one guild the Aeven API reports the user installed the Aeven bot into. The API spent
   * the code and confirmed the bot's membership; a guild beyond the account's limit is removed again.
   * @param consent - the account-bound consent this install belongs to.
   * @param result - the guild, installer, and bot the API recorded.
   */
  private async recordDiscordInstall(consent: PendingConsent, result: NonNullable<ConsentStatus['result']>): Promise<void> {
    if (result.guild === undefined || result.botUserId === undefined || result.applicationId === undefined) throw new Error('Discord reported no guild for this installation')
    const guild: DiscordGuild = {
      id: result.guild.id, name: result.guild.name, ...result.guild.icon === undefined ? {} : { icon: result.guild.icon },
    }
    const existing = this.discordGuilds(consent.owner).find(([, connector]) => connector.discord?.guildId === guild.id)
    if (existing === undefined && this.discordGuilds(consent.owner).length >= this.config.maxDiscordGuilds) {
      await this.broker?.removeDiscord(consent.owner, guild.id)
      throw new Error('Discord server limit reached')
    }
    // One row per guild: adding a server the account already connected refreshes that row instead of duplicating it.
    const id = existing?.[0] ?? discordConnectorId(consent.owner, guild.id)
    const icon = discordGuildIcon(guild)
    await this.domain.table('connectors').put(id, {
      owner: consent.owner, id, provider: 'discord', name: guild.name, enabled: existing?.[1].enabled ?? true,
      discord: {
        applicationId: result.applicationId, botUserId: result.botUserId, guildId: guild.id, guildName: guild.name, linked: true,
        ...icon === undefined ? {} : { icon },
        ...result.installer === undefined ? {} : { installedById: result.installer.id, installedByName: result.installer.name },
      },
    })
    this.discordPresence.set(id, { at: Date.now(), present: true })
    this.connected.add(id)
    this.invalidateSkills()
  }

  /**
   * Read one guild's membership, remembering the verdict for the configured interval.
   * @param id - Discord connector.
   * @param connector - its stored row.
   * @returns true while the Aeven bot is still a member of the guild.
   */
  private async discordPresent(id: ConnectorId, connector: z.infer<typeof connectorSchema>): Promise<boolean> {
    const guildId = connector.discord?.guildId
    if (guildId === undefined || connector.discord?.linked !== true) return false
    const cached = this.discordPresence.get(id)
    if (cached !== undefined && Date.now() - cached.at < this.config.discordVerifyIntervalMs) return cached.present
    if (this.broker === undefined) return cached?.present ?? false
    let guild: DiscordGuild | undefined
    try {
      guild = await this.broker.discordGuild(connector.owner, guildId)
    } catch {
      // A lookup that failed for any reason other than membership keeps the last known verdict;
      // the next step asks Discord again.
      return cached?.present ?? true
    }
    const present = guild !== undefined
    this.discordPresence.set(id, { at: Date.now(), present })
    if (guild === undefined) return false
    // The server may have been renamed or given another icon since the install.
    const icon = discordGuildIcon(guild)
    if (guild.name !== connector.discord.guildName || icon !== connector.discord.icon) {
      await this.domain.table('connectors').update(id, row => ({
        ...row, name: guild.name,
        discord: row.discord === undefined ? undefined : { ...row.discord, guildName: guild.name, ...icon === undefined ? {} : { icon } },
      }))
    }
    return present
  }

  /** Mark one guild connection as no longer installed: the bot is not a member anymore. */
  private async markDiscordUnlinked(id: ConnectorId): Promise<void> {
    await this.domain.table('connectors').update(id, connector => ({
      ...connector, discord: connector.discord === undefined ? undefined : { ...connector.discord, linked: false },
    }))
    this.discordPresence.delete(id)
    this.connected.delete(id)
    await this.unmountConnector(id)
    this.invalidateSkills()
  }

  /**
   * Remove the user's installation at the Aeven API, which takes the bot out of the guild once no user
   * has it installed there, then delete the row.
   */
  private async uninstallDiscord(id: ConnectorId): Promise<void> {
    const connector = this.domain.table('connectors').get(id)
    const guildId = connector?.discord?.guildId
    if (guildId !== undefined && connector !== undefined && this.broker !== undefined) {
      await this.broker.removeDiscord(connector.owner, guildId)
    }
    await this.domain.table('connectors').delete(id)
    this.discordPresence.delete(id)
    this.connected.delete(id)
    this.invalidateSkills()
    await this.unmountConnector(id)
  }

  /**
   * The stdio server configuration of one guild connector: one child process serving that guild alone.
   * @param connector - the guild row.
   * @param session - the owner's current Aeven access token, which the API's Discord proxy authenticates.
   * @returns the child's command and environment, or undefined when this Host cannot serve Discord.
   */
  /**
   * The stdio server one Shopify store runs: the store, its short-lived Admin API token, and the
   * deployment's API version and result budget.
   * @param connector - the store's row.
   * @param token - the current access token from the Aeven API.
   * @returns the launch, or undefined when the row names no store or the server is not installed.
   */
  private shopifyServer(
    connector: z.infer<typeof connectorSchema>, token: string,
  ): { command: string; args: string[]; env: Record<string, string> } | undefined {
    const shop = connector.shopify?.shop
    if (shop === undefined || this.shopifyEntry === undefined) return undefined
    return {
      command: process.execPath,
      args: [this.shopifyEntry],
      env: {
        SHOPIFY_SHOP: shop,
        SHOPIFY_ACCESS_TOKEN: token,
        SHOPIFY_API_VERSION: this.config.shopifyApiVersion,
        SHOPIFY_MAX_RESULT_BYTES: String(this.config.shopifyMaxResultBytes),
        SHOPIFY_REQUEST_TIMEOUT_MS: String(this.config.timeoutMs),
      },
    }
  }

  /**
   * The stdio server one Squarespace site runs: its short-lived access token, the deployment's
   * budgets, and the owner's own folder as the only place images upload from when `squarespaceReadRoot` is set.
   * @param connector - the site's row.
   * @param token - the current access token from the Aeven API.
   * @returns the launch, or undefined when the server is not installed or the owner has no folder of their own.
   */
  private squarespaceServer(
    connector: z.infer<typeof connectorSchema>, token: string,
  ): { command: string; args: string[]; env: Record<string, string> } | undefined {
    if (this.squarespaceEntry === undefined) return undefined
    const root = this.config.squarespaceReadRoot
    // An owner id that is not a plain folder name gets no upload folder at all rather than a path outside the root.
    if (root !== undefined && !/^[A-Za-z0-9_-]{1,128}$/u.test(connector.owner)) return undefined
    return {
      command: process.execPath,
      args: [this.squarespaceEntry],
      env: {
        SQUARESPACE_ACCESS_TOKEN: token,
        SQUARESPACE_MAX_RESULT_BYTES: String(this.config.squarespaceMaxResultBytes),
        SQUARESPACE_REQUEST_TIMEOUT_MS: String(this.config.timeoutMs),
        SQUARESPACE_MAX_UPLOAD_BYTES: String(this.config.squarespaceMaxUploadBytes),
        ...root === undefined ? {} : { SQUARESPACE_READ_ROOTS: join(root, connector.owner) },
      },
    }
  }

  /**
   * The stdio server one Ghost site runs: the site, its Admin API key, the deployment's API version
   * and budgets, and the owner's own folder as the only place images upload from when `ghostReadRoot` is set.
   * @param connector - the site's row.
   * @param adminKey - the site's Admin API key from the credential provider.
   * @returns the launch, or undefined when the row names no site or the server is not installed.
   */
  private ghostServer(
    connector: z.infer<typeof connectorSchema>, adminKey: string,
  ): { command: string; args: string[]; env: Record<string, string> } | undefined {
    const url = connector.ghost?.url
    if (url === undefined || this.ghostEntry === undefined) return undefined
    // An owner id that is not a plain folder name gets no upload folder at all rather than a path outside the root.
    if (this.config.ghostReadRoot !== undefined && !/^[A-Za-z0-9_-]{1,128}$/u.test(connector.owner)) return undefined
    return {
      command: process.execPath,
      args: [this.ghostEntry],
      env: {
        GHOST_URL: url,
        GHOST_ADMIN_API_KEY: adminKey,
        GHOST_API_VERSION: this.config.ghostApiVersion,
        GHOST_MAX_RESULT_BYTES: String(this.config.ghostMaxResultBytes),
        GHOST_REQUEST_TIMEOUT_MS: String(this.config.timeoutMs),
        GHOST_MAX_UPLOAD_BYTES: String(this.config.ghostMaxUploadBytes),
        ...this.config.ghostReadRoot === undefined ? {} : { GHOST_READ_ROOTS: join(this.config.ghostReadRoot, connector.owner) },
      },
    }
  }

  /**
   * The stdio server one Discord guild runs: the Aeven API's Discord proxy, the owner's session, the guild, the
   * upload cap, and the owner's own folder as the only place files upload from when `discordReadRoot` is set.
   * @param connector - the guild's row.
   * @param session - the owner's current Aeven session.
   * @returns the launch, or undefined when the row names no guild, the server is not installed, no Aeven API is
   * configured, or the owner has no folder of their own.
   */
  private discordServer(connector: z.infer<typeof connectorSchema>, session: string): {
    command: string
    args: string[]
    env: Record<string, string>
  } | undefined {
    const discord = connector.discord
    if (discord === undefined || this.discordEntry === undefined || this.broker === undefined) return undefined
    // An owner id that is not a plain folder name gets no upload folder at all rather than a path outside the root.
    if (this.config.discordReadRoot !== undefined && !/^[A-Za-z0-9_-]{1,128}$/u.test(connector.owner)) return undefined
    return {
      command: process.execPath,
      args: [this.discordEntry],
      // The bot token stays on the Aeven API: the child calls the API's Discord proxy as the
      // owner, which acts as the bot only inside guilds that owner installed it into.
      env: {
        DISCORD_API_BASE: this.broker.discordApiBase(discord.guildId),
        DISCORD_AUTHORIZATION: `Bearer ${session}`,
        DISCORD_GUILD_ID: discord.guildId,
        DISCORD_GUILD_NAME: discord.guildName,
        DISCORD_MAX_FILE_BYTES: String(this.config.discordMaxUploadBytes),
        ...this.config.discordAdminTools ? { DISCORD_ADMIN_TOOLS: '1' } : {},
        ...this.config.discordReadRoot === undefined ? {} : { DISCORD_READ_ROOTS: join(this.config.discordReadRoot, connector.owner) },
      },
    }
  }

  /**
   * Start one Slack workspace login: bind the callback, hand Settings the consent URL, and store
   * the row when the reader finishes in the browser.
   *
   * The login runs on this Host with a public client, so the token never passes through the Aeven
   * API, and the row is written only after Slack confirms which workspace and account it belongs to.
   * @param owner - signed-in account connecting the workspace.
   * @returns the consent URL to open.
   * @throws when Slack is unconfigured, the account is at its limit, or the callback port is taken.
   */
  private async authorizeSlack(owner: string): Promise<ConnectorAuthorization> {
    const clientId = this.slackApplicationId
    if (clientId === undefined) throw new Error('provider sign-in is not configured for this deployment')
    if (this.slackWorkspaces(owner).length >= this.config.maxSlackWorkspaces) throw new Error('workspace limit reached')
    for (const [id, pending] of this.slackLogins) if (pending.owner === owner) { pending.cancel(); this.slackLogins.delete(id) }
    this.consentFailures.delete(`${owner}\0slack`)
    const scopes = this.slackScopes()
    let login: SlackLogin
    const relay = this.slackRelay()
    try {
      login = await startSlackLogin({
        clientId, port: this.config.slackCallbackPort, scopes, timeoutMs: this.config.consentLifetimeMs,
        ...relay === undefined ? {} : { relay },
      })
    } catch (error) {
      // A blocked port is the deployment's own configuration, and Settings has to say so rather than report a failed sign-in.
      throw new Error(error instanceof SlackLoginError && error.reason === 'port'
        ? `the Slack callback port ${this.config.slackCallbackPort} is already in use on this computer`
        : 'Slack sign-in could not start; try again')
    }
    const id = randomUUID() as ConnectorId
    const completion = login.completion
      .then(async ({ token, workspace }) => {
        await this.recordSlackWorkspace(owner, workspace, token)
        this.consentFailures.delete(`${owner}\0slack`)
      })
      .catch((error: unknown) => {
        this.consentFailures.set(`${owner}\0slack`, { authorizationFailure: error instanceof SlackLoginError && error.reason === 'approval' ? 'admin-consent-required' : 'failed' })
        // Settings re-lists on the skills change event, which is how it shows the failure.
        this.invalidateSkills()
        this.ctx.logger('account-integrations').warn(`Slack sign-in was not completed: ${error instanceof Error ? error.message : String(error)}`)
      })
      .finally(() => {
        if (this.slackLogins.get(id)?.completion === completion) this.slackLogins.delete(id)
      })
    this.slackLogins.set(id, { owner, cancel: login.cancel, completion })
    return { url: login.url }
  }

  /**
   * This Host's public Slack callback route as a login relay, when the deployment configures one.
   * @returns the relay, or undefined for a Host that receives the redirect on its loopback port.
   */
  private slackRelay(): SlackCallbackRelay | undefined {
    const redirectUri = this.config.slackRedirectUrl
    if (redirectUri === undefined) return undefined
    return {
      redirectUri,
      await: (state, signal) => {
        let settle!: (code: string) => void
        let fail!: (error: Error) => void
        const code = new Promise<string>((resolve, reject) => { settle = resolve; fail = reject })
        const abort = (): void => { this.slackRedirects.delete(state); fail(signal.reason instanceof Error ? signal.reason : new SlackLoginError('cancelled', 'sign-in was cancelled')) }
        signal.addEventListener('abort', abort, { once: true })
        this.slackRedirects.set(state, { settle, fail })
        return { code, close: () => { signal.removeEventListener('abort', abort); this.slackRedirects.delete(state) } }
      },
    }
  }

  /**
   * Answer one Slack redirect on the public callback route and hand its code to the login that sent its state.
   * @param target - the request target, carrying Slack's query.
   * @param response - the browser's response.
   */
  private answerSlackRedirect(target: string, response: ServerResponse): void {
    const query = new URL(target, 'https://callback.invalid').searchParams
    const state = query.get('state') ?? ''
    const pending = this.slackRedirects.get(state)
    if (pending === undefined) {
      const page = slackUnknownCallback()
      response.writeHead(page.status, { 'Content-Type': 'text/html; charset=utf-8' }).end(page.html)
      return
    }
    this.slackRedirects.delete(state)
    const result = slackCallbackResult(query, state)
    response.writeHead(result.status, { 'Content-Type': 'text/html; charset=utf-8' }).end(result.html)
    if (result.code === undefined) pending.fail(result.error)
    else pending.settle(result.code)
  }

  /**
   * The deployment's Slack application client id. It is public — Slack's PKCE client is a public
   * client — and an empty value is a deployment that has not registered one.
   */
  private get slackApplicationId(): string | undefined {
    const clientId = this.config.slackClientId?.trim()
    return clientId === undefined || clientId === '' ? undefined : clientId
  }

  /** User scopes one login asks for: the workspace surface, plus direct messages only where the deployment serves them. */
  private slackScopes(): readonly string[] {
    return this.config.slackDirectMessages ? [...SLACK_WORKSPACE_SCOPES, ...SLACK_DIRECT_MESSAGE_SCOPES] : SLACK_WORKSPACE_SCOPES
  }

  /** Workspace rows one account has connected. */
  private slackWorkspaces(owner: string): [ConnectorId, z.infer<typeof connectorSchema>][] {
    return [...this.domain.table('connectors').entries()].filter(([, connector]) => connector.owner === owner && connector.provider === 'slack')
  }

  /**
   * Store one connected workspace under the id its team id derives, replacing any row this account
   * already had for it, and revoke the grant a row over the account's limit would have added.
   * @param owner - the account that consented.
   * @param workspace - the team and account Slack reported.
   * @param token - the user token and refresh credential the login obtained.
   */
  private async recordSlackWorkspace(owner: string, workspace: SlackWorkspace, token: SlackToken): Promise<void> {
    const id = slackConnectorId(owner, workspace.teamId)
    const existing = this.slackWorkspaces(owner).some(([, connector]) => connector.slack?.teamId === workspace.teamId)
    if (!existing && this.slackWorkspaces(owner).length >= this.config.maxSlackWorkspaces) {
      await revokeSlackToken({ accessToken: token.accessToken, timeoutMs: this.config.timeoutMs }).catch(() => undefined)
      throw new Error('workspace limit reached')
    }
    // The workspace is kept only if Slack's MCP server accepts the token it just issued, as the
    // other connectors verify their provider before a row is written.
    try {
      await this.verifyMcp(SLACK_MCP_ENDPOINT, token.accessToken)
    } catch {
      await revokeSlackToken({ accessToken: token.accessToken, timeoutMs: this.config.timeoutMs }).catch(() => undefined)
      throw new Error('Slack did not accept this workspace; ask an administrator to approve the Æven app, then connect it again')
    }
    await this.ctx.credentials.modifyRecord(connectorCredential(owner, id), () => Promise.resolve({ kind: 'grant', payload: token }))
    await this.domain.table('connectors').put(id, {
      owner, id, provider: 'slack', name: workspace.teamName, endpoint: SLACK_MCP_ENDPOINT, enabled: true,
      slack: {
        teamId: workspace.teamId, teamName: workspace.teamName, userId: workspace.userId, userName: workspace.userName,
        scopes: [...token.scopes], linked: true,
        ...workspace.domain === undefined ? {} : { domain: workspace.domain },
      },
    })
    this.connected.add(id)
    this.invalidateSkills()
  }

  /**
   * The user token one workspace row presents, refreshed when Slack issued a rotating token.
   * @param owner - the account the credential belongs to.
   * @param connector - the workspace row.
   * @returns the access token.
   * @throws when the stored consent is gone, which also marks the row for reconnecting.
   */
  private async slackAccessToken(owner: string, connector: z.infer<typeof connectorSchema>): Promise<string> {
    const record = await this.ctx.credentials.readRecord(connectorCredential(owner, connector.id))
    const token = record?.kind === 'grant' ? slackTokenSchema.safeParse(record.payload) : undefined
    if (token?.success !== true) throw new Error('the Slack workspace has no stored token; connect it again in Settings')
    const stored = token.data
    if (stored.expiresAt === undefined || stored.expiresAt - TOKEN_MARGIN_MS > Date.now()) return stored.accessToken
    if (stored.refreshToken === undefined) {
      await this.markSlackUnlinked(connector.id)
      throw new Error('the Slack token expired; connect the workspace again in Settings')
    }
    const clientId = this.slackApplicationId
    if (clientId === undefined) throw new Error('Slack sign-in is not configured for this deployment')
    try {
      const refreshed = await refreshSlackToken({ clientId, refreshToken: stored.refreshToken, timeoutMs: this.config.timeoutMs })
      const bundle: SlackToken = { ...refreshed, scopes: refreshed.scopes.length === 0 ? stored.scopes : refreshed.scopes }
      await this.ctx.credentials.modifyRecord(connectorCredential(owner, connector.id), () => Promise.resolve({ kind: 'grant', payload: bundle }))
      return bundle.accessToken
    } catch (error) {
      if (!isSlackConsentFailure(error)) throw error
      await this.markSlackUnlinked(connector.id)
      throw new Error('the Slack workspace has to be connected again in Settings')
    }
  }

  /** Mark one workspace as needing to be connected again and drop its mounted tools. */
  private async markSlackUnlinked(id: ConnectorId): Promise<void> {
    await this.domain.table('connectors').update(id, connector => ({ ...connector, slack: connector.slack === undefined ? undefined : { ...connector.slack, linked: false } }))
    this.connected.delete(id)
    await this.unmountConnector(id)
    this.invalidateSkills()
  }

  /** Stop every login in flight and delete the rows they left, which is what disconnecting a workspace does. */
  private async uninstallSlack(id: ConnectorId): Promise<void> {
    const connector = this.domain.table('connectors').get(id)
    const pending = this.slackLogins.get(id)
    if (pending !== undefined) {
      this.slackLogins.delete(id)
      pending.cancel()
    }
    const record = connector === undefined ? undefined : await this.ctx.credentials.readRecord(connectorCredential(connector.owner, id))
    const token = record?.kind === 'grant' ? slackTokenSchema.safeParse(record.payload) : undefined
    if (token?.success === true) {
      await revokeSlackToken({ accessToken: token.data.accessToken, timeoutMs: this.config.timeoutMs }).catch((error: unknown) => {
        // Slack refusing the revocation leaves the local row gone all the same: the reader asked for the connection to end.
        this.ctx.logger('account-integrations').warn(`Slack token revocation was refused: ${error instanceof Error ? error.message : String(error)}`)
      })
    }
    if (connector !== undefined) await this.ctx.credentials.deleteRecord(connectorCredential(connector.owner, id))
    await this.domain.table('connectors').delete(id)
    this.connected.delete(id)
    this.invalidateSkills()
    await this.unmountConnector(id)
  }

  private skillConnectorAvailable(name: string, owner: string | undefined): boolean {
    const provider = (Object.keys(connectorSkills) as ConnectorProvider[]).find(provider => connectorSkills[provider].includes(name))
    if (provider === undefined) return true
    return owner !== undefined && [...this.domain.table('connectors').entries()].some(([id, connector]) =>
      connector.owner === owner && connector.provider === provider && connector.enabled && this.connected.has(id))
  }

  /**
   * The token of an account's enabled, signed-in GitHub connector.
   * @param owner - the account whose command makes the Git request.
   * @param host - the Git host of that request.
   * @returns the token, or undefined for another host or an account without a usable GitHub connector.
   */
  private async gitHubToken(owner: string, host: string): Promise<string | undefined> {
    if (host !== 'github.com') return undefined
    for (const [, connector] of this.domain.table('connectors').entries()) {
      if (connector.owner !== owner || connector.provider !== 'github' || !connector.enabled || !await this.isConnected(connector)) continue
      const token = await this.accessToken(owner, connector)
      if (token !== '') return token
    }
    return undefined
  }

  private async isConnected(connector: z.infer<typeof connectorSchema>): Promise<boolean> {
    // The whatsmeow session lives in the daemon's store directory, not in the credential provider.
    if (connector.provider === 'whatsapp') return connector.whatsapp?.linked === true && this.whatsappBinary !== undefined
    // The teleproto session string lives in the daemon's directory, and the deployment's
    // application identifiers come from the Aeven API rather than from the row.
    if (connector.provider === 'telegram') return connector.telegram?.linked === true && this.telegramEntry !== undefined
    // A Discord guild is installed through the Aeven API, which holds the bot token: the row records
    // the guild, so there is no per-connector credential record.
    if (connector.provider === 'discord') {
      return connector.discord?.linked === true && this.discordEntry !== undefined && this.broker !== undefined
    }
    // A Slack workspace holds its own user token in the credential provider, so nothing on the API is involved.
    if (connector.provider === 'slack') {
      return connector.slack?.linked === true && this.slackApplicationId !== undefined
        && connector.endpoint === SLACK_MCP_ENDPOINT
        && (await this.ctx.credentials.readRecord(connectorCredential(connector.owner, connector.id)))?.kind === 'grant'
    }
    // An OAuth grant lives on the Aeven API; the row keeps the granted scopes and whether it expired.
    if (connector.grant !== undefined) {
      const grant = connector.grant
      if (grant.expired === true || this.broker === undefined) return false
      const google = googleService(connector.provider)
      const microsoft = microsoftService(connector.provider)
      if (microsoft !== undefined) return connector.microsoft !== undefined && connector.endpoint === microsoft.endpoint
        && microsoft.scopes.every(scope => grant.scopes.some(granted => granted.replace('https://graph.microsoft.com/', '') === scope))
      return google === undefined || (connector.endpoint === google.endpoint && grant.scopes.includes(google.scopes[0]))
    }
    const record = await this.ctx.credentials.readRecord(connectorCredential(connector.owner, connector.id))
    if (connector.provider === 'email') {
      return connector.authFailed !== true && record?.kind === 'grant' && emailSecretSchema.safeParse(record.payload).success
    }
    // A Ghost site's Admin API key is its grant; the row names the site the key belongs to.
    if (connector.provider === 'ghost') return connector.ghost !== undefined && this.ghostEntry !== undefined && record?.kind === 'api-key' && record.key !== undefined
    // A custom MCP server or a GitHub personal access token; any other row predates the broker and must reconnect.
    return record?.kind === 'api-key'
  }

  private async unmountConnector(id: ConnectorId): Promise<void> {
    for (const mount of this.mounts.values()) {
      const connection = mount.connections.get(id)
      if (connection === undefined) continue
      await connection.fiber.dispose()
      mount.connections.delete(id)
    }
  }

  private owner(): string {
    const user = this.ctx.identityUsers.actingUser()
    if (user === undefined) throw new Error('sign in to manage personal skills and connectors')
    return user.id
  }

  /**
   * Read the timed events of one owner's enabled Google Calendar and Outlook Calendar connectors inside a window. A
   * connector whose read fails is logged and left out, so one expired account does not hide the others.
   * @param owner - the account.
   * @param from - inclusive ISO start of the window.
   * @param to - exclusive ISO end of the window.
   * @param signal - aborts the reads; each read also stops after `timeoutMs`.
   * @returns the events of every calendar that could be read.
   */
  private async calendarEvents(owner: string, from: string, to: string, signal: AbortSignal): Promise<CalendarEvent[]> {
    const events: CalendarEvent[] = []
    for (const [, connector] of this.domain.table('connectors').entries()) {
      if (connector.owner !== owner || !connector.enabled || connector.grant?.expired === true) continue
      if (connector.provider !== 'google-calendar' && connector.provider !== 'outlook-calendar' && connector.provider !== 'microsoft-365') continue
      try {
        const token = await this.accessToken(owner, connector)
        const bounded = AbortSignal.any([signal, AbortSignal.timeout(this.config.timeoutMs)])
        events.push(...await (connector.provider === 'google-calendar' ? readGoogleEvents : readGraphEvents)(token, from, to, bounded))
      } catch (error) {
        if (!signal.aborted) this.ctx.logger('account-integrations').warn(`reading ${connector.name} for calendar triggers failed: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    return events
  }

  /**
   * The bearer one connector presents: a stored personal access token, or a short-lived access
   * token the Aeven API issues for its OAuth grant, reused until shortly before it expires.
   * @param owner - the connector's owner, whose session the API authenticates.
   * @param connector - the connector row.
   * @returns the bearer token; empty for a custom MCP server without one.
   * @throws when the grant expired at the provider, which also marks the row for reconnection.
   */
  private async accessToken(owner: string, connector: z.infer<typeof connectorSchema>): Promise<string> {
    // A Slack workspace's own user token, refreshed here; no API grant is involved.
    if (connector.provider === 'slack') return this.slackAccessToken(owner, connector)
    // A server the Aeven API forwards takes the user's own Aeven token; the API adds Æven's key.
    if (isProxiedMcp(connector.provider)) {
      if (this.broker === undefined) throw new Error('connector sign-in is not configured for this deployment')
      return this.broker.session(owner)
    }
    if (connector.grant === undefined) {
      const record = await this.ctx.credentials.readRecord(connectorCredential(owner, connector.id))
      if (record?.kind !== 'api-key') throw new Error('connector credential is missing; reconnect in Settings')
      return record.key ?? ''
    }
    const cached = this.issuedTokens.get(connector.id)
    const cachedIsFresh = cached !== undefined
      && (cached.expiresAt === undefined || cached.expiresAt - TOKEN_MARGIN_MS > Date.now())
    if (cachedIsFresh) return cached.accessToken
    if (this.broker === undefined) throw new Error('connector sign-in is not configured for this deployment')
    let issued: IssuedToken
    try {
      issued = await this.broker.token(owner, connector.id)
    } catch (error) {
      if (error instanceof BrokerError && (error.reason === 'reauthorize' || error.reason === 'not-connected')) {
        await this.domain.table('connectors').update(connector.id, row => row.grant === undefined ? row : { ...row, grant: { ...row.grant, expired: true } })
        this.connected.delete(connector.id)
        this.invalidateSkills()
        throw new Error('connector authorization expired; reconnect in Settings')
      }
      throw error
    }
    this.issuedTokens.set(connector.id, issued)
    return issued.accessToken
  }

  /**
   * Turn the caller's consents the Aeven API completed into connectors. A consent still
   * pending stays; an expired or failed one is dropped.
   * @param owner - the signed-in user whose consents are settled.
   */
  private async settleConsents(owner: string): Promise<void> {
    if (this.broker === undefined) return
    const broker = this.broker
    await Promise.all([...this.consents].filter(([, consent]) => consent.owner === owner && consent.completion === undefined)
      .map(async ([state, consent]) => {
        let status: ConsentStatus
        try {
          status = await broker.status(owner, state)
        } catch (error) {
          // An unreachable API leaves the consent for the next read; a consent the API no longer knows is gone.
          if (error instanceof BrokerError && error.reason === 'not-connected') this.consents.delete(state)
          return
        }
        if (status.status === 'pending') {
          if (consent.expiresAt <= Date.now()) this.consents.delete(state)
          return
        }
        // The background watch and a Settings read can both reach a completed consent; the first one completes it.
        if (consent.completion !== undefined) {
          await consent.completion
          return
        }
        // A failure changes no skill, but the skills change event is what makes Settings re-list and show it.
        if (status.status === 'failed' || status.result === undefined) {
          this.consentFailures.set(`${owner}\0${consent.provider}`, {
            authorizationFailure: status.error === 'admin-consent-required' ? 'admin-consent-required' : 'failed',
            ...status.adminConsentUrl === undefined ? {} : { adminConsentUrl: status.adminConsentUrl },
          })
          this.consents.delete(state)
          this.invalidateSkills()
          return
        }
        const result = status.result
        consent.completion = this.completeConsent(state, consent, result).catch((error: unknown) => {
          this.consentFailures.set(`${owner}\0${consent.provider}`, { authorizationFailure: 'failed' })
          this.invalidateSkills()
          this.ctx.logger('account-integrations').warn(`connector ${consent.provider} sign-in was not completed: ${error instanceof Error ? error.message : String(error)}`)
        }).finally(() => {
          if (this.consents.get(state) === consent) this.consents.delete(state)
        })
        await consent.completion
      }))
  }

  /**
   * Verify a completed consent's access and store its connector row.
   * @param state - the consent's state value, re-checked so a cancelled consent writes nothing.
   * @param consent - the account-bound consent.
   * @param result - what the Aeven API recorded.
   */
  private async completeConsent(state: string, consent: PendingConsent, result: NonNullable<ConsentStatus['result']>): Promise<void> {
    if (consent.provider === 'discord') {
      await this.recordDiscordInstall(consent, result)
      return
    }
    const broker = this.broker
    if (broker === undefined) throw new Error('connector sign-in is not configured for this deployment')
    const google = googleService(consent.provider)
    const microsoft = microsoftService(consent.provider)
    if (consent.provider === 'salesforce' && result.salesforce === undefined) throw new Error('Salesforce org metadata is missing')
    if (consent.provider === 'shopify' && result.shop === undefined) throw new Error('Shopify store metadata is missing')
    if ((consent.provider === 'azure-devops' || consent.provider === 'oracle') && consent.endpoint === undefined) throw new Error('the MCP server address is missing')
    const endpointUrl = google?.endpoint ?? microsoft?.endpoint ?? consent.endpoint
      ?? (isHostedMcp(consent.provider) ? HOSTED_MCP_ENDPOINTS[consent.provider]
        : consent.provider === 'salesforce' && result.salesforce !== undefined ? salesforceMcpEndpoint(result.salesforce.domain, this.config.salesforceMcpServer)
          : consent.provider === 'shopify' && result.shop !== undefined ? `https://${result.shop}/admin`
            : consent.provider === 'squarespace' ? 'https://api.squarespace.com'
              : 'https://api.githubcopilot.com/mcp/')
    let shopifyRow: z.infer<typeof connectorSchema>['shopify']
    let squarespaceRow: z.infer<typeof connectorSchema>['squarespace']
    let microsoftRow: z.infer<typeof connectorSchema>['microsoft']
    try {
      const issued = await broker.token(consent.owner, consent.id)
      if (microsoft !== undefined) {
        if (result.account === undefined || result.tenantId === undefined) throw new Error('Microsoft account metadata is missing')
        microsoftRow = { ...result.account, tenantId: result.tenantId }
        await verifyMicrosoft(consent.provider, await microsoftConnection(consent.provider, issued.accessToken,
          avnHomePath('accounts', accountDirectory(consent.owner), 'connectors', consent.id), this.config.timeoutMs), result.account.id, this.config.timeoutMs)
      } else if (consent.provider === 'shopify' && result.shop !== undefined) {
        const name = await verifyShopify(result.shop, issued.accessToken, this.config.shopifyApiVersion, this.config.timeoutMs)
        shopifyRow = { shop: result.shop, name }
      } else if (consent.provider === 'squarespace') squarespaceRow = await verifySquarespace(issued.accessToken, this.config.timeoutMs)
      else if (google === undefined) await this.verifyMcp(endpointUrl, issued.accessToken)
      else await verifyGoogle(consent.provider, await googleConnection(consent.provider, issued.accessToken,
        avnHomePath('accounts', accountDirectory(consent.owner), 'connectors', consent.id), this.config.timeoutMs), this.config.timeoutMs)
      if (this.consents.get(state) !== consent) throw new Error('connector sign-in was cancelled')
      this.issuedTokens.set(consent.id, issued)
    } catch (error) {
      // An account the provider granted but whose API access fails is not kept anywhere.
      await broker.remove(consent.owner, consent.id).catch(() => undefined)
      throw error
    }
    // A grant from before the broker may still sit in the credential provider; the API's grant replaces it.
    await this.ctx.credentials.deleteRecord(connectorCredential(consent.owner, consent.id))
    await this.domain.table('connectors').put(consent.id, {
      owner: consent.owner, id: consent.id, provider: consent.provider,
      name: (consent.endpoint === undefined ? undefined : serverName(consent.provider, consent.endpoint))
        ?? result.account?.username ?? result.salesforce?.domain ?? shopifyRow?.name ?? squarespaceRow?.title ?? consent.provider,
      endpoint: endpointUrl, enabled: true, grant: { scopes: result.scopes ?? [] },
      ...microsoftRow === undefined ? {} : { microsoft: microsoftRow },
      ...result.salesforce === undefined ? {} : { salesforce: result.salesforce },
      ...shopifyRow === undefined ? {} : { shopify: shopifyRow },
      ...squarespaceRow === undefined ? {} : { squarespace: squarespaceRow },
    })
    this.consentFailures.delete(`${consent.owner}\0${consent.provider}`)
    this.connected.add(consent.id)
    this.invalidateSkills()
  }

  /**
   * Synchronize an agent's connectors to one account's, joining a run already in flight for that account and
   * following one for another.
   * @param agent - the agent whose connectors to mount.
   * @param account - the account whose connectors the agent's turn uses (`Session.actor`).
   * @returns when the agent's connectors match the account's stored accounts.
   */
  private syncOnce(agent: Agent, account: string | undefined): Promise<void> {
    const running = this.syncing.get(agent)
    if (running !== undefined && running.account === account) return running.run
    const run = (running?.run ?? Promise.resolve())
      // The run being followed reports its own failure to the caller that started it.
      .catch(() => undefined)
      .then(() => this.syncConnectors(agent, account))
      .finally(() => { if (this.syncing.get(agent)?.run === run) this.syncing.delete(agent) })
    this.syncing.set(agent, { account, run })
    return run
  }

  private async syncConnectors(agent: Agent, owner: string | undefined): Promise<void> {
    if (owner === undefined) return
    let owned = this.mounts.get(agent)
    if (owned === undefined) {
      owned = { scope: createScope(this.ctx, agent), connections: new Map() }
      this.mounts.set(agent, owned)
      const scope = owned.scope
      const entry = owned
      agent.ctx.effect(() => async () => {
        clearTimeout(entry.idle)
        // Unlisted first, so a connection still opening when the conversation closes sees that it was abandoned.
        this.mounts.delete(agent)
        await scope.dispose()
      }, 'account-integrations: agent connections')
    }
    await owned.releasing
    this.touch(agent)
    const mounts = owned.connections
    // Email rows have no MCP server; their tools come from the mail capability. WhatsApp and
    // Telegram rows get their endpoint and bearer token from their running daemon, and a Discord
    // row gets a stdio server of its own that serves that guild alone. A bot's run mounts only the connectors its
    // bot is bound to.
    const binding = this.ctx.get('automations')?.connectorBinding(agent.session.id)
    const connectors = [...this.domain.table('connectors').entries()].flatMap(([id, connector]) => {
      const google = googleService(connector.provider)
      const microsoft = microsoftService(connector.provider)
      const mountable = connector.owner === owner && connector.enabled
        && (connector.endpoint !== undefined || connector.provider === 'whatsapp'
          || connector.provider === 'telegram' || connector.provider === 'discord' || connector.provider === 'ghost')
        && connector.provider !== 'email'
        && (google === undefined || connector.endpoint === google.endpoint)
        && (microsoft === undefined || connector.endpoint === microsoft.endpoint)
        && (binding === undefined || binding === 'all' || binding.includes(connector.provider))
      return mountable ? [[id, connector] as const] : []
    })
    for (const [id, mount] of mounts) {
      if (!connectors.some(([active]) => active === id)) { await mount.fiber.dispose(); mounts.delete(id) }
    }
    for (const id of this.connectFailures.keys()) {
      if (this.domain.table('connectors').get(id) === undefined) this.connectFailures.delete(id)
    }
    // Each connector checks its sign-in, fetches its token and opens its own server, independently of the others,
    // so they connect together: the first step of a conversation waits for the slowest account, not for all of them.
    await Promise.all(connectors.map(async ([id, saved]) => {
      const daemon = saved.provider === 'whatsapp' ? await this.linkedWhatsApp(id, saved)
        : saved.provider === 'telegram' ? await this.linkedTelegram(id, saved) : undefined
      const connector = this.domain.table('connectors').get(id) ?? saved
      const daemonRequired = connector.provider === 'whatsapp' || connector.provider === 'telegram'
      if (!await this.isConnected(connector) || (daemonRequired && daemon === undefined)) {
        const linked = connector.provider === 'whatsapp' ? connector.whatsapp?.linked : connector.provider === 'telegram' ? connector.telegram?.linked : undefined
        if (linked !== true) this.connected.delete(id)
        await this.unmountConnector(id)
        this.invalidateSkills()
        return
      }
      if (connector.provider === 'discord' && !await this.discordPresent(id, connector)) {
        await this.markDiscordUnlinked(id)
        return
      }
      this.connected.add(id)
      const google = googleService(connector.provider)
      const microsoft = microsoftService(connector.provider)
      let token: string
      let stdio: ReturnType<AccountIntegrations['discordServer']>
      try {
        // A Discord child authenticates to the API's proxy as the owner; its environment changes when
        // the owner's session rotates, which restarts the child with the new session below.
        if (connector.provider === 'discord') {
          const broker = this.broker
          if (broker === undefined) throw new Error('Discord sign-in is not configured for this deployment')
          token = daemon?.token ?? ''
          stdio = this.discordServer(connector, await broker.session(owner))
          if (stdio === undefined) throw new Error('the Discord server is not available to this account on this host')
        } else if (connector.provider === 'shopify') {
          // The child holds the store's short-lived token; a refreshed token changes its environment and restarts it.
          token = await this.accessToken(owner, connector)
          stdio = this.shopifyServer(connector, token)
          if (stdio === undefined) throw new Error('the Shopify server is not installed on this host')
        } else if (connector.provider === 'squarespace') {
          // As with Shopify, a refreshed token restarts the child.
          token = await this.accessToken(owner, connector)
          stdio = this.squarespaceServer(connector, token)
          if (stdio === undefined) throw new Error('the Squarespace server is not available to this account on this host')
        } else if (connector.provider === 'ghost') {
          // The child holds the site's Admin API key and signs its own short-lived tokens; a new key restarts it.
          token = await this.accessToken(owner, connector)
          stdio = this.ghostServer(connector, token)
          if (stdio === undefined) throw new Error('the Ghost server is not installed on this host')
        } else {
          token = daemon?.token ?? await this.accessToken(owner, connector)
          stdio = undefined
        }
      } catch (error) {
        this.ctx.logger('account-integrations').warn(`connector ${id} is unavailable this step: ${error instanceof Error ? error.message : String(error)}`)
        await this.unmountConnector(id)
        return
      }
      const url = daemon?.endpoint ?? connector.endpoint ?? ''
      // Mounts are kept across steps while what the server needs has not changed: the endpoint and
      // token of a remote server, or the entry and guild of a local one.
      const key = stdio === undefined ? `${token}\0${url}` : `${stdio.command}\0${stdio.args.join(' ')}\0${Object.entries(stdio.env).sort().flat().join('\0')}`
      const existing = mounts.get(id)
      if (existing?.key === key) return
      if (existing !== undefined) { await existing.fiber.dispose(); mounts.delete(id) }
      const failed = this.connectFailures.get(id)
      if (failed?.key === key && Date.now() - failed.at < this.config.connectorRetryMs) return
      const serverName = connectorServerName(id, connector.provider)
      const title = `${providerTitles[connector.provider]} (${connector.name})`
      const fiber = owned.scope.ctx.plugin(mcp, stdio !== undefined ? {
        transport: 'stdio', managedProcess: true, serverName, title, command: stdio.command, args: stdio.args, env: stdio.env,
        toolCallTimeoutMs: this.config.timeoutMs, failOnStartupError: true, reconnect: { enabled: false },
      } : microsoft !== undefined ? { ...await microsoftConnection(connector.provider, token,
        avnHomePath('accounts', accountDirectory(owner), 'connectors', id), this.config.timeoutMs), serverName, title } : google === undefined ? {
        transport: 'streamable-http', serverName, title,
        url, headers: token === '' ? {} : { Authorization: `Bearer ${token}` },
        toolCallTimeoutMs: this.config.timeoutMs, failOnStartupError: true, reconnect: { enabled: false },
      } : { ...await googleConnection(connector.provider, token,
        avnHomePath('accounts', accountDirectory(owner), 'connectors', id), this.config.timeoutMs), serverName, title })
      try {
        await fiber
      } catch (error) {
        await fiber.dispose()
        // A conversation closed while its connector opened left nothing that failed to connect.
        if (this.mounts.get(agent) !== owned) return
        // One account that cannot connect must not end the conversation's turn: the step runs without that
        // account's tools, and steps after `connectorRetryMs` try to connect it again.
        this.connectFailures.set(id, { key, at: Date.now() })
        this.ctx.logger('account-integrations').warn(`connector ${id} could not connect: ${error instanceof Error ? error.message : String(error)}`)
        return
      }
      this.connectFailures.delete(id)
      mounts.set(id, { key, fiber, process: stdio !== undefined || microsoft !== undefined || google !== undefined })
    }))
  }

  /**
   * Record that a conversation used its connectors, restarting its idle countdown.
   * @param agent - the agent that stepped or ran a tool.
   */
  private touch(agent: Agent): void {
    const owned = this.mounts.get(agent)
    if (owned === undefined) return
    clearTimeout(owned.idle)
    owned.idle = setTimeout(() => { this.releaseIdle(agent) }, this.config.connectorIdleMs)
    // A countdown never keeps the Host process alive.
    owned.idle.unref()
  }

  /**
   * Stop an idle conversation's connector child processes. Remote servers stay mounted: they hold no process.
   * The conversation's next step mounts the stopped connectors again, before the model is asked.
   * @param agent - the agent whose countdown ran out.
   */
  private releaseIdle(agent: Agent): void {
    const owned = this.mounts.get(agent)
    if (owned === undefined) return
    owned.idle = undefined
    // A synchronization in flight is use; it restarts the countdown when it runs.
    if (this.syncing.has(agent) || owned.releasing !== undefined) return
    const stopped = [...owned.connections].filter(([, connection]) => connection.process)
    for (const [id] of stopped) owned.connections.delete(id)
    owned.releasing = Promise.all(stopped.map(([id, connection]) => connection.fiber.dispose().catch((error: unknown) => {
      this.ctx.logger('account-integrations').warn(`stopping idle connector ${id} failed: ${error instanceof Error ? error.message : String(error)}`)
    }))).then(() => { owned.releasing = undefined })
  }

  private async verifyMcp(url: string, token?: string): Promise<void> {
    const client = new Client({ name: 'aeven-account-connectors', version: '1.0.0' })
    try {
      await client.connect(new StreamableHTTPClientTransport(new URL(url), {
        requestInit: { headers: token === undefined ? {} : { Authorization: `Bearer ${token}` } },
      }), { timeout: this.config.timeoutMs })
      await client.listTools({}, { timeout: this.config.timeoutMs })
    } finally {
      await client.close()
    }
  }
}
