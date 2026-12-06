/**
 * The category each connector is listed under on the Connectors page, the order of those categories, and the order
 * of connectors inside each one.
 * @module
 */
import type { ConnectorProvider } from '@aeven/api-remotes/client'

/** A heading on the Connectors page; each names the locale key of its title. */
export type ConnectorCategory =
  | 'categoryMessages' | 'categoryCalendar' | 'categoryFiles' | 'categoryTasks' | 'categoryDesign'
  | 'categorySales' | 'categoryMoney' | 'categoryDevelopment' | 'categoryData' | 'categoryCustom'

/**
 * Category headings, top to bottom: everyday personal and work tools first, then business, then building and data;
 * Custom comes last because its servers can be anything, any number of them.
 */
export const CONNECTOR_CATEGORIES: readonly ConnectorCategory[] = [
  'categoryMessages', 'categoryCalendar', 'categoryFiles', 'categoryTasks', 'categoryDesign',
  'categorySales', 'categoryMoney', 'categoryDevelopment', 'categoryData', 'categoryCustom',
]

/**
 * The heading every provider is listed under. Entries are written in reading order: inside its category a provider
 * lists where it appears here, so the first six of a category are the ones the index previews.
 */
export const connectorCategory: Readonly<Record<ConnectorProvider, ConnectorCategory>> = {
  gmail: 'categoryMessages', outlook: 'categoryMessages', whatsapp: 'categoryMessages', slack: 'categoryMessages',
  teams: 'categoryMessages', telegram: 'categoryMessages', discord: 'categoryMessages', email: 'categoryMessages',
  'google-contacts': 'categoryMessages',
  'google-calendar': 'categoryCalendar', 'outlook-calendar': 'categoryCalendar', 'google-meet': 'categoryCalendar', calendly: 'categoryCalendar',
  'google-drive': 'categoryFiles', notion: 'categoryFiles', onedrive: 'categoryFiles', 'microsoft-365': 'categoryFiles', sharepoint: 'categoryFiles',
  'google-tasks': 'categoryTasks', atlassian: 'categoryTasks', monday: 'categoryTasks',
  ghost: 'categoryDesign',
  salesforce: 'categorySales',
  stripe: 'categoryMoney', shopify: 'categoryMoney',
  github: 'categoryDevelopment', vercel: 'categoryDevelopment', supabase: 'categoryDevelopment', cloudflare: 'categoryDevelopment',
  aws: 'categoryDevelopment', 'azure-devops': 'categoryDevelopment', oracle: 'categoryDevelopment',
  bigquery: 'categoryData',
  mcp: 'categoryCustom',
}

/** Each provider's position in {@link connectorCategory}, which orders the connectors inside a category. */
export const connectorRank: ReadonlyMap<string, number> = new Map(
  Object.keys(connectorCategory).map((provider, index) => [provider, index]),
)
