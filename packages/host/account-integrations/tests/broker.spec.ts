/**
 * The connector broker's addresses on the Aeven API: the MCP forwarding route a proxied public
 * server is mounted at, below the configured origin with any trailing slash removed.
 */

import { describe, expect, it } from 'vitest'
import { ConnectorBroker } from '../src/broker.ts'

describe('ConnectorBroker addresses', () => {
  it('mounts a proxied MCP server at the API route named for its provider', () => {
    const broker = new ConnectorBroker({ apiUrl: 'https://aeven.io/api/', timeoutMs: 1000, sessionToken: () => Promise.resolve('token') })
    expect(broker.mcpProxyUrl('google-maps')).toBe('https://aeven.io/api/connectors/mcp/google-maps')
  })

  it('refuses a session for a user who is signed out', async () => {
    const broker = new ConnectorBroker({ apiUrl: 'http://localhost:9000', timeoutMs: 1000, sessionToken: () => Promise.resolve(undefined) })
    await expect(broker.session('owner-1')).rejects.toMatchObject({ reason: 'signed-out' })
  })
})
