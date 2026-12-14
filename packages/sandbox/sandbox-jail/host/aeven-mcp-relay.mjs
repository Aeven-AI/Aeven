// Stdio-to-Unix-socket MCP bridge relay for jailed Antigravity (`agy acp`) sessions.
// Installed read-only at /opt/aeven-sandbox/shim/aeven-mcp-relay.mjs by install-cli-providers.sh.
import { request } from 'node:http'
import { createInterface } from 'node:readline'

const socketPath = process.env.AEVEN_BRIDGE_SOCKET
const token = process.env.AEVEN_BRIDGE_TOKEN
if (!socketPath || !token) process.exit(1)

let sessionId
const rl = createInterface({ input: process.stdin, crlfDelay: Infinity })

function post(body) {
  return new Promise((resolve, reject) => {
    const headers = {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      authorization: 'Bearer ' + token,
      'content-length': Buffer.byteLength(body),
    }
    if (sessionId) headers['mcp-session-id'] = sessionId
    const req = request({ socketPath, path: '/mcp', method: 'POST', headers }, (res) => {
      const sid = res.headers['mcp-session-id']
      if (typeof sid === 'string' && sid.length > 0) sessionId = sid
      const chunks = []
      res.on('data', chunk => chunks.push(chunk))
      res.on('end', () => resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString('utf8') }))
    })
    req.on('error', reject)
    req.end(body)
  })
}

rl.on('line', (line) => {
  const trimmed = line.trim()
  if (trimmed.length === 0) return
  void post(trimmed).then(({ text }) => {
    const out = text.trim()
    if (out.length > 0) process.stdout.write(out + '\n')
  }, (err) => {
    try {
      const parsed = JSON.parse(trimmed)
      if (parsed && parsed.id !== undefined) {
        process.stdout.write(JSON.stringify({
          jsonrpc: '2.0',
          id: parsed.id,
          error: { code: -32000, message: err instanceof Error ? err.message : String(err) },
        }) + '\n')
      }
    } catch {
      // Ignore malformed input lines.
    }
  })
})
