/**
 * What the two large listings return: enough of each product or order to pick one. A page holds
 * fifty items whose full records would pass the result budget and cut off the page's cursor.
 */

/** One JSON object of an API answer. */
type Json = Record<string, unknown>

/** The objects of an array field; anything else is an empty list. */
function objects(value: unknown): Json[] {
  return Array.isArray(value) ? value.filter((item): item is Json => typeof item === 'object' && item !== null) : []
}

/** The named fields an item has. */
function pick(item: Json, fields: readonly string[]): Json {
  return Object.fromEntries(fields.filter(field => item[field] !== undefined && item[field] !== null).map(field => [field, item[field]]))
}

/**
 * One product without its description, SEO text, image files, and shipping measurements.
 * @param product - the product as the Products API returns it.
 * @returns the fields that identify it, with each variant's id, SKU, price, stock, and attributes.
 */
export function productSummary(product: Json): Json {
  return {
    ...pick(product, ['id', 'type', 'name', 'url', 'isVisible', 'storePageId', 'tags', 'pricing', 'modifiedOn']),
    imageCount: objects(product.images).length,
    variants: objects(product.variants).map(variant => pick(variant, ['id', 'sku', 'pricing', 'stock', 'attributes'])),
  }
}

/**
 * One order without its addresses, form answers, and shipments.
 * @param order - the order as the Orders API returns it.
 * @returns its identity, customer, states, totals, and what was bought.
 */
export function orderSummary(order: Json): Json {
  return {
    ...pick(order, ['id', 'orderNumber', 'createdOn', 'modifiedOn', 'customerEmail', 'customerId', 'fulfillmentStatus', 'paymentState', 'testmode', 'grandTotal', 'refundedTotal']),
    lineItems: objects(order.lineItems).map(item => pick(item, ['productName', 'sku', 'quantity', 'unitPricePaid'])),
  }
}

/**
 * A page of a listing with its pagination first, so a result cut at the budget still carries the cursor.
 * @param body - the API's answer.
 * @param summarize - what to return for each item of `key`; absent returns them whole.
 * @returns the page.
 */
export function listingPage(body: unknown, summarize?: { key: string; item: (value: Json) => Json }): unknown {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return body
  const { pagination, ...rest } = body as Json
  const items = summarize === undefined ? rest : { ...rest, [summarize.key]: objects(rest[summarize.key]).map(summarize.item) }
  return pagination === undefined ? items : { pagination, ...items }
}
