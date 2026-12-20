/**
 * Where the test that runs several devices proves each synced document of an account, by document name.
 * `verify-account-sync` fails when `scripts/account-stores.ts` names a document without a case here, or a case names a
 * scenario that does not exist, so a feature that keeps something for a person states its case before it can merge.
 */

/** How one document is covered. */
export type StoreCase =
  /** A scenario of a file in this folder depends on it. */
  | { readonly file: string; readonly scenario: string }
  /** No device of this test can write it, for the reason given; the spec covers it with stand-in devices. */
  | { readonly spec: string; readonly because: string }

const STORES = 'stores.devices.ts'
const CHATS = 'chats.devices.ts'
const FILES = 'files.devices.ts'
const FOLDER = { file: FILES, scenario: 'files in the Æven folder are created, changed, renamed and deleted by hand on each device' }
const PROJECT = { file: FILES, scenario: 'files of a project inside the Æven folder are changed by hand on each device and by Æven' }
const MEMBER = {
  file: 'shared-project.devices.ts', scenario: 'a member sees the chat, the files and the app, and the owner sees what the member changes',
}

/** The case of every synced document that `scripts/account-stores.ts` names. */
export const STORE_CASES: Readonly<Record<string, StoreCase>> = {
  'aeven-folder/paths': FOLDER,
  'app-preview/sites': {
    file: 'apps.devices.ts', scenario: 'an app made on a computer is published, renamed and unpublished from the phone and the other computer',
  },
  'automations': { file: STORES, scenario: 'a bot' },
  'capabilities': {
    spec: 'packages/capability/capability/tests/sync.spec.ts',
    because: 'the shipped agent keeps what it learns in its memory, so nothing a person does writes this document',
  },
  'devices': { file: STORES, scenario: 'the list of devices' },
  'feedback': { file: STORES, scenario: 'a rating with a note' },
  'file-sync/folders': PROJECT,
  'file-sync/peers': FOLDER,
  'file-sync/turns': PROJECT,
  'mac-export': {
    spec: 'packages/sync/mac-export/tests/mac-export.spec.ts',
    because: 'only a Mac with Pages or Keynote installed writes it, and it opens them',
  },
  'memory/facts': { file: STORES, scenario: 'a fact to remember' },
  'personalization': { file: STORES, scenario: 'personal notes' },
  'project-offer/keys': MEMBER,
  'recordings': { file: STORES, scenario: 'a recording' },
  'sessions/inbox': { file: CHATS, scenario: 'a message sent while another device answers waits its turn' },
  'sessions/index': { file: CHATS, scenario: 'a chat is renamed, given another model, archived and brought back on any device' },
  'sessions/live': { file: CHATS, scenario: 'Stop on one device ends the answer another device gives' },
  'settings/account': { file: STORES, scenario: 'an account setting' },
  'skills/library': { file: STORES, scenario: 'a skill of the person' },
  'skills/preferences': { file: STORES, scenario: 'a skill switched off' },
  'workspace-git/repository-holders': {
    file: 'git.devices.ts', scenario: 'a commit, a new file, a deleted file, a renamed file and another branch reach every device',
  },
  'workspace/shared-projects': MEMBER,
  'workspaces/2': PROJECT,
}
