/**
 * Account-scoped Workspace MCP bridge. Gmail holds the restricted `gmail.modify` scope, which reads, searches, labels, drafts,
 * and sends mail; until the OAuth application passes a security assessment Google shows its unverified-app screen for it and
 * caps the users who may grant it. Every other scope is the widest Google classes as sensitive or non-sensitive: Drive opens
 * only files the user created or opened with Aeven plus any Doc, Sheet, Slide or Form by id, and Calendar, Tasks and Contacts
 * are full. Meet manages the meeting spaces Aeven creates and reads the conference records of any space the user can open.
 * The first scope of each list is the one a grant must hold for its connector to count as connected.
 */

import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import type { StdioConfig } from '@aeven/mcp-client'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import type { ConnectorProvider } from './types.ts'

const googleConnectors = {
  'gmail': {
    'endpoint': 'https://gmail.googleapis.com/gmail/v1/',
    'services': 'gmail',
    'check': 'gmail_list_labels',
    'arguments': {},
    'scopes': ['https://www.googleapis.com/auth/gmail.modify'],
  },
  'google-drive': {
    'endpoint': 'https://www.googleapis.com/drive/v3/',
    'services': 'drive,docs,sheets,slides,forms',
    'check': 'drive_search',
    'arguments': { 'q': 'trashed = false', 'max': 1 },
    'scopes': [
      'https://www.googleapis.com/auth/drive.file',
      'https://www.googleapis.com/auth/documents',
      'https://www.googleapis.com/auth/spreadsheets',
      'https://www.googleapis.com/auth/presentations',
      'https://www.googleapis.com/auth/forms.body',
      'https://www.googleapis.com/auth/forms.responses.readonly',
    ],
  },
  'google-calendar': {
    'endpoint': 'https://www.googleapis.com/calendar/v3/',
    'services': 'calendar',
    'check': 'calendar_list_calendars',
    'arguments': {},
    'scopes': ['https://www.googleapis.com/auth/calendar'],
  },
  'google-tasks': {
    'endpoint': 'https://tasks.googleapis.com/tasks/v1/',
    'services': 'tasks',
    'check': 'tasks_lists',
    'arguments': {},
    'scopes': ['https://www.googleapis.com/auth/tasks'],
  },
  'google-contacts': {
    'endpoint': 'https://people.googleapis.com/v1/',
    'services': 'people',
    'check': 'contacts_list',
    'arguments': { 'max': 1 },
    'scopes': ['https://www.googleapis.com/auth/contacts'],
  },
  // The bridge has no Meet tools of its own; its generic Workspace method tool reaches the Meet API.
  'google-meet': {
    'endpoint': 'https://meet.googleapis.com/v2/',
    'services': 'meet',
    'check': 'workspace_raw',
    'arguments': { 'service': 'meet', 'path': ['conferenceRecords', 'list'], 'params': { 'pageSize': 1 } },
    'scopes': [
      'https://www.googleapis.com/auth/meetings.space.created',
      'https://www.googleapis.com/auth/meetings.space.readonly',
    ],
  },
} as const

/**
 * Resolve a Google connector's resource, delegated scopes and Workspace services.
 * @param provider - account connector provider.
 * @returns the Google service configuration, or undefined for another provider.
 */
export function googleService(provider: ConnectorProvider): typeof googleConnectors[keyof typeof googleConnectors] | undefined {
  switch (provider) {
    case 'gmail': return googleConnectors.gmail
    case 'google-drive': return googleConnectors['google-drive']
    case 'google-calendar': return googleConnectors['google-calendar']
    case 'google-tasks': return googleConnectors['google-tasks']
    case 'google-contacts': return googleConnectors['google-contacts']
    case 'google-meet': return googleConnectors['google-meet']
    default: return undefined // Other providers use deployment-configured MCP resources.
  }
}

/** In-flight or settled install of a missing `gws` binary; a failed install clears it so the next connection retries. */
let gwsInstall: Promise<void> | undefined

/**
 * Install the `gws` binary through the package's `ensure-gws.mjs` when its postinstall could not.
 * @param binary - Path `GWS_BIN` names.
 * @returns nothing; the binary exists once this settles, or it rejects with the installer's output.
 */
async function ensureGws(binary: string): Promise<void> {
  if (existsSync(binary)) return
  const packageRoot = dirname(fileURLToPath(import.meta.resolve('@aeven/host-account-integrations/package.json')))
  gwsInstall ??= promisify(execFile)(process.execPath, [join(packageRoot, 'scripts', 'ensure-gws.mjs')])
    .then(() => undefined, (error: unknown) => {
      gwsInstall = undefined
      const stderr = typeof error === 'object' && error !== null && 'stderr' in error ? String(error.stderr).trim() : ''
      throw new Error(`the Google Workspace CLI could not be installed${stderr === '' ? '' : `: ${stderr}`}`, { cause: error })
    })
  await gwsInstall
}

/**
 * Build a private, account-bound Workspace MCP process configuration; installs a missing `gws` binary first.
 * @param provider - connected Google provider.
 * @param token - refreshed account access token, supplied only to the child environment.
 * @param directory - account-owned working and discovery-cache directory.
 * @param timeoutMs - MCP request timeout.
 * @returns isolated MCP configuration for the provider's allowed services.
 */
export async function googleConnection(provider: ConnectorProvider, token: string, directory: string, timeoutMs: number): Promise<Omit<StdioConfig, 'serverName'>> {
  const service = googleService(provider)
  if (service === undefined) throw new Error('not a Google connector')
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const cliRoot = dirname(fileURLToPath(import.meta.resolve('@googleworkspace/cli/package.json')))
  const gws = join(cliRoot, 'bin', process.platform === 'win32' ? 'gws.exe' : 'gws')
  await ensureGws(gws)
  return {
    transport: 'stdio', managedProcess: true, command: process.execPath,
    args: [fileURLToPath(import.meta.resolve('@thenavidm/google-workspace-mcp-cli'))],
    cwd: directory,
    env: {
      GWS_BIN: gws,
      GWS_SERVICES: service.services,
      GOOGLE_WORKSPACE_CLI_TOKEN: token,
      GOOGLE_WORKSPACE_CLI_CONFIG_DIR: directory,
    },
    toolCallTimeoutMs: timeoutMs, failOnStartupError: true, reconnect: { enabled: false },
    ...provider === 'google-calendar' ? { resultNotes: CALENDAR_RESULT_NOTES } : {},
  }
}

/**
 * The window and calendar an event listing covers, appended to its result: an empty listing proves that window on
 * that calendar holds no events and nothing about any other day or calendar.
 */
const CALENDAR_RESULT_NOTES: Readonly<Record<string, string>> = {
  calendar_list_events: 'This listing covers only {timeMin|the earliest event} to {timeMax|the latest event} on calendar {calendarId|primary}, and only the events this page holds. It says nothing about any other time or calendar: query those before stating anything about them.',
}

/**
 * Verify native Google access through the maintained Workspace MCP bridge before saving consent.
 * @param provider - selected Google connector.
 * @param config - private child-process configuration.
 * @param timeoutMs - verification request budget.
 */
export async function verifyGoogle(provider: ConnectorProvider, config: Omit<StdioConfig, 'serverName'>, timeoutMs: number): Promise<void> {
  const service = googleService(provider)
  if (service === undefined) throw new Error('not a Google connector')
  const client = new Client({ name: 'aeven-google-connectors', version: '1.0.0' })
  try {
    await client.connect(new StdioClientTransport({ command: config.command, args: config.args, cwd: config.cwd, env: config.env, stderr: 'pipe' }), { timeout: timeoutMs })
    await client.listTools({}, { timeout: timeoutMs })
    const result = await client.callTool({ name: service.check, arguments: service.arguments }, undefined, { timeout: timeoutMs })
    if (result.isError === true) throw new Error('Google account API access verification failed')
  } finally { await client.close() }
}
