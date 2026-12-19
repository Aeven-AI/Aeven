/** A Loader-composed Host whose session sync talks to one device of an in-memory account network. */
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import Include from '@deepseek-ai/cordis-plugin-include'
import AgentRegistry from '@aeven/agent'
import LocalAttachmentStore from '@aeven/attachment-local'
import SessionStore from '@aeven/session'
import JsonlPersistence from '@aeven/session-persistence-jsonl'
import Storage from '@aeven/storage'
import * as StorageDomain from '@aeven/storage-domain'
import * as StorageJson from '@aeven/storage-json'
import WorkspaceRegistry from '@aeven/workspace'
import { afterEach, expect } from 'vitest'
import SessionSync from '../src/index.ts'
import type { MemorySyncDevice } from '../../../sync/sync/tests/memory.ts'

const hosts: Context[] = []
const roots: string[] = []

afterEach(async () => {
  await Promise.all(hosts.splice(0).map(ctx => ctx.fiber.dispose()))
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

/** Who a Host's identity service reports as acting outside a turn; undefined while nobody is signed in. */
export interface Acting {
  user?: string
}

/** How a Host composition differs from the account-only one {@link host} boots. */
export interface HostOptions {
  /** The account whose sync starts once the Host booted. */
  readonly account?: string
  /**
   * Mount the workspace registry on durable storage in the Host's home, answering `workspace/shared-project` from
   * this map of workspace id to project id, as the project offer service does for workspaces linked to a project.
   */
  readonly links?: ReadonlyMap<string, string>
  /** Extra `@aeven/session-sync` config, as YAML flow-mapping fields. */
  readonly sync?: string
}

/**
 * Boot one Host with its own durable home, serving `device` as `ctx.sync`, with the agent registry, a local
 * attachment store in that home, and an identity service reporting `acting`.
 * @param device - the account network device this Host uses.
 * @param acting - the signed-in account the identity service reports, read at each call.
 * @param options - the account to sync and the optional workspace registry.
 * @returns the started Host.
 */
export async function host(device: MemorySyncDevice, acting: Acting = {}, options: HostOptions = {}): Promise<Context> {
  const root = await mkdtemp(join(tmpdir(), 'avn-sync-handover-'))
  roots.push(root)
  const path = join(root, 'cordis.yml')
  const workspaces = options.links === undefined ? [] : [
    "- name: '@aeven/storage'",
    "- name: '@aeven/storage-json'",
    `  config: { root: ${JSON.stringify(join(root, 'storage'))} }`,
    "- name: '@aeven/storage-domain'",
    '  config: { backend: json }',
    "- name: '@aeven/workspace'",
    '  config: { seedDefaultWorkspace: false }',
    "- name: 'test:shared-projects'",
  ]
  await writeFile(path, [
    "- name: '@aeven/session'",
    "- name: '@aeven/agent'",
    "- name: '@aeven/attachment-local'",
    `  config: { avnHome: ${JSON.stringify(join(root, 'home'))} }`,
    "- name: '@aeven/session-persistence-jsonl'",
    `  config: { root: ${JSON.stringify(join(root, 'sessions'))}, compression: none, writeBatchMaxDelayMs: 1 }`,
    "- name: 'test:sync-transport'",
    "- name: 'test:identity'",
    ...workspaces,
    "- name: '@aeven/session-sync'",
    `  config: { waitingErasuresFile: ${JSON.stringify(join(root, 'waiting-erasures.json'))}, publishMs: 250, liveMs: 1${options.sync === undefined ? '' : `, ${options.sync}`} }`,
    '',
  ].join('\n'))
  const ctx = new Context()
  hosts.push(ctx)
  ctx.baseUrl = pathToFileURL(root).href + '/'
  await ctx.plugin(Loader)
  ctx.loader.builtins.include = Include
  const transport = { name: 'sync-test-transport', apply: (scope: Context) => { scope.provide('sync', device.asSync()) } }
  const identity = {
    name: 'identity-test',
    apply: (scope: Context) => {
      scope.provide('identityUsers', { actingUser: () => acting.user === undefined ? undefined : { id: acting.user } } as never)
    },
  }
  const links = options.links
  const sharedProjects = {
    name: 'shared-projects-test',
    apply: (scope: Context) => { scope.on('workspace/shared-project', workspace => links?.get(workspace)) },
  }
  const modules = new Map<string, unknown>([
    ['@aeven/session', SessionStore], ['@aeven/agent', AgentRegistry], ['@aeven/attachment-local', LocalAttachmentStore],
    ['@aeven/session-persistence-jsonl', JsonlPersistence], ['@aeven/storage', Storage], ['@aeven/storage-json', StorageJson],
    ['@aeven/storage-domain', StorageDomain], ['@aeven/workspace', WorkspaceRegistry], ['test:shared-projects', sharedProjects],
    ['test:sync-transport', transport], ['test:identity', identity], ['@aeven/session-sync', SessionSync],
  ])
  ctx.loader.internal = {
    version: 'v2',
    import: (name: string) => {
      if (!modules.has(name)) throw new Error(`unexpected Loader import: ${name}`)
      return Promise.resolve(modules.get(name))
    },
  } as unknown as NonNullable<typeof ctx.loader.internal>
  await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(path).href } })
  await ctx.loader.await()
  expect([...ctx.loader.entries()].filter(entry => entry.fiber === undefined && !entry.disabled)).toEqual([])
  ctx.emit('sync/status', options.account ?? 'account')
  return ctx
}

/**
 * Make a directory that lives as long as the spec's Hosts, such as a workspace's folder.
 * @returns its path.
 */
export async function folder(): Promise<string> {
  const path = await realpath(await mkdtemp(join(tmpdir(), 'avn-sync-folder-')))
  roots.push(path)
  return path
}
