/**
 * Vendor-hosted MCP connectors: Notion, Vercel, Atlassian, monday.com, Stripe, Cloudflare,
 * AWS, Supabase, Calendly, and BigQuery; BigQuery is Google's
 * and sign in through the Aeven API's Google application. Each mounts its vendor's own MCP server
 * over Streamable HTTP with a grant the Aeven API holds.
 */

import type { ConnectorProvider } from './types.ts'

/** Providers whose connector mounts the vendor's hosted MCP server. */
export type HostedMcpProvider = 'notion' | 'vercel' | 'atlassian' | 'monday' | 'stripe' | 'cloudflare' | 'aws' | 'supabase' | 'calendly' | 'bigquery'
  | 'granola' | 'fireflies' | 'circleback' | 'dropbox' | 'airtable' | 'linear' | 'clickup' | 'todoist' | 'figma' | 'canva'
  | 'miro' | 'gamma' | 'webflow' | 'wordpress-com' | 'cloudinary' | 'higgsfield' | 'comfy-cloud' | 'memelord' | 'attio'
  | 'apollo' | 'close-crm' | 'intercom' | 'pylon' | 'plain' | 'klaviyo' | 'customer-io' | 'semrush' | 'ahrefs' | 'ashby' | 'indeed'
  | 'paypal' | 'square' | 'cashfree-payments' | 'ramp' | 'twelve-data' | 'gitlab' | 'asana' | 'box' | 'neon' | 'netlify' | 'railway'
  | 'prisma-postgres' | 'sentry' | 'datadog' | 'grafana' | 'better-stack' | 'globalping' | 'circleci' | 'buildkite' | 'postman'
  | 'semgrep' | 'mintlify' | 'resend' | 'posthog' | 'amplitude' | 'mixpanel' | 'statsig' | 'clickhouse' | 'motherduck'
  | 'algolia'

/**
 * Each provider's MCP endpoint. The Aeven API requests every grant for the vendor's MCP server,
 * so the access tokens it issues are accepted there and nowhere else.
 */
export const HOSTED_MCP_ENDPOINTS: Readonly<Record<HostedMcpProvider, string>> = {
  notion: 'https://mcp.notion.com/mcp',
  vercel: 'https://mcp.vercel.com',
  atlassian: 'https://mcp.atlassian.com/v1/mcp',
  monday: 'https://mcp.monday.com/mcp',
  stripe: 'https://mcp.stripe.com',
  cloudflare: 'https://mcp.cloudflare.com/mcp',
  aws: 'https://aws-mcp.us-east-1.api.aws/mcp',
  supabase: 'https://mcp.supabase.com/mcp',
  calendly: 'https://mcp.calendly.com/',
  bigquery: 'https://bigquery.googleapis.com/mcp',
  granola: 'https://mcp.granola.ai/mcp',
  fireflies: 'https://api.fireflies.ai/mcp',
  circleback: 'https://app.circleback.ai/api/mcp',
  dropbox: 'https://mcp.dropbox.com/mcp',
  airtable: 'https://mcp.airtable.com/mcp',
  linear: 'https://mcp.linear.app/mcp',
  clickup: 'https://mcp.clickup.com/mcp',
  todoist: 'https://ai.todoist.net/mcp',
  figma: 'https://mcp.figma.com/mcp',
  canva: 'https://mcp.canva.com/mcp',
  miro: 'https://mcp.miro.com/',
  gamma: 'https://mcp.gamma.app/mcp',
  webflow: 'https://mcp.webflow.com/mcp',
  'wordpress-com': 'https://public-api.wordpress.com/wpcom/v2/mcp/v1',
  cloudinary: 'https://asset-management.mcp.cloudinary.com/mcp',
  higgsfield: 'https://mcp.higgsfield.ai/mcp',
  'comfy-cloud': 'https://cloud.comfy.org/mcp',
  memelord: 'https://www.memelord.com/mcp',
  attio: 'https://mcp.attio.com/mcp',
  apollo: 'https://mcp.apollo.io/mcp',
  'close-crm': 'https://mcp.close.com/mcp',
  intercom: 'https://mcp.intercom.com/mcp',
  pylon: 'https://mcp.usepylon.com/',
  plain: 'https://mcp.plain.com/mcp',
  klaviyo: 'https://mcp.klaviyo.com/mcp',
  'customer-io': 'https://mcp.customer.io/mcp',
  semrush: 'https://mcp.semrush.com/v1/mcp',
  ahrefs: 'https://api.ahrefs.com/mcp/mcp',
  ashby: 'https://mcp.ashbyhq.com/mcp',
  indeed: 'https://mcp.indeed.com/claude/mcp',
  paypal: 'https://mcp.paypal.com/mcp',
  square: 'https://mcp.squareup.com/mcp',
  'cashfree-payments': 'https://mcp.cashfree.com/mcp',
  ramp: 'https://mcp.ramp.com/mcp',
  'twelve-data': 'https://mcp.twelvedata.com/mcp',
  gitlab: 'https://gitlab.com/api/v4/mcp',
  asana: 'https://mcp.asana.com/v2/mcp',
  box: 'https://mcp.box.com',
  neon: 'https://mcp.neon.tech/mcp',
  netlify: 'https://netlify-mcp.netlify.app/mcp',
  railway: 'https://mcp.railway.com/mcp',
  'prisma-postgres': 'https://mcp.prisma.io/mcp',
  sentry: 'https://mcp.sentry.dev/mcp',
  datadog: 'https://mcp.datadoghq.com/api/unstable/mcp-server/mcp',
  grafana: 'https://mcp.grafana.com/mcp',
  'better-stack': 'https://mcp.betterstack.com',
  globalping: 'https://mcp.globalping.dev/mcp',
  circleci: 'https://mcp.circleci.com/mcp',
  buildkite: 'https://mcp.buildkite.com/mcp',
  postman: 'https://mcp.postman.com/mcp',
  semgrep: 'https://mcp.semgrep.ai/mcp',
  mintlify: 'https://mcp.mintlify.com/mcp',
  resend: 'https://mcp.resend.com/mcp',
  posthog: 'https://mcp.posthog.com/mcp',
  amplitude: 'https://mcp.amplitude.com/mcp',
  mixpanel: 'https://mcp.mixpanel.com/mcp',
  statsig: 'https://api.statsig.com/v1/mcp',
  clickhouse: 'https://mcp.clickhouse.cloud/mcp',
  motherduck: 'https://api.motherduck.com/mcp',
  algolia: 'https://mcp.algolia.com/mcp',
}

/**
 * Whether a provider's connector mounts a vendor-hosted MCP server.
 * @param provider - the connector's provider.
 * @returns true for a key of {@link HOSTED_MCP_ENDPOINTS}.
 */
export function isHostedMcp(provider: ConnectorProvider): provider is HostedMcpProvider {
  return Object.hasOwn(HOSTED_MCP_ENDPOINTS, provider)
}

/**
 * Notion tools that only read the workspace, as Notion's published tool reference classifies
 * them; for Notion this list decides instead of the server's own `readOnlyHint`. Every other
 * tool changes something other members see — creating, updating, moving, duplicating,
 * trashing, or restoring pages and databases; views; comments, reactions, and suggested
 * edits; uploads, attachments, and folders — and so does any tool Notion adds later.
 */
const NOTION_READ_TOOLS: ReadonlySet<string> = new Set([
  'notion-search', 'notion-connector-search', 'notion-fetch',
  'notion-list-private-pages', 'notion-list-shared-pages', 'notion-list-favorite-pages', 'notion-list-recent-pages',
  'notion-list-page-backlinks', 'notion-query-meeting-notes',
  'notion-get-self', 'notion-get-teams', 'notion-get-groups', 'notion-get-users', 'notion-get-tool-access',
  'notion-get-async-task', 'notion-query-data-sources', 'notion-query-multiple-data-sources',
  'notion-get-version-changes', 'notion-view-version', 'notion-get-comments', 'notion-get-suggested-edit',
  'notion-download-attachment', 'notion-get-file-download-urls',
])

/**
 * Whether one hosted-MCP tool only reads, so it runs without asking. Notion's reads come from
 * its published list; every other vendor's server says so itself with MCP's `readOnlyHint`,
 * and a tool its server does not mark asks first.
 * @param provider - the connector's provider.
 * @param tool - the tool's name as the vendor serves it, without the connector prefix.
 * @param readOnlyHint - whether the vendor's server annotated the tool `readOnlyHint: true`.
 * @returns true when the call may run without approval.
 */
export function isHostedMcpReadTool(provider: HostedMcpProvider, tool: string, readOnlyHint: boolean): boolean {
  return provider === 'notion' ? NOTION_READ_TOOLS.has(tool) : readOnlyHint
}

/** What the approval prompt tells the user about one vendor's changes. */
export const HOSTED_MCP_APPROVAL_REASONS: Readonly<Record<HostedMcpProvider, string>> = {
  notion: 'Approve this change to your connected Notion workspace. Other members can see it.',
  vercel: 'Approve this change to your connected Vercel account. It can affect live projects and deployments.',
  atlassian: 'Approve this change to your connected Atlassian site. It appears as you in Jira or Confluence.',
  monday: 'Approve this change to your connected Monday account. Other members can see it.',
  stripe: 'Approve this action on your connected Stripe account. It can change live payments, customers, or billing.',
  cloudflare: 'Approve this change to your connected Cloudflare account. It can affect live sites, DNS, and Workers.',
  aws: 'Approve this action on your connected AWS account. It can change live resources and incur charges.',
  supabase: 'Approve this change to your connected Supabase account. It can change live databases, functions, and storage.',
  calendly: 'Approve this change to your connected Calendly account. It can book, change, or cancel meetings with other people.',
  bigquery: 'Approve this action on your connected BigQuery projects. It can change datasets and run billed queries.',
  granola: 'Approve this change to your connected Granola account. Other people may see it.',
  fireflies: 'Approve this change to your connected Fireflies account. Other people may see it.',
  circleback: 'Approve this change to your connected Circleback account. Other people may see it.',
  dropbox: 'Approve this change to your connected Dropbox account. People you share with can see it.',
  airtable: 'Approve this change to your connected Airtable account. People you share with can see it.',
  linear: 'Approve this change to your connected Linear account. Other members can see it.',
  clickup: 'Approve this change to your connected ClickUp account. Other members can see it.',
  todoist: 'Approve this change to your connected Todoist account. Other members can see it.',
  figma: 'Approve this change to your connected Figma account. People with access can see it.',
  canva: 'Approve this change to your connected Canva account. People with access can see it.',
  miro: 'Approve this change to your connected Miro account. People with access can see it.',
  gamma: 'Approve this change to your connected Gamma account. People with access can see it.',
  webflow: 'Approve this change to your connected Webflow account. People with access can see it.',
  'wordpress-com': 'Approve this change to your connected WordPress.com account. People with access can see it.',
  cloudinary: 'Approve this change to your connected Cloudinary account. People with access can see it.',
  higgsfield: 'Approve this change to your connected Higgsfield account. People with access can see it.',
  'comfy-cloud': 'Approve this change to your connected Comfy Cloud account. People with access can see it.',
  memelord: 'Approve this change to your connected Memelord account. People with access can see it.',
  attio: 'Approve this change to your connected Attio account. It can change customer records or reach out to people.',
  apollo: 'Approve this change to your connected Apollo account. It can change customer records or reach out to people.',
  'close-crm': 'Approve this change to your connected Close account. It can change customer records or reach out to people.',
  intercom: 'Approve this change to your connected Intercom account. It can change customer records or reach out to people.',
  pylon: 'Approve this change to your connected Pylon account. It can change customer records or reach out to people.',
  plain: 'Approve this change to your connected Plain account. It can change customer records or reach out to people.',
  klaviyo: 'Approve this change to your connected Klaviyo account. It can change customer records or reach out to people.',
  'customer-io': 'Approve this change to your connected Customer.io account. It can change customer records or reach out to people.',
  semrush: 'Approve this change to your connected Semrush account. It can change customer records or reach out to people.',
  ahrefs: 'Approve this change to your connected Ahrefs account. It can change customer records or reach out to people.',
  ashby: 'Approve this change to your connected Ashby account. It can change customer records or reach out to people.',
  indeed: 'Approve this change to your connected Indeed account. It can change customer records or reach out to people.',
  paypal: 'Approve this change to your connected PayPal account. It can change live payments or money.',
  square: 'Approve this change to your connected Square account. It can change live payments or money.',
  'cashfree-payments': 'Approve this change to your connected Cashfree Payments account. It can change live payments or money.',
  ramp: 'Approve this change to your connected Ramp account. It can change live payments or money.',
  'twelve-data': 'Approve this change to your connected Twelve Data account. It can change live payments or money.',
  gitlab: 'Approve this change to your connected GitLab account. It can affect live projects and services.',
  asana: 'Approve this change to your connected Asana account.',
  box: 'Approve this change to your connected Box account.',
  neon: 'Approve this change to your connected Neon account. It can affect live projects and services.',
  netlify: 'Approve this change to your connected Netlify account. It can affect live projects and services.',
  railway: 'Approve this change to your connected Railway account. It can affect live projects and services.',
  'prisma-postgres': 'Approve this change to your connected Prisma Postgres account. It can affect live projects and services.',
  sentry: 'Approve this change to your connected Sentry account. It can affect live projects and services.',
  datadog: 'Approve this change to your connected Datadog account. It can affect live projects and services.',
  grafana: 'Approve this change to your connected Grafana account. It can affect live projects and services.',
  'better-stack': 'Approve this change to your connected Better Stack account. It can affect live projects and services.',
  globalping: 'Approve this change to your connected Globalping account. It can affect live projects and services.',
  circleci: 'Approve this change to your connected CircleCI account. It can affect live projects and services.',
  buildkite: 'Approve this change to your connected Buildkite account. It can affect live projects and services.',
  postman: 'Approve this change to your connected Postman account. It can affect live projects and services.',
  semgrep: 'Approve this change to your connected Semgrep account. It can affect live projects and services.',
  mintlify: 'Approve this change to your connected Mintlify account. It can affect live projects and services.',
  resend: 'Approve this change to your connected Resend account. It can affect live projects and services.',
  posthog: 'Approve this change to your connected PostHog account. It can change shared reports and data.',
  amplitude: 'Approve this change to your connected Amplitude account. It can change shared reports and data.',
  mixpanel: 'Approve this change to your connected Mixpanel account. It can change shared reports and data.',
  statsig: 'Approve this change to your connected Statsig account. It can change shared reports and data.',
  clickhouse: 'Approve this change to your connected ClickHouse account. It can change shared reports and data.',
  motherduck: 'Approve this change to your connected MotherDuck account. It can change shared reports and data.',
  algolia: 'Approve this change to your connected Algolia account. It can change shared reports and data.',
}

/** Providers whose connector mounts a public MCP server that needs no sign-in. */
export type OpenMcpProvider = 'context-seven' | 'deepwiki' | 'microsoft-learn' | 'aws-knowledge' | 'twilio-docs' | 'hugging-face'

/** Each open provider's MCP endpoint; the connector presents no credential. */
export const OPEN_MCP_ENDPOINTS: Readonly<Record<OpenMcpProvider, string>> = {
  'context-seven': 'https://mcp.context7.com/mcp',
  deepwiki: 'https://mcp.deepwiki.com/mcp',
  'microsoft-learn': 'https://learn.microsoft.com/api/mcp',
  'aws-knowledge': 'https://knowledge-mcp.global.api.aws',
  'twilio-docs': 'https://mcp.twilio.com/docs',
  'hugging-face': 'https://huggingface.co/mcp',
}

/**
 * Whether a provider's connector mounts a public MCP server without signing in.
 * @param provider - the connector's provider.
 * @returns true for a key of {@link OPEN_MCP_ENDPOINTS}.
 */
export function isOpenMcp(provider: ConnectorProvider): provider is OpenMcpProvider {
  return Object.hasOwn(OPEN_MCP_ENDPOINTS, provider)
}

/**
 * Public MCP servers that require Æven's own API key: the Host reaches each through the Aeven API's
 * `/connectors/mcp/<provider>` route as the signed-in user, and the API adds the key, which never
 * reaches a Host.
 */
export type ProxiedMcpProvider = 'google-maps'
const PROXIED_MCP_PROVIDERS: ReadonlySet<ConnectorProvider> = new Set<ProxiedMcpProvider>(['google-maps'])

/**
 * Whether a provider is reached through the Aeven API's MCP forwarding route.
 * @param provider - the connector's provider.
 * @returns true for a {@link ProxiedMcpProvider}.
 */
export function isProxiedMcp(provider: ConnectorProvider): provider is ProxiedMcpProvider {
  return PROXIED_MCP_PROVIDERS.has(provider)
}
