/**
 * The servers a group of devices needs, in this process and on loopback ports: the sync relay, the Aeven API's
 * account, project, offer and site routes, the model, Syncthing's address lookup, and one TCP proxy per pair of
 * devices, through which {@link StandIns.cut} takes a device off the network.
 *
 * The model answers a message that holds `RUN:<plan>` by making the tool calls of the plan, one per request, and every
 * other message with a fixed text, so a scenario decides what a turn does.
 */
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { connect, createServer as createTcpServer, type AddressInfo, type Server as TcpServer, type Socket } from 'node:net'
import { brotliDecompressSync, gunzipSync, zstdDecompressSync } from 'node:zlib'
import { startFakeApi, type FakeApi } from '../../../../packages/host/project-offer/tests/fake-api.ts'
import { FakeRelay } from '../../../../packages/sync/sync-yjs/tests/fake-relay.ts'

/** A person with an account, and the tokens their signed-in pages send. */
export interface Person {
  readonly userId: string
  readonly email: string
  readonly access: string
  readonly refresh: string
}

/** One tool call the model makes. */
export interface ToolCall {
  readonly name: string
  readonly args: object
}

/** A published site as the Aeven API holds it. */
export interface PublishedSite {
  readonly name: string
  /** The page the site opens on; empty while it is not published. */
  readonly page: string
  readonly files: readonly { readonly path: string; readonly hash: string }[]
}

/** One way between two devices, or a device and the relay, that can be cut. */
interface Link {
  readonly from: string
  readonly to: string
  readonly sockets: Set<Socket>
  readonly server: TcpServer
}

/** How long the relay takes to push a change to the other devices after it told the writer that it has it. */
const PUSH_DELAY_MS = 50

const encode = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString('base64url')

/**
 * Write tool calls into a message, where the model finds them.
 * @param calls - the calls, in order.
 * @returns the text to add to the message.
 */
export const plan = (calls: readonly ToolCall[]): string => `RUN:${encode(calls)}`

/** The plan a message holds; a reminder that quotes a message holds none. */
function planIn(text: string): ToolCall[] | undefined {
  const encoded = / RUN:([\w-]+)(?:"\}\])?$/u.exec(text)?.[1]
  if (encoded === undefined) return undefined
  try {
    return JSON.parse(Buffer.from(encoded, 'base64url').toString()) as ToolCall[]
  } catch {
    // Only the JSON of a plan that was cut short fails here.
    return undefined
  }
}

/** The servers of one group of devices. */
export class StandIns {
  readonly people = new Map<string, Person>()
  /** Published sites by site id, over all accounts. */
  readonly sites = new Map<string, PublishedSite>()
  /** Host names a device tried to reach outside this machine; the proxy refuses every one. */
  readonly outside = new Set<string>()
  private readonly fileTexts = new Map<string, string>()
  private readonly offline = new Set<string>()
  private readonly links = new Map<string, Promise<{ link: Link; port: number }>>()
  /** Where each device's Syncthing keeps its configuration, which names its own id and address. */
  private readonly syncthingHomes = new Map<string, string>()
  private readonly signing = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  private relay!: FakeRelay
  private projects!: FakeApi
  private readonly server: Server = createServer((request, response) => {
    const parts: Buffer[] = []
    request.on('data', (part: Buffer) => { parts.push(part) })
    request.on('end', () => {
      this.answer(request, Buffer.concat(parts)).then(({ status = 200, type = 'application/json', body }) => {
        response.writeHead(status, { 'content-type': type })
        response.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body))
      }, (error: unknown) => {
        response.writeHead(500)
        response.end(String(error))
      })
    })
  })

  private constructor() {}

  /**
   * Start the servers.
   * @param names - who has an account, by a short name.
   * @returns the running servers.
   */
  static async start(names: readonly string[]): Promise<StandIns> {
    const standIns = new StandIns()
    await standIns.listen(names)
    return standIns
  }

  private async listen(names: readonly string[]): Promise<void> {
    for (const name of names) {
      const userId = `test-${name}`
      this.people.set(name, {
        userId, email: `${name}@devices.test`, access: this.token(userId, 'access'), refresh: this.token(userId, 'refresh'),
      })
    }
    this.relay = await FakeRelay.start()
    this.relay.clock = () => Date.now()
    // A change takes a moment to reach the other devices, as it does over a real network.
    this.relay.pushDelayMs = PUSH_DELAY_MS
    for (const { access, refresh, userId } of this.people.values()) {
      this.relay.bearers.set(access, userId)
      this.relay.bearers.set(refresh, userId)
    }
    this.projects = await startFakeApi(Object.fromEntries([...this.people.values()]
      .flatMap(({ access, refresh, userId, email }) => [[access, { userId, email }], [refresh, { userId, email }]])))
    // The proxy every device is told to use for addresses outside this machine: it notes the name and refuses.
    this.server.on('connect', (request, socket) => {
      this.outside.add(String(request.url).split(':')[0]!)
      socket.end('HTTP/1.1 403 Forbidden\r\n\r\n')
    })
    await new Promise<void>((resolve) => { this.server.listen(0, '127.0.0.1', resolve) })
  }

  /** The Aeven API, the model gateway, and the proxy for every address outside this machine. */
  get url(): string {
    return `http://127.0.0.1:${String((this.server.address() as AddressInfo).port)}`
  }

  private token(userId: string, typ: string): string {
    const signed = `${encode({ alg: 'ES256', kid: 'k1', typ: 'JWT' })}.${encode({ userId, typ, exp: Math.floor(Date.now() / 1000) + 86_400 })}`
    return `${signed}.${sign('sha256', Buffer.from(signed), { key: this.signing.privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url')}`
  }

  /**
   * Make a device known.
   * @param name - the device.
   * @param syncthingHome - where its Syncthing keeps its configuration.
   * @returns the relay's address for this device.
   */
  async admit(name: string, syncthingHome: string): Promise<string> {
    this.syncthingHomes.set(name, syncthingHome)
    const port = await this.way(name, 'relay', Number(new URL(this.relay.url).port))
    return `ws://127.0.0.1:${String(port)}/sync`
  }

  /** The port of the proxy from one device to another, opened on first use. */
  private async way(from: string, to: string, port: number): Promise<number> {
    const key = `${from}>${to}:${String(port)}`
    let opening = this.links.get(key)
    if (opening === undefined) {
      opening = new Promise((resolve) => {
        const sockets = new Set<Socket>()
        const server = createTcpServer((near) => {
          if (this.offline.has(from) || this.offline.has(to)) { near.destroy(); return }
          const far = connect(port, '127.0.0.1')
          for (const [side, other] of [[near, far], [far, near]] as const) {
            sockets.add(side)
            side.on('error', () => { other.destroy() })
            side.on('close', () => { sockets.delete(side); other.destroy() })
            side.pipe(other)
          }
        })
        server.listen(0, '127.0.0.1', () => {
          resolve({ link: { from, to, sockets, server }, port: (server.address() as AddressInfo).port })
        })
      })
      this.links.set(key, opening)
    }
    return (await opening).port
  }

  /**
   * Take a device off the network: its connections to the relay and to other devices end, and new ones are refused.
   * @param name - the device.
   */
  async cut(name: string): Promise<void> {
    this.offline.add(name)
    for (const opening of this.links.values()) {
      const { link } = await opening
      if (link.from === name || link.to === name) for (const socket of link.sockets) socket.destroy()
    }
  }

  /**
   * Put a device back on the network.
   * @param name - the device.
   */
  join(name: string): void {
    this.offline.delete(name)
  }

  /**
   * The text of one file of a published site.
   * @param name - the site's name.
   * @returns the page the site opens on, or undefined while nothing is published under the name.
   */
  published(name: string): string | undefined {
    const site = [...this.sites.values()].find(candidate => candidate.name === name)
    const hash = site?.files.find(file => file.path === site.page)?.hash
    return hash === undefined ? undefined : this.fileTexts.get(hash)
  }

  /** Stop every server and end every connection. */
  async stop(): Promise<void> {
    await Promise.all([...this.links.values()].map(async (opening) => {
      const { link } = await opening
      for (const socket of link.sockets) socket.destroy()
      await new Promise((resolve) => { link.server.close(resolve) })
    }))
    this.server.closeAllConnections()
    await new Promise((resolve) => { this.server.close(resolve) })
    await this.projects.close()
    await this.relay.stop()
  }

  private async answer(
    request: { method?: string | undefined; url?: string | undefined; headers: NodeJS.Dict<string | string[]> }, raw: Buffer,
  ): Promise<{ status?: number; type?: string; body: unknown }> {
    const url = new URL(request.url ?? '/', 'http://stand-ins')
    const path = url.pathname
    const method = request.method ?? 'GET'
    if (path.endsWith('/.well-known/jwks.json')) {
      return { body: { keys: [{ ...this.signing.publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'ES256', use: 'sig' }] } }
    }
    if (path.endsWith('/chat/completions')) return { type: 'text/event-stream', body: complete(decompress(raw, request.headers['content-encoding'])) }
    if (path.startsWith('/lookup/')) return await this.lookup(path.split('/')[2]!, url.searchParams.get('device') ?? '')
    const site = /^\/api\/sites\/([^/]+)(\/.*)?$/u.exec(path)
    if (site !== null) return { body: this.site(method, site[1]!, site[2] ?? '', raw, request.headers.authorization) }
    if (/^\/api\/(?:projects|offers|account-key|notifications)/u.test(path)) return await this.account(method, `${path}${url.search}`, raw, request.headers)
    return { status: 404, body: { error: 'not-found' } }
  }

  /** The project, offer, key and notification routes, and the relay's view of who is in which project. */
  private async account(
    method: string, path: string, raw: Buffer, headers: NodeJS.Dict<string | string[]>,
  ): Promise<{ status: number; type: string; body: Buffer }> {
    const response = await fetch(`${this.projects.url}${path}`, {
      method, headers: { authorization: String(headers.authorization), 'content-type': String(headers['content-type'] ?? 'application/json') },
      ...method === 'GET' || raw.length === 0 ? {} : { body: new Uint8Array(raw) },
    })
    if (method !== 'GET') {
      for (const [id, project] of this.projects.projects) {
        this.relay.projects.set(id, { keyId: project.keyId, members: new Set(project.members.map(member => member.userId)) })
      }
      if (!path.startsWith('/api/notifications')) for (const { userId } of this.people.values()) this.relay.tellProjects(userId)
    }
    return {
      status: response.status, type: response.headers.get('content-type') ?? 'application/json', body: Buffer.from(await response.arrayBuffer()),
    }
  }

  private site(method: string, id: string, rest: string, raw: Buffer, authorization: string | string[] | undefined): unknown {
    const json = (): unknown => JSON.parse(raw.toString())
    const before = this.sites.get(id)
    if (id === 'access') {
      const siteOwner = [...this.people.values()].find(person => authorization === `Bearer ${person.access}`)?.userId
      return { allowed: true, owner: true, siteOwner }
    }
    if (rest === '/publish/prepare') {
      const { files } = json() as { files: { hash: string }[] }
      return { missing: files.map(file => file.hash).filter(hash => !this.fileTexts.has(hash)) }
    }
    if (rest.startsWith('/publish/files/')) {
      this.fileTexts.set(decodeURIComponent(rest.slice('/publish/files/'.length)), raw.toString())
      return {}
    }
    if (rest === '/invites') return { invites: [] }
    if (rest === '/publish' && method === 'POST') {
      const { files, page } = json() as Pick<PublishedSite, 'files' | 'page'>
      const site = { name: before?.name ?? 'site', files, page }
      this.sites.set(id, site)
      return { url: `https://${site.name}.sites.test/`, at: Date.now() }
    }
    if (rest === '/publish' && method === 'DELETE') {
      if (before !== undefined) this.sites.set(id, { name: before.name, files: [], page: '' })
      return {}
    }
    if (rest === '' && method === 'PUT') {
      const { name } = json() as { name: string }
      this.sites.set(id, { files: [], page: '', ...before, name })
      return { name }
    }
    return {}
  }

  /** Syncthing's question for a peer's address: the device whose configuration names the peer id as its own, by the proxy to it. */
  private async lookup(from: string, peer: string): Promise<{ status?: number; body: unknown }> {
    for (const [name, home] of this.syncthingHomes) {
      let xml: string
      try {
        xml = readFileSync(`${home}/config.xml`, 'utf8')
      } catch {
        // A device whose Syncthing has not started yet has no configuration.
        continue
      }
      const own = /<defaults>[\s\S]*?<device id="([A-Z0-9-]+)"/u.exec(xml)?.[1]
      const port = /<listenAddress>tcp:[^<]*:(\d+)</u.exec(xml)?.[1]
      if (own !== peer || port === undefined || this.offline.has(from) || this.offline.has(name)) continue
      return { body: { seen: new Date().toISOString(), addresses: [`tcp://127.0.0.1:${String(await this.way(from, name, Number(port)))}`] } }
    }
    return { status: 404, body: {} }
  }
}

function decompress(raw: Buffer, coding: string | string[] | undefined): string {
  switch (coding) {
    case 'gzip': return gunzipSync(raw).toString()
    case 'zstd': return zstdDecompressSync(raw).toString()
    case 'br': return brotliDecompressSync(raw).toString()
    default: return raw.toString()
  }
}

/** The model's answer to one request, as a stream of one tool call or one text. */
function complete(body: string): string {
  const request = JSON.parse(body) as { messages: { role: string; content: unknown }[]; tools?: { function: { name: string } }[] }
  const messages = request.messages.map(({ role, content }) => ({ role, text: typeof content === 'string' ? content : JSON.stringify(content) }))
  const tools = request.tools?.map(tool => tool.function.name) ?? []
  const asked = messages.findLastIndex(message => message.role === 'user' && planIn(message.text) !== undefined)
  const answered = messages.slice(asked + 1).filter(message => message.role === 'tool').length
  const call = asked < 0 ? undefined : planIn(messages[asked]!.text)![answered]
  const chunk = (delta: object, finish: 'stop' | 'tool_calls' | null): string => `data: ${JSON.stringify({
    id: 'c', object: 'chat.completion.chunk', created: 1, model: 'm', choices: [{ index: 0, delta, finish_reason: finish }],
    ...finish === null ? {} : { usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } },
  })}\n\n`
  const done = 'data: [DONE]\n\n'
  if (call !== undefined && tools.includes(call.name)) {
    const id = `call_${createHash('sha1').update(`${messages[asked]!.text}${String(answered)}`).digest('hex').slice(0, 12)}`
    const made = [{ index: 0, id, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.args) } }]
    return chunk({ role: 'assistant', tool_calls: made }, null) + chunk({}, 'tool_calls') + done
  }
  // A request without tools asks for a chat title.
  return chunk({ role: 'assistant', content: tools.length === 0 ? 'Test chat' : 'Done.' }, null) + chunk({}, 'stop') + done
}
