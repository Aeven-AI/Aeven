/**
 * How each store of account data reaches the account's other devices and its open pages, checked by
 * `verify-account-sync.ts`. Adding a store means deciding both before building it: whether another device of the
 * account needs the data, and how a page that is already open learns that it changed.
 */

/** One store's two paths. */
export interface AccountStore {
  /** The synced document that carries it to the account's other devices, or why none does. */
  readonly devices: { readonly document: string } | { readonly other: string }
  /** The forwarded event that has open pages read it again, with the kind `sync/changed` names, or why none is needed. */
  readonly pages: { readonly event: string; readonly kind?: string } | { readonly other: string }
}

const changed = (kind: string): AccountStore['pages'] => ({ event: 'sync/changed', kind })
const skills: AccountStore['pages'] = { event: 'skills/change' }
const workspaceFeed: AccountStore['pages'] = { other: 'pages hold the workspace feed open, which sends every change' }
const filesFeed: AccountStore['pages'] = { other: 'pages hold the workspace file feed open, which sends every changed path' }
const sessionEvents: AccountStore['pages'] = { event: 'api-session/added' }
const unseen: AccountStore['pages'] = { other: 'no page shows it' }
const polled: AccountStore['pages'] = { other: 'the open page reads the list again every five seconds' }
const signIn: AccountStore = {
  devices: { other: 'the sign-in of a program on this computer, which is valid only here' },
  pages: { event: 'llm/adapters-updated' },
}

/** Every store of account data, by package directory and what the store is. */
export const ACCOUNT_STORES: Readonly<Record<string, AccountStore>> = {
  'packages/api/session-controller: domain default_applications': {
    devices: { other: 'names applications installed on this computer' },
    pages: { other: 'the page that changes it is the one that shows it, and the index page carries it' },
  },
  'packages/capability/capability: document capabilities': { devices: { document: 'capabilities' }, pages: unseen },
  'packages/capability/capability: files by account': { devices: { document: 'capabilities' }, pages: unseen },
  'packages/core/automations: document automations': { devices: { document: 'automations' }, pages: polled },
  'packages/core/automations: domain automations': { devices: { document: 'automations' }, pages: polled },
  'packages/core/automations: domain automation_webhooks': {
    devices: { other: 'the secret of an address only this Host answers' }, pages: polled,
  },
  'packages/core/automations: domain automation_origins': {
    devices: { other: 'which bots were made in the phone app on this Host, read by this Host when it runs them' },
    pages: { other: 'no page shows it' },
  },
  'packages/credentials/credentials-local: files by account': {
    devices: { other: 'provider keys and tokens stay on the device they were entered on' },
    pages: { event: 'credentials/reference-updated' },
  },
  'packages/feedback/message-feedback: account data message feedback': { devices: { document: 'feedback' }, pages: changed('feedback') },
  'packages/feedback/message-feedback: document feedback': { devices: { document: 'feedback' }, pages: changed('feedback') },
  'packages/feedback/message-feedback: domain message_feedback': { devices: { document: 'feedback' }, pages: changed('feedback') },
  'packages/host/account-integrations: account data skills and connectors': { devices: { document: 'skills/library' }, pages: skills },
  'packages/host/account-integrations: document skills/library': { devices: { document: 'skills/library' }, pages: skills },
  'packages/host/account-integrations: document skills/preferences': { devices: { document: 'skills/preferences' }, pages: skills },
  // Its `connectors` table stays on the device: a connected service's grant and daemon belong to the Host that holds them.
  'packages/host/account-integrations: domain account_integrations': { devices: { document: 'skills/library' }, pages: skills },
  'packages/host/app-preview: document app-preview/sites': { devices: { document: 'app-preview/sites' }, pages: { event: 'app-preview/published' } },
  'packages/host/app-preview: shared folder': {
    devices: { other: 'the kept versions of each app, as a folder file sync carries' }, pages: { event: 'app-preview/published' },
  },
  'packages/host/artifact-previews: shared folder': {
    devices: { other: 'card pictures and each device\'s list of files it holds, as a folder file sync carries' },
    pages: { event: 'artifacts/change' },
  },
  'packages/host/project-offer: document PROJECT_MEMBERS_DOCUMENT': { devices: { other: 'the shared project\'s own document' }, pages: workspaceFeed },
  'packages/host/project-offer: document PROJECT_PEERS_DOCUMENT': { devices: { other: 'the shared project\'s own document' }, pages: unseen },
  'packages/host/project-offer: document SHARED_WORKSPACES_DOCUMENT': { devices: { document: 'workspace/shared-projects' }, pages: workspaceFeed },
  'packages/host/project-offer: document project-offer/keys': { devices: { document: 'project-offer/keys' }, pages: unseen },
  'packages/host/project-offer: files by account': {
    devices: { other: 'the last answer of the Aeven API, which every device asks itself' }, pages: workspaceFeed,
  },
  'packages/llm/llm-antigravity: files by account': signIn,
  'packages/llm/llm-claude-code: files by account': signIn,
  'packages/llm/subscription-auth: files by account': signIn,
  'packages/memory/memory-invariants: account data standing facts': { devices: { document: 'memory/facts' }, pages: changed('facts') },
  'packages/memory/memory-invariants: document memory/facts': { devices: { document: 'memory/facts' }, pages: changed('facts') },
  'packages/memory/memory-invariants: files by account': { devices: { document: 'memory/facts' }, pages: changed('facts') },
  'packages/memory/memory-memos: document name': { devices: { other: 'one synced document per shard of the account\'s memories' }, pages: changed('memory') },
  'packages/memory/memory-memos: document shard': { devices: { other: 'one synced document per shard of the account\'s memories' }, pages: changed('memory') },
  'packages/memory/memory-memos: files by account': { devices: { other: 'one synced document per shard of the account\'s memories' }, pages: changed('memory') },
  'packages/preset/personalization: account data personalization': { devices: { document: 'personalization' }, pages: changed('personalization') },
  'packages/preset/personalization: document personalization': { devices: { document: 'personalization' }, pages: changed('personalization') },
  'packages/preset/personalization: files by account': { devices: { document: 'personalization' }, pages: changed('personalization') },
  'packages/session/session-projection-cache: domain session_projcache': {
    devices: { other: 'derived on each device from the conversation\'s log, which is synchronized' }, pages: sessionEvents,
  },
  'packages/session/session-sync: document JOBS': {
    devices: { other: 'the background jobs each device runs, as one synced document' },
    pages: { other: 'pages hold the conversation\'s control feed open, which sends them' },
  },
  'packages/session/session-sync: document devices': { devices: { document: 'devices' }, pages: { event: 'sync/devices' } },
  'packages/session/session-sync: document sessions/inbox': { devices: { document: 'sessions/inbox' }, pages: sessionEvents },
  'packages/session/session-sync: document sessions/index': { devices: { document: 'sessions/index' }, pages: sessionEvents },
  'packages/session/session-sync: document sessions/live': { devices: { document: 'sessions/live' }, pages: { event: 'api-session/status' } },
  'packages/session/working-directory: account data chat files': {
    devices: { other: 'inside the account\'s Aeven folder, which file sync carries' }, pages: filesFeed,
  },
  'packages/settings/settings-file: files by account': { devices: { document: 'settings/account' }, pages: { event: 'settings/document-updated' } },
  'packages/settings/settings-sync: document settings/account': {
    devices: { document: 'settings/account' }, pages: { event: 'settings/document-updated' },
  },
  'packages/speech/recordings: account data recordings': { devices: { document: 'recordings' }, pages: changed('recordings') },
  'packages/speech/recordings: document recordings': { devices: { document: 'recordings' }, pages: changed('recordings') },
  'packages/sync/aeven-folder-sync: account data Aeven folder': { devices: { document: 'aeven-folder/paths' }, pages: filesFeed },
  'packages/sync/aeven-folder-sync: document aeven-folder/paths': { devices: { document: 'aeven-folder/paths' }, pages: filesFeed },
  'packages/sync/aeven-folder-sync: document file-sync/peers': { devices: { document: 'file-sync/peers' }, pages: unseen },
  'packages/sync/aeven-folder-sync: shared folder': { devices: { document: 'aeven-folder/paths' }, pages: filesFeed },
  'packages/sync/mac-export: document mac-export': { devices: { document: 'mac-export' }, pages: unseen },
  'packages/workspace/workspace: document workspaces/2': { devices: { document: 'workspaces/2' }, pages: workspaceFeed },
  'packages/workspace/workspace: domain workspace': { devices: { document: 'workspaces/2' }, pages: workspaceFeed },
  'packages/workspace/workspace-file-sync: document PROJECT_MEMBERS_DOCUMENT': { devices: { other: 'the shared project\'s own document' }, pages: workspaceFeed },
  'packages/workspace/workspace-file-sync: document PROJECT_PEERS_DOCUMENT': { devices: { other: 'the shared project\'s own document' }, pages: unseen },
  'packages/workspace/workspace-file-sync: document SHARED_WORKSPACES_DOCUMENT': { devices: { document: 'workspace/shared-projects' }, pages: workspaceFeed },
  'packages/workspace/workspace-file-sync: document SYNCED_FOLDERS_DOCUMENT': { devices: { document: 'file-sync/folders' }, pages: filesFeed },
  'packages/workspace/workspace-file-sync: document TURN_FILES_DOCUMENT': { devices: { document: 'file-sync/turns' }, pages: unseen },
  'packages/workspace/workspace-file-sync: document file-sync/peers': { devices: { document: 'file-sync/peers' }, pages: unseen },
  'packages/workspace/workspace-file-sync: shared folder': { devices: { document: 'file-sync/folders' }, pages: filesFeed },
  'packages/workspace/workspace-git-sync: document `workspace-git/env/${workspace}`': {
    devices: { other: 'one synced document per workspace, with the files of it git ignores' }, pages: filesFeed,
  },
  'packages/workspace/workspace-git-sync: document SYNCED_FOLDERS_DOCUMENT': { devices: { document: 'file-sync/folders' }, pages: filesFeed },
  'packages/workspace/workspace-git-sync: document workspace-git/repository-holders': { devices: { document: 'workspace-git/repository-holders' }, pages: unseen },
  'packages/workspace/workspace-git-sync: shared folder': {
    devices: { other: 'a transfer of one repository or of uncommitted work between two devices' }, pages: filesFeed,
  },
}
