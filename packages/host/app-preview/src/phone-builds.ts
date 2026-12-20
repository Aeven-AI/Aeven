/**
 * Phone apps built on this computer: an Android file for one's own phone, the Android file Google Play takes, and an
 * iPhone build sent to App Store Connect. A project is built in a folder of its own under Æven's data, so the native
 * projects, their caches and their packages never enter the app's folder or file sync. The file for one's own phone is
 * served on this computer's network at an address nobody can guess, shown as a QR code the phone's camera reads, and
 * for a limited time. Nothing about a build is stored for the account or sent to another device: an Android file is on
 * this computer, and what becomes of an iPhone build is asked of Apple.
 * @module
 */
import { createHash, randomBytes } from 'node:crypto'
import { createSocket } from 'node:dgram'
import { constants, createReadStream } from 'node:fs'
import { copyFile, cp, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import { networkInterfaces, type NetworkInterfaceInfo } from 'node:os'
import { basename, join } from 'node:path'
import { renderSVG } from 'uqr'
import type { AndroidBuildTools } from '@aeven/device'
import type { AppStoreKey } from './app-store.ts'
import type { DevProject, DevServers } from './dev-server.ts'

/** Why no build of an app can start. */
export type PhoneBuildRefusal =
  /** The folder holds no Expo project. */
  | 'not-phone-app'
  /** This Host builds no phone apps. */
  | 'unavailable'
  /** The Android SDK or a Java runtime is missing. */
  | 'no-android-tools'

/** The key an app's uploads to Google Play are signed with: a PKCS#12 store and its password. */
export interface UploadKey {
  /** The store's bytes, as base64. */
  readonly store: string
  readonly password: string
}

/** What a build makes and what it needs for that. */
export type PhoneBuildJob =
  /** The Android file one's own phone installs. */
  | { readonly target: 'android' }
  /** The Android file Google Play takes. */
  | { readonly target: 'play'; readonly key: UploadKey }
  /** An iPhone build, signed for the team and sent to App Store Connect with the key. */
  | { readonly target: 'ios'; readonly team: string; readonly key: AppStoreKey }

/** What a build makes. */
export type PhoneBuildTarget = PhoneBuildJob['target']

/** One build of an app as it stands. */
export type PhoneBuildState =
  /** No build was asked for, or the last one's address ended. */
  | { readonly state: 'none' }
  | { readonly state: 'building' }
  /** `qr` is an SVG document of `url`, which answers until `until`, in milliseconds since the epoch. */
  | { readonly state: 'ready'; readonly url: string; readonly qr: string; readonly until: number }
  /** The file for Google Play is at `file`. */
  | { readonly state: 'made'; readonly file: string }
  /** Apple holds the build with this number, whose making began `at`, in milliseconds since the epoch. */
  | { readonly state: 'sent'; readonly version: string; readonly at: number }
  /** `detail` is what the build said went wrong, empty when it said nothing. */
  | { readonly state: 'failed'; readonly detail: string }

/** What {@link PhoneBuilds} needs from its plugin. */
export interface PhoneBuildsOptions {
  /** Folder that holds each app's native project. */
  readonly dir: string
  /** Runs the builds' commands. */
  readonly servers: DevServers
  /** The machine's Android SDK and Java runtime, when it has both. */
  readonly tools: () => AndroidBuildTools | undefined
  /** How long one build may take, in milliseconds. */
  readonly timeoutMs: number
  /** How long a finished file can be downloaded, in milliseconds. */
  readonly downloadMs: number
  /** Processor types the file runs on, as Android names them. */
  readonly architectures: readonly string[]
  /** The computer's address on its network; {@link networkAddress} unless a test names one. */
  readonly address?: () => Promise<string | undefined>
}

/** Entries of the project's folder a build leaves out: what it makes itself, history and caches. */
const LEFT_OUT = new Set(['node_modules', 'android', 'ios', 'dist', '.git', '.expo', '.cache'])

/** Entries of the build's folder that stay between builds, so the next one takes a fraction of the first one's time. */
const KEPT = new Set(['node_modules', 'android', 'ios', '.expo'])

/** Files that decide the installed packages. */
const PACKAGE_FILES = ['package.json', 'package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lock', 'bun.lockb']

/** Files that hold an Expo project's settings. */
const CONFIG_FILES = ['app.json', 'app.config.js', 'app.config.ts']

/** Where Gradle writes the file a phone installs and the one Google Play takes. */
const OUTPUTS = {
  android: join('android', 'app', 'build', 'outputs', 'apk', 'release', 'app-release.apk'),
  play: join('android', 'app', 'build', 'outputs', 'bundle', 'release', 'app-release.aab'),
}

/** The name an upload key has in its store. */
const KEY_ALIAS = 'upload'

/** Environment of every build's commands. */
const BUILD_ENV = {
  CI: '1', EXPO_NO_TELEMETRY: '1', NO_COLOR: '1', FORCE_COLOR: '0', NODE_ENV: 'production',
}

/** How many of a compiler's errors a failed build names. */
const NAMED_ERRORS = 3

/**
 * Read what Gradle says went wrong from the end of its output.
 * @param output - the build's output.
 * @returns the cause it names, or the last line that says anything.
 */
export function buildFailureOf(output: string): string {
  const named = /\* What went wrong:\n([\s\S]*?)(?:\n\n|\n\* |$)/.exec(output)?.[1]
  const lines = (named ?? output).split('\n').map(line => line.replace(/^[\s>]+/, '').trim()).filter(line => line !== '')
  return (named === undefined ? lines.slice(-1) : lines).join('\n')
}

/**
 * Read what Xcode or CocoaPods says went wrong.
 * @param output - the program's output.
 * @returns the first errors it names, or the last line that says anything.
 */
export function appleFailureOf(output: string): string {
  const named = [...output.matchAll(/(?:^|\s)error: (.+)/g)].map(match => (match[1] as string).trim())
  return named.length === 0 ? buildFailureOf(output) : [...new Set(named)].slice(0, NAMED_ERRORS).join('\n')
}

/**
 * The number of a build sent to a store, above every earlier one whichever device sent it: the minutes since the epoch.
 * @param now - the time, in milliseconds since the epoch.
 * @returns the number.
 */
export function buildNumberAt(now: number): string {
  return String(Math.floor(now / 60_000))
}

/** A program of a Java runtime; an absolute path is started as it is, so Windows needs its extension. */
const javaProgram = (javaHome: string, name: string): string =>
  join(javaHome, 'bin', process.platform === 'win32' ? `${name}.exe` : name)

/** A property list of string and boolean values. */
function propertyList(values: Readonly<Record<string, string | boolean>>): string {
  const text = (value: string): string => value.replace(/&/g, '&amp;').replace(/</g, '&lt;')
  const entries = Object.entries(values).map(([key, value]) =>
    `<key>${text(key)}</key>${typeof value === 'string' ? `<string>${text(value)}</string>` : value ? '<true/>' : '<false/>'}`)
  return `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict>${entries.join('')}</dict></plist>\n`
}

/**
 * The lines of an environment file whose values the app carries in its own code, which anyone holding the app can
 * read. Every other line stays out of the build's folder.
 * @param text - the file's text.
 * @returns the public lines.
 */
export function publicLines(text: string): string {
  return text.split(/\r?\n/).filter(line => /^\s*(?:export\s+)?EXPO_PUBLIC_\w+\s*=/.test(line)).map(line => `${line}\n`).join('')
}

/**
 * The address a phone on the same network reaches this computer at: the one its default route uses, unless that is a
 * VPN's, whose other end is no phone.
 * @param route - the address of the default route, when there is one.
 * @param interfaces - the computer's network interfaces.
 * @returns the address, or undefined without a network.
 */
export function reachableAddress(route: string | undefined, interfaces: NodeJS.Dict<NetworkInterfaceInfo[]>): string | undefined {
  // A tunnel's address stands alone in its network.
  const shared = Object.values(interfaces).flatMap(entries => entries ?? [])
    .filter(entry => entry.family === 'IPv4' && !entry.internal && entry.netmask !== '255.255.255.255' && !entry.address.startsWith('169.254.'))
  return (shared.find(entry => entry.address === route) ?? shared[0])?.address
}

/**
 * Find this computer's address on its network.
 * @returns the address, or undefined without a network.
 */
export async function networkAddress(): Promise<string | undefined> {
  const route = await new Promise<string | undefined>((resolve) => {
    const socket = createSocket('udp4')
    const end = (address: string | undefined): void => { socket.close(); resolve(address) }
    socket.once('error', () => { end(undefined) })
    // Connecting a datagram socket sends nothing; it only picks the route to a public address.
    socket.connect(53, '192.0.2.1', () => { end(socket.address().address) })
  })
  return reachableAddress(route, networkInterfaces())
}

/** Where one target's state of a project folder is kept. */
const keyOf = (root: string, target: PhoneBuildTarget): string => `${target}\0${root}`

/** Put a value after what a pattern's first group finds in a file; a file without it is a project this cannot build. */
async function rewrite(file: string, place: RegExp, value: string): Promise<void> {
  const text = await readFile(file, 'utf8')
  if (!place.test(text)) throw new Error(`${basename(file)} has no place for ${value}.`)
  await writeFile(file, text.replace(place, (_, before: string) => `${before}${value}`))
}

/** A hash of the named files of a folder, with a missing one counted as empty. */
async function digestOf(folder: string, names: readonly string[]): Promise<string> {
  const hash = createHash('sha256')
  for (const name of names) {
    const bytes = await readFile(join(folder, name)).catch(() => undefined)
    hash.update(`${name}\0${String(bytes?.byteLength ?? -1)}\0`)
    if (bytes !== undefined) hash.update(bytes)
  }
  return hash.digest('hex')
}

/**
 * The files that decide an app's native project: its packages, its settings, and the files its settings name, such as
 * its icon or a plugin of its own.
 */
async function nativeFiles(folder: string): Promise<string[]> {
  const settings = await Promise.all(CONFIG_FILES.map(name => readFile(join(folder, name), 'utf8').catch(() => '')))
  const named = settings.flatMap(text => [...text.matchAll(/["'`]([^"'`\n]+\.\w+)["'`]/g)].map(match => match[1] as string))
  return [...PACKAGE_FILES, ...CONFIG_FILES, ...new Set(named)]
}

/**
 * Gives an app that names only one icon the two layers newer Android phones cut their icons from: the whole icon in the
 * middle two thirds, which is what they show, on the colour of its corner. Without them Android shows the icon small,
 * on a white plate. The app's own packages draw it, in its folder; an app without an icon stays as it is.
 */
const ICON_LAYERS = `
const { readFileSync, writeFileSync } = require('node:fs')
const { createRequire } = require('node:module')
const app = JSON.parse(readFileSync('app.json', 'utf8'))
const expo = app.expo
if (typeof expo?.icon === 'string' && expo.android?.icon === undefined && expo.android?.adaptiveIcon === undefined) {
  const packages = createRequire(process.cwd() + '/package.json')
  const Jimp = createRequire(createRequire(packages.resolve('expo/package.json')).resolve('@expo/image-utils/package.json'))('jimp-compact')
  Jimp.read(expo.icon).then(async (icon) => {
    const ground = (icon.getPixelColor(0, 0) | 0xff) >>> 0
    await new Jimp(1024, 1024, 0).composite(icon.cover(683, 683), 171, 171).writeAsync('aeven-icon-layer.png')
    const adaptiveIcon = { foregroundImage: './aeven-icon-layer.png', backgroundColor: '#' + (ground >>> 8).toString(16).padStart(6, '0') }
    writeFileSync('app.json', JSON.stringify({ ...app, expo: { ...expo, android: { ...expo.android, adaptiveIcon } } }))
  })
}
`

/** Builds phone apps and hands their Android files to phones on the computer's network. */
export class PhoneBuilds {
  /** By project folder and target. */
  private readonly states = new Map<string, PhoneBuildState>()
  /** The last build of each project folder; the next one waits for it, since they share the folder they run in. */
  private readonly turns = new Map<string, Promise<void>>()
  private readonly downloads = new Map<string, { readonly server: Server; readonly timer: NodeJS.Timeout; readonly file: string }>()
  private readonly closing = new AbortController()

  /** @param options - where builds are kept, what runs them and how long they and their files last. */
  constructor(private readonly options: PhoneBuildsOptions) {}

  /**
   * How a build of an app stands.
   * @param project - the app's project, or undefined for a folder that holds none.
   * @param target - what the build makes.
   * @returns the state, `none` for an app no such build was asked for.
   */
  state(project: DevProject | undefined, target: PhoneBuildTarget): PhoneBuildState {
    return (project === undefined ? undefined : this.states.get(keyOf(project.root, target))) ?? { state: 'none' }
  }

  /**
   * Start a build of an app; one of the same target already running goes on and is the one whose state is told.
   * @param project - the app's project, or undefined for a folder that holds none.
   * @param name - the app's name, which the downloaded file takes.
   * @param job - what to make.
   * @returns the state after the start, or why no build can start.
   */
  start(project: DevProject | undefined, name: string, job: PhoneBuildJob): PhoneBuildState | PhoneBuildRefusal {
    if (project?.kind !== 'expo') return 'not-phone-app'
    const tools = this.options.tools()
    if (job.target !== 'ios' && tools === undefined) return 'no-android-tools'
    const { root } = project
    const key = keyOf(root, job.target)
    const building: PhoneBuildState = { state: 'building' }
    if (this.states.get(key)?.state === 'building') return building
    if (job.target === 'android') void this.endDownload(root)
    this.states.set(key, building)
    const make = async (): Promise<PhoneBuildState> => {
      const signal = AbortSignal.any([this.closing.signal, AbortSignal.timeout(this.options.timeoutMs)])
      const copy = await this.prepared(project, signal)
      if (copy === undefined) return { state: 'failed', detail: '' }
      if (job.target === 'ios') return await this.sendToApple(project, copy, job, signal)
      const made = await this.android(project, copy, tools as AndroidBuildTools, job, signal)
      return made.state === 'made' && job.target === 'android' ? await this.offer(root, copy, made.file, name) : made
    }
    const turn = (this.turns.get(root) ?? Promise.resolve()).then(make)
      .catch((error: unknown): PhoneBuildState => ({ state: 'failed', detail: error instanceof Error ? error.message : String(error) }))
      .then((state) => { this.states.set(key, state) })
    this.turns.set(root, turn)
    return building
  }

  /**
   * Make the key an app's uploads to Google Play are signed with.
   * @param javaHome - the Java runtime's folder.
   * @param signal - aborts it.
   * @returns the key, or undefined when Java made none; the failure was reported.
   */
  async uploadKey(javaHome: string, signal: AbortSignal): Promise<UploadKey | undefined> {
    const folder = await mkdtemp(join(await this.home(), 'key-'))
    const password = randomBytes(24).toString('hex')
    try {
      const { ok } = await this.options.servers.run(
        { root: folder, manager: 'npm', kind: 'expo', script: '', builds: false }, javaProgram(javaHome, 'keytool'), [
          '-genkeypair', '-storetype', 'PKCS12', '-keystore', 'upload.p12', '-alias', KEY_ALIAS, '-keyalg', 'RSA', '-keysize', '2048',
          '-validity', '10000', '-dname', 'CN=Upload', '-storepass:env', 'UPLOAD_KEY_PASSWORD',
        ], 'upload key', { UPLOAD_KEY_PASSWORD: password }, signal)
      return ok ? { store: (await readFile(join(folder, 'upload.p12'))).toString('base64'), password } : undefined
    } finally {
      await rm(folder, { recursive: true, force: true })
    }
  }

  /** Stop every build and download, and wait until the builds' processes are gone. */
  async stopAll(): Promise<void> {
    this.closing.abort()
    await Promise.all(this.turns.values())
    await Promise.all([...this.downloads.keys()].map(root => this.endDownload(root)))
  }

  /** The folder that holds every build, which only its owner opens. */
  private async home(): Promise<string> {
    await mkdir(this.options.dir, { recursive: true, mode: 0o700 })
    return this.options.dir
  }

  /** The copy of the project that is built, with its packages; undefined when they could not be installed. */
  private async prepared(project: DevProject, signal: AbortSignal): Promise<DevProject | undefined> {
    signal.throwIfAborted()
    const work = join(await this.home(), createHash('sha256').update(project.root).digest('hex').slice(0, 24))
    await this.refresh(project.root, work)
    signal.throwIfAborted()
    const copy: DevProject = { ...project, root: work }
    return await this.options.servers.install(copy) ? copy : undefined
  }

  /**
   * Have Expo write a platform's native project, unless the one there still fits. Expo writes it anew each time, after
   * which all of it would be compiled again.
   * @param then - what completes a project just written.
   * @returns what went wrong, or undefined.
   */
  private async native(
    project: DevProject, copy: DevProject, platform: 'android' | 'ios', env: Readonly<Record<string, string>>, signal: AbortSignal,
    then: () => Promise<string | undefined>,
  ): Promise<string | undefined> {
    const stamp = `${copy.root}.native-${platform}`
    const digest = await digestOf(project.root, await nativeFiles(project.root))
    if (await readFile(stamp, 'utf8').catch(() => undefined) === digest) return undefined
    await rm(stamp, { force: true })
    await rm(join(copy.root, platform), { recursive: true, force: true })
    const cli = join(copy.root, 'node_modules', 'expo', 'bin', 'cli')
    // Drawn in the copy: the app itself keeps one picture, so a new icon leaves no old layer behind.
    if (platform === 'android') await this.options.servers.run(copy, 'node', ['-e', ICON_LAYERS], 'Android icon', env, signal)
    const { ok, output } = await this.options.servers.run(
      copy, 'node', [cli, 'prebuild', '--platform', platform, '--no-install'], `${platform} project`, env, signal)
    const failure = ok ? await then() : buildFailureOf(output)
    if (failure === undefined) await writeFile(stamp, digest)
    return failure
  }

  /** Build an Android file. */
  private async android(
    project: DevProject, copy: DevProject, tools: AndroidBuildTools, job: Exclude<PhoneBuildJob, { target: 'ios' }>, signal: AbortSignal,
  ): Promise<Extract<PhoneBuildState, { state: 'made' | 'failed' }>> {
    const env = { ...BUILD_ENV, ANDROID_HOME: tools.sdkRoot, JAVA_HOME: tools.javaHome }
    const folder = join(copy.root, 'android')
    const unwritten = await this.native(project, copy, 'android', env, signal, () => Promise.resolve(undefined))
    if (unwritten !== undefined) return { state: 'failed', detail: unwritten }
    const gradle = async (task: string, more: Readonly<Record<string, string>>, args: readonly string[]): Promise<string | undefined> => {
      const { ok, output } = await this.options.servers.run(copy, javaProgram(tools.javaHome, 'java'), [
        // The wrapper's own program, which its script starts too; a process needs no shell for it on Windows either.
        '-classpath', join(folder, 'gradle', 'wrapper', 'gradle-wrapper.jar'), 'org.gradle.wrapper.GradleWrapperMain',
        '--project-dir', folder, task, '--no-daemon', '--console=plain',
        // A compiler process of Kotlin's own would outlive the build.
        '-Pkotlin.compiler.execution.strategy=in-process', ...args,
      ], 'Android build', { ...env, ...more }, signal)
      return ok ? undefined : buildFailureOf(output)
    }
    let failure: string | undefined
    if (job.target === 'android') {
      failure = await gradle(':app:assembleRelease', {}, [`-PreactNativeArchitectures=${this.options.architectures.join(',')}`])
    } else {
      const settings = join(folder, 'app', 'build.gradle')
      await rewrite(settings, /(\bversionCode\s+)\d+/, buildNumberAt(Date.now()))
      const store = await mkdtemp(join(await this.home(), 'key-'))
      try {
        const file = join(store, 'upload.p12')
        await writeFile(file, Buffer.from(job.key.store, 'base64'), { mode: 0o600 })
        // Gradle reads these as properties; on the command line every program on the computer could read the password.
        const property = (name: string, value: string): Record<string, string> => ({ [`ORG_GRADLE_PROJECT_android.injected.signing.${name}`]: value })
        failure = await gradle(':app:bundleRelease', {
          ...property('store.file', file), ...property('store.password', job.key.password),
          ...property('key.alias', KEY_ALIAS), ...property('key.password', job.key.password),
        }, [])
      } finally {
        await rm(store, { recursive: true, force: true })
      }
    }
    return failure === undefined ? { state: 'made', file: join(copy.root, OUTPUTS[job.target]) } : { state: 'failed', detail: failure }
  }

  /** Build the app for iPhone and send it to App Store Connect. */
  private async sendToApple(
    project: DevProject, copy: DevProject, job: Extract<PhoneBuildJob, { target: 'ios' }>, signal: AbortSignal,
  ): Promise<PhoneBuildState> {
    const folder = join(copy.root, 'ios')
    // CocoaPods refuses a terminal of another encoding.
    const env = { ...BUILD_ENV, LANG: 'en_US.UTF-8' }
    const step = async (program: string, args: readonly string[]): Promise<string | undefined> => {
      const { ok, output } = await this.options.servers.run({ ...copy, root: folder }, program, args, 'iPhone build', env, signal)
      return ok ? undefined : appleFailureOf(output)
    }
    const unwritten = await this.native(project, copy, 'ios', env, signal, () => step('pod', ['install']))
    if (unwritten !== undefined) return { state: 'failed', detail: unwritten }
    const workspace = (await readdir(folder)).find(name => name.endsWith('.xcworkspace'))
    if (workspace === undefined) return { state: 'failed', detail: '' }
    const scheme = workspace.slice(0, -'.xcworkspace'.length)
    const at = Date.now()
    const version = buildNumberAt(at)
    const info = join(folder, scheme, 'Info.plist')
    await rewrite(info, /(<key>CFBundleVersion<\/key>\s*<string>)[^<]*/, version)
    if (!(await readFile(info, 'utf8')).includes('ITSAppUsesNonExemptEncryption')) {
      // Apple holds a build back until its export question is answered. An app that uses only the system's encryption,
      // as HTTPS is, answers it so; an app with its own states that in its settings.
      await rewrite(info, /()(?=<\/dict>\s*<\/plist>)/, '<key>ITSAppUsesNonExemptEncryption</key><false/>')
    }
    const archive = join(folder, 'App.xcarchive')
    const entitlements = join(folder, scheme, `${scheme}.entitlements`)
    // An app that asks for nothing may have no such file.
    const asks = await stat(entitlements).then(() => true, () => false)
    const secrets = await mkdtemp(join(await this.home(), 'key-'))
    try {
      // Xcode signs an archive for the team's own devices, which takes a registered one. This one is signed for upload
      // when it is exported, which grants what the app's own signature, made here by nobody, asks for.
      const failure = await step('xcodebuild', [
        '-workspace', workspace, '-scheme', scheme, '-configuration', 'Release', '-destination', 'generic/platform=iOS',
        '-archivePath', archive, '-derivedDataPath', join(folder, 'DerivedData'), '-quiet', 'archive',
        'CODE_SIGNING_ALLOWED=NO',
      ]) ?? await step('codesign', [
        '--force', '--sign', '-', ...asks ? ['--entitlements', entitlements] : [],
        join(archive, 'Products', 'Applications', `${scheme}.app`),
      ])
      if (failure !== undefined) return { state: 'failed', detail: failure }
      const keyFile = join(secrets, `AuthKey_${job.key.keyId}.p8`)
      const options = join(secrets, 'export.plist')
      await writeFile(keyFile, job.key.privateKey, { mode: 0o600 })
      await writeFile(options, propertyList({
        method: 'app-store-connect', destination: 'upload', teamID: job.team, signingStyle: 'automatic', manageAppVersionAndBuildNumber: false,
      }))
      const refused = await step('xcodebuild', [
        '-exportArchive', '-archivePath', archive, '-exportOptionsPlist', options, '-exportPath', join(folder, 'export'),
        '-allowProvisioningUpdates', '-authenticationKeyPath', keyFile, '-authenticationKeyID', job.key.keyId,
        '-authenticationKeyIssuerID', job.key.issuerId,
      ])
      return refused === undefined ? { state: 'sent', version, at } : { state: 'failed', detail: refused }
    } finally {
      await rm(secrets, { recursive: true, force: true })
      await rm(archive, { recursive: true, force: true })
    }
  }

  /** Bring the build's folder to the project as it is now, keeping what makes the next build fast while it still fits. */
  private async refresh(root: string, work: string): Promise<void> {
    await mkdir(work, { recursive: true })
    const stamp = `${work}.packages`
    const digest = await digestOf(root, PACKAGE_FILES)
    if (await readFile(stamp, 'utf8').catch(() => undefined) !== digest) {
      await rm(join(work, 'node_modules'), { recursive: true, force: true })
      await writeFile(stamp, digest)
    }
    for (const entry of await readdir(work)) if (!KEPT.has(entry)) await rm(join(work, entry), { recursive: true, force: true })
    for (const entry of await readdir(root)) {
      if (LEFT_OUT.has(entry)) continue
      if (entry.startsWith('.env')) await writeFile(join(work, entry), publicLines(await readFile(join(root, entry), 'utf8')))
      else await cp(join(root, entry), join(work, entry), { recursive: true, verbatimSymlinks: true })
    }
  }

  /**
   * Serve a finished file on the computer's network until its time ends, from a copy of its own: a build for a store
   * writes the native project anew while a phone still downloads.
   */
  private async offer(root: string, copy: DevProject, made: string, name: string): Promise<PhoneBuildState> {
    const address = await (this.options.address ?? networkAddress)()
    if (address === undefined) throw new Error('This computer is not on a network.')
    const prefix = `${basename(copy.root)}.offer-`
    const home = await this.home()
    for (const entry of await readdir(home)) {
      // A file another program still reads stays until the next build.
      if (entry.startsWith(prefix)) await rm(join(home, entry), { force: true }).catch(() => undefined)
    }
    const file = join(home, `${prefix}${randomBytes(8).toString('hex')}.apk`)
    await copyFile(made, file, constants.COPYFILE_FICLONE)
    const { size } = await stat(file)
    const path = `/${randomBytes(16).toString('hex')}/${encodeURIComponent(name)}.apk`
    const server = createServer((request, response) => {
      if (request.url !== path || (request.method !== 'GET' && request.method !== 'HEAD')) {
        response.writeHead(404).end()
        return
      }
      response.writeHead(200, {
        'content-type': 'application/vnd.android.package-archive',
        'content-length': String(size),
        'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name)}.apk`,
        'cache-control': 'no-store',
      })
      if (request.method === 'HEAD') {
        response.end()
        return
      }
      const bytes = createReadStream(file)
      bytes.once('error', () => { response.destroy() })
      response.once('close', () => { bytes.destroy() })
      bytes.pipe(response)
    })
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, address, resolve)
    })
    const bound = server.address()
    const url = `http://${address}:${String(typeof bound === 'object' && bound !== null ? bound.port : 0)}${path}`
    const timer = setTimeout(() => {
      void this.endDownload(root)
      this.states.delete(keyOf(root, 'android'))
    }, this.options.downloadMs)
    timer.unref()
    this.downloads.set(root, { server, timer, file })
    return { state: 'ready', url, qr: renderSVG(url, { border: 2 }), until: Date.now() + this.options.downloadMs }
  }

  /** Stop serving an app's file; a download already running is let finish. */
  private async endDownload(root: string): Promise<void> {
    const download = this.downloads.get(root)
    if (download === undefined) return
    this.downloads.delete(root)
    clearTimeout(download.timer)
    download.server.close()
    download.server.closeIdleConnections()
    // A system that keeps a file a download reads leaves it for the next build to remove.
    await rm(download.file, { force: true }).catch(() => undefined)
  }
}
