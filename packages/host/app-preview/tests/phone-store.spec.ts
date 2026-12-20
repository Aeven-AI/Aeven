/** A phone app's store listing in its own folder, and its way to TestFlight against a stand-in for App Store Connect. */
import { createVerify, generateKeyPairSync } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AppStoreUnreachableError, type AppStoreKey } from '../src/app-store.ts'
import type { PhoneBuildJob, PhoneBuilds, PhoneBuildState } from '../src/phone-builds.ts'
import { changeListing, diskFiles, ensureIdentifier, readListing, type AppFiles } from '../src/phone-listing.ts'
import { PhoneStore, type PhoneStoreOptions, type StoreApp } from '../src/phone-store.ts'

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0])

let root: string
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'avn-phone-store-'))
  await writeFile(join(root, 'app.json'), '{"expo":{"name":"Bite Count","slug":"bite-count","version":"1.0.0"},"extra":1}')
})
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

const json = async (file: string): Promise<Record<string, unknown>> => JSON.parse(await readFile(join(root, file), 'utf8')) as Record<string, unknown>

describe('a phone app\'s store listing', () => {
  it('starts from the app\'s name and tells what Google Play asks for', async () => {
    expect(await readListing(diskFiles(root))).toEqual({ name: 'Bite Count', description: '', screenshots: [], missing: ['icon', 'description', 'screenshots'] })
    await changeListing(diskFiles(root), { name: 'BiteCount', description: 'Count bites.', icon: PNG, addScreenshot: PNG })
    await changeListing(diskFiles(root), { addScreenshot: JPEG })
    const listing = await readListing(diskFiles(root))
    expect(listing).toMatchObject({ name: 'BiteCount', description: 'Count bites.', missing: [] })
    expect(listing.icon?.path).toBe(join(root, 'assets', 'icon.png'))
    expect(listing.screenshots.map(({ file, path }) => [file, path])).toEqual(['1.png', '2.jpg'].map(file => [file, join(root, 'store', 'screenshots', file)]))
    // Another picture in the same file gets another stamp, so a page loads it anew.
    await changeListing(diskFiles(root), { icon: Buffer.concat([PNG, PNG]) })
    expect((await readListing(diskFiles(root))).icon?.stamp).not.toBe(listing.icon?.stamp)
    expect(await json('app.json')).toEqual({ expo: { name: 'Bite Count', slug: 'bite-count', version: '1.0.0', icon: './assets/icon.png' }, extra: 1 })
  })

  it('keeps what else the file holds, in the language it has', async () => {
    await writeFile(join(root, 'store.config.json'), '{"configVersion":0,"apple":{"info":{"nl-NL":{"title":"Hap","keywords":["eten"]}},"copyright":"me"}}')
    await changeListing(diskFiles(root), { description: 'Tel happen.' })
    expect(await json('store.config.json')).toEqual({
      configVersion: 0, apple: { info: { 'nl-NL': { title: 'Hap', keywords: ['eten'], description: 'Tel happen.' } }, copyright: 'me' },
    })
  })

  it('removes a screenshot of its own only, and takes no other file for a picture', async () => {
    await mkdir(join(root, 'store', 'screenshots'), { recursive: true })
    await writeFile(join(root, 'store', 'screenshots', '1.png'), PNG)
    await writeFile(join(root, 'mine.png'), PNG)
    await changeListing(diskFiles(root), { removeScreenshot: '../../mine.png' })
    await changeListing(diskFiles(root), { removeScreenshot: '1.png' })
    expect(await readdir(root)).toContain('mine.png')
    expect((await readListing(diskFiles(root))).screenshots).toEqual([])
    await expect(changeListing(diskFiles(root), { icon: JPEG })).rejects.toThrow('PNG')
    await expect(changeListing(diskFiles(root), { addScreenshot: Buffer.from('<svg/>') })).rejects.toThrow('PNG')
  })

  it('writes a file whole when two changes meet, and names the settings file that is no JSON', async () => {
    const [left, right] = ['a', 'b'].map(letter => Buffer.from(letter.repeat(400_000))) as [Buffer, Buffer]
    await Promise.all([left, right].map(bytes => diskFiles(root).change([{ place: 'shared.txt', bytes }], [])))
    const written = await readFile(join(root, 'shared.txt'))
    expect([left, right].some(bytes => bytes.equals(written))).toBe(true)
    expect((await readdir(root)).filter(name => name.endsWith('.tmp'))).toEqual([])
    await writeFile(join(root, 'app.json'), '{"expo":')
    await expect(readListing(diskFiles(root))).rejects.toThrow('app.json is not valid JSON.')
  })
})

describe('a phone app\'s icon', () => {
  it('is none of its own outside its folder, however the path is written', async () => {
    await writeFile(join(root, 'icon.png'), PNG)
    for (const icon of ['..\\..\\icon.png', 'assets\\..\\..\\icon.png', 'C:\\icon.png', 'C:/icon.png', '\\\\server\\icon.png', '../icon.png']) {
      await writeFile(join(root, 'app.json'), JSON.stringify({ expo: { name: 'App', icon } }))
      const asked: string[] = []
      const files = diskFiles(root)
      const watched: AppFiles = { ...files, look: (place) => { asked.push(place); return files.look(place) } }
      expect((await readListing(watched)).icon).toBeUndefined()
      expect(asked.filter(place => place.includes('icon'))).toEqual([])
    }
    await writeFile(join(root, 'app.json'), '{"expo":{"name":"App","icon":".\\\\icon.png"}}')
    expect((await readListing(diskFiles(root))).icon).toBeDefined()
  })
})

describe('a phone app\'s identifier', () => {
  it('takes no underscore for Apple from the Android package it follows', async () => {
    await writeFile(join(root, 'app.json'), '{"expo":{"name":"Own","android":{"package":"com.me.my_app"}}}')
    expect(await ensureIdentifier(diskFiles(root), 'chat\0BiteCount')).toBe('com.me.my-app')
    expect((await json('app.json')).expo).toMatchObject({ ios: { bundleIdentifier: 'com.me.my-app' }, android: { package: 'com.me.my_app' } })
  })


  it('is the same on two devices and never replaces the app\'s own', async () => {
    const first = await ensureIdentifier(diskFiles(root), 'chat\0BiteCount')
    expect(first).toMatch(/^app\.aeven\.bitecount[0-9a-f]{8}$/)
    expect((await json('app.json')).expo).toMatchObject({ ios: { bundleIdentifier: first }, android: { package: first } })
    await writeFile(join(root, 'app.json'), '{"expo":{"name":"Bite Count","slug":"bite-count"}}')
    expect(await ensureIdentifier(diskFiles(root), 'chat\0BiteCount')).toBe(first)
    await writeFile(join(root, 'app.json'), '{"expo":{"name":"Own","ios":{"bundleIdentifier":"com.me.my-app"}}}')
    expect(await ensureIdentifier(diskFiles(root), 'chat\0BiteCount')).toBe('com.me.my-app')
    expect((await json('app.json')).expo).toMatchObject({ android: { package: 'com.me.my_app' } })
  })
})

describe('the way to TestFlight', () => {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const key: AppStoreKey = {
    issuerId: '01234567-89ab-cdef-0123-456789abcdef', keyId: 'ABCDE12345', privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }) as string,
  }
  let apple: Server
  let posted: string[]
  let sent: Map<string, unknown>
  let records: Array<{ id: string; attributes: object }>
  let builds: Array<{ id: string; attributes: object }>
  let refuses: number | undefined
  let refusedPosts: Map<string, number>
  let groups: Array<{ id: string; attributes: object }>
  let versions: Array<{ id: string; attributes: object }>
  let testers: Array<{ id: string }>
  /** Whether Apple's answers break off before they end, and what runs as a request reaches Apple. */
  let cuts: boolean
  let onAsked: () => void
  let stored: AppStoreKey | undefined
  let jobs: PhoneBuildJob[]
  let state: PhoneBuildState

  beforeEach(async () => {
    posted = []
    sent = new Map()
    records = []
    builds = []
    refuses = undefined
    refusedPosts = new Map()
    groups = []
    versions = []
    testers = []
    cuts = false
    onAsked = () => {}
    stored = undefined
    jobs = []
    state = { state: 'none' }
    apple = createServer((request, response) => {
      const chunks: Buffer[] = []
      request.on('data', (chunk: Buffer) => { chunks.push(chunk) })
      request.once('end', () => { answered(request, response, Buffer.concat(chunks).toString('utf8')) })
    })
    const answered = (request: IncomingMessage, response: ServerResponse, text: string): void => {
      onAsked()
      if (cuts) {
        response.writeHead(200, { 'content-type': 'application/json', 'content-length': '100' }).write('{"data":')
        setImmediate(() => { response.destroy() })
        return
      }
      const [head, body, signature] = (request.headers.authorization ?? '').replace('Bearer ', '').split('.') as [string, string, string]
      const verified = createVerify('sha256').update(`${head}.${body}`).verify({ key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64url'))
      const send = (status: number, value: unknown): void => { response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value)) }
      if (!verified) { send(401, { errors: [{ detail: 'not verified' }] }); return }
      if (refuses !== undefined) { send(refuses, { errors: [{ detail: 'Apple said no.' }] }); return }
      const path = new URL(request.url ?? '/', 'http://apple').pathname
      if (request.method === 'POST') {
        posted.push(path)
        sent.set(path, JSON.parse(text))
        const refused = refusedPosts.get(path)
        if (refused !== undefined) { send(refused, { errors: [{ detail: 'Apple said no.' }] }); return }
        send(201, { data: { id: 'new', attributes: { seedId: 'TEAM123456' } } })
      } else if (path === '/v1/apps') send(200, { data: records })
      else if (path === '/v1/builds') send(200, { data: builds })
      else if (path === '/v1/users') send(200, { data: [{ id: 'u', attributes: { username: 'me@example.test', firstName: 'A', lastName: 'B' } }] })
      else if (path === '/v1/betaTesters') send(200, { data: [{ id: 'tester' }] })
      else if (path.endsWith('/betaGroups')) send(200, { data: groups })
      else if (path.startsWith('/v1/betaGroups/')) send(200, { data: testers })
      else if (path.endsWith('/appStoreVersions')) send(200, { data: versions })
      else send(200, { data: [] })
    }
    apple.listen(0, '127.0.0.1')
    await once(apple, 'listening')
  })
  afterEach(async () => {
    apple.close()
    apple.closeAllConnections()
    await once(apple, 'close')
  })

  const signal = new AbortController().signal
  const app = (): StoreApp => ({ project: { root, manager: 'npm', kind: 'expo', script: 'dev', builds: true }, name: 'Bite Count', place: 'chat\0app', user: 'me' })
  const store = (tools: Awaited<ReturnType<PhoneStoreOptions['tools']>> = 'ready'): PhoneStore => new PhoneStore({
    builds: {
      state: () => state,
      start: (_project: unknown, _name: string, job: PhoneBuildJob) => { jobs.push(job); state = { state: 'building' }; return state },
    } as unknown as PhoneBuilds,
    tools: () => Promise.resolve(tools),
    readKey: () => Promise.resolve(stored),
    writeKey: (given) => { stored = given; return Promise.resolve() },
    origin: `http://127.0.0.1:${String((apple.address() as AddressInfo).port)}`, timeoutMs: 5000,
  })

  it('asks for the key, then for the app\'s record, and then builds for the key\'s team', async () => {
    const way = store()
    expect(await way.state(app(), signal)).toEqual({ step: 'key' })
    expect(await way.enter(app(), { ...key, keyId: 'short' }, signal)).toEqual({ step: 'key', problem: 'key-id' })
    const asked = await way.enter(app(), key, signal)
    if (asked.step !== 'record') throw new Error(`the app stands at ${asked.step}`)
    expect(stored).toEqual(key)
    expect(posted).toEqual(['/v1/bundleIds'])
    expect(jobs).toEqual([])
    records = [{ id: '42', attributes: { bundleId: asked.identifier } }]
    expect(await way.start(app(), signal)).toEqual({ step: 'building' })
    expect(jobs).toEqual([{ target: 'ios', team: 'TEAM123456', key }])
    expect(posted.slice(-2)).toEqual(['/v1/betaGroups', '/v1/betaTesters'])
  })

  it('tells an app that Apple has from one it does not know, before anything was built', async () => {
    stored = key
    const way = store()
    expect(await way.state(app(), signal)).toEqual({ step: 'start' })
    records = [{ id: '42', attributes: { bundleId: await ensureIdentifier(diskFiles(root), 'chat\0app') } }]
    expect(await way.state(app(), signal)).toEqual({ step: 'start', added: true })
  })

  it('waits for Apple to list and prepare the build that was sent', async () => {
    stored = key
    const way = store()
    records = [{ id: '42', attributes: { bundleId: await ensureIdentifier(diskFiles(root), 'chat\0app') } }]
    builds = [{ id: 'b', attributes: { version: '1', processingState: 'VALID' } }]
    state = { state: 'sent', version: '2', at: Date.parse('2026-12-20T10:00:00Z') }
    expect(await way.state(app(), signal)).toEqual({ step: 'processing' })
    builds = [{ id: 'b', attributes: { version: '2', processingState: 'PROCESSING' } }]
    expect(await way.state(app(), signal)).toEqual({ step: 'processing' })
    builds = [{ id: 'b', attributes: { version: '2', processingState: 'VALID' } }]
    expect(await way.state(app(), signal)).toMatchObject({ step: 'testing', url: 'https://apps.apple.com/app/testflight/id899247664', app: '42' })
  })

  it('follows a build another computer sent after the one sent here, which Apple may never list', async () => {
    stored = key
    records = [{ id: '42', attributes: { bundleId: await ensureIdentifier(diskFiles(root), 'chat\0app') } }]
    state = { state: 'sent', version: '2', at: Date.parse('2026-12-20T10:00:00Z') }
    builds = [{ id: 'b', attributes: { version: '1', processingState: 'VALID', uploadedDate: '2026-12-20T01:59:00-08:00' } }]
    expect(await store().state(app(), signal)).toEqual({ step: 'processing' })
    builds = [{ id: 'c', attributes: { version: '7', processingState: 'VALID', uploadedDate: '2026-12-20T02:30:00-08:00' } }]
    expect(await store().state(app(), signal)).toMatchObject({ step: 'testing' })
  })

  it('adds the account holder to the testers where an earlier start stopped before it did', async () => {
    stored = key
    records = [{ id: '42', attributes: { bundleId: await ensureIdentifier(diskFiles(root), 'chat\0app') } }]
    groups = [{ id: 'own', attributes: { name: 'Team', isInternalGroup: true, hasAccessToAllBuilds: true } }]
    await store().start(app(), signal)
    expect(posted).toContain('/v1/betaTesters')
    expect(posted).not.toContain('/v1/betaGroups')
    expect(sent.get('/v1/betaTesters')).toMatchObject({ data: { relationships: { betaGroups: { data: [{ id: 'own' }] } } } })
    // A group that has its tester is left alone.
    posted = []
    state = { state: 'none' }
    testers = [{ id: 'tester' }]
    await store().start(app(), signal)
    expect(posted.filter(path => path.startsWith('/v1/beta'))).toEqual([])
  })

  it('ends with the request that asked, and tells that Apple was not reached only where it was not', async () => {
    stored = key
    await ensureIdentifier(diskFiles(root), 'chat\0app')
    const asking = new AbortController()
    cuts = true
    onAsked = () => { asking.abort() }
    await expect(store().state(app(), asking.signal)).rejects.toMatchObject({ name: 'AbortError' })
    onAsked = () => {}
    await expect(store().state(app(), signal)).rejects.toBeInstanceOf(AppStoreUnreachableError)
  })

  it('keeps no key Apple refuses, and tells what Apple said of anything else', async () => {
    refuses = 403
    expect(await store().enter(app(), key, signal)).toEqual({ step: 'key', problem: 'refused' })
    expect(stored).toBeUndefined()
    stored = key
    refuses = 409
    expect(await store().start(app(), signal)).toEqual({ step: 'failed', detail: 'Apple said no.' })
  })

  it('keeps no key that may read the account and not register an app', async () => {
    refusedPosts.set('/v1/bundleIds', 403)
    expect(await store().enter(app(), key, signal)).toEqual({ step: 'key', problem: 'refused' })
    expect(stored).toBeUndefined()
    refusedPosts.set('/v1/bundleIds', 409)
    expect(await store().enter(app(), key, signal)).toEqual({ step: 'failed', detail: 'Apple said no.' })
    expect(stored).toEqual(key)
  })

  it('adds an account holder who tests another app to a group whose name is free', async () => {
    stored = key
    records = [{ id: '42', attributes: { bundleId: await ensureIdentifier(diskFiles(root), 'chat\0app') } }]
    groups = [{ id: 'g', attributes: { name: 'Team', isInternalGroup: false } }]
    refusedPosts.set('/v1/betaTesters', 409)
    expect(await store().start(app(), signal)).toEqual({ step: 'building' })
    expect(posted.slice(-3)).toEqual(['/v1/betaGroups', '/v1/betaTesters', '/v1/betaTesters/tester/relationships/betaGroups'])
    expect(sent.get('/v1/betaGroups')).toMatchObject({ data: { attributes: { name: 'Team 2' } } })
  })

  it('tells how the newest version stands in the App Store, whatever order Apple lists them in', async () => {
    stored = key
    records = [{ id: '42', attributes: { bundleId: await ensureIdentifier(diskFiles(root), 'chat\0app') } }]
    builds = [{ id: 'b', attributes: { version: '2', processingState: 'VALID' } }]
    versions = [
      { id: 'old', attributes: { createdDate: '2026-01-02T00:00:00-08:00', appVersionState: 'READY_FOR_DISTRIBUTION' } },
      { id: 'new', attributes: { createdDate: '2026-12-01T00:00:00-08:00', appVersionState: 'IN_REVIEW' } },
    ]
    expect(await store().state(app(), signal)).toMatchObject({ step: 'testing', store: 'IN_REVIEW' })
  })

  it('says Apple gave no answer rather than that it refused', async () => {
    stored = key
    const way = store()
    const port = (apple.address() as AddressInfo).port
    apple.close()
    await once(apple, 'close')
    await expect(way.start(app(), signal)).rejects.toThrow(AppStoreUnreachableError)
    apple.listen(port, '127.0.0.1')
    await once(apple, 'listening')
  })

  it('asks nothing of a computer that cannot build iPhone apps', async () => {
    expect(await store('no-mac').state(app(), signal)).toEqual({ step: 'no-mac' })
    expect(await store('no-tools').start(app(), signal)).toEqual({ step: 'no-tools' })
  })
})
