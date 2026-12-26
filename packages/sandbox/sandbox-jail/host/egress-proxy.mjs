/**
 * The egress proxy of the sandbox jail: the one process through which jailed commands reach the network.
 *
 * The sandbox-jail provider starts it outside every jail, in its own cgroup. Its standard input carries one JSON
 * document per line: first the configuration, then the provider's answers; its standard output carries its
 * questions to the provider, one JSON document per line. It ends when standard input closes. For each account the
 * provider names in a `{ type: 'listen', account }` line it listens on `<socketDir>/<account>/proxy.sock`, the one
 * socket that account's jails mount; `egress-relay.c` inside a jail copies the command's loopback connections to it.
 * The socket a connection arrives on names its account, so one account can hold at most its own bound of open
 * connections, identified or not, and cannot exhaust the proxy for the others.
 *
 * Each connection opens with `AEVEN <account> <session> <token>\n`, where the account matches the socket's, and the
 * token is the hex HMAC-SHA256 of `<account> <session>` under `secret`, and continues as HTTP/1.1 with one of two
 * kinds of request:
 *
 *   - `CONNECT <host>:<port>`: after `200`, bytes are copied both ways. A tunnel opens only to a host name on
 *     `allow` (where `*` stands for every name) that is not on `deny`, and a port in `ports`. On a port in
 *     `addressPorts` the host may also be a public IP address that no exactly named host on `deny` resolves to.
 *   - `GET|POST /git/<host>/<owner>/<repository>/…`: Git's smart HTTP requests, forwarded to `https://<host>/` for a
 *     host in `gitHosts`. The proxy asks the provider for the account's credential for that host and sends it
 *     upstream, so the credential never enters a jail. Before forwarding a push it reads the ref updates and asks the
 *     provider for the user's approval when the push is the conversation's first to that repository, or touches the
 *     repository's default branch, `main`, or `master`, a ref outside `refs/heads/`, or deletes a ref; after one
 *     approval, later pushes of other branches to the same repository in the same conversation pass.
 *
 *   - `GET|HEAD|POST http://api.github.localhost/…`, when `githubApi` is set: the GitHub REST and GraphQL API, read
 *     only, forwarded to `https://api.github.com/` with the account's `github.com` credential in place of whatever
 *     the request carried, so the credential never enters a jail. Only `GET` and `HEAD` reach the REST API, and only
 *     a `POST /graphql` whose document holds nothing but queries and fragments reaches GraphQL; every other method,
 *     a mutation, a subscription, and a document that does not parse are refused, so nothing in a jail changes
 *     GitHub through this route. `gh` speaks plain HTTP to `api.github.localhost` when `GH_HOST` is
 *     `github.localhost`, which the sandbox's `gh` shim sets.
 *
 * Either way the proxy resolves the name itself and connects only to an address that is not loopback, private,
 * link-local, or otherwise internal, so a name cannot point a jail at this machine's own services. Every refusal is
 * an HTTP response whose body names the reason.
 *
 * Each account is bounded in open requests, bytes per second, and bytes per UTC day; all accounts together are
 * bounded in requests and bytes per second. A request beyond a request bound waits for a free slot for up to
 * `connectTimeoutMs` before it is refused. Counters live in this process and start over when it restarts.
 *
 * Questions: `{ id, type: 'git-token', account, host }` answered `{ id, token? }`;
 * `{ id, type: 'git-approve', account, session, host, repository, updates }` answered `{ id, approved }`, where each
 * update is `{ ref, kind, why }` and `why` names what made it need approval;
 * `{ id, type: 'cancel' }` withdraws a question whose request ended and has no answer.
 *
 * Run: node egress-proxy.mjs   (configuration and answers on standard input)
 */
import { createHmac, timingSafeEqual } from 'node:crypto'
import { lookup } from 'node:dns/promises'
import { chmodSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import { createInterface } from 'node:readline'

/**
 * @typedef {object} Config
 * @property {string} socketDir - directory holding one subdirectory per account, which the provider creates and this
 *   process listens in.
 * @property {string} secret - hex key of the connection tokens.
 * @property {string[]} allow - host names a tunnel may reach, `*.suffix` for every name beneath one, or `*` for every
 *   name.
 * @property {string[]} [deny] - host names, or `*.suffix`, a tunnel never reaches, even when `allow` holds `*`.
 * @property {number[]} ports - destination ports a tunnel may open.
 * @property {number[]} [addressPorts] - those of `ports` on which a tunnel may name a public IP address instead of a
 *   host name, such as 22 for SSH to a server that has no name.
 * @property {string[]} gitHosts - hosts whose Git requests are forwarded with the account's credential.
 * @property {{ requestsPerHour: number }} [githubApi] - serve the read-only GitHub API route with the account's
 *   `github.com` credential, at most `requestsPerHour` requests per account in each clock hour, so a runaway loop
 *   cannot spend the account's whole GitHub rate limit, which its connector tools share.
 * @property {number} accountConnections - open requests per account.
 * @property {number} connections - open requests in all.
 * @property {number} accountBytesPerSecond - bytes per second per account, both directions together.
 * @property {number} bytesPerSecond - bytes per second for all accounts together.
 * @property {number} accountBytesPerDay - bytes per UTC day per account.
 * @property {number} connectTimeoutMs - time allowed to wait for a free request slot, and again to resolve and reach a destination.
 * @property {number} idleTimeoutMs - time a connection may carry nothing before it is closed.
 * @property {string[]} unlimitedAccounts - accounts the per-account bounds do not apply to; the combined bounds still do.
 */

const TICK_MS = 100
const HELLO_LIMIT = 1024
/** Time a new connection has to send its identifying line, which the relay writes before any request. */
const HELLO_TIMEOUT_MS = 2000
/** A push's ref updates precede its pack; one that needs more than this is refused. */
const COMMANDS_LIMIT = 1024 * 1024
/** Largest GraphQL request body the read-only GitHub API route reads to check it holds only queries. */
const GRAPHQL_LIMIT = 256 * 1024
const LOG_LINES_PER_SECOND = 20
const RESOLVE_TTL_MS = 30_000
const TOKEN_TTL_MS = 60_000
const ZERO_OID = /^0+$/u

/** Addresses no connection may reach, whatever name resolved to them; an IPv4-mapped IPv6 address is checked as IPv4. */
const internal = new net.BlockList()
for (const [address, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4],
]) internal.addSubnet(address, prefix, 'ipv4')
for (const [address, prefix] of [
  ['::', 127], ['64:ff9b::', 96], ['2001::', 32], ['2002::', 16], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8],
]) internal.addSubnet(address, prefix, 'ipv6')

/**
 * A fully qualified DNS name in the spelling `allow` and `deny` are compared with: lower-case labels joined by dots,
 * at least two of them, without a trailing dot. A single label would resolve through the host's search domains and
 * hosts file, and a trailing dot would name a denied host in a spelling `deny` does not list.
 */
const HOST_NAME = /^(?=.{1,253}$)(?:[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/u

let logged = 0
/** Write one stderr line, which the provider records; beyond the per-second budget lines are dropped. */
function log(message) {
  if (logged++ < LOG_LINES_PER_SECOND) process.stderr.write(`egress-proxy: ${message}\n`)
}

/** A byte budget refilled every tick, holding the streams it paused. */
class Bucket {
  /** @param {number} perSecond - bytes added per second; one second's worth is the most it holds. */
  constructor(perSecond) {
    this.perTick = perSecond * TICK_MS / 1000
    this.capacity = perSecond
    this.allowance = perSecond
    this.paused = new Set()
  }

  /** Charge bytes read from `source`, pausing it once the budget is spent. */
  spend(bytes, source) {
    this.allowance -= bytes
    if (this.allowance <= 0) hold(source, this.paused)
  }

  refill() {
    this.allowance = Math.min(this.capacity, this.allowance + this.perTick)
    if (this.allowance <= 0 || this.paused.size === 0) return
    const paused = [...this.paused]
    this.paused.clear()
    for (const source of paused) release(source)
  }
}

/** Pause a stream for one more reason; it resumes when every reason is released. */
function hold(source, set) {
  if (set?.has(source) === true) return
  set?.add(source)
  source.holds = (source.holds ?? 0) + 1
  source.pause()
}

function release(source) {
  source.holds -= 1
  if (source.holds === 0 && !source.destroyed) source.resume()
}

/** @type {Config} */
let config
let secret
let everyHost = false
let exact
let suffixes
let deniedExact
let deniedSuffixes
let ports
let addressPorts
let gitHosts
let unlimited
let total
/** @type {Map<string, { connections: number, bucket: Bucket }>} */
const accounts = new Map()
/** Bytes each account moved on `day`. */
const dayBytes = new Map()
let day = new Date().toISOString().slice(0, 10)
let connections = 0

/** Questions to the provider that await their answer, by id. */
const pending = new Map()
let nextId = 1

/**
 * Ask the provider one question.
 * @param {object} message - the question without its id.
 * @param {import('node:http').ServerResponse} response - the response it serves; when that closes first, the question is withdrawn.
 * @returns {Promise<object | undefined>} the answer, or undefined once withdrawn.
 */
function ask(message, response) {
  const id = nextId++
  return new Promise((resolve) => {
    const withdraw = () => {
      if (!pending.delete(id)) return
      process.stdout.write(`${JSON.stringify({ id, type: 'cancel' })}\n`)
      resolve(undefined)
    }
    pending.set(id, (answer) => {
      response.off('close', withdraw)
      resolve(answer)
    })
    response.once('close', withdraw)
    process.stdout.write(`${JSON.stringify({ id, ...message })}\n`)
  })
}

function allowed(host) {
  if (!HOST_NAME.test(host)) return false
  if (deniedExact.has(host) || deniedSuffixes.some(suffix => host.endsWith(suffix))) return false
  return everyHost || exact.has(host) || suffixes.some(suffix => host.endsWith(suffix))
}

/** @type {Map<string, { expires: number, address: Promise<{ address: string, family: number } | undefined> }>} */
const resolved = new Map()

/**
 * The first address of `host` a connection may reach, or undefined when it has none or every one is internal.
 * Answers are kept for {@link RESOLVE_TTL_MS}, because a package manager opens many connections to one host at once.
 */
function resolve(host) {
  const now = Date.now()
  const known = resolved.get(host)
  if (known !== undefined && known.expires > now) return known.address
  const address = lookup(host, { all: true }).then(
    addresses => addresses.find(({ address, family }) => !internal.check(address, family === 6 ? 'ipv6' : 'ipv4')),
    // ENOTFOUND and resolver failures alike: the destination cannot be reached, and the client is told so.
    () => undefined,
  )
  if (resolved.size > 4096) resolved.clear()
  resolved.set(host, { expires: now + RESOLVE_TTL_MS, address })
  return address
}

/**
 * The address a tunnel named instead of a host, when a connection may reach it: it is public, and no exactly named
 * host on `deny` resolves to it at the moment, so the address of a refused host is refused too.
 * @param {string} address - an IPv4 or IPv6 address without brackets.
 */
async function publicAddress(address) {
  const family = net.isIP(address)
  const kind = family === 6 ? 'ipv6' : 'ipv4'
  if (internal.check(address, kind)) return undefined
  const denied = new net.BlockList()
  await Promise.all([...deniedExact].map(name => lookup(name, { all: true }).then(
    (found) => { for (const one of found) denied.addAddress(one.address, one.family === 6 ? 'ipv6' : 'ipv4') },
    // ENOTFOUND and resolver failures alike: a denied name that does not resolve has no address to refuse.
    () => undefined,
  )))
  return denied.check(address, kind) ? undefined : { address, family }
}

/** `dns.lookup` for the upstream HTTPS agent, answering only with an address {@link resolve} accepts. */
function checkedLookup(host, options, callback) {
  void resolve(host).then((found) => {
    if (found === undefined) callback(Object.assign(new Error(`${host} did not resolve to a public address`), { code: 'ENOTFOUND' }))
    else if (options.all === true) callback(null, [found])
    else callback(null, found.address, found.family)
  })
}

/** Requests waiting for a free slot, oldest first. */
const waiting = []

function hasRoom(account) {
  return (account.unlimited || account.connections < config.accountConnections) && connections < config.connections
}

function take(account) {
  account.connections += 1
  connections += 1
  return account
}

/**
 * Take one request slot for an account. At its bound, the request waits up to `connectTimeoutMs` behind the
 * account's earlier waiters for a slot to free, so a large install slows the account's other commands instead of
 * failing them.
 * @param {string} name - the account.
 * @param {import('node:events').EventEmitter} closer - the socket or response whose `close` abandons the wait.
 * @returns {Promise<object | undefined>} the account's state, or undefined when no slot freed in time or the request closed.
 */
function enter(name, closer) {
  let account = accounts.get(name)
  if (account === undefined) {
    const exempt = unlimited.has(name)
    account = { connections: 0, waiting: 0, unlimited: exempt, bucket: new Bucket(exempt ? config.bytesPerSecond : config.accountBytesPerSecond) }
    accounts.set(name, account)
  }
  if (account.waiting === 0 && hasRoom(account)) return Promise.resolve(take(account))
  return new Promise((resolve) => {
    const entry = { account, settle: undefined }
    const abandon = () => {
      const index = waiting.indexOf(entry)
      if (index >= 0) waiting.splice(index, 1)
      entry.settle(undefined)
    }
    const timer = setTimeout(abandon, config.connectTimeoutMs)
    entry.settle = (value) => {
      clearTimeout(timer)
      closer.off('close', abandon)
      entry.account.waiting -= 1
      resolve(value)
    }
    closer.once('close', abandon)
    account.waiting += 1
    waiting.push(entry)
  })
}

function leave(account) {
  account.connections -= 1
  connections -= 1
  for (let index = 0; index < waiting.length && connections < config.connections;) {
    const entry = waiting[index]
    if (!hasRoom(entry.account)) {
      index += 1
      continue
    }
    waiting.splice(index, 1)
    entry.settle(take(entry.account))
  }
}

function overDay(name) {
  return !unlimited.has(name) && (dayBytes.get(name) ?? 0) > config.accountBytesPerDay
}

/** Copy `source` to `sink`, charging the account, and pass on the end of the stream. */
function copy(source, sink, name, account) {
  source.on('data', (chunk) => {
    dayBytes.set(name, (dayBytes.get(name) ?? 0) + chunk.length)
    if (overDay(name)) {
      log(`${name} passed its daily byte limit`)
      source.destroy()
      sink.destroy()
      return
    }
    account.bucket.spend(chunk.length, source)
    total.spend(chunk.length, source)
    if (!sink.write(chunk)) {
      hold(source)
      sink.once('drain', () => { release(source) })
    }
  })
  source.on('end', () => { sink.end() })
}

const DAY_LIMIT = 'this account reached its daily network limit; it resets at 00:00 UTC'
const BUSY = 'every connection this account may open stayed busy; retry when a running download has finished'

/** Answer a tunnel request the proxy does not serve and close the connection. */
function refuse(socket, status, reason) {
  const body = `aeven-egress: ${reason}\n`
  socket.end(`HTTP/1.1 ${status}\r\nContent-Type: text/plain\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`)
}

/** Answer an ordinary request the proxy does not serve. */
function deny(response, status, reason) {
  if (response.headersSent) {
    response.destroy()
    return
  }
  response.writeHead(status, { 'Content-Type': 'text/plain', Connection: 'close' })
  response.end(`aeven-egress: ${reason}\n`)
}

async function tunnel(request, client, head) {
  const { name } = client.identity
  const target = request.url ?? ''
  const separator = target.lastIndexOf(':')
  const host = target.slice(0, separator).toLowerCase()
  const port = Number(target.slice(separator + 1))
  const bare = host.replace(/^\[|\]$/gu, '')
  const literal = net.isIP(bare) !== 0
  const named = literal ? addressPorts.has(port) ? await publicAddress(bare) : undefined : undefined
  if (!ports.has(port) || (literal ? named === undefined : !allowed(host))) {
    log(`${name} refused ${target}`)
    if (!client.destroyed) refuse(client, '403 Forbidden', `${target} is not on the sandbox's allowed list`)
    return
  }
  if (overDay(name)) {
    refuse(client, '429 Too Many Requests', DAY_LIMIT)
    return
  }
  let account = await enter(name, client)
  if (account === undefined) {
    if (!client.destroyed) refuse(client, '429 Too Many Requests', BUSY)
    return
  }
  if (client.destroyed) {
    leave(account)
    return
  }
  let upstream
  const done = () => {
    client.destroy()
    upstream?.destroy()
    if (account !== undefined) leave(account)
    account = undefined
  }
  client.on('close', done)
  client.on('error', done)
  const address = named ?? await resolve(host)
  if (client.destroyed) return
  if (address === undefined) {
    refuse(client, '502 Bad Gateway', `${host} did not resolve to a public address`)
    return
  }
  upstream = net.connect({ host: address.address, port, family: address.family })
  let connected = false
  upstream.setTimeout(config.connectTimeoutMs, () => {
    if (connected) done()
    else refuse(client, '504 Gateway Timeout', `${host} did not answer`)
    upstream.destroy()
  })
  upstream.on('error', (error) => {
    if (connected) done()
    else refuse(client, '502 Bad Gateway', `${host}: ${error.code ?? 'connection failed'}`)
  })
  upstream.on('close', () => { if (connected) done() })
  upstream.once('connect', () => {
    connected = true
    upstream.setTimeout(config.idleTimeoutMs)
    client.setTimeout(config.idleTimeoutMs, done)
    client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
    if (head.length > 0) upstream.write(head)
    copy(client, upstream, name, account)
    copy(upstream, client, name, account)
    client.resume()
  })
}

/**
 * Read the ref updates that open a push: pkt-lines of `<old> <new> <ref>` up to the first flush packet.
 * @returns the bytes read so far, which include the updates and may include the start of the pack, and the updates;
 * or a refusal reason.
 */
function readCommands(request) {
  return new Promise((resolve) => {
    let buffered = Buffer.alloc(0)
    let offset = 0
    const updates = []
    const finish = (result) => {
      request.off('data', onData)
      request.off('end', onEnd)
      request.pause()
      resolve(result)
    }
    const onEnd = () => { finish({ reason: 'the push ended before its ref updates did' }) }
    const onData = (chunk) => {
      buffered = Buffer.concat([buffered, chunk])
      while (buffered.length - offset >= 4) {
        const length = Number.parseInt(buffered.toString('latin1', offset, offset + 4), 16)
        if (length === 0) {
          finish({ buffered, updates })
          return
        }
        if (Number.isNaN(length) || length < 4) {
          finish({ reason: 'the push is not in Git\'s packet format' })
          return
        }
        if (buffered.length - offset < length) break
        const line = buffered.toString('utf8', offset + 4, offset + length).split('\0', 1)[0].trimEnd()
        offset += length
        if (line.startsWith('shallow ')) continue
        const [before, after, ref, ...rest] = line.split(' ')
        if (ref === undefined || rest.length > 0 || !/^[0-9a-f]{40,64}$/u.test(before) || !/^[0-9a-f]{40,64}$/u.test(after)) {
          finish({ reason: 'the push carries a command this sandbox does not forward' })
          return
        }
        updates.push({ ref, kind: ZERO_OID.test(after) ? 'delete' : ZERO_OID.test(before) ? 'create' : 'update' })
      }
      if (buffered.length > COMMANDS_LIMIT) finish({ reason: 'the push updates too many refs at once' })
    }
    request.on('data', onData)
    request.on('end', onEnd)
  })
}

/** `<account> <session> <host>/<repository>` keys the user approved a push for. */
const approvedPushes = new Set()

/** Default branches read from the host's API, kept for {@link DEFAULT_BRANCH_TTL_MS}. */
const defaultBranches = new Map()
const DEFAULT_BRANCH_TTL_MS = 600_000

/**
 * The branches of a repository a push always needs approval for: `main`, `master`, and its default branch, read from
 * the GitHub API with the account's credential when the host is `github.com`.
 * @returns {Promise<Set<string>>} full ref names.
 */
async function protectedBranches(name, host, repository, response) {
  const refs = new Set(['refs/heads/main', 'refs/heads/master'])
  if (host !== 'github.com') return refs
  const key = `${name} ${repository.toLowerCase()}`
  const known = defaultBranches.get(key)
  if (known !== undefined && known.expires > Date.now()) {
    if (known.ref !== undefined) refs.add(known.ref)
    return refs
  }
  const token = await credential(name, host, response)
  let ref
  if (token !== null) {
    ref = await new Promise((resolve) => {
      const request = https.get({
        host: 'api.github.com', path: `/repos/${repository}`, lookup: checkedLookup, timeout: config.connectTimeoutMs,
        headers: { 'user-agent': 'aeven-egress-proxy', accept: 'application/vnd.github+json', ...token === undefined ? {} : { authorization: `Bearer ${token}` } },
      }, (answer) => {
        let body = ''
        answer.setEncoding('utf8')
        answer.on('data', (chunk) => { if (body.length < 1_000_000) body += chunk })
        answer.on('end', () => {
          try {
            const branch = JSON.parse(body).default_branch
            resolve(typeof branch === 'string' ? `refs/heads/${branch}` : undefined)
          } catch {
            // SyntaxError: an error page instead of JSON; main and master stay protected.
            resolve(undefined)
          }
        })
      })
      request.on('timeout', () => { request.destroy() })
      request.on('error', () => { resolve(undefined) })
    })
  }
  if (defaultBranches.size > 4096) defaultBranches.clear()
  defaultBranches.set(key, { ref, expires: Date.now() + DEFAULT_BRANCH_TTL_MS })
  if (ref !== undefined) refs.add(ref)
  return refs
}

/** Credentials the provider answered with, kept for {@link TOKEN_TTL_MS}. */
const tokens = new Map()

/** The account's credential for a host, undefined when it has none, or null when the response closed while asking. */
async function credential(name, host, response) {
  const key = `${name} ${host}`
  const known = tokens.get(key)
  if (known !== undefined && known.expires > Date.now()) return known.token
  const answer = await ask({ type: 'git-token', account: name, host }, response)
  if (answer === undefined) return null
  const token = typeof answer.token === 'string' && answer.token !== '' ? answer.token : undefined
  if (tokens.size > 4096) tokens.clear()
  tokens.set(key, { token, expires: Date.now() + TOKEN_TTL_MS })
  return token
}

const GIT_PATH = /^\/git\/([a-z0-9.-]+)(\/([\w.-]+\/[\w.-]+?)(?:\.git)?\/(info\/refs\?service=git-(?:upload|receive)-pack|git-upload-pack|git-receive-pack))$/u
const FORWARDED_REQUEST_HEADERS = ['accept', 'accept-encoding', 'content-type', 'content-encoding', 'content-length', 'git-protocol', 'user-agent']
const FORWARDED_RESPONSE_HEADERS = ['content-type', 'content-encoding', 'cache-control', 'expires', 'pragma', 'www-authenticate']

let upstreamAgent

async function git(request, response) {
  const { name, session } = request.socket.identity
  const match = GIT_PATH.exec(request.url ?? '')
  const [, host, path, repository, endpoint] = match ?? []
  const reads = endpoint?.startsWith('info/refs') === true
  if (match === null || !gitHosts.has(host) || request.method !== (reads ? 'GET' : 'POST')) {
    deny(response, 403, 'only HTTPS requests to allowed hosts and Git requests to connected hosts leave the sandbox')
    return
  }
  if (overDay(name)) {
    deny(response, 429, DAY_LIMIT)
    return
  }
  const account = await enter(name, response)
  if (account === undefined) {
    if (!response.destroyed) deny(response, 429, BUSY)
    return
  }
  if (response.destroyed) {
    leave(account)
    return
  }
  let upstream
  response.once('close', () => {
    leave(account)
    upstream?.destroy()
  })
  let head = Buffer.alloc(0)
  if (endpoint === 'git-receive-pack') {
    if (request.headers['content-encoding'] !== undefined) {
      deny(response, 415, 'a compressed push cannot be checked; push without request compression')
      return
    }
    const commands = await readCommands(request)
    if (commands.reason !== undefined) {
      deny(response, 400, commands.reason)
      return
    }
    const pushKey = `${name} ${session} ${host}/${repository.toLowerCase()}`
    const first = !approvedPushes.has(pushKey)
    const protectedRefs = await protectedBranches(name, host, repository, response)
    if (response.destroyed) return
    const gated = commands.updates.flatMap((update) => {
      const why = update.kind === 'delete' ? 'deletes a ref'
        : !update.ref.startsWith('refs/heads/') ? 'not a branch'
          : protectedRefs.has(update.ref) ? 'protected branch'
            : first ? 'first push to this repository in this conversation' : undefined
      return why === undefined ? [] : [{ ...update, why }]
    })
    if (gated.length > 0) {
      const answer = await ask({ type: 'git-approve', account: name, session, host, repository, updates: gated }, response)
      if (answer === undefined) return
      if (answer.approved !== true) {
        log(`${name} was not approved to push ${gated.map(update => update.ref).join(', ')} to ${repository}`)
        deny(response, 403, `the user did not approve pushing ${gated.map(update => `${update.kind} ${update.ref}`).join(', ')}`)
        return
      }
      if (approvedPushes.size > 65536) approvedPushes.clear()
      approvedPushes.add(pushKey)
    }
    head = commands.buffered
  }
  const token = await credential(name, host, response)
  if (token === null) return
  const headers = { host }
  for (const header of FORWARDED_REQUEST_HEADERS) if (request.headers[header] !== undefined) headers[header] = request.headers[header]
  if (token !== undefined) headers.authorization = `Basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}`
  upstream = https.request({ host, port: 443, method: request.method, path, headers, agent: upstreamAgent, lookup: checkedLookup, timeout: config.idleTimeoutMs })
  upstream.on('timeout', () => { upstream.destroy(new Error('no answer')) })
  upstream.on('error', (error) => { deny(response, 502, `${host}: ${error.code ?? error.message}`) })
  upstream.on('response', (answer) => {
    const forwarded = {}
    for (const header of FORWARDED_RESPONSE_HEADERS) if (answer.headers[header] !== undefined) forwarded[header] = answer.headers[header]
    response.writeHead(answer.statusCode ?? 502, forwarded)
    copy(answer, response, name, account)
  })
  if (head.length > 0) upstream.write(head)
  copy(request, upstream, name, account)
  request.resume()
}

/** Host name `gh` addresses in plain HTTP when `GH_HOST` is `github.localhost`, and the API it stands for. */
const GITHUB_API_ALIAS = 'api.github.localhost'
const GITHUB_API_HOST = 'api.github.com'
const GITHUB_API_REQUEST_HEADERS = ['accept', 'accept-encoding', 'content-type', 'user-agent', 'x-github-api-version', 'if-none-match', 'if-modified-since', 'graphql-features']
const GITHUB_API_RESPONSE_HEADERS = [
  'content-type', 'content-encoding', 'cache-control', 'etag', 'last-modified', 'link', 'location', 'retry-after',
  'x-github-request-id', 'x-ratelimit-limit', 'x-ratelimit-remaining', 'x-ratelimit-reset', 'x-ratelimit-used', 'x-ratelimit-resource',
]
const READ_ONLY = 'the sandbox reads the GitHub API only; change GitHub with the GitHub connector tools or a Git push'
/** GitHub API requests each account made in the current clock hour. */
const githubApiRequests = new Map()

/** Count one GitHub API request against the account's hourly budget; false once the budget is spent. */
function spendGithubApi(name) {
  const hour = Math.floor(Date.now() / 3_600_000)
  const known = githubApiRequests.get(name)
  const used = known?.hour === hour ? known.used : 0
  if (!unlimited.has(name) && used >= config.githubApi.requestsPerHour) return false
  if (githubApiRequests.size > 65536) githubApiRequests.clear()
  githubApiRequests.set(name, { hour, used: used + 1 })
  return true
}

/** Punctuators of the GraphQL lexical grammar that open or close a nesting level; `...` is read separately. */
const GRAPHQL_OPEN = new Set(['{', '(', '['])
const GRAPHQL_CLOSE = new Set(['}', ')', ']'])
/** Single-character punctuators that neither open nor close a level. */
const GRAPHQL_PUNCTUATORS = new Set(['!', '$', '&', ':', '=', '@', '|'])
/** Ignored tokens: byte order mark, tab, space, line terminators, and the comma. */
const GRAPHQL_IGNORED = new Set(['﻿', '\t', ' ', '\n', '\r', ','])
const GRAPHQL_NAME = /[_A-Za-z][_0-9A-Za-z]*/uy
const GRAPHQL_NUMBER = /-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/uy
const GRAPHQL_ESCAPE = new Set(['"', '\\', '/', 'b', 'f', 'n', 'r', 't', 'u'])

/**
 * The kinds of the top-level definitions of one GraphQL document: `query` for an operation written as `query` or as
 * a bare selection set, and the leading name of every other definition. The scan follows the lexical grammar of the
 * GraphQL specification and gives up on any character or token outside it, so a document it accepts is tokenized
 * the way GitHub's parser tokenizes it, and one it cannot read is refused rather than guessed at.
 * @param {string} source - the document text.
 * @returns {string[] | undefined} the kinds in order, or undefined when the document does not tokenize.
 */
function graphqlDefinitionKinds(source) {
  const kinds = []
  let depth = 0
  let expecting = true
  let i = 0
  while (i < source.length) {
    const c = source[i]
    if (GRAPHQL_IGNORED.has(c)) {
      i += 1
      continue
    }
    if (c === '#') {
      while (i < source.length && source[i] !== '\n' && source[i] !== '\r') i += 1
      continue
    }
    if (c === '"') {
      if (source.startsWith('"""', i)) {
        let j = i + 3
        while (j < source.length && !source.startsWith('"""', j)) j += source.startsWith('\\"""', j) ? 4 : 1
        if (j >= source.length) return undefined
        i = j + 3
      } else {
        let j = i + 1
        while (j < source.length && source[j] !== '"') {
          if (source[j] === '\n' || source[j] === '\r') return undefined
          if (source[j] === '\\') {
            if (!GRAPHQL_ESCAPE.has(source[j + 1] ?? '')) return undefined
            j += 2
            continue
          }
          j += 1
        }
        if (j >= source.length) return undefined
        i = j + 1
      }
      if (depth === 0) return undefined
      continue
    }
    if (GRAPHQL_OPEN.has(c)) {
      if (depth === 0 && expecting) {
        if (c !== '{') return undefined
        kinds.push('query')
        expecting = false
      }
      depth += 1
      i += 1
      continue
    }
    if (GRAPHQL_CLOSE.has(c)) {
      depth -= 1
      if (depth < 0) return undefined
      if (depth === 0 && c === '}') expecting = true
      i += 1
      continue
    }
    if (c === '.') {
      if (!source.startsWith('...', i) || depth === 0) return undefined
      i += 3
      continue
    }
    if (GRAPHQL_PUNCTUATORS.has(c)) {
      if (depth === 0 && expecting) return undefined
      i += 1
      continue
    }
    GRAPHQL_NAME.lastIndex = i
    const name = GRAPHQL_NAME.exec(source)?.[0]
    if (name !== undefined) {
      if (depth === 0 && expecting) {
        kinds.push(name)
        expecting = false
      }
      i += name.length
      continue
    }
    GRAPHQL_NUMBER.lastIndex = i
    const number = GRAPHQL_NUMBER.exec(source)?.[0]
    if (number !== undefined && number !== '' && number !== '-') {
      // A number runs straight into neither a name nor a dot.
      if (/[_A-Za-z.]/u.test(source[i + number.length] ?? '') || depth === 0) return undefined
      i += number.length
      continue
    }
    return undefined
  }
  return depth === 0 ? kinds : undefined
}

/**
 * Whether a GraphQL request body asks only to read: one JSON object whose `query` holds at least one query and no
 * definition but queries and fragments.
 * @param {Buffer} body - the request body.
 * @returns {boolean} true only for a read-only document.
 */
function readOnlyGraphql(body) {
  let parsed
  try {
    parsed = JSON.parse(body.toString('utf8'))
  } catch {
    // SyntaxError: a body that is not JSON is no query this route can check.
    return false
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed) || typeof parsed.query !== 'string') return false
  const kinds = graphqlDefinitionKinds(parsed.query)
  return kinds !== undefined && kinds.includes('query') && kinds.every(kind => kind === 'query' || kind === 'fragment')
}

/** Read a whole request body up to `limit` bytes; undefined when it is longer or the request ends early. */
function readBody(request, limit) {
  return new Promise((resolve) => {
    const chunks = []
    let size = 0
    request.on('data', (chunk) => {
      size += chunk.length
      if (size > limit) {
        request.destroy()
        resolve(undefined)
        return
      }
      chunks.push(chunk)
    })
    request.on('end', () => { resolve(Buffer.concat(chunks)) })
    request.on('error', () => { resolve(undefined) })
  })
}

async function githubApi(request, response) {
  const { name } = request.socket.identity
  let url
  try {
    url = new URL(request.url ?? '')
  } catch {
    // TypeError: an unparsable request target names no route.
    url = undefined
  }
  if (url === undefined || url.protocol !== 'http:' || url.hostname !== GITHUB_API_ALIAS || url.port !== '') {
    deny(response, 403, 'only HTTPS requests to allowed hosts, Git requests to connected hosts, and GitHub API reads leave the sandbox')
    return
  }
  const graphql = url.pathname === '/graphql'
  const reads = (request.method === 'GET' || request.method === 'HEAD') && !graphql
  if (!reads && !(graphql && request.method === 'POST')) {
    deny(response, 403, READ_ONLY)
    return
  }
  let body
  if (graphql) {
    if (request.headers['content-encoding'] !== undefined) {
      deny(response, 415, 'a compressed GraphQL request cannot be checked; send it uncompressed')
      return
    }
    body = await readBody(request, GRAPHQL_LIMIT)
    if (body === undefined) {
      deny(response, 413, `a GraphQL request over ${String(GRAPHQL_LIMIT)} bytes cannot be checked`)
      return
    }
    if (!readOnlyGraphql(body)) {
      log(`${name} sent a GraphQL request that is not read-only`)
      deny(response, 403, READ_ONLY)
      return
    }
  }
  if (overDay(name)) {
    deny(response, 429, DAY_LIMIT)
    return
  }
  if (!spendGithubApi(name)) {
    deny(response, 429, `this account made ${String(config.githubApi.requestsPerHour)} GitHub API requests this hour; retry after the hour turns`)
    return
  }
  const account = await enter(name, response)
  if (account === undefined) {
    if (!response.destroyed) deny(response, 429, BUSY)
    return
  }
  if (response.destroyed) {
    leave(account)
    return
  }
  let upstream
  response.once('close', () => {
    leave(account)
    upstream?.destroy()
  })
  const token = await credential(name, 'github.com', response)
  if (token === null) return
  if (token === undefined) {
    deny(response, 401, 'this account has no GitHub connection; connect GitHub in Settings to read the GitHub API')
    return
  }
  const headers = { host: GITHUB_API_HOST, authorization: `Bearer ${token}` }
  for (const header of GITHUB_API_REQUEST_HEADERS) if (request.headers[header] !== undefined) headers[header] = request.headers[header]
  if (body !== undefined) headers['content-length'] = String(body.length)
  upstream = https.request({
    host: GITHUB_API_HOST, port: 443, method: request.method, path: `${url.pathname}${url.search}`, headers,
    agent: upstreamAgent, lookup: checkedLookup, timeout: config.idleTimeoutMs,
  })
  upstream.on('timeout', () => { upstream.destroy(new Error('no answer')) })
  upstream.on('error', (error) => { deny(response, 502, `${GITHUB_API_HOST}: ${error.code ?? error.message}`) })
  upstream.on('response', (answer) => {
    const forwarded = {}
    for (const header of GITHUB_API_RESPONSE_HEADERS) if (answer.headers[header] !== undefined) forwarded[header] = answer.headers[header]
    // A redirect inside the API stays on this route; one to another host leaves it to the tunnel's allow list.
    if (typeof forwarded.location === 'string' && forwarded.location.startsWith(`https://${GITHUB_API_HOST}/`)) {
      forwarded.location = `http://${GITHUB_API_ALIAS}/${forwarded.location.slice(`https://${GITHUB_API_HOST}/`.length)}`
    }
    response.writeHead(answer.statusCode ?? 502, forwarded)
    copy(answer, response, name, account)
  })
  if (body === undefined) {
    // A read carries no body upstream; whatever the client sent is drained so the connection stays usable.
    request.resume()
    upstream.end()
  }
  else {
    dayBytes.set(name, (dayBytes.get(name) ?? 0) + body.length)
    upstream.end(body)
  }
}

/** Account listeners by account, each counting the connections open on it. */
const listeners = new Map()

/**
 * Listen on `<socketDir>/<account>/proxy.sock`, once per account; the provider creates the directory first.
 * @param {import('node:http').Server} web - the HTTP server each identified connection is handed to.
 * @param {string} account - the account path segment.
 */
function listen(web, account) {
  if (listeners.has(account) || !/^[A-Za-z0-9_-]{1,128}$/u.test(account)) return
  const path = join(config.socketDir, account, 'proxy.sock')
  const entry = { open: 0 }
  // Active requests plus as many waiting for a slot; beyond that a connection is closed before it is read.
  const cap = unlimited.has(account) ? config.connections : config.accountConnections * 2
  const server = net.createServer((client) => {
    if (entry.open >= cap) {
      client.destroy()
      return
    }
    entry.open += 1
    client.once('close', () => { entry.open -= 1 })
    accept(web, client, account)
  })
  server.on('error', (error) => {
    listeners.delete(account)
    log(`cannot listen for ${account}: ${error.message}`)
  })
  listeners.set(account, entry)
  rmSync(path, { force: true })
  server.listen(path, () => { chmodSync(path, 0o666) })
}

/** Read the identifying line, then let the HTTP server parse what follows on the same connection. */
function accept(web, client, account) {
  let buffered = Buffer.alloc(0)
  // The relay sends its identifying line at once, so a connection that stays silent is closed quickly.
  client.setTimeout(HELLO_TIMEOUT_MS, () => { client.destroy() })
  client.on('error', () => { client.destroy() })
  const onData = (chunk) => {
    buffered = Buffer.concat([buffered, chunk])
    const end = buffered.indexOf('\n')
    if (end < 0) {
      if (buffered.length > HELLO_LIMIT) client.destroy()
      return
    }
    client.off('data', onData)
    client.pause()
    const [word, name, session, token] = buffered.toString('latin1', 0, end).split(' ')
    const expected = createHmac('sha256', secret).update(`${name ?? ''} ${session ?? ''}`).digest()
    const given = Buffer.from(token ?? '', 'hex')
    if (word !== 'AEVEN' || name !== account || given.length !== expected.length || !timingSafeEqual(given, expected)) {
      client.destroy()
      return
    }
    client.identity = { name, session }
    client.setTimeout(config.idleTimeoutMs)
    web.emit('connection', client)
    // The HTTP server reads later bytes straight from the socket's handle, so bytes that arrived with the
    // identifying line are handed to its parser here.
    const rest = buffered.subarray(end + 1)
    if (rest.length > 0) client.emit('data', rest)
    client.resume()
  }
  client.on('data', onData)
}

function start() {
  secret = Buffer.from(config.secret, 'hex')
  everyHost = config.allow.includes('*')
  exact = new Set(config.allow.filter(name => !name.startsWith('*')).map(name => name.toLowerCase()))
  suffixes = config.allow.filter(name => name.startsWith('*.')).map(name => name.slice(1).toLowerCase())
  deniedExact = new Set((config.deny ?? []).filter(name => !name.startsWith('*.')).map(name => name.toLowerCase()))
  deniedSuffixes = (config.deny ?? []).filter(name => name.startsWith('*.')).map(name => name.slice(1).toLowerCase())
  ports = new Set(config.ports)
  addressPorts = new Set(config.addressPorts ?? [])
  gitHosts = new Set(config.gitHosts)
  unlimited = new Set(config.unlimitedAccounts ?? [])
  total = new Bucket(config.bytesPerSecond)
  upstreamAgent = new https.Agent({ keepAlive: true, maxSockets: 256, timeout: config.idleTimeoutMs })

  setInterval(() => {
    logged = 0
    const today = new Date().toISOString().slice(0, 10)
    if (today !== day) {
      day = today
      dayBytes.clear()
    }
  }, 1000).unref()
  setInterval(() => {
    total.refill()
    for (const [name, account] of accounts) {
      account.bucket.refill()
      if (account.connections === 0 && account.waiting === 0 && account.bucket.paused.size === 0) accounts.delete(name)
    }
  }, TICK_MS).unref()

  const web = http.createServer({ keepAliveTimeout: config.idleTimeoutMs, requestTimeout: 0 })
  web.on('connect', (request, client, head) => { void tunnel(request, client, head) })
  web.on('request', (request, response) => {
    if (config.githubApi !== undefined && (request.url ?? '').startsWith(`http://${GITHUB_API_ALIAS}/`)) void githubApi(request, response)
    else void git(request, response)
  })
  web.on('clientError', (_error, client) => { client.destroy() })

  webServer = web
  for (const account of pendingListens) listen(web, account)
  pendingListens.length = 0
  process.stderr.write(`egress-proxy: ready in ${config.socketDir}\n`)
}

let webServer
/** Accounts named before the configuration line was read. */
const pendingListens = []

const input = createInterface({ input: process.stdin })
input.on('line', (line) => {
  const message = JSON.parse(line)
  if (config === undefined) {
    config = message
    start()
    return
  }
  if (message.type === 'listen') {
    if (webServer === undefined) pendingListens.push(message.account)
    else listen(webServer, message.account)
    return
  }
  const answer = pending.get(message.id)
  pending.delete(message.id)
  answer?.(message)
})
// The provider holds the other end; without it no credential or approval can be answered.
input.on('close', () => { process.exit(0) })
process.on('SIGTERM', () => { process.exit(0) })
