#!/usr/bin/env node
/**
 * Executable entry of the Squarespace connector server.
 *
 * One process serves one site: the connector spawns this entry per connected site and passes a
 * short-lived access token for it in the environment, so no tool accepts a site. stdout carries
 * the MCP stream and nothing else.
 */

import { randomUUID } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { delimiter, isAbsolute } from 'node:path'
import { fileURLToPath } from 'node:url'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'
import { apiFailure, callApi, defaultFetch, type ApiFetch, type ApiRequest } from './api.ts'
import { listingPage, orderSummary, productSummary } from './listing.ts'
import { readImage } from './upload.ts'

/** The process environment the connector populated. */
export type SquarespaceEnvironment = Readonly<Record<string, string | undefined>>

/** Validated configuration of one site's server process. */
export interface SquarespaceConfig {
  /** Access token for the site; Squarespace reads the site from it. */
  accessToken: string
  /** Largest result text one call returns, in bytes; a longer one is cut and says so. */
  maxResultBytes: number
  /** Network budget of one API call, in milliseconds. */
  requestTimeoutMs: number
  /** Folders an uploaded image must resolve inside; empty allows any file this process can read. */
  readRoots: readonly string[]
  /** Largest image file one upload sends, in bytes. */
  maxUploadBytes: number
}

/** Identifies this server in the MCP handshake. */
const SERVER_INFO = { name: 'aeven-squarespace', version: '0.1.0' } as const

/** Most ids one request names; Squarespace's own limit for products and stock. */
const MAX_IDS = 50

/** Read one integer variable with a minimum. */
function integer(env: SquarespaceEnvironment, name: string, minimum: number): number {
  const value = Number(env[name])
  if (!Number.isInteger(value) || value < minimum) throw new Error(`${name} must be an integer of at least ${minimum}`)
  return value
}

/**
 * Read and validate the connector's environment.
 * @param env - the process environment.
 * @returns the site's configuration.
 * @throws when a value is missing or malformed, naming the variable.
 */
export function readConfig(env: SquarespaceEnvironment): SquarespaceConfig {
  const accessToken = env.SQUARESPACE_ACCESS_TOKEN ?? ''
  if (accessToken === '') throw new Error('SQUARESPACE_ACCESS_TOKEN is required')
  const readRoots = (env.SQUARESPACE_READ_ROOTS ?? '').split(delimiter).filter(root => root !== '')
  if (!readRoots.every(root => isAbsolute(root))) throw new Error('SQUARESPACE_READ_ROOTS must list absolute paths')
  return {
    accessToken, readRoots,
    maxResultBytes: integer(env, 'SQUARESPACE_MAX_RESULT_BYTES', 1_024),
    requestTimeoutMs: integer(env, 'SQUARESPACE_REQUEST_TIMEOUT_MS', 1),
    maxUploadBytes: integer(env, 'SQUARESPACE_MAX_UPLOAD_BYTES', 1),
  }
}

/**
 * Render one result as the tool's text, cut to the byte budget.
 * @param value - the JSON value to render.
 * @param maxBytes - the budget in UTF-8 bytes.
 * @returns the text, ending with a note when it was cut.
 */
export function renderResult(value: unknown, maxBytes: number): string {
  const text = JSON.stringify(value, null, 2)
  const bytes = Buffer.from(text, 'utf8')
  if (bytes.length <= maxBytes) return text
  const note = `\n… cut at ${maxBytes} bytes; narrow the request, or read single items by id.`
  const keep = Math.max(0, maxBytes - Buffer.byteLength(note, 'utf8'))
  // Back off to a character boundary so a multibyte character is never split.
  let end = keep
  while (end > 0 && ((bytes[end] ?? 0) & 0xc0) === 0x80) end -= 1
  return bytes.subarray(0, end).toString('utf8') + note
}

/** A tool's answer. */
type ToolResult = { content: { type: 'text'; text: string }[]; isError?: true }

/** A failed call's answer. */
function failure(text: string): ToolResult {
  return { content: [{ type: 'text', text }], isError: true }
}

/** The entries of an object that were given a value. */
function given(values: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined))
}

/**
 * The time window of a listing. Squarespace takes both ends or neither, so an open end becomes now
 * or the epoch.
 */
function modifiedWindow(after: string | undefined, before: string | undefined, now: () => number): { modifiedAfter?: string; modifiedBefore?: string } {
  if (after === undefined && before === undefined) return {}
  return {
    modifiedAfter: new Date(after ?? 0).toISOString(),
    modifiedBefore: new Date(before ?? now()).toISOString(),
  }
}

/**
 * Register the site's tools.
 * @param server - the MCP server.
 * @param config - the site's configuration.
 * @param send - the API transport.
 * @param now - the clock an open-ended time window closes with.
 */
export function registerTools(server: McpServer, config: SquarespaceConfig, send: ApiFetch = defaultFetch, now: () => number = Date.now): void {
  /** Send one request; an answer Squarespace marked as failed becomes the tool's failure. */
  async function request(input: ApiRequest): Promise<{ body: unknown } | ToolResult> {
    const response = await callApi(send, config.accessToken, config.requestTimeoutMs, input)
    const failed = apiFailure(response)
    return failed === undefined ? { body: response.body } : failure(failed)
  }

  /** Render one JSON value as a tool's answer. */
  const rendered = (value: unknown): ToolResult => ({ content: [{ type: 'text', text: renderResult(value, config.maxResultBytes) }] })

  /** Run one request and render its answer, or `done` when it succeeded without one. */
  async function call(input: ApiRequest, done = 'Done.', shape: (body: unknown) => unknown = listingPage): Promise<ToolResult> {
    const response = await request(input)
    if ('content' in response) return response
    return response.body === undefined ? { content: [{ type: 'text', text: done }] } : rendered(shape(response.body))
  }

  const id = z.string().regex(/^[A-Za-z0-9-]{1,64}$/)
  const productId = id.describe('The product\'s id (see browse_products).')
  const variantId = id.describe('The variant\'s id, from the product\'s `variants`.')
  const imageId = id.describe('The image\'s id, from the product\'s `images`.')
  const cursor = z.string().min(1).optional().describe('The `nextPageCursor` of the previous page; pass it alone, without other filters.')
  const modifiedAfter = z.iso.datetime({ offset: true }).optional().describe('Only items changed after this ISO 8601 time.')
  const modifiedBefore = z.iso.datetime({ offset: true }).optional().describe('Only items changed before this ISO 8601 time.')
  const money = z.object({
    currency: z.string().regex(/^[A-Z]{3}$/).describe('ISO 4217 code; must be the site\'s currency (see get_site).'),
    value: z.string().regex(/^\d+(?:\.\d+)?$/).describe('The amount as a decimal string, such as "12.95".'),
  })
  const pricing = z.object({
    basePrice: money.optional().describe('The regular price.'),
    onSale: z.boolean().optional().describe('Whether the sale price applies; needs `salePrice`.'),
    salePrice: money.optional(),
  })
  const attributes = z.record(z.string().max(100), z.string().max(100)).optional()
    .describe('A value for every one of the product\'s `variantAttributes`, such as {"Size": "M", "Color": "Blue"}.')
  const shippingMeasurements = z.object({
    weight: z.object({ unit: z.enum(['KILOGRAM', 'POUND']), value: z.number().min(0) }).optional(),
    dimensions: z.object({ unit: z.enum(['CENTIMETER', 'INCH']), length: z.number().min(0), width: z.number().min(0), height: z.number().min(0) }).optional(),
  }).optional().describe('Physical products only; units follow the site\'s `measurementStandard` (see get_site).')
  const sku = z.string().min(1).max(60).describe('Merchant\'s code for the variant, unique on the site.')
  const newVariant = {
    sku, pricing: pricing.required({ basePrice: true }), attributes, shippingMeasurements,
    stock: z.object({ quantity: z.number().int().min(0).optional(), unlimited: z.boolean().optional() }).optional()
      .describe('Opening stock; without it the variant starts out of stock. adjust_inventory changes it later.'),
  }
  const productFields = {
    description: z.string().max(102_400).optional().describe('The description as simple HTML.'),
    urlSlug: z.string().min(1).max(200).optional().describe('The URL slug: letters, digits, and single hyphens.'),
    tags: z.array(z.string().min(1).max(100)).max(100).optional().describe('Replaces the product\'s tags.'),
    isVisible: z.boolean().optional().describe('Whether shoppers see the product; a new product is hidden until this is true.'),
    variantAttributes: z.array(z.string().min(1).max(100)).max(6).optional()
      .describe('Names of the attributes that tell variants apart, such as ["Size", "Color"]; physical and service products only. Replaces the list: an attribute left out is deleted from every variant.'),
  }

  const read = { readOnlyHint: true } as const
  const adds = { readOnlyHint: false, destructiveHint: false } as const
  const changes = { readOnlyHint: false, destructiveHint: true } as const

  server.registerTool('get_site', {
    description: 'Read the connected Squarespace site: its title, address, currency, measurement standard, language, and time zone.',
    annotations: read,
  }, async () => call({ method: 'GET', path: '/1.0/authorization/website' }))

  server.registerTool('list_store_pages', {
    description: 'List the site\'s store pages; a new product is created on one of them.',
    inputSchema: { cursor },
    annotations: read,
  }, async ({ cursor: next }) => call({ method: 'GET', path: '/1.0/commerce/store_pages', query: { cursor: next } }))

  server.registerTool('browse_products', {
    description: 'List products, fifty per page in order of last change: each with its id, name, address, visibility, tags, and every variant\'s id, SKU, price, stock, and attributes. read_products returns the description, images, and SEO text.',
    inputSchema: {
      query: z.string().min(1).optional().describe('Text to search products for.'),
      types: z.array(z.enum(['PHYSICAL', 'SERVICE', 'GIFT_CARD', 'DIGITAL'])).optional().describe('Only these product types.'),
      modifiedAfter, modifiedBefore, cursor,
    },
    annotations: read,
  }, async ({ query, types, modifiedAfter: after, modifiedBefore: before, cursor: next }) => call(
    { method: 'GET', path: '/v2/commerce/products', query: next === undefined ? { query, type: types, ...modifiedWindow(after, before, now) } : { cursor: next } },
    undefined, body => listingPage(body, { key: 'products', item: productSummary })))

  server.registerTool('read_products', {
    description: 'Read products in full by id: description, images, SEO text, variants, and shipping measurements.',
    inputSchema: { ids: z.array(id).min(1).max(MAX_IDS).describe('Product ids.') },
    annotations: read,
  }, async ({ ids }) => call({ method: 'GET', path: `/v2/commerce/products/${ids.join(',')}` }))

  server.registerTool('read_inventory', {
    description: 'Read the stock of variants: all of them page by page, or the named ones.',
    inputSchema: { variantIds: z.array(id).min(1).max(MAX_IDS).optional().describe('Only these variants.'), cursor },
    annotations: read,
  }, async ({ variantIds, cursor: next }) => variantIds === undefined
    ? call({ method: 'GET', path: '/1.0/commerce/inventory', query: { cursor: next } })
    : call({ method: 'GET', path: `/1.0/commerce/inventory/${variantIds.join(',')}` }))

  server.registerTool('browse_orders', {
    description: 'List orders, fifty per page in order of last change: each with its id, number, dates, customer, payment and fulfillment state, totals, and line items. read_order returns addresses, shipments, and form answers.',
    inputSchema: {
      fulfillmentStatus: z.enum(['PENDING', 'FULFILLED', 'CANCELED']).optional().describe('`PENDING` orders still have to be shipped.'),
      paymentStates: z.array(z.enum(['NOT_CHARGED', 'AUTHORIZED', 'PAID', 'REFUNDED', 'PENDING', 'FAILED', 'REFUND_PENDING', 'REFUND_FAILED', 'PARTIALLY_PAID'])).optional()
        .describe('Only these payment states; without it, NOT_CHARGED, AUTHORIZED, PAID, and REFUNDED.'),
      customerId: id.optional().describe('Only this customer\'s orders.'),
      modifiedAfter, modifiedBefore, cursor,
    },
    annotations: read,
  }, async ({ fulfillmentStatus, paymentStates, customerId, modifiedAfter: after, modifiedBefore: before, cursor: next }) => call(
    { method: 'GET', path: '/1.0/commerce/orders', query: next === undefined
      ? { fulfillmentStatus, paymentStates, customerId, ...modifiedWindow(after, before, now) }
      : { cursor: next } },
    undefined, body => listingPage(body, { key: 'result', item: orderSummary })))

  server.registerTool('read_order', {
    description: 'Read one order in full.',
    inputSchema: { id: id.describe('The order\'s id, not its order number.') },
    annotations: read,
  }, async ({ id: orderId }) => call({ method: 'GET', path: `/1.0/commerce/orders/${orderId}` }))

  server.registerTool('browse_transactions', {
    description: 'List the payments, refunds, fees, taxes, and discounts of orders and donations, fifty documents per page.',
    inputSchema: { orderId: id.optional().describe('Only this order\'s transactions.'), modifiedAfter, modifiedBefore, cursor },
    annotations: read,
  }, async ({ orderId, modifiedAfter: after, modifiedBefore: before, cursor: next }) => call({
    method: 'GET', path: '/1.0/commerce/transactions',
    query: next === undefined ? { orderId, ...modifiedWindow(after, before, now) } : { cursor: next },
  }))

  const range = z.object({ min: z.number().int().optional(), max: z.number().int().optional() }).optional()
  const dates = z.object({ after: z.iso.datetime({ offset: true }).optional(), before: z.iso.datetime({ offset: true }).optional() }).optional()
  server.registerTool('search_customers', {
    description: 'List or search the site\'s contacts: customers, mailing-list subscribers, and donors. Pass the same filters again with the cursor for the next page.',
    inputSchema: {
      searchString: z.string().min(1).optional().describe('Text matched against names and email addresses.'),
      acceptsMarketing: z.boolean().optional().describe('Only contacts who do, or do not, accept marketing email.'),
      orderCount: range.describe('How many orders the contact placed.'),
      orderAmount: range.describe('How much the contact spent in total.'),
      firstOrderOn: dates, lastOrderOn: dates,
      sortField: z.enum(['CREATED_ON', 'EMAIL', 'FIRST_NAME', 'LAST_NAME', 'ORDER_COUNT', 'ORDER_AMOUNT', 'LAST_ORDER_ON']).optional(),
      sortDirection: z.enum(['ASCENDING', 'DESCENDING']).optional(),
      pageSize: z.number().int().min(1).max(200).default(50),
      cursor: z.string().min(1).optional().describe('The `nextPageCursor` of the previous page.'),
    },
    annotations: read,
  }, async ({ acceptsMarketing, ...filters }) => call({
    // The query endpoint is a POST that only reads.
    method: 'POST', path: '/v1/contacts/query',
    body: given({ ...filters, acceptsMarketingWithDate: acceptsMarketing === undefined ? undefined : { acceptsMarketing } }),
  }))

  server.registerTool('read_customer', {
    description: 'Read one contact with their saved addresses and what they ordered and spent in total.',
    inputSchema: { id: id.describe('The contact\'s id (see search_customers).') },
    annotations: read,
  }, async ({ id: contactId }) => {
    const contact = await request({ method: 'GET', path: `/v1/contacts/${contactId}` })
    if ('content' in contact) return contact
    const [addresses, totals] = await Promise.all([
      request({ method: 'GET', path: `/v1/contacts/${contactId}/address-book` }),
      request({ method: 'POST', path: '/v1/analytics/transaction-summaries', body: { contactIds: [contactId], groupBy: 'contactId' } }),
    ])
    /** A part that failed says why instead of failing the contact that was read. */
    const part = (response: { body: unknown } | ToolResult): unknown => 'content' in response ? { unavailable: response.content[0]?.text } : response.body
    return rendered({ contact: contact.body, addressBook: part(addresses), transactionSummary: part(totals) })
  })

  server.registerTool('browse_discounts', {
    description: 'List the site\'s discounts and promo codes with their status and number of uses.',
    inputSchema: {
      search: z.string().min(1).optional().describe('Text matched against names and promo codes.'),
      status: z.enum(['ALL', 'ACTIVE', 'SCHEDULED', 'EXPIRED']).default('ALL'),
      offset: z.number().int().min(0).default(0).describe('Discounts to skip; `hasNextPage` says whether more follow.'),
      limit: z.number().int().min(1).max(200).default(50),
    },
    annotations: read,
  }, async query => call({ method: 'GET', path: '/v1/commerce/discounts', query }))

  server.registerTool('list_shipping_options', {
    description: 'List the site\'s shipping, pickup, and local delivery options; a free-shipping discount can name one.',
    annotations: read,
  }, async () => call({ method: 'GET', path: '/v1/fulfillments/fulfillment-options' }))

  server.registerTool('create_product', {
    description: 'Create a product with its variants on a store page. It stays hidden from shoppers unless `isVisible` is true. Add images afterwards with upload_product_image.',
    inputSchema: {
      type: z.enum(['PHYSICAL', 'SERVICE', 'GIFT_CARD']).default('PHYSICAL').describe('Digital products can only be created in Squarespace itself.'),
      storePageId: id.describe('The store page to create it on (see list_store_pages).'),
      name: z.string().min(1).max(200), ...productFields,
      variants: z.array(z.object(newVariant)).min(1).max(100).describe('At least one; a product without options has exactly one, without `attributes`.'),
    },
    annotations: adds,
  }, async product => call({ method: 'POST', path: '/v2/commerce/products', body: given(product) }))

  server.registerTool('update_product', {
    description: 'Change a product: only the fields given change. A visible product changes live for shoppers. Prices of variants change with update_variant, stock with adjust_inventory.',
    inputSchema: {
      id: productId, name: z.string().min(1).max(200).optional(), ...productFields,
      seoOptions: z.object({ title: z.string().max(100).optional(), description: z.string().max(400).optional() }).optional().describe('What search engines show.'),
      pricing: pricing.optional().describe('Digital products only; other products are priced per variant.'),
    },
    annotations: changes,
  }, async ({ id: product, ...fields }) => {
    const body = given(fields)
    if (Object.keys(body).length === 0) return failure('Pass at least one field to change.')
    return call({ method: 'POST', path: `/v2/commerce/products/${product}`, body })
  })

  server.registerTool('delete_product', {
    description: 'Delete a product with its variants and images permanently. To only take it off sale, set `isVisible` to false with update_product.',
    inputSchema: { id: productId },
    annotations: changes,
  }, async ({ id: product }) => call({ method: 'DELETE', path: `/v2/commerce/products/${product}` }, 'Deleted.'))

  server.registerTool('create_variant', {
    description: 'Add a variant to a physical, service, or gift card product.',
    inputSchema: { productId, ...newVariant },
    annotations: adds,
  }, async ({ productId: product, ...variant }) => call({ method: 'POST', path: `/v2/commerce/products/${product}/variants`, body: given(variant) }))

  server.registerTool('update_variant', {
    description: 'Change a variant\'s SKU, price, sale price, attributes, or shipping measurements: only the fields given change. Stock changes with adjust_inventory.',
    inputSchema: { productId, variantId, sku: sku.optional(), pricing: pricing.optional(), attributes, shippingMeasurements },
    annotations: changes,
  }, async ({ productId: product, variantId: variant, ...fields }) => {
    const body = given(fields)
    if (Object.keys(body).length === 0) return failure('Pass at least one field to change.')
    return call({ method: 'POST', path: `/v2/commerce/products/${product}/variants/${variant}`, body })
  })

  server.registerTool('delete_variant', {
    description: 'Delete a variant permanently. A product keeps at least one.',
    inputSchema: { productId, variantId },
    annotations: changes,
  }, async ({ productId: product, variantId: variant }) => call({ method: 'DELETE', path: `/v2/commerce/products/${product}/variants/${variant}` }, 'Deleted.'))

  server.registerTool('upload_product_image', {
    description: 'Upload an image file from this computer to a product and return its image id. Squarespace processes it for a moment before it shows; read_products lists it once it is ready.',
    inputSchema: { productId, path: z.string().min(1).describe('Absolute path of a JPEG, PNG, or GIF file.') },
    annotations: adds,
  }, async ({ productId: product, path }) => {
    const image = await readImage(path, config.readRoots, config.maxUploadBytes)
    if (image.kind === 'refused') return failure(image.reason)
    const form = new FormData()
    form.set('file', new Blob([image.bytes], { type: image.type }), image.name)
    return call({ method: 'POST', path: `/v2/commerce/products/${product}/images`, body: form })
  })

  server.registerTool('update_product_image', {
    description: 'Set an image\'s alt text, or show the image for one variant.',
    inputSchema: {
      productId, imageId,
      altText: z.string().max(1_000).optional().describe('Describes the image for screen readers and search engines.'),
      variantId: id.optional().describe('The variant to show this image for.'),
    },
    annotations: changes,
  }, async ({ productId: product, imageId: image, altText, variantId: variant }) => {
    if (altText === undefined && variant === undefined) return failure('Pass altText, variantId, or both.')
    if (altText !== undefined) {
      const described = await request({ method: 'POST', path: `/v2/commerce/products/${product}/images/${image}`, body: { altText } })
      if ('content' in described) return described
    }
    if (variant !== undefined) {
      const assigned = await request({ method: 'POST', path: `/v2/commerce/products/${product}/variants/${variant}/image`, body: { imageId: image } })
      if ('content' in assigned) return altText === undefined ? assigned : failure(`The alt text was saved, but the variant was not changed. ${assigned.content[0]?.text ?? ''}`)
    }
    return { content: [{ type: 'text', text: 'Done.' }] }
  })

  server.registerTool('delete_product_image', {
    description: 'Delete an image from a product permanently.',
    inputSchema: { productId, imageId },
    annotations: changes,
  }, async ({ productId: product, imageId: image }) => call({ method: 'DELETE', path: `/v2/commerce/products/${product}/images/${image}` }, 'Deleted.'))

  const quantities = z.array(z.object({ variantId, quantity: z.number().int().min(0) })).max(MAX_IDS).optional()
  server.registerTool('adjust_inventory', {
    description: 'Change the stock of variants: add, subtract, set an exact quantity, or make it unlimited. All changes of one call apply together or not at all.',
    inputSchema: {
      add: quantities, subtract: quantities, set: quantities,
      setUnlimited: z.array(id).max(MAX_IDS).optional().describe('Variant ids that never run out.'),
    },
    annotations: changes,
  }, async ({ add, subtract, set, setUnlimited }) => {
    const body = Object.fromEntries(Object.entries({
      incrementOperations: add, decrementOperations: subtract, setFiniteOperations: set, setUnlimitedOperations: setUnlimited,
    }).filter(([, operations]) => operations !== undefined && operations.length > 0))
    if (Object.keys(body).length === 0) return failure('Pass at least one stock change.')
    return call({ method: 'POST', path: '/1.0/commerce/inventory/adjustments', body, headers: { 'Idempotency-Key': randomUUID() } })
  })

  server.registerTool('fulfill_order', {
    description: 'Mark an order fulfilled, with its shipments. With `notifyCustomer` Squarespace emails the customer, which cannot be undone.',
    inputSchema: {
      id: id.describe('The order\'s id, not its order number.'),
      notifyCustomer: z.boolean().describe('Whether the customer receives the shipping email.'),
      shipments: z.array(z.object({
        shipDate: z.iso.datetime({ offset: true }).describe('When it shipped.'),
        carrierName: z.string().min(1).describe('Such as `USPS` or `DHL`.'),
        service: z.string().min(1).describe('The carrier\'s service level, such as `Priority Mail`.'),
        trackingNumber: z.string().min(1),
        trackingUrl: z.url().optional(),
      })).describe('Empty for an order that needs no shipment.'),
    },
    annotations: changes,
  }, async ({ id: orderId, notifyCustomer, shipments }) => call({
    method: 'POST', path: `/1.0/commerce/orders/${orderId}/fulfillments`,
    body: { shouldSendNotification: notifyCustomer, shipments: shipments.map(shipment => ({ ...given(shipment), shipDate: new Date(shipment.shipDate).toISOString() })) },
  }, 'Fulfilled.'))

  const acceptsMarketing = z.boolean().optional().describe('Set to true only when the person agreed to marketing email.')
  const locale = z.string().min(2).describe('Language and region, such as `en-US`.')
  server.registerTool('create_customer', {
    description: 'Add a contact to the site.',
    inputSchema: { firstName: z.string().min(1), lastName: z.string().min(1), email: z.email(), locale, acceptsMarketing },
    annotations: adds,
  }, async ({ email, acceptsMarketing: accepts, ...contact }) => call({
    method: 'POST', path: '/v1/contacts', body: { ...contact, primaryEmail: given({ email, acceptsMarketing: accepts }) },
  }))

  server.registerTool('update_customer', {
    description: 'Change a contact: only the fields given change.',
    inputSchema: {
      id: id.describe('The contact\'s id (see search_customers).'),
      firstName: z.string().min(1).optional(), lastName: z.string().min(1).optional(), email: z.email().optional(), locale: locale.optional(), acceptsMarketing,
    },
    annotations: changes,
  }, async ({ id: contactId, email, acceptsMarketing: accepts, ...contact }) => {
    const primaryEmail = given({ email, acceptsMarketing: accepts })
    const body = { ...given(contact), ...Object.keys(primaryEmail).length === 0 ? {} : { primaryEmail } }
    if (Object.keys(body).length === 0) return failure('Pass at least one field to change.')
    return call({ method: 'PATCH', path: `/v1/contacts/${contactId}`, body, headers: { 'Content-Type': 'application/merge-patch+json' } })
  })

  /** Discounts take amounts as JSON numbers, unlike product prices. */
  const amount = money.transform(value => ({ currency: value.currency, value: Number(value.value) }))
  const percentage = z.number().gt(0).max(100)
  const discountFields = {
    criteria: z.discriminatedUnion('type', [
      z.object({ type: z.literal('ANY_ORDER') }),
      z.object({ type: z.literal('CART_TOTAL'), minimumCartTotal: amount }),
      z.object({ type: z.literal('PRODUCT'), productId: id }),
      z.object({
        type: z.literal('BUY_X_GET_Y'),
        requiredFullPriceQuantity: z.number().int().min(1).describe('How many to buy at full price.'),
        eligibleForDiscountQuantity: z.number().int().min(1).describe('How many are then discounted.'),
        criteriaAppliesTo: z.literal('PRODUCT').optional(), criteriaProductIds: z.array(id).optional(),
        rewardAppliesTo: z.literal('PRODUCT').optional(), rewardProductIds: z.array(id).optional(),
      }),
    ]).describe('Which orders qualify.'),
    template: z.discriminatedUnion('type', [
      z.object({ type: z.literal('PERCENTAGE'), percentage }),
      z.object({ type: z.literal('FIXED_AMOUNT'), discountAmount: amount }),
      z.object({
        type: z.literal('FREE_SHIPPING'), appliesToFulfillmentOptionType: z.enum(['SHIPPING', 'PICKUP', 'LOCAL_DELIVERY']).optional(),
        selectedShippingOption: z.object({ shippingOptionId: z.string().min(1), shippingOptionName: z.string().min(1), isAllServicesSelected: z.boolean().optional() }).optional()
          .describe('One option from list_shipping_options; without it, every option of the type.'),
      }),
      z.object({ type: z.literal('BUY_X_GET_Y_PERCENTAGE'), discountPercentage: percentage, maxApplicationsPerCart: z.number().int().min(0).optional() }),
      z.object({ type: z.literal('BUY_X_GET_Y_FIXED_AMOUNT'), discountAmount: amount, maxApplicationsPerCart: z.number().int().min(0).optional() }),
    ]).describe('What the order gets off; the BUY_X_GET_Y templates go with the BUY_X_GET_Y criteria.'),
    trigger: z.discriminatedUnion('type', [
      z.object({ type: z.literal('CODE'), promoCode: z.string().regex(/^[A-Za-z0-9_-]{1,50}$/) }),
      z.object({ type: z.literal('AUTO') }),
    ]).describe('`CODE` applies when the shopper enters the promo code, `AUTO` by itself.'),
    validTo: z.iso.datetime({ offset: true }).nullable().optional().describe('When it ends; null for no end.'),
    isOncePerCustomer: z.boolean().optional(),
    maxUses: z.number().int().min(1).nullable().optional().describe('How often it can be used on the whole site; null for no limit.'),
    subscriptionOptions: z.object({ type: z.enum(['EXCLUDED', 'ALL_PAYMENTS', 'LIMITED_PAYMENTS']) }).optional().describe('Whether subscription products get it; excluded by default.'),
    paymentPlanOptions: z.object({ type: z.enum(['NONE', 'ALL_PAYMENTS']) }).optional().describe('Whether payment plans get it; none by default.'),
  }
  /** The two fields Squarespace keeps a site-wide limit in. */
  const useLimit = (maxUses: number | null | undefined): Record<string, unknown> =>
    maxUses === undefined ? {} : maxUses === null ? { isLimitedUses: false, maxUsesAllowed: null } : { isLimitedUses: true, maxUsesAllowed: maxUses }

  server.registerTool('create_discount', {
    description: 'Create a discount or promo code. Shoppers can use it from `validFrom`, which may be now.',
    inputSchema: { name: z.string().min(1), validFrom: z.iso.datetime({ offset: true }).describe('When it starts.'), ...discountFields },
    annotations: adds,
  }, async ({ maxUses, ...discount }) => call({ method: 'POST', path: '/v1/commerce/discounts', body: { ...given(discount), ...useLimit(maxUses) } }))

  server.registerTool('update_discount', {
    description: 'Change a discount: only the fields given change. `criteria`, `template`, and `trigger` are each replaced whole. Set `validTo` to now to end it.',
    inputSchema: {
      id: id.describe('The discount\'s id (see browse_discounts).'),
      name: z.string().min(1).optional(), validFrom: z.iso.datetime({ offset: true }).optional(), ...discountFields,
      criteria: discountFields.criteria.optional(), template: discountFields.template.optional(), trigger: discountFields.trigger.optional(),
    },
    annotations: changes,
  }, async ({ id: discountId, maxUses, ...fields }) => {
    const change = { ...given(fields), ...useLimit(maxUses) }
    if (Object.keys(change).length === 0) return failure('Pass at least one field to change.')
    // Squarespace replaces the whole discount, so the fields left alone are read and sent back.
    const current = await request({ method: 'GET', path: `/v1/commerce/discounts/${discountId}` })
    if ('content' in current) return current
    const stored = (current.body as { discount?: Record<string, unknown> } | undefined)?.discount
    if (stored === undefined) return failure(`Squarespace returned no discount ${discountId}.`)
    const kept = Object.fromEntries(Object.entries(stored).filter(([key]) => !['id', 'websiteId', 'status', 'numberOfUses', 'lastRedeemedAt'].includes(key)))
    return call({ method: 'PUT', path: `/v1/commerce/discounts/${discountId}`, body: { ...kept, ...change } })
  })

  server.registerTool('delete_discount', {
    description: 'Delete a discount or promo code permanently.',
    inputSchema: { id: id.describe('The discount\'s id (see browse_discounts).') },
    annotations: changes,
  }, async ({ id: discountId }) => call({ method: 'DELETE', path: `/v1/commerce/discounts/${discountId}` }, 'Deleted.'))
}

/** Start the server over stdio with the environment's configuration. */
async function main(): Promise<void> {
  const config = readConfig(process.env)
  const server = new McpServer(SERVER_INFO)
  registerTools(server, config)
  await server.connect(new StdioServerTransport())
}

// Run only as the executable: tests import the module without starting a server.
if (process.argv[1] !== undefined && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error: unknown) => {
    process.stderr.write(`squarespace-mcp: ${error instanceof Error ? error.message : String(error)}\n`)
    process.exit(1)
  })
}
