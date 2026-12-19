/**
 * The Squarespace server: its configuration, its tools as an MCP client sees them, and what each
 * tool sends to the commerce APIs.
 */

import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { afterEach, describe, expect, it } from 'vitest'
import type { ApiInit, ApiResponse } from '../aeven/api.ts'
import { readConfig, registerTools, renderResult, type SquarespaceEnvironment } from '../aeven/main.ts'

const ENV = {
  SQUARESPACE_ACCESS_TOKEN: 'sq-token', SQUARESPACE_MAX_RESULT_BYTES: '4096',
  SQUARESPACE_REQUEST_TIMEOUT_MS: '5000', SQUARESPACE_MAX_UPLOAD_BYTES: '1000',
}
const NOW = Date.parse('2026-12-19T12:00:00Z')

interface Sent { method: string; url: URL; headers: Record<string, string>; body: unknown }

const cleanups: (() => Promise<unknown>)[] = []
afterEach(async () => { for (const cleanup of cleanups.splice(0)) await cleanup() })

/** Connect a client to a server whose API answers each request from `answer`. */
async function connect(answer: (url: URL, init: ApiInit) => ApiResponse = () => ({ status: 200, body: {} }), env: SquarespaceEnvironment = ENV): Promise<{
  client: Client
  sent: Sent[]
  call: (name: string, args?: Record<string, unknown>) => Promise<{ text: string; failed: boolean }>
}> {
  const sent: Sent[] = []
  const server = new McpServer({ name: 'test', version: '0' })
  registerTools(server, readConfig(env), async (href, init) => {
    const url = new URL(href)
    sent.push({ method: init.method, url, headers: init.headers, body: typeof init.body === 'string' ? JSON.parse(init.body) as unknown : init.body })
    return answer(url, init)
  }, () => NOW)
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
  await server.connect(serverSide)
  const client = new Client({ name: 'test-client', version: '0' })
  await client.connect(clientSide)
  cleanups.push(() => client.close())
  return {
    client, sent,
    call: async (name, args = {}) => {
      const result = await client.callTool({ name, arguments: args }) as { content: { text: string }[]; isError?: boolean }
      return { text: result.content[0]?.text ?? '', failed: result.isError === true }
    },
  }
}

describe('configuration', () => {
  it('accepts a token and bounds, and refuses missing or malformed ones', () => {
    expect(readConfig(ENV)).toEqual({ accessToken: 'sq-token', maxResultBytes: 4096, requestTimeoutMs: 5000, maxUploadBytes: 1000, readRoots: [] })
    expect(() => readConfig({ ...ENV, SQUARESPACE_ACCESS_TOKEN: '' })).toThrow(/SQUARESPACE_ACCESS_TOKEN/)
    expect(() => readConfig({ ...ENV, SQUARESPACE_MAX_RESULT_BYTES: '10' })).toThrow(/SQUARESPACE_MAX_RESULT_BYTES/)
    expect(() => readConfig({ ...ENV, SQUARESPACE_READ_ROOTS: 'relative' })).toThrow(/SQUARESPACE_READ_ROOTS/)
  })
})

describe('result budget', () => {
  it('cuts at the byte budget without splitting a character and says so', () => {
    const rendered = renderResult({ title: 'é'.repeat(2_000) }, 1_024)
    expect(Buffer.byteLength(rendered, 'utf8')).toBeLessThanOrEqual(1_024)
    expect(rendered).toMatch(/cut at 1024 bytes/)
    expect(rendered).not.toContain('�')
  })
})

describe('tools', () => {
  it('marks exactly the reads read-only', async () => {
    const { client } = await connect()
    const tools = (await client.listTools()).tools
    expect(tools.filter(tool => tool.annotations?.readOnlyHint === true).map(tool => tool.name).sort()).toEqual([
      'browse_discounts', 'browse_orders', 'browse_products', 'browse_transactions', 'get_site', 'list_shipping_options',
      'list_store_pages', 'read_customer', 'read_inventory', 'read_order', 'read_products', 'search_customers',
    ])
    expect(tools.filter(tool => tool.annotations?.readOnlyHint === false).map(tool => tool.name).sort()).toEqual([
      'adjust_inventory', 'create_customer', 'create_discount', 'create_product', 'create_variant', 'delete_discount', 'delete_product',
      'delete_product_image', 'delete_variant', 'fulfill_order', 'update_customer', 'update_discount', 'update_product', 'update_product_image',
      'update_variant', 'upload_product_image',
    ])
  })

  it('sends the token and a User-Agent to Squarespace\'s API host', async () => {
    const { call, sent } = await connect(() => ({ status: 200, body: { title: 'Mugs' } }))
    expect(JSON.parse((await call('get_site')).text)).toEqual({ title: 'Mugs' })
    expect(sent[0]?.url.href).toBe('https://api.squarespace.com/1.0/authorization/website')
    expect(sent[0]?.headers).toMatchObject({ 'Authorization': 'Bearer sq-token', 'User-Agent': expect.stringMatching(/^Aeven/) as string })
  })

  it('lists products in short with the cursor first, so a cut page can still be followed', async () => {
    const product = { id: 'p1', name: 'Mug', description: 'x'.repeat(3_000), images: [{ id: 'i1' }], variants: [{ id: 'v1', sku: 'M1', shippingMeasurements: {} }] }
    const { call, sent } = await connect(() => ({ status: 200, body: { products: Array.from({ length: 50 }, () => product), pagination: { hasNextPage: true, nextPageCursor: 'next' } } }))
    const { text } = await call('browse_products', { query: 'mug', types: ['PHYSICAL', 'SERVICE'], modifiedAfter: '2026-12-01T00:00:00+01:00' })
    expect(text).toMatch(/^\{\s+"pagination": \{\s+"hasNextPage": true,\s+"nextPageCursor": "next"/)
    expect(text).toContain('"imageCount": 1')
    expect(text).not.toContain('xxx')
    // Squarespace refuses one end of a time window without the other.
    expect(Object.fromEntries(sent[0]?.url.searchParams ?? [])).toEqual({
      query: 'mug', type: 'PHYSICAL,SERVICE', modifiedAfter: '2026-11-30T23:00:00.000Z', modifiedBefore: '2026-12-19T12:00:00.000Z',
    })
  })

  it('sends a cursor alone, because Squarespace refuses it beside filters', async () => {
    const { call, sent } = await connect(() => ({ status: 200, body: { result: [{ id: 'o1', orderNumber: '7', billingAddress: { city: 'Ghent' }, lineItems: [{ productName: 'Mug', quantity: 2, imageUrl: 'u' }] }] } }))
    const { text } = await call('browse_orders', { fulfillmentStatus: 'PENDING', cursor: 'abc' })
    expect(sent[0]?.url.search).toBe('?cursor=abc')
    expect(JSON.parse(text)).toEqual({ result: [{ id: 'o1', orderNumber: '7', lineItems: [{ productName: 'Mug', quantity: 2 }] }] })
  })

  it('refuses an id that could change the request path', async () => {
    const { call, sent } = await connect()
    expect((await call('read_order', { id: '../products' })).failed).toBe(true)
    expect((await call('read_products', { ids: ['p1', 'p2/../x'] })).failed).toBe(true)
    expect(sent).toHaveLength(0)
  })

  it('creates a product with string prices and sends only the fields given on an update', async () => {
    const { call, sent } = await connect()
    const pricing = { basePrice: { currency: 'EUR', value: '12.95' } }
    await call('create_product', { storePageId: 'page1', name: 'Mug', variants: [{ sku: 'M1', pricing, stock: { quantity: 3 } }] })
    expect(sent[0]).toMatchObject({ method: 'POST', body: { type: 'PHYSICAL', storePageId: 'page1', name: 'Mug', variants: [{ sku: 'M1', pricing, stock: { quantity: 3 } }] } })
    await call('update_product', { id: 'p1', isVisible: true })
    expect(sent[1]?.url.pathname).toBe('/v2/commerce/products/p1')
    expect(sent[1]?.body).toEqual({ isVisible: true })
    expect((await call('update_product', { id: 'p1' })).failed).toBe(true)
    expect(sent).toHaveLength(2)
  })

  it('adjusts stock once per call with its own idempotency key', async () => {
    const { call, sent } = await connect(() => ({ status: 204, body: undefined }))
    const args = { subtract: [{ variantId: 'v1', quantity: 2 }], setUnlimited: ['v2'], add: [] }
    expect((await call('adjust_inventory', args)).text).toBe('Done.')
    await call('adjust_inventory', args)
    expect(sent[0]?.body).toEqual({ decrementOperations: [{ variantId: 'v1', quantity: 2 }], setUnlimitedOperations: ['v2'] })
    expect(sent[0]?.headers['Idempotency-Key']).toMatch(/^[0-9a-f-]{36}$/)
    expect(sent[1]?.headers['Idempotency-Key']).not.toBe(sent[0]?.headers['Idempotency-Key'])
  })

  it('fulfills an order and says whether the customer is mailed', async () => {
    const { call, sent } = await connect(() => ({ status: 204, body: undefined }))
    const shipment = { shipDate: '2026-12-19T10:00:00+01:00', carrierName: 'DHL', service: 'Express', trackingNumber: '1' }
    expect((await call('fulfill_order', { id: 'o1', shipments: [shipment] })).failed).toBe(true)
    expect((await call('fulfill_order', { id: 'o1', notifyCustomer: false, shipments: [shipment] })).text).toBe('Fulfilled.')
    expect(sent.map(request => request.body)).toEqual([{ shouldSendNotification: false, shipments: [{ ...shipment, shipDate: '2026-12-19T09:00:00.000Z' }] }])
  })

  it('keeps the rest of a discount when one field changes', async () => {
    const stored = {
      id: 'd1', websiteId: 'w1', status: 'ACTIVE', numberOfUses: 4, name: 'Ten', criteria: { type: 'ANY_ORDER' }, template: { type: 'PERCENTAGE', percentage: 10 },
      trigger: { type: 'CODE', promoCode: 'TEN' }, validFrom: '2026-01-01T00:00:00Z', isLimitedUses: false,
    }
    const { call, sent } = await connect(() => ({ status: 200, body: { discount: stored } }))
    await call('update_discount', { id: 'd1', template: { type: 'FIXED_AMOUNT', discountAmount: { currency: 'EUR', value: '5' } }, maxUses: 20 })
    expect(sent[1]?.method).toBe('PUT')
    expect(sent[1]?.body).toEqual({
      name: 'Ten', criteria: { type: 'ANY_ORDER' }, template: { type: 'FIXED_AMOUNT', discountAmount: { currency: 'EUR', value: 5 } },
      trigger: { type: 'CODE', promoCode: 'TEN' }, validFrom: '2026-01-01T00:00:00Z', isLimitedUses: true, maxUsesAllowed: 20,
    })
  })

  it('reads a customer even when their totals are unavailable, and patches with the merge-patch type', async () => {
    const { call, sent } = await connect(url => url.pathname.endsWith('transaction-summaries')
      ? { status: 403, body: { message: 'No permission' } }
      : { status: 200, body: { path: url.pathname } })
    const { text, failed } = await call('read_customer', { id: 'c1' })
    expect(failed).toBe(false)
    expect(JSON.parse(text)).toMatchObject({ contact: { path: '/v1/contacts/c1' }, addressBook: { path: '/v1/contacts/c1/address-book' }, transactionSummary: { unavailable: expect.stringContaining('No permission') as string } })
    await call('update_customer', { id: 'c1', acceptsMarketing: false })
    expect(sent.at(-1)).toMatchObject({ method: 'PATCH', headers: { 'Content-Type': 'application/merge-patch+json' }, body: { primaryEmail: { acceptsMarketing: false } } })
  })

  it('uploads an image from the allowed folder only', async () => {
    const root = await mkdtemp(join(tmpdir(), 'squarespace-mcp-'))
    cleanups.push(() => rm(root, { recursive: true, force: true }))
    const outside = await mkdtemp(join(tmpdir(), 'squarespace-mcp-'))
    cleanups.push(() => rm(outside, { recursive: true, force: true }))
    await writeFile(join(root, 'mug.png'), 'png')
    await writeFile(join(outside, 'mug.png'), 'png')
    const { call, sent } = await connect(() => ({ status: 202, body: { imageId: 'i1' } }), { ...ENV, SQUARESPACE_READ_ROOTS: root })
    expect((await call('upload_product_image', { productId: 'p1', path: join(outside, 'mug.png') })).failed).toBe(true)
    expect(sent).toHaveLength(0)
    expect(JSON.parse((await call('upload_product_image', { productId: 'p1', path: join(root, 'mug.png') })).text)).toEqual({ imageId: 'i1' })
    const file = (sent[0]?.body as FormData).get('file') as File
    expect([file.name, file.type]).toEqual(['mug.png', 'image/png'])
    expect(sent[0]?.headers['Content-Type']).toBeUndefined()
  })

  it('explains an ended connection, an expired site, and Squarespace\'s own message', async () => {
    const answers: ApiResponse[] = [
      { status: 401, body: { message: 'You are not authorized' } }, { status: 402, body: {} },
      { status: 409, body: { type: 'CONFLICT', subtype: 'SKU_UNAVAILABLE', message: 'SKU is taken' } },
    ]
    const { call } = await connect(() => answers.shift() ?? { status: 500, body: undefined })
    expect(await call('get_site')).toMatchObject({ failed: true, text: expect.stringMatching(/connect Squarespace again in Settings/) as string })
    expect((await call('get_site')).text).toMatch(/subscription has expired/)
    expect((await call('get_site')).text).toBe('Squarespace answered HTTP 409: SKU is taken')
  })
})
