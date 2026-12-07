/**
 * The category each connector is listed under on the Connectors page, the order of those categories, and the order
 * of connectors inside each one.
 * @module
 */
import type { ConnectorProvider } from '@aeven/api-remotes/client'

/** A heading on the Connectors page; each names the locale key of its title. */
export type ConnectorCategory =
  | 'categoryMessages' | 'categoryCalendar' | 'categoryFiles' | 'categoryTasks' | 'categoryDesign'
  | 'categorySales' | 'categoryMoney' | 'categoryTravel' | 'categoryReference' | 'categoryDevelopment' | 'categoryData' | 'categoryCustom'

/**
 * Category headings, top to bottom: everyday personal and work tools first, then business, then building and data;
 * Custom comes last because its servers can be anything, any number of them.
 */
export const CONNECTOR_CATEGORIES: readonly ConnectorCategory[] = [
  'categoryMessages', 'categoryCalendar', 'categoryFiles', 'categoryTasks', 'categoryDesign',
  'categorySales', 'categoryMoney', 'categoryTravel', 'categoryReference', 'categoryDevelopment', 'categoryData', 'categoryCustom',
]

/**
 * The heading every provider is listed under. Entries are written in reading order: inside its category a provider
 * lists where it appears here, so the first six of a category are the ones the index previews.
 */
export const connectorCategory: Readonly<Record<ConnectorProvider, ConnectorCategory>> = {
  gmail: 'categoryMessages', outlook: 'categoryMessages', whatsapp: 'categoryMessages', slack: 'categoryMessages',
  teams: 'categoryMessages', telegram: 'categoryMessages', discord: 'categoryMessages', email: 'categoryMessages',
  'google-contacts': 'categoryMessages',
  'google-calendar': 'categoryCalendar', 'outlook-calendar': 'categoryCalendar', 'google-meet': 'categoryCalendar',
  calendly: 'categoryCalendar', granola: 'categoryCalendar', fireflies: 'categoryCalendar', circleback: 'categoryCalendar',
  'google-drive': 'categoryFiles', notion: 'categoryFiles', onedrive: 'categoryFiles', dropbox: 'categoryFiles', box: 'categoryFiles',
  'microsoft-365': 'categoryFiles', sharepoint: 'categoryFiles', airtable: 'categoryFiles',
  'google-tasks': 'categoryTasks', asana: 'categoryTasks', linear: 'categoryTasks', atlassian: 'categoryTasks', monday: 'categoryTasks',
  clickup: 'categoryTasks', todoist: 'categoryTasks',
  figma: 'categoryDesign', canva: 'categoryDesign', miro: 'categoryDesign', gamma: 'categoryDesign', ghost: 'categoryDesign',
  webflow: 'categoryDesign', 'wordpress-com': 'categoryDesign', cloudinary: 'categoryDesign', higgsfield: 'categoryDesign',
  'comfy-cloud': 'categoryDesign', memelord: 'categoryDesign',
  salesforce: 'categorySales', attio: 'categorySales', apollo: 'categorySales', intercom: 'categorySales',
  klaviyo: 'categorySales', semrush: 'categorySales', 'close-crm': 'categorySales', pylon: 'categorySales', plain: 'categorySales',
  'customer-io': 'categorySales', ahrefs: 'categorySales', ashby: 'categorySales', indeed: 'categorySales',
  stripe: 'categoryMoney', shopify: 'categoryMoney', paypal: 'categoryMoney', square: 'categoryMoney', ramp: 'categoryMoney',
  'cashfree-payments': 'categoryMoney', 'twelve-data': 'categoryMoney',
  strava: 'categoryTravel', kiwi: 'categoryTravel', trivago: 'categoryTravel',
  'context-seven': 'categoryReference', deepwiki: 'categoryReference', 'microsoft-learn': 'categoryReference',
  'aws-knowledge': 'categoryReference', 'twilio-docs': 'categoryReference',
  github: 'categoryDevelopment', gitlab: 'categoryDevelopment', vercel: 'categoryDevelopment', supabase: 'categoryDevelopment',
  neon: 'categoryDevelopment', cloudflare: 'categoryDevelopment', aws: 'categoryDevelopment', netlify: 'categoryDevelopment',
  railway: 'categoryDevelopment', 'prisma-postgres': 'categoryDevelopment', sentry: 'categoryDevelopment',
  datadog: 'categoryDevelopment', grafana: 'categoryDevelopment', 'better-stack': 'categoryDevelopment',
  globalping: 'categoryDevelopment', circleci: 'categoryDevelopment', buildkite: 'categoryDevelopment',
  postman: 'categoryDevelopment', semgrep: 'categoryDevelopment', mintlify: 'categoryDevelopment',
  'hugging-face': 'categoryDevelopment', resend: 'categoryDevelopment', 'azure-devops': 'categoryDevelopment',
  oracle: 'categoryDevelopment',
  bigquery: 'categoryData', posthog: 'categoryData', amplitude: 'categoryData', mixpanel: 'categoryData',
  statsig: 'categoryData', clickhouse: 'categoryData', motherduck: 'categoryData', algolia: 'categoryData',
  mcp: 'categoryCustom',
}

/** Each provider's position in {@link connectorCategory}, which orders the connectors inside a category. */
export const connectorRank: ReadonlyMap<string, number> = new Map(
  Object.keys(connectorCategory).map((provider, index) => [provider, index]),
)
