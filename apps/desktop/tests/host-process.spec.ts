import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DesktopHostProcess, hostStderrTail, MAX_HOST_STDERR_CHARACTERS } from '../src/host-process.ts'

const roots: string[] = []

const HOST_WIRE = `
import { closeSync, createReadStream, createWriteStream } from 'node:fs'
const requestPipe = createReadStream('', { fd: 3, autoClose: false })
const responsePipe = createWriteStream('', { fd: 4, autoClose: false })
const MAGIC = 0x44534833
const HEADER = 13
function responseFrame(type, streamId, payload = Buffer.alloc(0)) {
  const frame = Buffer.allocUnsafe(HEADER + payload.length)
  frame.writeUInt32BE(MAGIC, 0)
  frame.writeUInt8(type, 4)
  frame.writeUInt32BE(streamId, 5)
  frame.writeUInt32BE(payload.length, 9)
  payload.copy(frame, HEADER)
  return frame
}
function responseStart(streamId, options = {}) {
  const value = { status: options.status ?? 200, headers: options.headers ?? [], hasBody: options.hasBody ?? true }
  responsePipe.write(responseFrame(1, streamId, Buffer.from(JSON.stringify(value))))
}
function responseData(streamId, data) {
  responsePipe.write(responseFrame(2, streamId, Buffer.from(data)))
}
function responseEnd(streamId) { responsePipe.write(responseFrame(3, streamId)) }
function responseError(streamId, message) {
  responsePipe.write(responseFrame(4, streamId, Buffer.from(JSON.stringify({ message }))))
}
let requestBuffer = Buffer.alloc(0)
requestPipe.on('data', chunk => {
  requestBuffer = requestBuffer.length === 0 ? chunk : Buffer.concat([requestBuffer, chunk])
  while (requestBuffer.length >= HEADER) {
    if (requestBuffer.readUInt32BE(0) !== MAGIC) throw new Error('invalid request marker')
    const type = requestBuffer.readUInt8(4)
    const streamId = requestBuffer.readUInt32BE(5)
    const length = requestBuffer.readUInt32BE(9)
    if (requestBuffer.length < HEADER + length) return
    const payload = requestBuffer.subarray(HEADER, HEADER + length)
    requestBuffer = requestBuffer.subarray(HEADER + length)
    onRequestFrame({ type, streamId, payload })
  }
})
process.on('message', message => {
  if (message.type === 'shutdown') {
    requestPipe.destroy()
    closeSync(3)
    responsePipe.end(() => {
      responsePipe.destroy()
      closeSync(4)
      process.disconnect()
      process.exitCode = 0
    })
  }
})
`

function projectWithHost(source: string): string {
  const project = mkdtempSync(join(tmpdir(), 'avn-desktop-host-test-'))
  roots.push(project)
  const packageRoot = join(project, 'node_modules', '@aeven', 'desktop-host')
  mkdirSync(join(packageRoot, 'lib'), { recursive: true })
  writeFileSync(join(packageRoot, 'package.json'), '{"name":"@aeven/desktop-host","type":"module"}\n')
  writeFileSync(join(packageRoot, 'lib', 'index.js'), `${HOST_WIRE}\n${source}`)
  return project
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('desktop host process', () => {
  it('carries raw request and response bytes and shuts the child down cleanly', async () => {
    const project = projectWithHost(`
const bodies = new Map()
process.send({ type: 'ready', protocolVersion: 8, url: 'http://127.0.0.1:3080/', ownsHost: true, avnVersion: process.env.NODE_OPTIONS ?? 'clean' })
function onRequestFrame(frame) {
  if (frame.type === 1) {
    const request = JSON.parse(frame.payload)
    bodies.set(frame.streamId, Buffer.alloc(0))
    if (!request.hasBody) answer(frame.streamId)
  } else if (frame.type === 2) {
    bodies.set(frame.streamId, Buffer.concat([bodies.get(frame.streamId), frame.payload]))
  } else if (frame.type === 3) {
    answer(frame.streamId)
  }
}
function answer(streamId) {
  responseStart(streamId, { headers: [['content-type', 'text/plain']] })
  responseData(streamId, Buffer.concat([Buffer.from('desktop:'), bodies.get(streamId)]))
  responseEnd(streamId)
}
`)
    const previous = process.env.NODE_OPTIONS
    process.env.NODE_OPTIONS = '--require /path/that-must-not-reach-the-child'
    const host = new DesktopHostProcess(process.execPath, project, tmpdir())
    try {
      await expect(host.start()).resolves.toMatchObject({ avnVersion: 'clean' })
      const response = await host.fetch(new Request('avn-app://app/example', { method: 'POST', body: 'request' }))
      expect(response.status).toBe(200)
      await expect(response.text()).resolves.toBe('desktop:request')
      await expect(host.stop()).resolves.toBeUndefined()
    } finally {
      if (previous === undefined) delete process.env.NODE_OPTIONS
      else process.env.NODE_OPTIONS = previous
      await host.stop().catch(() => undefined)
    }
  })

  it('tells the Host the machine is about to sleep and that it woke, and nothing once it stopped', async () => {
    const seen = join(mkdtempSync(join(tmpdir(), 'avn-desktop-power-')), 'commands')
    roots.push(dirname(seen))
    const project = projectWithHost(`
process.send({ type: 'ready', protocolVersion: 8, url: 'http://127.0.0.1:3080/', ownsHost: true, avnVersion: 'power' })
process.on('message', (message) => { if (message.type !== 'shutdown') process.getBuiltinModule('node:fs').appendFileSync(${JSON.stringify(seen)}, message.type + ' ') })
function onRequestFrame() {}
`)
    const host = new DesktopHostProcess(process.execPath, project, tmpdir())
    try {
      await host.start()
      host.power('suspend')
      host.power('resume')
      await vi.waitFor(() => { expect(readFileSync(seen, 'utf8')).toBe('suspend resume ') })
      await host.stop()
      expect(() => { host.power('suspend') }).not.toThrow()
    } finally {
      await host.stop().catch(() => undefined)
    }
  })

  it('hands the child the configured V8 compile cache and leaves an unconfigured one alone', async () => {
    const project = projectWithHost(`
process.send({
  type: 'ready', protocolVersion: 8, url: 'http://127.0.0.1:3080/', ownsHost: true,
  avnVersion: process.env.NODE_COMPILE_CACHE ?? 'none',
})
function onRequestFrame() {}
`)
    const cache = mkdtempSync(join(tmpdir(), 'avn-desktop-compile-cache-'))
    roots.push(cache)
    const cached = new DesktopHostProcess(process.execPath, project, tmpdir(), undefined, cache)
    try {
      await expect(cached.start()).resolves.toMatchObject({ avnVersion: cache })
      await expect(cached.stop()).resolves.toBeUndefined()
    } finally {
      await cached.stop().catch(() => undefined)
    }
    // An inherited NODE_COMPILE_CACHE would reach the child the same way the
    // configured directory does, so the unconfigured case has to clear it.
    const inherited = process.env.NODE_COMPILE_CACHE
    delete process.env.NODE_COMPILE_CACHE
    const plain = new DesktopHostProcess(process.execPath, project, tmpdir())
    try {
      await expect(plain.start()).resolves.toMatchObject({ avnVersion: 'none' })
      await expect(plain.stop()).resolves.toBeUndefined()
    } finally {
      if (inherited !== undefined) process.env.NODE_COMPILE_CACHE = inherited
      await plain.stop().catch(() => undefined)
    }
  })

  it('streams a large binary response in bounded raw frames', async () => {
    const size = 2 * 1024 * 1024
    const project = projectWithHost(`
process.send({ type: 'ready', protocolVersion: 8, url: 'http://127.0.0.1:3080/', ownsHost: true, avnVersion: 'large-response' })
function onRequestFrame(frame) {
  if (frame.type !== 1) return
  responseStart(frame.streamId)
  const bytes = Buffer.alloc(${String(64 * 1024)}, 97)
  for (let offset = 0; offset < ${String(size)}; offset += bytes.length) responseData(frame.streamId, bytes)
  responseEnd(frame.streamId)
}
`)
    const host = new DesktopHostProcess(process.execPath, project, tmpdir())
    try {
      const response = await host.fetch(new Request('avn-app://app/large'))
      const body = new Uint8Array(await response.arrayBuffer())
      expect(body).toHaveLength(size)
      expect(body[0]).toBe(97)
      expect(body.at(-1)).toBe(97)
    } finally {
      await host.stop().catch(() => undefined)
    }
  })

  it('stops an unfinished upload when the Host completes its response early', async () => {
    const project = projectWithHost(`
process.send({ type: 'ready', protocolVersion: 8, url: 'http://127.0.0.1:3080/', ownsHost: true, avnVersion: 'early-response' })
function onRequestFrame(frame) {
  if (frame.type !== 2) return
  responseStart(frame.streamId)
  responseData(frame.streamId, 'accepted')
  responseEnd(frame.streamId)
}
`)
    let canceled = false
    const body = new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(Buffer.from('first')) },
      cancel() { canceled = true },
    })
    const host = new DesktopHostProcess(process.execPath, project, tmpdir())
    try {
      const request = new Request('avn-app://app/early', {
        method: 'POST',
        body,
        duplex: 'half',
      } as RequestInit & { duplex: 'half' })
      const response = await host.fetch(request)
      await expect(response.text()).resolves.toBe('accepted')
      await expect.poll(() => canceled).toBe(true)
    } finally {
      await host.stop().catch(() => undefined)
    }
  })

  it('ignores a response end that arrives after the renderer cancels its stream', async () => {
    const project = projectWithHost(`
process.send({ type: 'ready', protocolVersion: 8, url: 'http://127.0.0.1:3080/', ownsHost: true, avnVersion: 'cancel-race' })
const urls = new Map()
function onRequestFrame(frame) {
  if (frame.type === 1) {
    const request = JSON.parse(frame.payload)
    urls.set(frame.streamId, request.url)
    responseStart(frame.streamId)
    if (request.url.endsWith('/after')) {
      responseData(frame.streamId, 'alive')
      responseEnd(frame.streamId)
    }
  } else if (frame.type === 4 && urls.get(frame.streamId).endsWith('/cancel')) {
    responseEnd(frame.streamId)
  }
}
`)
    const host = new DesktopHostProcess(process.execPath, project, tmpdir())
    try {
      const canceled = await host.fetch(new Request('avn-app://app/cancel'))
      await canceled.body?.cancel()
      await new Promise(resolve => setTimeout(resolve, 25))
      const after = await host.fetch(new Request('avn-app://app/after'))
      await expect(after.text()).resolves.toBe('alive')
    } finally {
      await host.stop().catch(() => undefined)
    }
  })

  it('rejects invalid response framing and a clean exit before readiness', async () => {
    const invalid = new DesktopHostProcess(process.execPath, projectWithHost(`
process.send({ type: 'ready', protocolVersion: 8, url: 'http://127.0.0.1:3080/', ownsHost: true, avnVersion: 'invalid-frame' })
function onRequestFrame(frame) {
  if (frame.type === 1) responsePipe.write(Buffer.alloc(13))
}
`), tmpdir())
    await invalid.start()
    await expect(invalid.fetch(new Request('avn-app://app/invalid'))).rejects.toThrow(/invalid Host response frame marker/u)
    await invalid.stop().catch(() => undefined)

    const earlyExit = new DesktopHostProcess(process.execPath, projectWithHost(`
function onRequestFrame() {}
process.exit(0)
`), tmpdir())
    await expect(earlyExit.start()).rejects.toThrow(/host stopped/u)
  })

  it.each([
    ['exits with an error', 'process.exit(3)', /host exited with 3: the store is broken/u],
    ['is stopped by a signal', "process.kill(process.pid, 'SIGKILL')", /host stopped by SIGKILL: the store is broken/u],
    // Windows has no signals: a process stopped that way exits with a code.
  ].slice(0, process.platform === 'win32' ? 1 : 2) as Array<[string, string, RegExp]>)('names the cause when the Host %s', async (_how, end, message) => {
    // The byte pipe closes first and the error output arrives last, as they can for a Host that crashes.
    const host = new DesktopHostProcess(process.execPath, projectWithHost(`
function onRequestFrame() {}
closeSync(4)
process.stderr.write('the store is broken')
setTimeout(() => { ${end} }, 50)
`), tmpdir())
    await expect(host.start()).rejects.toThrow(message)
  })

  it('runs the Host from its working directory rather than its profile', async () => {
    const work = mkdtempSync(join(tmpdir(), 'avn-desktop-host-work-'))
    roots.push(work)
    const project = projectWithHost(`
import { readFileSync, writeFileSync as recordCwd } from 'node:fs'
recordCwd(process.argv[2] + '/host-cwd', process.cwd())
process.send({ type: 'ready', protocolVersion: 8, url: 'http://127.0.0.1:3080/', ownsHost: true, avnVersion: 'cwd' })
function onRequestFrame() {}
`)
    const host = new DesktopHostProcess(process.execPath, project, work)
    await host.start()
    await host.stop()
    expect(realpathSync(readFileSync(join(project, 'host-cwd'), 'utf8'))).toBe(realpathSync(work))
  })

  it.runIf(process.platform === 'win32')('lets a stopped Host\'s profile be renamed while a process it started lives on', async () => {
    const project = projectWithHost(`
import { spawn as spawnLingering } from 'node:child_process'
import { readFileSync, writeFileSync as recordPid } from 'node:fs'
const lingering = spawnLingering(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { detached: true, stdio: 'ignore' })
lingering.unref()
recordPid(process.argv[2] + '/lingering.pid', String(lingering.pid))
process.send({ type: 'ready', protocolVersion: 8, url: 'http://127.0.0.1:3080/', ownsHost: true, avnVersion: 'lingering' })
function onRequestFrame() {}
`)
    const host = new DesktopHostProcess(process.execPath, project, tmpdir())
    await host.start()
    await host.stop()
    const lingeringPid = Number.parseInt(readFileSync(join(project, 'lingering.pid'), 'utf8'), 10)
    const moved = `${project}-moved`
    roots.push(moved)
    try {
      renameSync(project, moved)
    } finally {
      process.kill(lingeringPid)
    }
    expect(existsSync(moved)).toBe(true)
  })

  it('makes the child trust the operating system certificate store', async () => {
    const project = projectWithHost(`
process.send({
  type: 'ready', protocolVersion: 8, url: 'http://127.0.0.1:3080/', ownsHost: true,
  avnVersion: process.env.NODE_USE_SYSTEM_CA ?? 'unset',
})
function onRequestFrame() {}
`)
    const host = new DesktopHostProcess(process.execPath, project, tmpdir())
    try {
      await expect(host.start()).resolves.toMatchObject({ avnVersion: '1' })
    } finally {
      await host.stop().catch(() => undefined)
    }
  })

  it('answers each child proxy question with the system proxy for its URL, by id', async () => {
    // The child asks two questions before it is ready and reports the answers, in arrival order, as its version.
    const project = projectWithHost(`
const answers = []
process.on('message', message => {
  if (message.type !== 'proxy') return
  answers.push(message.id + '=' + JSON.stringify(message.routes))
  if (answers.length < 2) return
  process.send({ type: 'ready', protocolVersion: 8, url: 'http://127.0.0.1:3080/', ownsHost: true, avnVersion: answers.sort().join(' ') })
})
process.send({ type: 'resolveProxy', id: 1, url: 'https://aeven.io/api/v1/chat/completions' })
process.send({ type: 'resolveProxy', id: 2, url: 'http://intranet.corp/' })
function onRequestFrame() {}
`)
    const asked: string[] = []
    const host = new DesktopHostProcess(process.execPath, project, tmpdir(), undefined, undefined, (url) => {
      asked.push(url)
      return Promise.resolve(url.startsWith('https://aeven.io/') ? 'PROXY proxy.corp:8080; DIRECT' : 'DIRECT')
    })
    try {
      await expect(host.start()).resolves.toMatchObject({ avnVersion: '1=["http://proxy.corp:8080",null] 2=[null]' })
      expect(asked.sort()).toEqual(['http://intranet.corp/', 'https://aeven.io/api/v1/chat/completions'])
    } finally {
      await host.stop().catch(() => undefined)
    }
  })

  it('keeps only the end of the stderr a long-running Host writes', () => {
    let kept = ''
    for (let line = 0; line < 20_000; line++) kept = hostStderrTail(kept, `warning ${String(line)}\n`)
    expect(kept.length).toBe(MAX_HOST_STDERR_CHARACTERS)
    expect(kept.endsWith('warning 19998\nwarning 19999\n')).toBe(true)
    expect(hostStderrTail('', 'short')).toBe('short')
  })

  it('answers direct when no resolver is configured', async () => {
    const project = projectWithHost(`
process.on('message', message => {
  if (message.type === 'proxy') {
    process.send({ type: 'ready', protocolVersion: 8, url: 'http://127.0.0.1:3080/', ownsHost: true, avnVersion: JSON.stringify(message.routes) })
  }
})
process.send({ type: 'resolveProxy', id: 1, url: 'https://aeven.io/' })
function onRequestFrame() {}
`)
    const host = new DesktopHostProcess(process.execPath, project, tmpdir())
    try {
      await expect(host.start()).resolves.toMatchObject({ avnVersion: '[null]' })
    } finally {
      await host.stop().catch(() => undefined)
    }
  })

  it('refuses a proxy question for a URL the Host transport cannot request', async () => {
    const host = new DesktopHostProcess(process.execPath, projectWithHost(`
process.send({ type: 'resolveProxy', id: 1, url: 'file:///etc/passwd' })
function onRequestFrame() {}
`), tmpdir(), undefined, undefined, () => Promise.resolve('DIRECT'))
    try {
      await expect(host.start()).rejects.toThrow(/invalid IPC event/u)
    } finally {
      await host.stop().catch(() => undefined)
    }
  })
})
