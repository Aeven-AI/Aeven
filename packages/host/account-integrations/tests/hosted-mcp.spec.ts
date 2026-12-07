/**
 * The vendor-hosted MCP descriptor: which providers mount a vendor's server, where, and which of
 * their tools run without approval.
 */

import { describe, expect, it } from 'vitest'
import { HOSTED_MCP_APPROVAL_REASONS, HOSTED_MCP_ENDPOINTS, OPEN_MCP_ENDPOINTS, isHostedMcp, isHostedMcpReadTool, isOpenMcp, isProxiedMcp } from '../src/hosted-mcp.ts'

describe('hosted MCP descriptor', () => {
  it('mounts each vendor\'s own HTTPS endpoint and gives each an approval reason', () => {
    expect(Object.keys(HOSTED_MCP_ENDPOINTS)).toHaveLength(70)
    for (const [provider, endpoint] of Object.entries(HOSTED_MCP_ENDPOINTS)) {
      expect(new URL(endpoint).protocol, provider).toBe('https:')
      expect(HOSTED_MCP_APPROVAL_REASONS[provider as keyof typeof HOSTED_MCP_ENDPOINTS], provider).toMatch(/^Approve /)
    }
    expect(HOSTED_MCP_ENDPOINTS.asana).toBe('https://mcp.asana.com/v2/mcp')
  })

  it('recognises only the hosted providers', () => {
    for (const provider of ['notion', 'vercel', 'atlassian', 'monday', 'stripe', 'cloudflare', 'aws', 'supabase', 'calendly', 'bigquery', 'gitlab', 'asana', 'box'] as const) expect(isHostedMcp(provider)).toBe(true)
    for (const provider of ['github', 'slack', 'microsoft-365', 'mcp', 'gmail', 'google-tasks', 'azure-devops', 'oracle', 'deepwiki'] as const) expect(isHostedMcp(provider)).toBe(false)
  })

  it('mounts the public servers over HTTPS without sign-in, apart from the hosted ones', () => {
    expect(Object.keys(OPEN_MCP_ENDPOINTS).sort()).toEqual(['aws-knowledge', 'context-seven', 'deepwiki', 'hugging-face', 'microsoft-learn', 'twilio-docs'])
    for (const [provider, endpoint] of Object.entries(OPEN_MCP_ENDPOINTS)) {
      expect(new URL(endpoint).protocol, provider).toBe('https:')
      expect(isOpenMcp(provider as keyof typeof OPEN_MCP_ENDPOINTS), provider).toBe(true)
      expect(isHostedMcp(provider as keyof typeof OPEN_MCP_ENDPOINTS), provider).toBe(false)
    }
    for (const provider of ['notion', 'gitlab', 'asana', 'github', 'mcp'] as const) expect(isOpenMcp(provider), provider).toBe(false)
  })

  it('reaches Google Maps only through the Aeven API, never at a public or hosted address', () => {
    expect(isProxiedMcp('google-maps')).toBe(true)
    expect(isOpenMcp('google-maps')).toBe(false)
    expect(isHostedMcp('google-maps')).toBe(false)
    for (const provider of ['notion', 'deepwiki', 'asana', 'mcp'] as const) expect(isProxiedMcp(provider), provider).toBe(false)
  })

  it('keeps every provider id inside the hosted tool-name pattern', () => {
    for (const provider of [...Object.keys(HOSTED_MCP_ENDPOINTS), ...Object.keys(OPEN_MCP_ENDPOINTS), 'google-maps']) {
      expect(`mcp__${provider}_0123abcd__list`, provider).toMatch(/^mcp__[a-z-]+_[0-9a-f]{8}__/)
    }
  })

  it('decides Notion reads from its published list, whatever the server annotates', () => {
    for (const tool of ['notion-search', 'notion-fetch', 'notion-get-comments', 'notion-query-data-sources']) {
      expect(isHostedMcpReadTool('notion', tool, false), tool).toBe(true)
    }
    for (const tool of ['notion-create-pages', 'notion-update-page', 'notion-delete-pages', 'notion-create-comment', 'notion-new-tool']) {
      expect(isHostedMcpReadTool('notion', tool, true), tool).toBe(false)
    }
  })

  it('trusts every other vendor\'s readOnlyHint and asks about an unmarked tool', () => {
    for (const provider of ['vercel', 'atlassian', 'monday', 'stripe', 'cloudflare', 'aws', 'supabase', 'calendly', 'bigquery'] as const) {
      expect(isHostedMcpReadTool(provider, 'list_things', true), provider).toBe(true)
      expect(isHostedMcpReadTool(provider, 'list_things', false), provider).toBe(false)
    }
  })
})
