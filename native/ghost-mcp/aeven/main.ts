#!/usr/bin/env node
/**
 * Executable entry of the Ghost connector server.
 *
 * One process serves one Ghost site: the connector spawns this entry per connected site and passes
 * the site's address and its integration's Admin API key in the environment, so no tool accepts a
 * site. stdout carries the MCP stream and nothing else.
 */

import { realpathSync } from 'node:fs'
import { delimiter, isAbsolute } from 'node:path'
import { fileURLToPath } from 'node:url'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'
import { ADMIN_KEY, type AdminFetch, type AdminResponse, adminToken, defaultFetch, ghostError } from './admin.ts'
import { readImage } from './upload.ts'

/** The process environment the connector populated. */
export type GhostEnvironment = Readonly<Record<string, string | undefined>>

/** Validated configuration of one site's server process. */
export interface GhostConfig {
  /** The site's address without a trailing slash, such as `https://example.com` or `https://example.com/blog`. */
  url: string
  /** The integration's `<id>:<secret>` Admin API key. */
  adminKey: string
  /** Admin API version the `Accept-Version` header names, such as `v5.0`. */
  apiVersion: string
  /** Largest result text one call returns, in bytes; a longer one is cut and says so. */
  maxResultBytes: number
  /** Network budget of one Admin API call, in milliseconds. */
  requestTimeoutMs: number
  /** Folders an uploaded image must resolve inside; empty allows any file this process can read. */
  readRoots: readonly string[]
  /** Largest image file one upload sends, in bytes. */
  maxUploadBytes: number
}

/** An Admin API version as Ghost's `Accept-Version` header takes it. */
const API_VERSION = /^v\d+\.\d+$/
/** A Ghost object id. */
const GHOST_ID = /^[a-f0-9]{24}$/
/** Hosts plain HTTP is accepted for: a Ghost running on this computer. */
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]'])

/** Events Ghost delivers webhooks for. */
const WEBHOOK_EVENTS = [
  'site.changed',
  'post.added', 'post.deleted', 'post.edited', 'post.published', 'post.published.edited', 'post.unpublished', 'post.scheduled', 'post.unscheduled', 'post.rescheduled',
  'page.added', 'page.deleted', 'page.edited', 'page.published', 'page.published.edited', 'page.unpublished', 'page.scheduled', 'page.unscheduled', 'page.rescheduled',
  'tag.added', 'tag.edited', 'tag.deleted', 'post.tag.attached', 'post.tag.detached', 'page.tag.attached', 'page.tag.detached',
  'member.added', 'member.edited', 'member.deleted',
] as const

/** Identifies this server in the MCP handshake. */
const SERVER_INFO = { name: 'aeven-ghost', version: '0.1.0' } as const

/**
 * Read and validate the connector's environment.
 * @param env - the process environment.
 * @returns the site's configuration.
 * @throws when a value is missing or malformed, naming the variable.
 */
export function readConfig(env: GhostEnvironment): GhostConfig {
  let site: URL
  try {
    site = new URL(env.GHOST_URL ?? '')
  } catch {
    throw new Error('GHOST_URL must be the site\'s address')
  }
  if (site.username !== '' || site.password !== '' || site.search !== '' || site.hash !== ''
    || (site.protocol !== 'https:' && !(site.protocol === 'http:' && LOOPBACK.has(site.hostname)))) {
    throw new Error('GHOST_URL must be an HTTPS address, or HTTP on loopback, without credentials, query, or fragment')
  }
  const adminKey = env.GHOST_ADMIN_API_KEY ?? ''
  if (!ADMIN_KEY.test(adminKey)) throw new Error('GHOST_ADMIN_API_KEY must be an <id>:<secret> Admin API key')
  const apiVersion = env.GHOST_API_VERSION ?? ''
  if (!API_VERSION.test(apiVersion)) throw new Error('GHOST_API_VERSION must look like v5.0')
  const maxResultBytes = Number(env.GHOST_MAX_RESULT_BYTES)
  if (!Number.isInteger(maxResultBytes) || maxResultBytes < 1_024) throw new Error('GHOST_MAX_RESULT_BYTES must be an integer of at least 1024')
  const requestTimeoutMs = Number(env.GHOST_REQUEST_TIMEOUT_MS)
  if (!Number.isInteger(requestTimeoutMs) || requestTimeoutMs < 1) throw new Error('GHOST_REQUEST_TIMEOUT_MS must be a positive integer')
  const readRoots = (env.GHOST_READ_ROOTS ?? '').split(delimiter).filter(root => root !== '')
  if (!readRoots.every(root => isAbsolute(root))) throw new Error('GHOST_READ_ROOTS must list absolute paths')
  const maxUploadBytes = Number(env.GHOST_MAX_UPLOAD_BYTES)
  if (!Number.isInteger(maxUploadBytes) || maxUploadBytes < 1) throw new Error('GHOST_MAX_UPLOAD_BYTES must be a positive integer')
  return { url: site.href.replace(/\/+$/, ''), adminKey, apiVersion, maxResultBytes, requestTimeoutMs, readRoots, maxUploadBytes }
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
  const note = `\n… cut at ${maxBytes} bytes; ask for fewer \`fields\` or a smaller \`limit\`.`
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

/** Fields a post or page listing returns unless the call names its own: enough to pick one, without its content. */
const LISTING_FIELDS = 'id,title,slug,status,visibility,featured,published_at,updated_at,url,custom_excerpt'

/**
 * Register the site's tools.
 * @param server - the MCP server.
 * @param config - the site's configuration.
 * @param send - the Admin API transport.
 * @param now - the clock tokens are signed with.
 */
export function registerTools(server: McpServer, config: GhostConfig, send: AdminFetch = defaultFetch, now: () => number = Date.now): void {
  const base = `${config.url}/ghost/api/admin/`

  /** Send one Admin API request; an answer Ghost marked as failed becomes the tool's failure. */
  async function request(method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, query: Record<string, string | number | undefined>, body?: unknown): Promise<AdminResponse | ToolResult> {
    const url = new URL(path, base)
    for (const [key, value] of Object.entries(query)) if (value !== undefined && value !== '') url.searchParams.set(key, String(value))
    const response = await send(url.href, {
      method,
      headers: {
        'Authorization': `Ghost ${adminToken(config.adminKey, now())}`,
        'Accept-Version': config.apiVersion,
        'Accept': 'application/json',
        ...body === undefined || body instanceof FormData ? {} : { 'Content-Type': 'application/json' },
      },
      ...body === undefined ? {} : { body: body instanceof FormData ? body : JSON.stringify(body) },
      signal: AbortSignal.timeout(config.requestTimeoutMs),
    })
    const message = ghostError(response.body)
    if (response.status === 401 || response.status === 403) {
      return failure(`Ghost refused the request (HTTP ${response.status}${message === undefined ? '' : `: ${message}`}). If the Admin API key was deleted or rotated, ask the user to connect the site again in Settings.`)
    }
    if (response.status === 429) return failure('Ghost is rate limiting this site; wait a moment and retry.')
    if (response.status >= 400) return failure(`Ghost answered HTTP ${response.status}${message === undefined ? '.' : `: ${message}`}`)
    return response
  }

  /** Run one Admin API request and render its answer as the tool's text. */
  async function call(method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, query: Record<string, string | number | undefined>, body?: unknown): Promise<ToolResult> {
    const response = await request(method, path, query, body)
    if ('content' in response) return response
    if (response.body === undefined) return { content: [{ type: 'text', text: method === 'DELETE' ? 'Deleted.' : `Ghost answered HTTP ${response.status} without a body.` }] }
    return { content: [{ type: 'text', text: renderResult(response.body, config.maxResultBytes) }] }
  }

  /** Read the `updated_at` Ghost requires on every edit, so an edit never overwrites a newer revision unseen. */
  async function revision(resource: 'posts' | 'pages', id: string): Promise<string | ToolResult> {
    const response = await request('GET', `${resource}/${id}/`, { fields: 'id,updated_at' })
    if ('content' in response) return response
    const updatedAt = (response.body as Record<string, { updated_at?: unknown }[] | undefined> | undefined)?.[resource]?.[0]?.updated_at
    return typeof updatedAt === 'string' ? updatedAt : failure(`Ghost returned no revision for ${resource.slice(0, -1)} ${id}.`)
  }

  const kind = z.enum(['post', 'page']).default('post').describe('Whether the item is a post (the default) or a page.')
  const id = z.string().regex(GHOST_ID).describe('The item\'s 24-character id.')
  const limit = z.number().int().min(1).max(100).default(15).describe('Items per page, at most 100.')
  const page = z.number().int().min(1).optional().describe('Page of results, from 1; the result\'s `meta.pagination` says how many there are.')
  const filter = z.string().min(1).optional().describe('An NQL filter, such as `status:draft`, `tag:news+published_at:>\'2026-01-01\'`, or `email:~\'@example.com\'`.')
  const content = {
    html: z.string().optional().describe('The body as HTML; Ghost converts it to its editor format.'),
    tags: z.array(z.string().min(1)).optional().describe('Tag names; a name the site does not have yet is created. Replaces the item\'s tags.'),
    authors: z.array(z.email()).optional().describe('Staff users\' email addresses, primary author first (see browse_authors). Replaces the item\'s authors.'),
    custom_excerpt: z.string().max(300).optional().describe('The excerpt shown in listings and previews.'),
    feature_image: z.url().optional().describe('Address of the feature image.'),
    slug: z.string().min(1).optional().describe('The URL slug.'),
    visibility: z.enum(['public', 'members', 'paid', 'tiers']).optional().describe('Who may read the item.'),
    featured: z.boolean().optional(),
    meta_title: z.string().max(300).optional().describe('Title search engines show.'),
    meta_description: z.string().max(500).optional().describe('Description search engines show.'),
  }
  /** The content fields a write sends: the ones the call set. */
  const contentFields = (values: Record<string, unknown>): Record<string, unknown> =>
    Object.fromEntries(Object.entries(values).filter(([key, value]) => key in content && value !== undefined))

  server.registerTool('get_site', {
    description: 'Read the connected Ghost site: its title, description, address, and Ghost version.',
    annotations: { readOnlyHint: true },
  }, async () => call('GET', 'site/', {}))

  server.registerTool('browse_posts', {
    description: 'List the site\'s posts or pages, newest first unless `order` says otherwise, without their content (read_post returns that). Each carries its id, title, slug, status (draft, published, scheduled, or sent), dates, address, tags, and authors.',
    inputSchema: {
      kind, limit, page, filter,
      order: z.string().min(1).optional().describe('Sort order, such as `published_at desc` or `title asc`.'),
      fields: z.string().regex(/^[a-z_]+(?:,[a-z_]+)*$/).optional().describe(`Comma-separated fields to return instead of the default ${LISTING_FIELDS}.`),
    },
    annotations: { readOnlyHint: true },
  }, async ({ kind: type, limit: count, page: number, filter: nql, order, fields }) =>
    call('GET', `${type}s/`, { limit: count, page: number, filter: nql, order, fields: fields ?? LISTING_FIELDS, include: 'tags,authors' }))

  server.registerTool('read_post', {
    description: 'Read one post or page with its HTML content, tags, authors, and settings, by id or slug.',
    inputSchema: {
      kind,
      id: id.optional(),
      slug: z.string().min(1).optional().describe('The item\'s slug, when the id is not known.'),
    },
    annotations: { readOnlyHint: true },
  }, async ({ kind: type, id: itemId, slug }) => {
    if ((itemId === undefined) === (slug === undefined)) return failure('Pass exactly one of id or slug.')
    const path = itemId !== undefined ? `${type}s/${itemId}/` : `${type}s/slug/${encodeURIComponent(slug ?? '')}/`
    return call('GET', path, { formats: 'html', include: 'tags,authors' })
  })

  server.registerTool('browse_tags', {
    description: 'List the site\'s tags with how many posts each has.',
    inputSchema: { limit, page, filter },
    annotations: { readOnlyHint: true },
  }, async ({ limit: count, page: number, filter: nql }) => call('GET', 'tags/', { limit: count, page: number, filter: nql, include: 'count.posts' }))

  server.registerTool('browse_authors', {
    description: 'List the site\'s staff users, whose email addresses name a post\'s authors.',
    inputSchema: { limit, page },
    annotations: { readOnlyHint: true },
  }, async ({ limit: count, page: number }) => call('GET', 'users/', { limit: count, page: number, fields: 'id,name,slug,email,status' }))

  server.registerTool('browse_newsletters', {
    description: 'List the site\'s newsletters; publish_post names one by slug to email a post to its subscribers.',
    inputSchema: { filter },
    annotations: { readOnlyHint: true },
  }, async ({ filter: nql }) => call('GET', 'newsletters/', { filter: nql, limit: 'all' }))

  server.registerTool('browse_members', {
    description: 'List or search the site\'s members (subscribers): their email, name, status (free, paid, or comped), labels, newsletters, and sign-up date.',
    inputSchema: {
      limit, page, filter,
      search: z.string().min(1).optional().describe('Text matched against members\' names and email addresses.'),
      order: z.string().min(1).optional().describe('Sort order, such as `created_at desc`.'),
    },
    annotations: { readOnlyHint: true },
  }, async ({ limit: count, page: number, filter: nql, search, order }) => call('GET', 'members/', { limit: count, page: number, filter: nql, search, order }))

  server.registerTool('create_post', {
    description: 'Create a draft post or page on the site. Nothing is published or emailed; publish_post does that.',
    inputSchema: { kind, title: z.string().min(1).describe('The title.'), ...content },
    annotations: { readOnlyHint: false, destructiveHint: false },
  }, async ({ kind: type, title, ...values }) =>
    call('POST', `${type}s/`, { source: values.html === undefined ? undefined : 'html' }, { [`${type}s`]: [{ title, status: 'draft', ...contentFields(values) }] }))

  server.registerTool('update_post', {
    description: 'Change a post or page: only the fields given change. A published item changes live for readers. `unpublish` returns it to draft. Publishing and emailing go through publish_post.',
    inputSchema: {
      kind, id, title: z.string().min(1).optional(), ...content,
      unpublish: z.boolean().optional().describe('Return a published or scheduled item to draft.'),
    },
    annotations: { readOnlyHint: false, destructiveHint: true },
  }, async ({ kind: type, id: itemId, title, unpublish, ...values }) => {
    const resource = `${type}s` as const
    const updatedAt = await revision(resource, itemId)
    if (typeof updatedAt !== 'string') return updatedAt
    return call('PUT', `${resource}/${itemId}/`, { source: values.html === undefined ? undefined : 'html' }, {
      [resource]: [{ updated_at: updatedAt, ...title === undefined ? {} : { title }, ...unpublish === true ? { status: 'draft' } : {}, ...contentFields(values) }],
    })
  })

  server.registerTool('publish_post', {
    description: 'Publish a draft post or page now, or schedule it with `publish_at`. Naming a `newsletter` also emails the post to that newsletter\'s subscribers, which cannot be undone; pages are never emailed.',
    inputSchema: {
      kind, id,
      publish_at: z.iso.datetime({ offset: true }).optional().describe('A future ISO 8601 time to schedule publication for, instead of now.'),
      newsletter: z.string().min(1).optional().describe('Slug of the newsletter to email the post with (see browse_newsletters).'),
      email_segment: z.string().min(1).optional().describe('Which subscribers receive the email: `all` (the default), `status:free`, `status:-free`, or another member NQL filter.'),
    },
    annotations: { readOnlyHint: false, destructiveHint: true },
  }, async ({ kind: type, id: itemId, publish_at: publishAt, newsletter, email_segment: segment }) => {
    if (type === 'page' && (newsletter !== undefined || segment !== undefined)) return failure('Pages are not emailed; publish the page without a newsletter.')
    if (newsletter === undefined && segment !== undefined) return failure('An email_segment needs a newsletter.')
    const resource = `${type}s` as const
    const updatedAt = await revision(resource, itemId)
    if (typeof updatedAt !== 'string') return updatedAt
    return call('PUT', `${resource}/${itemId}/`, { newsletter, email_segment: segment }, {
      [resource]: [{ updated_at: updatedAt, status: publishAt === undefined ? 'published' : 'scheduled', ...publishAt === undefined ? {} : { published_at: publishAt } }],
    })
  })

  server.registerTool('delete_post', {
    description: 'Delete a post or page permanently. Ghost keeps no trash.',
    inputSchema: { kind, id },
    annotations: { readOnlyHint: false, destructiveHint: true },
  }, async ({ kind: type, id: itemId }) => call('DELETE', `${type}s/${itemId}/`, {}))

  const tagFields = {
    slug: z.string().min(1).optional().describe('The URL slug.'),
    description: z.string().max(500).optional(),
    visibility: z.enum(['public', 'internal']).optional().describe('`internal` hides the tag from readers; internal tag names start with `#`.'),
  }
  /** The fields a write sends: the ones the call set. */
  const given = (values: Record<string, unknown>): Record<string, unknown> =>
    Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined))

  server.registerTool('create_tag', {
    description: 'Create a tag on the site.',
    inputSchema: { name: z.string().min(1).max(191), ...tagFields },
    annotations: { readOnlyHint: false, destructiveHint: false },
  }, async values => call('POST', 'tags/', {}, { tags: [given(values)] }))

  server.registerTool('update_tag', {
    description: 'Rename a tag or change its slug, description, or visibility; only the fields given change, on every post that carries it.',
    inputSchema: { id, name: z.string().min(1).max(191).optional(), ...tagFields },
    annotations: { readOnlyHint: false, destructiveHint: true },
  }, async ({ id: tagId, ...values }) => call('PUT', `tags/${tagId}/`, {}, { tags: [given(values)] }))

  server.registerTool('delete_tag', {
    description: 'Delete a tag permanently and remove it from every post and page; the posts stay.',
    inputSchema: { id },
    annotations: { readOnlyHint: false, destructiveHint: true },
  }, async ({ id: tagId }) => call('DELETE', `tags/${tagId}/`, {}))

  const memberFields = {
    name: z.string().max(191).optional(),
    note: z.string().max(2000).optional().describe('A private note staff see in Ghost Admin.'),
    labels: z.array(z.string().min(1)).optional().describe('Label names; a name the site does not have yet is created. Replaces the member\'s labels.'),
    newsletters: z.array(z.string().regex(GHOST_ID)).optional().describe('Ids of the newsletters the member receives (see browse_newsletters). Replaces the member\'s subscriptions; an empty list unsubscribes from all.'),
  }
  /** A member write's fields, with labels and newsletters as the objects Ghost takes. */
  const memberBody = (values: { labels?: string[] | undefined; newsletters?: string[] | undefined } & Record<string, unknown>): Record<string, unknown> => {
    const { labels, newsletters, ...rest } = values
    return { ...given(rest), ...labels === undefined ? {} : { labels: labels.map(name => ({ name })) },
      ...newsletters === undefined ? {} : { newsletters: newsletters.map(newsletter => ({ id: newsletter })) } }
  }

  server.registerTool('add_member', {
    description: 'Add a member (subscriber) to the site. Without `newsletters`, Ghost subscribes them to the newsletters new members receive by default. No sign-up email is sent.',
    inputSchema: { email: z.email(), ...memberFields },
    annotations: { readOnlyHint: false, destructiveHint: false },
  }, async values => call('POST', 'members/', {}, { members: [memberBody(values)] }))

  server.registerTool('update_member', {
    description: 'Change a member\'s email, name, note, labels, or newsletter subscriptions; only the fields given change.',
    inputSchema: { id, email: z.email().optional(), ...memberFields },
    annotations: { readOnlyHint: false, destructiveHint: true },
  }, async ({ id: memberId, ...values }) => call('PUT', `members/${memberId}/`, {}, { members: [memberBody(values)] }))

  server.registerTool('browse_tiers', {
    description: 'List the site\'s membership tiers: free and paid, with their monthly and yearly prices, currency, benefits, and whether they are active.',
    inputSchema: { filter },
    annotations: { readOnlyHint: true },
  }, async ({ filter: nql }) => call('GET', 'tiers/', { filter: nql, include: 'monthly_price,yearly_price,benefits', limit: 'all' }))

  server.registerTool('browse_offers', {
    description: 'List the site\'s offers: discounts and free trials on paid tiers, with their codes, amounts, durations, and redemption counts.',
    inputSchema: { filter },
    annotations: { readOnlyHint: true },
  }, async ({ filter: nql }) => call('GET', 'offers/', { filter: nql, limit: 'all' }))

  server.registerTool('upload_image', {
    description: 'Upload an image file from this computer to the site and return its address on the site, for a post\'s `feature_image` or an `<img>` in its HTML.',
    inputSchema: { path: z.string().min(1).describe('Absolute path of a JPEG, PNG, GIF, WebP, SVG, or ICO file.') },
    annotations: { readOnlyHint: false, destructiveHint: false },
  }, async ({ path }) => {
    const image = await readImage(path, config.readRoots, config.maxUploadBytes)
    if (image.kind === 'refused') return failure(image.reason)
    const form = new FormData()
    form.set('file', new Blob([image.bytes], { type: image.type }), image.name)
    form.set('purpose', 'image')
    return call('POST', 'images/upload/', {}, form)
  })

  server.registerTool('create_webhook', {
    description: 'Register a webhook: Ghost sends a POST with the changed item to `target_url` each time the event happens. Ghost cannot list webhooks afterwards, so keep the returned id; delete_webhook removes it.',
    inputSchema: {
      event: z.enum(WEBHOOK_EVENTS).describe('The event, such as `post.published` or `member.added`.'),
      target_url: z.url({ protocol: /^https$/ }).describe('The HTTPS address Ghost calls.'),
      name: z.string().min(1).max(191).optional(),
      secret: z.string().min(1).max(191).optional().describe('Ghost signs each delivery with it in the `X-Ghost-Signature` header.'),
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  }, async values => call('POST', 'webhooks/', {}, { webhooks: [given(values)] }))

  server.registerTool('delete_webhook', {
    description: 'Delete a webhook this connection registered, by the id create_webhook returned.',
    inputSchema: { id },
    annotations: { readOnlyHint: false, destructiveHint: true },
  }, async ({ id: webhookId }) => call('DELETE', `webhooks/${webhookId}/`, {}))
}

/** Start the server over stdio with the environment's configuration. */
async function main(): Promise<void> {
  const config = readConfig(process.env)
  const server = new McpServer(SERVER_INFO)
  registerTools(server, config)
  await server.connect(new StdioServerTransport())
}

// Run only as the executable: importing the module does not start a server.
if (process.argv[1] !== undefined && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error: unknown) => {
    process.stderr.write(`ghost-mcp: ${error instanceof Error ? error.message : String(error)}\n`)
    process.exit(1)
  })
}
