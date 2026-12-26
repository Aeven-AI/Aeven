/** Host rules of the egress proxy, observed on the socket a jail's relay connects to. */
import { spawn, type ChildProcess } from 'node:child_process'
import { createHmac } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'

const PROXY = fileURLToPath(new URL('../host/egress-proxy.mjs', import.meta.url))
const SECRET = 'ab'.repeat(32)
const ACCOUNT = 'account-1'

let proxy: ChildProcess | undefined
let directory: string | undefined

afterEach(async () => {
  const child = proxy
  proxy = undefined
  if (child !== undefined && child.exitCode === null) {
    const exited = new Promise((resolve) => { child.once('exit', resolve) })
    child.kill('SIGTERM')
    await exited
  }
  if (directory !== undefined) rmSync(directory, { recursive: true, force: true })
  directory = undefined
})

/** The limits a case starts the proxy with. */
type Limits = { allow: string[]; deny?: string[]; ports?: number[]; addressPorts?: number[]; connectTimeoutMs?: number }

/** Start the proxy with one listening account and wait until its socket accepts connections. */
async function start(limits: Limits): Promise<string> {
  directory = mkdtempSync(join(tmpdir(), 'egress-'))
  mkdirSync(join(directory, ACCOUNT))
  const child = spawn(process.execPath, [PROXY], { stdio: ['pipe', 'ignore', 'pipe'] })
  proxy = child
  const ready = new Promise<void>((resolve, reject) => {
    child.stderr.on('data', (chunk: Buffer) => { if (chunk.toString().includes('ready in')) resolve() })
    child.once('exit', () => { reject(new Error('the egress proxy exited before it was ready')) })
  })
  child.stdin.write(`${JSON.stringify({
    socketDir: directory, secret: SECRET, ports: [443], gitHosts: [],
    accountConnections: 8, connections: 8, accountBytesPerSecond: 1_000_000, bytesPerSecond: 1_000_000,
    accountBytesPerDay: 1_000_000, connectTimeoutMs: 5_000, idleTimeoutMs: 5_000, unlimitedAccounts: [], ...limits,
  })}\n${JSON.stringify({ type: 'listen', account: ACCOUNT })}\n`)
  await ready
  const path = join(directory, ACCOUNT, 'proxy.sock')
  await expect.poll(() => new Promise<boolean>((resolve) => {
    const probe = connect(path)
    probe.once('connect', () => { probe.destroy(); resolve(true) })
    probe.once('error', () => { resolve(false) })
  })).toBe(true)
  return path
}

/** Ask for a tunnel as a jail's relay does and return the status code of the proxy's answer. */
function tunnel(path: string, target: string): Promise<number> {
  const token = createHmac('sha256', Buffer.from(SECRET, 'hex')).update(`${ACCOUNT} session-1`).digest('hex')
  return new Promise((resolve, reject) => {
    const socket = connect(path)
    let answer = ''
    socket.on('data', (chunk) => {
      answer += chunk.toString('latin1')
      const status = /^HTTP\/1\.1 (\d{3})/u.exec(answer)
      if (status === null) return
      socket.destroy()
      resolve(Number(status[1]))
    })
    socket.once('error', reject)
    socket.once('close', () => { reject(new Error(`the proxy closed the connection for ${target} without an answer`)) })
    socket.write(`AEVEN ${ACCOUNT} session-1 ${token}\nCONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`)
  })
}

describe('egress proxy host rules', () => {
  it('opens every host name on an allowed port except denied ones, in any spelling', async () => {
    const path = await start({ allow: ['*'], deny: ['github.com', '*.github.com'] })
    // `.invalid` never resolves, so 502 shows the name passed the host rules without a connection leaving the machine.
    expect(await tunnel(path, 'pictures.invalid:443')).toBe(502)
    expect(await tunnel(path, 'pictures.invalid:80')).toBe(403)
    expect(await tunnel(path, 'github.com:443')).toBe(403)
    expect(await tunnel(path, 'GitHub.com:443')).toBe(403)
    expect(await tunnel(path, 'api.github.com:443')).toBe(403)
    // A trailing dot names the same host, and a single label or an address names one of this machine or its network.
    expect(await tunnel(path, 'github.com.:443')).toBe(403)
    expect(await tunnel(path, 'pictures.invalid.:443')).toBe(403)
    expect(await tunnel(path, 'localhost:443')).toBe(403)
    expect(await tunnel(path, '127.0.0.1:443')).toBe(403)
    expect(await tunnel(path, '[::1]:443')).toBe(403)
    expect(await tunnel(path, '169.254.169.254:443')).toBe(403)
  })

  it('opens a public address only on a port that takes addresses', async () => {
    const path = await start({ allow: ['*'], deny: ['localhost'], ports: [443, 22], addressPorts: [22], connectTimeoutMs: 300 })
    // TEST-NET-3 is public by the proxy's rules and routed nowhere: an answer about the connection, in place of 403,
    // shows the address passed them.
    expect([502, 504]).toContain(await tunnel(path, '203.0.113.7:22'))
    expect(await tunnel(path, '203.0.113.7:443')).toBe(403)
    expect(await tunnel(path, 'server.invalid:22')).toBe(502)
    expect(await tunnel(path, '127.0.0.1:22')).toBe(403)
    expect(await tunnel(path, '10.1.2.3:22')).toBe(403)
    expect(await tunnel(path, '169.254.169.254:22')).toBe(403)
    expect(await tunnel(path, '[::1]:22')).toBe(403)
    expect(await tunnel(path, '[::ffff:127.0.0.1]:22')).toBe(403)
  })

  it('opens only listed names without the every-host entry', async () => {
    const path = await start({ allow: ['listed.invalid', '*.suffix.invalid'] })
    expect(await tunnel(path, 'listed.invalid:443')).toBe(502)
    expect(await tunnel(path, 'below.suffix.invalid:443')).toBe(502)
    expect(await tunnel(path, 'other.invalid:443')).toBe(403)
  })
})
