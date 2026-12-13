/**
 * REAL-composition coverage: a test-only cordis.yml booted through the vendored Loader mounts the project-offer row
 * as the web-app bundle does, beside stand-in rows for the services it injects. A copy sent through the mounted
 * service reaches the in-memory Aeven API as ciphertext, accepting it writes the files into the recipient's Aeven
 * folder, and disposing the composition removes the service (HMR safety).
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import Include from '@deepseek-ai/cordis-plugin-include'
import ProjectOfferService from '../src/index.ts'
import { startFakeApi, type FakeApi } from './fake-api.ts'

const OFFER = '@aeven/host-project-offer'
const SERVICES = 'test-offer-services'
const SENDER = { userId: 'a'.repeat(32), email: 'sender@example.com' }
const RECIPIENT = { userId: 'b'.repeat(32), email: 'friend@example.com' }

let root: string | undefined
let context: Context | undefined
let api: FakeApi | undefined

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
  await api?.close()
  api = undefined
  if (root !== undefined) await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
  root = undefined
})

describe('real Loader composition', () => {
  it('mounts the web-app row, sends and accepts a copy, and unmounts on disposal', { timeout: 60_000 }, async () => {
    root = await mkdtemp(join(tmpdir(), 'avn-project-offer-'))
    api = await startFakeApi({ 'token-a': SENDER, 'token-b': RECIPIENT })
    const project = join(root, 'project')
    await mkdir(project)
    await writeFile(join(project, 'notes.md'), 'shared notes')
    const folders = new Map([[SENDER.userId, join(root, 'sender')], [RECIPIENT.userId, join(root, 'recipient')]])
    let acting = SENDER.userId
    const documents = new Map<string, Map<string, string>>()

    // The services the row injects, as one test-only function plugin.
    const services = {
      name: SERVICES,
      apply(ctx: Context) {
        for (const name of ['credentials', 'identityUsers', 'workspaceRegistry', 'sync', 'aevenFolder']) ctx.provide(name)
        ctx.set('credentials', { resolve: async (_ref: unknown, owner: string) => ({ value: owner === SENDER.userId ? 'token-a' : 'token-b' }) } as never)
        ctx.set('identityUsers', { actingUser: () => ({ id: acting }), registerProjectRoles: () => () => {}, registerProfiles: () => () => {} } as never)
        ctx.set('workspaceRegistry', {
          fileStatus: () => undefined,
          filesPaused: () => false,
          get: (id: string) => (id === 'ws-plan' ? { id, kind: 'folder', path: project, owner: SENDER.userId, title: 'Plan' } : undefined),
          create: async () => ({ id: 'ws-new' }),
        } as never)
        ctx.set('sync', {
          secret: (owner: string, label: string) => `account-key-of-${owner}/${label}`,
          openDocument: async (owner: string, name: string) => {
            const key = `${owner}/${name}`
            if (!documents.has(key)) documents.set(key, new Map())
            return { doc: { getMap: () => documents.get(key) }, close: () => {} }
          },
        } as never)
        ctx.set('aevenFolder', { folderOf: async (owner: string) => folders.get(owner) } as never)
      },
    }

    const configPath = join(root, 'cordis.yml')
    await writeFile(configPath, [
      `- name: '${SERVICES}'`,
      '- id: project-offer',
      `  name: '${OFFER}'`,
      '  config:',
      `    apiUrl: '${api.url}'`,
      '    appUrl: https://chat.aeven.io',
      `    scratchPath: '${join(root, 'scratch')}'`,
      '',
    ].join('\n'))

    context = new Context()
    context.baseUrl = pathToFileURL(root).href + '/'
    await context.plugin(Loader)
    context.loader.builtins.include = Include
    const modules = new Map<string, unknown>([[SERVICES, services], [OFFER, { default: ProjectOfferService }]])
    context.loader.internal = {
      version: 'v2',
      async import(specifier: string) {
        if (!modules.has(specifier)) throw new Error(`unexpected Loader import: ${specifier}`)
        return modules.get(specifier)
      },
    } as unknown as NonNullable<typeof context.loader.internal>
    await context.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(configPath).href } })
    await context.loader.await()

    const service = context.get('projectOffer')
    expect(service).toBeInstanceOf(ProjectOfferService)

    acting = RECIPIENT.userId
    expect((await service!.notifications()).ok).toBe(true)
    acting = SENDER.userId
    const sent = await service!.sendCopy({ workspaceId: 'ws-plan' as never, email: RECIPIENT.email })
    if (!sent.ok) throw new Error(`refused: ${sent.error.code}`)
    for (const body of api.offers.get(sent.value.offerId)!.bodies.values()) expect(body.includes(Buffer.from('shared notes'))).toBe(false)

    acting = RECIPIENT.userId
    const accepted = await service!.accept({ offerId: sent.value.offerId })
    expect(accepted).toEqual({ ok: true, value: { workspaceId: 'ws-new' } })
    expect(await readFile(join(folders.get(RECIPIENT.userId)!, 'Projects', 'Plan', 'notes.md'), 'utf8')).toBe('shared notes')

    await context.fiber.dispose()
    expect(context.get('projectOffer')).toBeUndefined()
    context = undefined
  })
})
