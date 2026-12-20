/**
 * A phone app built for a phone, for Google Play and for TestFlight: what reaches the build's folder, what runs there,
 * who can download the file, and where the signing keys are.
 */
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import type { NetworkInterfaceInfo } from 'node:os'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SubprocessHandle, SubprocessSpawnSpec } from '@aeven/subprocess'
import { DevServers, type DevProject } from '../src/dev-server.ts'
import { appleFailureOf, buildFailureOf, buildNumberAt, PhoneBuilds, publicLines, reachableAddress, type PhoneBuildJob, type PhoneBuildState } from '../src/phone-builds.ts'

let root: string
let app: string
let builds: PhoneBuilds | undefined
let specs: SubprocessSpawnSpec[]
/** What the signing programs found while they ran. */
let seen: unknown[]

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'avn-phone-build-'))
  app = join(root, 'app')
  specs = []
  seen = []
  await mkdir(join(app, 'node_modules', 'left'), { recursive: true })
  await mkdir(join(app, 'src'))
  await writeFile(join(app, 'package.json'), '{}')
  await writeFile(join(app, 'app.json'), '{"expo":{"name":"App"}}')
  await writeFile(join(app, 'src', 'index.tsx'), 'one')
  await writeFile(join(app, '.env'), 'SECRET=hidden\nEXPO_PUBLIC_URL=https://example.test\n')
})

afterEach(async () => {
  await builds?.stopAll()
  builds = undefined
  await rm(root, { recursive: true, force: true })
})

/** A handle of a process that ended with the given status after writing what it would. */
function ended(work: Promise<unknown>, exitCode: number, output = ''): SubprocessHandle {
  const done = work.then(() => ({ exitCode, signal: null }))
  const reader = { readFrom: () => ({ text: output, nextOffset: output.length }) }
  return { done, collected: { stdout: reader }, terminate: () => {}, waitForExit: () => done } as unknown as SubprocessHandle
}

/** Write the native project Expo writes, as far as a build changes it. */
async function native(work: string, ios: boolean): Promise<void> {
  if (!ios) {
    await mkdir(join(work, 'android', 'app'), { recursive: true })
    await writeFile(join(work, 'android', 'app', 'build.gradle'), 'defaultConfig {\n  versionCode 1\n}\n')
    return
  }
  await mkdir(join(work, 'ios', 'App'), { recursive: true })
  await mkdir(join(work, 'ios', 'App.xcworkspace'))
  await writeFile(join(work, 'ios', 'App', 'Info.plist'), '<plist><dict>\n<key>CFBundleVersion</key>\n<string>1</string>\n</dict>\n</plist>\n')
}

/** Record whether the key file an Apple program names is there while it runs. */
async function apple(spec: SubprocessSpawnSpec): Promise<void> {
  const at = spec.argv.indexOf('-authenticationKeyPath')
  if (at !== -1) seen.push(await readFile(spec.argv[at + 1] as string, 'utf8'))
}

/** Builds whose package manager writes `node_modules` and whose Gradle writes the file, or fails with an output. */
function setUp(gradle: { readonly output?: string } = {}, downloadMs = 60_000, tools = true): { project: DevProject; builds: PhoneBuilds } {
  const servers = new DevServers({
    spawn: (spec) => {
      specs.push(spec)
      if (spec.argv.includes('install')) return ended(mkdir(join(spec.cwd, 'node_modules')), 0)
      if (spec.argv.includes('prebuild')) return ended(native(spec.cwd, spec.argv.includes('ios')), 0)
      if (spec.argv.includes('-genkeypair')) return ended(writeFile(join(spec.cwd, 'upload.p12'), 'a key'), 0)
      if (spec.cwd.endsWith('ios')) return ended(apple(spec), 0)
      if (gradle.output !== undefined) return ended(Promise.resolve(), 1, gradle.output)
      const bundle = spec.argv.includes(':app:bundleRelease')
      const folder = join(spec.cwd, 'android', 'app', 'build', 'outputs', bundle ? 'bundle' : 'apk', 'release')
      if (bundle) seen.push(existsSync((spec.env as Record<string, string>)['ORG_GRADLE_PROJECT_android.injected.signing.store.file'] as string))
      return ended(mkdir(folder, { recursive: true }).then(() => writeFile(join(folder, bundle ? 'app-release.aab' : 'app-release.apk'), 'the app')), 0)
    },
    resolve: command => Promise.resolve(command.startsWith('/') ? command : `/bin/${command}`),
    startTimeoutMs: 1000, installTimeoutMs: 1000, idleMs: 1000, maxIdle: 2, graceMs: 10, outputBytes: 1024, report: () => {},
  })
  builds = new PhoneBuilds({
    dir: join(root, 'builds'), servers, timeoutMs: 10_000, downloadMs, architectures: ['arm64-v8a'],
    tools: () => tools ? { sdkRoot: '/sdk', javaHome: '/java' } : undefined,
    address: () => Promise.resolve('127.0.0.1'),
  })
  return { project: { root: app, manager: 'npm', kind: 'expo', script: 'dev', builds: true }, builds }
}

/** Build the app and wait until the build ended. */
async function built(made: ReturnType<typeof setUp>, job: PhoneBuildJob = { target: 'android' }): Promise<PhoneBuildState> {
  expect(made.builds.start(made.project, 'My App', job)).toEqual({ state: 'building' })
  await vi.waitFor(() => { expect(made.builds.state(made.project, job.target).state).not.toBe('building') }, { timeout: 5000 })
  return made.builds.state(made.project, job.target)
}

describe('an Android build of a phone app', () => {
  it('runs in a folder of its own, without the values only the app\'s folder may hold', async () => {
    const made = setUp()
    expect((await built(made)).state).toBe('ready')
    expect((await readdir(app)).sort()).toEqual(['.env', 'app.json', 'node_modules', 'package.json', 'src'])
    const work = specs[0]?.cwd as string
    expect(work.startsWith(join(root, 'builds'))).toBe(true)
    expect(await readFile(join(work, '.env'), 'utf8')).toBe('EXPO_PUBLIC_URL=https://example.test\n')
    expect(existsSync(join(work, 'node_modules', 'left'))).toBe(false)
    const gradle = specs.at(-1) as SubprocessSpawnSpec
    expect(gradle.argv[0]).toBe('/java/bin/java')
    expect(gradle.argv).toContain('-PreactNativeArchitectures=arm64-v8a')
    expect(gradle.env).toMatchObject({ ANDROID_HOME: '/sdk', JAVA_HOME: '/java' })
  })

  it('draws the layers of the icon before the native project is written, in the build\'s own copy', async () => {
    await built(setUp())
    const icon = specs.findIndex(spec => spec.argv.some(argument => argument.includes('adaptiveIcon')))
    expect(icon).toBeGreaterThanOrEqual(0)
    expect(icon).toBeLessThan(specs.findIndex(spec => spec.argv.includes('prebuild')))
    expect(specs[icon]?.cwd.startsWith(join(root, 'builds'))).toBe(true)
  })

  it('keeps its packages and native project until what decides them changes', async () => {
    const made = setUp()
    await built(made)
    const work = specs[0]?.cwd as string
    await writeFile(join(work, 'android', 'cache'), '')
    await writeFile(join(app, 'src', 'index.tsx'), 'two')
    await built(made)
    expect(specs.filter(spec => spec.argv.includes('install'))).toHaveLength(1)
    expect(existsSync(join(work, 'android', 'cache'))).toBe(true)
    expect(await readFile(join(work, 'src', 'index.tsx'), 'utf8')).toBe('two')
    const prebuilds = () => specs.filter(spec => spec.argv.includes('prebuild')).length
    expect(prebuilds()).toBe(1)
    await writeFile(join(app, 'app.json'), '{"expo":{"name":"Other","icon":"./src/icon.png"}}')
    await built(made)
    expect(existsSync(join(work, 'android', 'cache'))).toBe(false)
    expect(prebuilds()).toBe(2)
    await writeFile(join(app, 'src', 'icon.png'), 'an icon')
    await built(made)
    expect(prebuilds()).toBe(3)
    await built(made)
    expect(prebuilds()).toBe(3)
    expect(specs.filter(spec => spec.argv.includes('install'))).toHaveLength(1)
  })

  it('serves the file at its own address only, until its time ends', async () => {
    const made = setUp({}, 1500)
    const state = await built(made)
    if (state.state !== 'ready') throw new Error(`the build ended as ${state.state}`)
    const answer = await fetch(state.url)
    expect(answer.headers.get('content-type')).toBe('application/vnd.android.package-archive')
    expect(answer.headers.get('content-disposition')).toContain('My%20App.apk')
    expect(await answer.text()).toBe('the app')
    expect((await fetch(new URL('/', state.url))).status).toBe(404)
    expect(state.qr.startsWith('<svg')).toBe(true)
    await vi.waitFor(() => { expect(made.builds.state(made.project, 'android')).toEqual({ state: 'none' }) }, { timeout: 5000 })
    await expect(fetch(state.url)).rejects.toThrow()
  })

  it('serves the file it made while a build for a store writes the native project anew', async () => {
    const made = setUp({}, 1500)
    const state = await built(made)
    if (state.state !== 'ready') throw new Error(`the build ended as ${state.state}`)
    const copies = async (): Promise<string[]> => (await readdir(join(root, 'builds'))).filter(name => name.endsWith('.apk'))
    await rm(join(specs[0]?.cwd as string, 'android'), { recursive: true })
    expect(await (await fetch(state.url)).text()).toBe('the app')
    expect(await copies()).toHaveLength(1)
    // The next build's file takes the place of this one's, and the last goes when its time ends.
    const next = await built(made)
    expect(next.state).toBe('ready')
    expect(await copies()).toHaveLength(1)
    await vi.waitFor(async () => { expect(await copies()).toEqual([]) }, { timeout: 5000 })
  })

  it('tells what Gradle says went wrong', async () => {
    const output = 'FAILURE: Build failed with an exception.\n\n* What went wrong:\nSDK location not found.\n> Set it.\n\n* Try:\n> Run with --info'
    expect(await built(setUp({ output }))).toEqual({ state: 'failed', detail: 'SDK location not found.\nSet it.' })
    expect(buildFailureOf('one\ntwo\n')).toBe('two')
  })

  it('starts for a phone app on a computer with the Android tools only', () => {
    const made = setUp({}, 1000, false)
    expect(made.builds.start(made.project, 'App', { target: 'android' })).toBe('no-android-tools')
    expect(made.builds.start({ ...made.project, kind: 'vite' }, 'App', { target: 'android' })).toBe('not-phone-app')
    expect(specs).toHaveLength(0)
  })
})

describe('a build for a store', () => {
  const key = { issuerId: 'issuer', keyId: 'ABCDE12345', privateKey: 'the private key' }

  it('signs the file for Google Play with a key no command line and no folder keeps', async () => {
    const made = setUp()
    const uploadKey = await made.builds.uploadKey('/java', new AbortController().signal)
    if (uploadKey === undefined) throw new Error('no key was made')
    expect(Buffer.from(uploadKey.store, 'base64').toString()).toBe('a key')
    const state = await built(made, { target: 'play', key: uploadKey })
    if (state.state !== 'made') throw new Error(`the build ended as ${state.state}`)
    expect(state.file.endsWith('app-release.aab')).toBe(true)
    expect(seen).toEqual([true])
    expect(specs.some(spec => spec.argv.join(' ').includes(uploadKey.password))).toBe(false)
    expect((await readdir(join(root, 'builds'))).filter(name => name.startsWith('key-'))).toEqual([])
    const work = specs.find(spec => spec.argv.includes('prebuild'))?.cwd as string
    const number = /versionCode (\d+)/.exec(await readFile(join(work, 'android', 'app', 'build.gradle'), 'utf8'))?.[1]
    expect(Number(number)).toBeGreaterThan(Number(buildNumberAt(Date.parse('2026-12-01'))))
  })

  it('sends an iPhone build to Apple, signed for upload with a key that is gone afterwards', async () => {
    const made = setUp()
    const before = Date.now()
    const state = await built(made, { target: 'ios', team: 'TEAM123456', key })
    if (state.state !== 'sent') throw new Error(`the build ended as ${JSON.stringify(state)}`)
    expect(state.at).toBeGreaterThanOrEqual(before)
    expect(state.version).toBe(buildNumberAt(state.at))
    expect(specs.filter(spec => spec.cwd.endsWith('ios')).map(spec => `${spec.argv[0]?.split('/').pop() ?? ''} ${spec.argv[1] ?? ''}`))
      .toEqual(['pod install', 'xcodebuild -workspace', 'codesign --force', 'xcodebuild -exportArchive'])
    expect(seen).toEqual(['the private key'])
    expect((await readdir(join(root, 'builds'))).filter(name => name.startsWith('key-'))).toEqual([])
    const info = await readFile(join(specs.at(-1)?.cwd as string, 'App', 'Info.plist'), 'utf8')
    expect(info).toContain(`<string>${state.version}</string>`)
    expect(info).toContain('<key>ITSAppUsesNonExemptEncryption</key><false/></dict>')
  })

  it('waits for the app\'s other build, whose folder it runs in', async () => {
    const made = setUp()
    made.builds.start(made.project, 'App', { target: 'android' })
    await built(made, { target: 'ios', team: 'TEAM123456', key })
    const places = specs.map(spec => spec.cwd.endsWith('ios') ? 'ios' : spec.argv.includes(':app:assembleRelease') ? 'android' : '').filter(place => place !== '')
    expect(places).toEqual(['android', 'ios', 'ios', 'ios', 'ios'])
    expect(made.builds.state(made.project, 'android').state).toBe('ready')
  })

  it('tells the errors Xcode names', () => {
    expect(appleFailureOf('/a.swift:1: error: no such module\nnote: x\nerror: no such module\n** FAILED **')).toBe('no such module')
    expect(appleFailureOf('one\ntwo')).toBe('two')
  })
})

describe('the address a phone reaches', () => {
  const entry = (address: string, netmask = '255.255.255.0'): NetworkInterfaceInfo =>
    ({ address, netmask, family: 'IPv4', mac: '', internal: false, cidr: null })

  it('is the default route\'s, and the local network\'s behind a VPN', () => {
    const interfaces = { bridge100: [entry('10.211.55.2')], en0: [entry('192.168.1.5')], utun4: [entry('10.8.0.2', '255.255.255.255')] }
    expect(reachableAddress('192.168.1.5', interfaces)).toBe('192.168.1.5')
    expect(reachableAddress('10.8.0.2', { en0: interfaces.en0, utun4: interfaces.utun4 })).toBe('192.168.1.5')
    expect(reachableAddress(undefined, {})).toBeUndefined()
  })
})

it('keeps only the lines of an environment file the app carries', () => {
  expect(publicLines('# note\nKEY=1\n export EXPO_PUBLIC_A=2\r\nEXPO_PUBLICITY=3')).toBe(' export EXPO_PUBLIC_A=2\n')
})
