/**
 * Several real Æven devices of one account, or of a few people who share a project: each is an `avn` Host of its own
 * in a home folder of its own, with the plugins the desktop app or Aeven Web ships, syncing through the stand-in
 * servers of {@link StandIns}. A device can be taken off the network, switched off, or killed.
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, beforeAll, describe, it, onTestFailed } from 'vitest'
import { resolveExampleLaunch } from '@aeven/loader-smoke'
import { SYNCTHING_VERSION } from '../../../desktop/scripts/syncthing-runtime.ts'
import { StandIns, type Person } from './stand-ins.ts'

const REPOSITORY = resolve(import.meta.dirname, '../../../..')
/** Longest a Host may take to answer after it starts, on a computer that runs other checks as well. */
const START_MS = 120_000
/** Longest a Host may take to stop before the test fails it. */
const STOP_MS = 30_000
/** How often a condition is read again. */
const READ_AGAIN_MS = 50
/** Longest a change may take to reach another device. */
export const ARRIVES_MS = 60_000

/** What kind of Host a device runs: the desktop app's, or Aeven Web's, which phones and browsers use. */
export type DeviceKind = 'desktop' | 'cloud'

/**
 * The Syncthing executable the desktop app uses in this checkout, or the one `AVN_SYNCTHING` names.
 * @returns its path.
 * @throws {Error} when there is none, because file sync would then be left out of the test without a word.
 */
export function syncthing(): string {
  const named = process.env.AVN_SYNCTHING
  const path = named ?? join(
    REPOSITORY, 'apps/desktop/.desktop-build/development/runtime', `syncthing-v${SYNCTHING_VERSION}`,
    process.platform === 'win32' ? 'syncthing.exe' : 'syncthing',
  )
  if (existsSync(path)) return path
  throw new Error(`The device test needs Syncthing ${SYNCTHING_VERSION}, and ${path} does not exist. `
    + 'Run `pnpm dev:desktop` once, which installs it, or name an executable in AVN_SYNCTHING.')
}

/** A loopback port nobody holds at this moment; a Host that finds it taken is started again on another. */
async function freePort(): Promise<number> {
  const server = createServer()
  await new Promise<void>((done) => { server.listen(0, '127.0.0.1', done) })
  const { port } = server.address() as AddressInfo
  await new Promise((done) => { server.close(done) })
  return port
}

/**
 * Read until there is an answer.
 * @param what - what is waited for, for the failure.
 * @param read - the answer, or undefined or false while there is none; an error counts as none and is told on failure.
 * @param ms - longest wait.
 * @returns the answer.
 */
export async function until<T>(
  what: string, read: () => Promise<T | undefined | false> | T | undefined | false, ms = ARRIVES_MS,
): Promise<T> {
  const end = Date.now() + ms
  let last: unknown
  for (;;) {
    try {
      const value = await read()
      if (value !== undefined && value !== false) return value
    } catch (error) {
      last = error
    }
    if (Date.now() > end) {
      const detail = last instanceof Error ? last.message : typeof last === 'string' ? last : JSON.stringify(last)
      throw new Error(`waited ${String(ms / 1000)} s for: ${what}${last === undefined ? '' : `\n  last answer: ${detail.slice(0, 1200)}`}`)
    }
    await new Promise((done) => { setTimeout(done, READ_AGAIN_MS) })
  }
}

/** The process of one device, its home, and its switches. */
class Host {
  readonly home: string
  readonly avnHome: string
  private child: ChildProcess | undefined
  private port = 0
  private syncPort = 0
  private relay = ''
  private output = ''
  /** Whether the device has been on the network. */
  joined = true

  constructor(
    readonly name: string, readonly kind: DeviceKind, readonly standIns: StandIns,
    private readonly root: string, private readonly clockMs: number,
  ) {
    this.home = join(root, name)
    this.avnHome = join(this.home, '.aeven')
    mkdirSync(join(this.avnHome, 'profiles'), { recursive: true })
    mkdirSync(join(this.home, 'work'), { recursive: true })
    writeFileSync(join(this.home, '.gitconfig'), '[user]\n\tname = Device Test\n\temail = device@devices.test\n[init]\n\tdefaultBranch = main\n')
  }

  get url(): string {
    return `http://127.0.0.1:${String(this.port)}`
  }

  get syncthingHome(): string {
    return join(this.avnHome, 'file-sync', 'syncthing')
  }

  /** Whether the Host's process runs. */
  get running(): boolean {
    return this.child !== undefined && this.child.exitCode === null && this.child.signalCode === null
  }

  /** The last lines this Host wrote, for a failure. */
  get tail(): string {
    return this.output.split('\n').slice(-25).join('\n')
  }

  /** The rows a test composition changes: local addresses, and no search for other devices on the real network. */
  private patch(): string {
    const fileSync = [
      '- id: file-sync-syncthing', '  config:', `    binary: ${syncthing()}`, `    home: ${this.syncthingHome}`,
      `    listenAddresses: ['tcp://127.0.0.1:${String(this.syncPort)}']`,
      `    discoveryServers: ['${this.standIns.url}/lookup/${this.name}/?insecure&noannounce']`,
      '    localDiscovery: false', '    relays: false',
    ]
    const sync = ['- id: sync-yjs', '  config:', `    relayUrl: ${this.relay}`, `    deviceName: ${this.name}`, '    lan: false']
    if (this.kind === 'desktop') {
      return [
        ...sync, ...fileSync,
        // The desktop patch serves the window through its own shell; these rows serve it over HTTP instead.
        '- id: web-startup', '  disabled: false',
        '- id: webserver', '  inject: [webStartup]', '  config:', '    host: 127.0.0.1', `    port: ${String(this.port)}`, '    portInUse: fail', '    compression: none',
        '- id: web-runtime', '  disabled: false',
        '- id: connection', '  inject: [webRuntime]', '  config:', '    trustedHosts: !!js ctx.webRuntime.trustedHosts',
        '- id: web-surface', '  disabled: true',
        // Chats of this account write where the app keeps them; the film renderer is of no use here.
        '- id: motion', '  disabled: true', '- id: motion-hyperframes', '  disabled: true', '- id: api-motion', '  disabled: true', '',
      ].join('\n')
    }
    return [
      ...sync, '    keepConnected: true', ...fileSync, '    ignorePerms: true',
      // The jail needs a server set up for it, so commands run in the ordinary sandbox of this machine.
      '- id: sandbox-jail', '  disabled: true', '- id: sandbox', '  disabled: false',
      '- id: subprocess', '  disabled: false', '- id: subprocess-executor', '  disabled: true',
      // The server's rule keeps 10 % of its disk free; a computer that runs tests has less.
      '- id: workspace-file-sync', '  config:', "    managedRoot: !!js avnHomePath('sandbox', 'accounts')", '    maxFreeDiskBytes: 1000000',
      '- id: workspace-git-sync', '  config:', "    managedRoot: !!js avnHomePath('sandbox', 'accounts')", '    maxFreeDiskBytes: 1000000',
      '    prepareDependencies: false', "    checkpointSkip: ['.npm', '.local', '.cache']", '',
    ].join('\n')
  }

  private environment(): NodeJS.ProcessEnv {
    const { url } = this.standIns
    const temporary = join(this.root, 'tmp')
    mkdirSync(temporary, { recursive: true })
    return {
      // Nothing else of the caller's environment reaches a Host, so no key and no address of a real server does.
      PATH: this.kind === 'cloud' && process.platform === 'darwin' ? `${join(import.meta.dirname, 'bin')}:${process.env.PATH ?? ''}` : process.env.PATH,
      HOME: this.home, AVN_HOME: this.avnHome, AVN_AGENTS_HOME: join(this.home, '.agents'), TMPDIR: temporary, LANG: 'en_US.UTF-8',
      GIT_CONFIG_NOSYSTEM: '1', NODE_NO_WARNINGS: '1',
      ...this.clockMs === 0 ? {} : { AVN_TEST_CLOCK_MS: String(this.clockMs), NODE_OPTIONS: `--import=${pathToFileURL(join(import.meta.dirname, 'clock.mjs')).href}` },
      AVN_PERMISSION_MODE: 'workspace-write', AVN_SYNCTHING: syncthing(),
      AEVEN_API_URL: url, AEVEN_GATEWAY_URL: url, AEVEN_WEB_URL: url, AEVEN_MEDIA_URL: url,
      AEVEN_HELP_CENTER_URL: url, AEVEN_BRAND_URL: url,
      AEVEN_OAUTH_X_URL: url, AEVEN_OAUTH_APPLE_URL: url, AEVEN_OAUTH_GOOGLE_URL: url,
      AEVEN_OAUTH_PASSKEY_URL: url, AEVEN_TEMPLATE_PICTURES_URL: url,
      AVN_PUBLIC_SITE_ORIGIN: 'https://{name}.sites.test',
      AEVEN_SOCKET_URL: `${url.replace('http', 'ws')}/socket`, AEVEN_SYNC_URL: this.relay,
      HTTP_PROXY: url, HTTPS_PROXY: url, NO_PROXY: '127.0.0.1,localhost',
      ...this.kind === 'cloud'
        ? {
          AVN_HOSTED_SANDBOX: '1', AVN_HOSTED_PORT: String(this.port), AVN_HOSTED_TRUSTED_HOSTS: `127.0.0.1:${String(this.port)}`,
          AVN_HOSTED_PREVIEW_ORIGIN: `http://{name}.localhost:${String(this.port)}`,
        }
        : {},
    }
  }

  /** Start the Host and wait until it answers; on a port somebody took meanwhile, start it on another. */
  async start(): Promise<void> {
    for (let attempt = 1; ; attempt++) {
      this.port = await freePort()
      this.syncPort ||= await freePort()
      this.relay ||= await this.standIns.admit(this.name, this.syncthingHome)
      if (await this.launch()) return
      if (attempt === 3 || !this.output.includes('EADDRINUSE')) throw new Error(`${this.name} did not start:\n${this.tail}`)
    }
  }

  private async launch(): Promise<boolean> {
    const patch = join(this.home, 'patch.yml')
    writeFileSync(patch, this.patch())
    const launch = resolveExampleLaunch({
      srcBin: join(REPOSITORY, 'apps/cli/src/bin.ts'), tsconfigPath: join(REPOSITORY, 'tsconfig.json'), sourceImport: 'tsx/esm',
      env: this.environment(),
      configArgs: this.kind === 'cloud'
        ? ['hosted', '--patch', patch]
        : ['web', '--patch', join(REPOSITORY, 'apps/desktop-host/config/desktop.cordis.patch.yml'), '--patch', patch, '--no-open'],
    })
    // Its own process group, so ending the test ends whatever the Host started.
    const child = spawn(launch.command, launch.args, { cwd: join(this.home, 'work'), env: launch.env, stdio: ['ignore', 'pipe', 'pipe'], detached: true })
    this.child = child
    return await new Promise<boolean>((done) => {
      const slow = setTimeout(() => { done(false) }, START_MS)
      let started = ''
      const take = (part: Buffer): void => {
        this.output = (this.output + part.toString()).slice(-60_000)
        started += part.toString()
        if (/avn (?:web|hosted): http/u.test(started)) { clearTimeout(slow); done(true) }
      }
      child.stdout.on('data', take)
      child.stderr.on('data', take)
      child.once('exit', () => { clearTimeout(slow); done(false) })
    })
  }

  /** Switch the device off the way quitting the app does, or with `SIGKILL` as a crash or a pulled plug does. */
  async stop(signal: 'SIGTERM' | 'SIGKILL' = 'SIGTERM'): Promise<void> {
    const child = this.child
    if (child === undefined || !this.running) return
    // `close` follows the last line the Host wrote.
    const gone = new Promise<void>((done) => { child.once('close', () => { done() }) })
    let last = ''
    child.stderr?.on('data', (part: Buffer) => { last += part.toString() })
    child.kill(signal)
    let slow: NodeJS.Timeout | undefined
    const late = new Promise<'late'>((done) => { slow = setTimeout(() => { done('late') }, STOP_MS) })
    const outcome = await Promise.race([gone, late])
    clearTimeout(slow)
    if (signal === 'SIGTERM' && last.includes('did not finish disposing')) {
      throw new Error(`${this.name} had to be forced to stop:\n${this.tail}`)
    }
    if (outcome !== 'late') return
    child.kill('SIGKILL')
    await gone
    throw new Error(`${this.name} did not stop within ${String(STOP_MS / 1000)} s:\n${this.tail}`)
  }
}

/** One device with a person signed in. */
export class Device {
  constructor(private readonly host: Host, readonly person: Person) {}

  get name(): string { return this.host.name }
  get kind(): DeviceKind { return this.host.kind }
  get home(): string { return this.host.home }
  get url(): string { return this.host.url }
  /** The folder for temporary files, where a command of any chat may write. */
  get temporary(): string { return join(this.home, '..', 'tmp') }
  get standIns(): StandIns { return this.host.standIns }
  /** Aeven's data folder on this device. */
  get avnHome(): string { return this.host.avnHome }
  /** The person's Æven folder on this device. */
  get folder(): string {
    return this.kind === 'cloud' ? join(this.avnHome, 'sandbox', 'accounts', this.person.userId) : join(this.home, 'Documents', 'Aeven')
  }

  /**
   * The same device with somebody else signed in, as another browser on Aeven Web is.
   * @param name - the person.
   * @returns the device as that person sees it.
   */
  as(name: string): Device {
    return new Device(this.host, this.standIns.people.get(name)!)
  }

  /**
   * Send a request as a signed-in page does.
   * @param path - the route.
   * @param body - the JSON body.
   * @returns the status and the answer.
   */
  async post(path: string, body: unknown): Promise<{ status: number; body: unknown }> {
    const response = await fetch(`${this.url}${path}`, {
      method: 'POST', body: JSON.stringify(body),
      headers: { 'content-type': 'application/json', authorization: `Bearer ${this.person.access}`, cookie: `refreshToken=${this.person.refresh}` },
    })
    const text = await response.text()
    try {
      return { status: response.status, body: JSON.parse(text) as unknown }
    } catch {
      // A route that answers plain text, such as a refusal.
      return { status: response.status, body: text }
    }
  }

  /**
   * Call a Remote method as a page does.
   * @param method - namespace and method, such as `session/create`.
   * @param args - the arguments by name.
   * @returns the method's value.
   * @throws {Error} when the Host refuses, with its answer.
   */
  // The caller names the fields it reads; the answer comes over the wire, where no type reaches.
  async call<T>(method: string, args: object = {}): Promise<T> {
    const { status, body } = await this.post(`/api/${method}`, { type: 'client-request', rpcId: randomUUID(), method, payload: { args } })
    const answer = body as { error?: unknown; result?: unknown; payload?: { error?: unknown; result?: unknown } }
    const refuse = (why: unknown): Error => new Error(`${this.name} ${method}: ${String(status)} ${JSON.stringify(why).slice(0, 600)}`)
    if (status !== 200 || answer.error !== undefined || answer.payload?.error !== undefined) throw refuse(body)
    let raw: unknown = answer.result ?? answer.payload?.result ?? answer.payload
    while (typeof raw === 'object' && raw !== null && 'ok' in raw) {
      const envelope = raw as { ok?: unknown; value?: unknown; error?: unknown }
      if (envelope.ok === false) throw refuse(envelope.error)
      if (envelope.ok !== true) break
      raw = envelope.value
    }
    return raw as T
  }

  /**
   * The first frame of a feed a page holds open.
   * @param endpoint - namespace and method, such as `workspace/follow`.
   * @param args - the arguments by name.
   * @returns the frame.
   */
  async first<T>(endpoint: string, args: object = {}): Promise<T> {
    const socket = new WebSocket(`${this.url.replace('http', 'ws')}/api/remote.mux`, ['avn.remote', `avn.bearer.${this.person.access}`])
    try {
      return await new Promise<T>((done, fail) => {
        const slow = setTimeout(() => { fail(new Error(`${this.name} ${endpoint}: no first frame`)) }, 15_000)
        const settle = (end: () => void): void => { clearTimeout(slow); end() }
        socket.onopen = () => { socket.send(JSON.stringify({ type: 'open', streamId: 's', endpoint, payload: { args } })) }
        socket.onerror = () => { settle(() => { fail(new Error(`${this.name} ${endpoint}: the connection failed`)) }) }
        socket.onmessage = (event) => {
          const message = JSON.parse(String(event.data)) as { type: string; value: T }
          settle(() => { if (message.type === 'item') done(message.value); else fail(new Error(JSON.stringify(message))) })
        }
      })
    } finally {
      socket.close()
    }
  }

  /** Wait until this device is connected to the relay and has sent what it had. */
  async online(): Promise<void> {
    await until(`${this.name} is online`, async () => (await this.call<{ state: string }>('sync/status')).state === 'online')
  }

  /** Take this device off the network while it keeps running. */
  async leaveNetwork(): Promise<void> {
    await this.standIns.cut(this.name)
    await until(`${this.name} is offline`, async () => (await this.call<{ state: string }>('sync/status')).state !== 'online')
  }

  /** Put this device back on the network. */
  async joinNetwork(): Promise<void> {
    this.host.joined = true
    this.standIns.join(this.name)
    await this.online()
  }

  /** Quit the app on this device. */
  async switchOff(): Promise<void> {
    await this.host.stop()
  }

  /** End the app without a warning, as a crash or an empty battery does. */
  async crash(): Promise<void> {
    await this.host.stop('SIGKILL')
  }

  /** Bring the device back as scenarios find it: on, on the network, and syncing. A device that never joined stays apart. */
  async restore(): Promise<void> {
    if (!this.host.joined) return
    this.standIns.join(this.name)
    if (!this.host.running) await this.host.start()
    if ((await this.call<{ state: string }>('sync/status')).state === 'off') await this.call('sync/setEnabled', { enabled: true })
    await this.online()
  }

  /** Open the app on this device, and wait until it syncs; a device that never joined the network only starts. */
  async switchOn(): Promise<void> {
    await this.host.start()
    if (this.host.joined) await this.online()
  }
}

/** The device a scenario table names, by its name. */
export type Devices<Name extends string> = Readonly<Record<Name, Device>> & { readonly all: readonly Device[]; readonly standIns: StandIns }

/** What one person does, and what every device must then show. */
export type Scenario<Name extends string> = (devices: Devices<Name>) => Promise<void>

/**
 * A scenario the product fails today. It runs, its name says `KNOWN FAULT`, and it passes only while it fails in the
 * stated way: once the product is right the test fails and asks for the scenario to be moved to `alone`.
 */
export interface KnownFault<Name extends string> {
  /** What is wrong, with where it is written down. */
  readonly cause: string
  /** Text of the failure, which tells this fault from any other failure of the scenario. */
  readonly shows: string
  readonly scenario: Scenario<Name>
}

/** Which devices a group starts: the kind of each, and who is signed in on it. */
export type Group<Name extends string> = Readonly<Record<Name, {
  readonly kind: DeviceKind
  readonly person?: string
  /** How far the device's clock is ahead, in minutes. */
  readonly clock?: number
  /** Whether the device has not been on the network yet: a new computer, until a scenario calls `joinNetwork`. */
  readonly joinsLater?: boolean
}>>

/** A person's two computers and Aeven Web, which their phone and browsers use. */
export const MY_DEVICES = { mac: { kind: 'desktop' }, laptop: { kind: 'desktop' }, cloud: { kind: 'cloud' } } as const

/** Longest one scenario may take. Each wait inside has its own, shorter limit that says what did not arrive. */
const SCENARIO_MS = 240_000

/**
 * Start a group of devices and run scenarios on it.
 * @param title - what the group is about.
 * @param group - the devices.
 * @param scenarios - `together`: scenarios that touch only what they made, run at the same time; `alone`: scenarios that
 *   switch a device off or cut its network, run one after the other once the others ended; `knownFaults`: scenarios the
 *   product fails today, run like `alone`.
 */
export function onDevices<Name extends string>(title: string, group: Group<Name>, scenarios: {
  readonly together?: Readonly<Record<string, Scenario<Name>>>
  readonly alone?: Readonly<Record<string, Scenario<Name>>>
  readonly knownFaults?: Readonly<Record<string, KnownFault<Name>>>
}): void {
  describe(title, () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'avn-devices-')))
    const hosts: Host[] = []
    let standIns: StandIns | undefined
    let devices: Devices<Name>

    beforeAll(async () => {
      syncthing()
      const entries = Object.entries(group) as [Name, Group<Name>[Name]][]
      standIns = await StandIns.start([...new Set(entries.map(([, { person = 'me' }]) => person))])
      for (const [name, { kind, clock = 0 }] of entries) hosts.push(new Host(name, kind, standIns, root, clock * 60_000))
      for (const [index, [name, { joinsLater = false }]] of entries.entries()) {
        hosts[index]!.joined = !joinsLater
        if (joinsLater) await standIns.cut(name)
      }
      await Promise.all(hosts.map(host => host.start()))
      const all = entries.map(([, { person = 'me' }], index) => new Device(hosts[index]!, standIns!.people.get(person)!))
      devices = { ...Object.fromEntries(all.map(device => [device.name, device])) as Record<Name, Device>, all, standIns }
      await Promise.all(all.filter((_, index) => hosts[index]!.joined).map(device => device.online()))
    }, START_MS * 2)

    afterAll(async () => {
      const stopped = await Promise.allSettled(hosts.map(host => host.stop()))
      sweep(root)
      await standIns?.stop()
      // AVN_DEVICES_KEEP=1 leaves the devices' folders for whoever looks into a failure.
      if (process.env.AVN_DEVICES_KEEP === '1') console.error(`kept ${root}`)
      else rmSync(root, { recursive: true, force: true, maxRetries: 5 })
      for (const outcome of stopped) if (outcome.status === 'rejected') throw outcome.reason
      if ([...standIns?.outside ?? []].some(name => /aeven/u.test(name))) {
        throw new Error(`a device tried to reach a real server: ${[...standIns!.outside].join(', ')}`)
      }
    }, STOP_MS * 3)

    const run = (scenario: Scenario<Name>) => async (): Promise<void> => {
      onTestFailed(() => { for (const host of hosts) console.error(`── last lines of ${host.name} ──\n${host.tail}`) })
      await scenario(devices)
    }
    // One scenario's failure leaves the next one devices that are on, whatever it switched off.
    const runAlone = (scenario: Scenario<Name>) => async (): Promise<void> => {
      try {
        await run(scenario)()
      } finally {
        await Promise.all(devices.all.map(device => device.restore()))
      }
    }
    const runFaulty = ({ shows, scenario }: KnownFault<Name>) => async (): Promise<void> => {
      let failure: unknown
      try {
        await scenario(devices)
      } catch (error) {
        failure = error
      } finally {
        await Promise.all(devices.all.map(device => device.restore()))
      }
      if (failure === undefined) throw new Error('This fault is fixed: move the scenario to `alone`, so that it stays fixed.')
      if (!(failure instanceof Error) || !failure.message.includes(shows)) throw failure
    }
    for (const [name, scenario] of Object.entries(scenarios.together ?? {})) it.concurrent(name, run(scenario), SCENARIO_MS)
    for (const [name, scenario] of Object.entries(scenarios.alone ?? {})) it(name, runAlone(scenario), SCENARIO_MS)
    for (const [name, fault] of Object.entries(scenarios.knownFaults ?? {})) it(`KNOWN FAULT: ${name} (${fault.cause})`, runFaulty(fault), SCENARIO_MS)
  })
}

/** End every process that still names the group's folder: Syncthing and commands outlive a Host that was killed. */
function sweep(root: string): void {
  if (process.platform === 'win32') return
  const listed = spawnSync('ps', ['-axo', 'pid=,command='], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).stdout
  for (const line of listed.split('\n')) {
    const pid = Number.parseInt(line, 10)
    if (!line.includes(root) || pid === process.pid || Number.isNaN(pid)) continue
    try {
      process.kill(pid, 'SIGKILL')
    } catch {
      // It ended between the listing and the signal.
    }
  }
}
