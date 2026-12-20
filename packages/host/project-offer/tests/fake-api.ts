/**
 * An in-memory stand-in for the Aeven API's offer, project, account-key, notification, app-copy and app-site routes,
 * served on a loopback port, with the response fields the servers/node routes send.
 */
import { createHash, randomBytes } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

/** One stored offer. */
export interface FakeOffer {
  offerId: string
  userId: string
  kind: 'copy' | 'transfer' | 'invite'
  workspaceId: string
  /** An invitation's project, role, and what the project shares; a transfer's shared project, for one to a member. */
  projectId: string | null
  role: string | null
  projectKind: 'workspace' | 'chat' | null
  sites: string[]
  email: string
  title: string
  manifest: string | null
  blobs: { hash: string; size: number }[]
  status: 'uploading' | 'pending' | 'accepted' | 'declined' | 'cancelled'
  /** The sealed content key; for an invitation the sealed project key, with the project key's id. */
  key: { publicKey: string; sealed: string; keyId?: string } | null
  seenAt: number | null
  bodies: Map<string, Buffer>
}

/** What the API answers for a copy of one app, and whose database it is. */
export interface FakeAppCopy {
  userId: string
  sql: string
  functions: string[]
  secrets: string[]
  schedules: { function: string; cron: string; timeZone: string }[]
}

/** One app site a transfer can move, and whose it is. */
export interface FakeAppSite {
  userId: string
  siteId: string
  name: string
  secrets: string[]
}

/** One shared project: its members with their roles, and the project key sealed to each member. */
export interface FakeProject {
  projectId: string
  title: string
  workspaceId: string
  kind: 'workspace' | 'chat'
  keyId: string
  members: { userId: string; role: string; joinedAt: string }[]
  keys: Map<string, { publicKey: string; sealed: string }>
  peers: { userId: string; peer: string }[]
  /** App sites linked to the project. */
  sites: string[]
}

/** A mention a member reported, as the API stores it for the mentioned member. */
export interface FakeMention {
  mentionId: string
  recipientId: string
  fromUserId: string
  projectId: string
  sessionId: string
  title: string
  read: boolean
}

/** The roles each role may give, change and remove, as ProjectService allows. */
const MANAGES: Record<string, string[]> = { owner: ['admin', 'member'], admin: ['member'], member: [] }

/** The fake API and what it holds. */
export interface FakeApi {
  /** Origin with the `/api` prefix nginx strips on pink, as the Host is configured with it. */
  readonly url: string
  readonly offers: Map<string, FakeOffer>
  /** The mentions members reported, in the order they arrived. */
  readonly mentions: FakeMention[]
  readonly projects: Map<string, FakeProject>
  readonly keys: Map<string, string>
  /** App databases a copy can be asked for, by their public reference. */
  readonly appCopies: Map<string, FakeAppCopy>
  /** App sites a transfer can name, by the public reference of their database. */
  readonly appSites: Map<string, FakeAppSite>
  /** Every request, as `METHOD path`. */
  readonly requests: string[]
  /** Accounts that already hold as many app databases as they may. */
  readonly databaseLimit: Set<string>
  /** Answer the next request on a path matching `pattern` with this status and body instead. */
  refuseNext(pattern: RegExp, status: number, body: unknown): void
  /**
   * Hold the next request on a path matching `pattern` until released.
   * @returns a promise settling once that request arrives, and the release that lets it through.
   */
  holdNext(pattern: RegExp): { arrived: Promise<void>; release: () => void }
  close(): Promise<void>
}

/**
 * Serve the fake API.
 * @param accounts - each account's id by its access token, and its verified address.
 * @returns the running fake.
 */
export async function startFakeApi(accounts: Record<string, { userId: string; email: string }>): Promise<FakeApi> {
  const offers = new Map<string, FakeOffer>()
  const mentions: FakeMention[] = []
  const projects = new Map<string, FakeProject>()
  const keys = new Map<string, string>()
  const appCopies = new Map<string, FakeAppCopy>()
  const appSites = new Map<string, FakeAppSite>()
  const requests: string[] = []
  const databaseLimit = new Set<string>()
  const refusals: { pattern: RegExp; status: number; body: unknown }[] = []
  const holds: { pattern: RegExp; arrived: () => void; released: Promise<void> }[] = []
  const emailOf = (userId: string) => Object.values(accounts).find(account => account.userId === userId)?.email
  const userOfEmail = (email: string) => Object.values(accounts).find(account => account.email === email)?.userId

  const read = async (req: IncomingMessage): Promise<Buffer> => {
    const parts: Buffer[] = []
    for await (const part of req) parts.push(part as Buffer)
    return Buffer.concat(parts)
  }
  /** Answer with JSON; `true`, so a route can answer and leave in one `return`. */
  const send = (res: ServerResponse, status: number, body: unknown): true => {
    res.writeHead(status, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(body))
    return true
  }

  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<true> => {
    // The Host's `apiUrl` ends in the `/api` prefix nginx strips, and the routes themselves live under `/api`.
    const url = new URL((req.url ?? '').replace(/^\/api\/api/, ''), 'http://fake')
    const path = url.pathname
    const withMentions = url.searchParams.get('include') === 'mention'
    requests.push(`${req.method ?? ''} ${path}`)
    const hold = holds.findIndex(entry => entry.pattern.test(`${req.method ?? ''} ${path}`))
    if (hold >= 0) {
      const [entry] = holds.splice(hold, 1)
      entry!.arrived()
      await entry!.released
    }
    const refusal = refusals.findIndex(entry => entry.pattern.test(`${req.method ?? ''} ${path}`))
    if (refusal >= 0) {
      const [entry] = refusals.splice(refusal, 1)
      await read(req)
      return send(res, entry!.status, entry!.body)
    }
    const token = (req.headers.authorization ?? '').replace(/^Bearer /, '')
    const account = accounts[token]
    if (account === undefined) return send(res, 401, { error: 'invalid-token' })
    const { userId } = account
    const body = await read(req)
    const json = () => JSON.parse(body.toString()) as Record<string, unknown>
    let match: RegExpMatchArray | null

    if (req.method === 'GET' && (match = /^\/app-databases\/copies\/([^/]+)$/.exec(path)) !== null) {
      const copy = appCopies.get(decodeURIComponent(match[1]!))
      if (copy?.userId !== userId) return send(res, 404, { error: 'not-found' })
      return send(res, 200, { sql: copy.sql, functions: copy.functions, secrets: copy.secrets, schedules: copy.schedules })
    }
    if (req.method === 'GET' && (match = /^\/app-databases\/sites\/([^/]+)$/.exec(path)) !== null) {
      const site = appSites.get(decodeURIComponent(match[1]!))
      if (site?.userId !== userId) return send(res, 404, { error: 'not-found' })
      return send(res, 200, { siteId: site.siteId, name: site.name, published: null, secrets: site.secrets })
    }
    if (req.method === 'GET' && path === '/account-key') return send(res, 200, { publicKey: keys.get(userId) ?? null })
    if (req.method === 'PUT' && path === '/account-key') {
      keys.set(userId, json().publicKey as string)
      return send(res, 200, { publicKey: keys.get(userId) })
    }
    if (req.method === 'GET' && path === '/notifications') return send(res, 200, list(userId, withMentions))
    if (req.method === 'POST' && path === '/notifications/read') {
      for (const id of json().ids as string[]) {
        const offer = offers.get(id.split(':')[1] ?? '')
        if (offer !== undefined && offer.email === emailOf(userId)) offer.seenAt = 1
        const mention = mentions.find(entry => `mention:${entry.mentionId}` === id && entry.recipientId === userId)
        if (mention !== undefined) mention.read = true
      }
      return send(res, 200, list(userId, withMentions))
    }
    if (path === '/projects' && req.method === 'GET') return send(res, 200, { projects: projectsOf(userId) })
    if (path === '/projects' && req.method === 'POST') {
      const draft = json() as { title: string; workspaceId: string; kind: 'workspace' | 'chat'; keyId: string; key: { publicKey: string; sealed: string } }
      if (draft.key.publicKey !== keys.get(userId)) return send(res, 400, { error: 'key-changed' })
      const projectId = randomBytes(16).toString('hex')
      projects.set(projectId, {
        projectId, title: draft.title, workspaceId: draft.workspaceId, kind: draft.kind, keyId: draft.keyId,
        members: [{ userId, role: 'owner', joinedAt: new Date().toISOString() }], keys: new Map([[userId, draft.key]]), peers: [], sites: [],
      })
      return send(res, 200, { projectId })
    }
    if (req.method === 'DELETE' && (match = /^\/projects\/([0-9a-f]{32})$/.exec(path)) !== null) {
      const project = projects.get(match[1]!)
      const actor = project?.members.find(member => member.userId === userId)
      if (project === undefined || actor === undefined) return send(res, 404, { error: 'not-found' })
      if (actor.role !== 'owner') return send(res, 403, { error: 'not-allowed' })
      if (project.members.length > 1) return send(res, 409, { error: 'has-members' })
      projects.delete(project.projectId)
      return send(res, 200, { discarded: true })
    }
    if (req.method === 'POST' && (match = /^\/projects\/([0-9a-f]{32})\/mentions$/.exec(path)) !== null) {
      const project = projects.get(match[1]!)
      if (project?.members.some(member => member.userId === userId) !== true) return send(res, 404, { error: 'not-found' })
      const mention = json() as { sessionId: string; title: string; userIds: string[] }
      const mentioned = mention.userIds.filter(id => id !== userId && project.members.some(member => member.userId === id))
      for (const recipientId of mentioned) {
        mentions.push({
          mentionId: randomBytes(16).toString('hex'), recipientId, fromUserId: userId, projectId: project.projectId,
          sessionId: mention.sessionId, title: mention.title, read: false,
        })
      }
      return send(res, 200, { mentioned })
    }
    if ((match = /^\/projects\/([0-9a-f]{32})\/(keys|peers|members\/([^/]+)|sites\/([^/]+))$/.exec(path)) !== null) {
      const project = projects.get(match[1]!)
      const actor = project?.members.find(member => member.userId === userId)
      if (project === undefined || actor === undefined) return send(res, 404, { error: 'not-found' })
      if (req.method === 'PUT' && match[2] === 'keys') {
        const seal = json() as { userId: string; keyId: string; key: { publicKey: string; sealed: string } }
        if (seal.keyId !== project.keyId || seal.key.publicKey !== keys.get(seal.userId)) return send(res, 409, { error: 'key-changed' })
        project.keys.set(seal.userId, seal.key)
        return send(res, 200, { sealed: true })
      }
      if (req.method === 'PUT' && match[4] !== undefined) {
        const siteId = decodeURIComponent(match[4])
        if (![...appSites.values()].some(site => site.siteId === siteId && site.userId === userId)) return send(res, 404, { error: 'site-not-found' })
        if (!project.sites.includes(siteId)) project.sites.push(siteId)
        return send(res, 200, { siteId })
      }
      if (req.method === 'PUT' && match[2] === 'peers') {
        const { peer } = json() as { peer: string }
        if (!project.peers.some(entry => entry.peer === peer)) project.peers.push({ userId, peer })
        return send(res, 200, { peer })
      }
      const target = project.members.find(member => member.userId === decodeURIComponent(match![3] ?? ''))
      if (target === undefined || (target.role === 'owner' && req.method === 'PATCH')) return send(res, 404, { error: 'not-found' })
      if (req.method === 'PATCH') {
        const { role } = json() as { role: string }
        if (!MANAGES[actor.role]!.includes(target.role) || !MANAGES[actor.role]!.includes(role)) return send(res, 403, { error: 'not-allowed' })
        target.role = role
        return send(res, 200, { role })
      }
      if (req.method === 'DELETE') {
        if (target.role === 'owner') return send(res, 403, { error: 'owner-stays' })
        if (target !== actor && !MANAGES[actor.role]!.includes(target.role)) return send(res, 403, { error: 'not-allowed' })
        project.members = project.members.filter(member => member !== target)
        project.keys.delete(target.userId)
        project.peers = project.peers.filter(entry => entry.userId !== target.userId)
        return send(res, 200, { removed: true })
      }
    }
    if (req.method === 'POST' && path === '/offers' && (json() as { kind?: string }).kind === 'invite') {
      const invitation = json() as { projectId: string; email: string; role: string }
      const project = projects.get(invitation.projectId)
      const actor = project?.members.find(member => member.userId === userId)
      if (project === undefined || actor === undefined) return send(res, 404, { error: 'not-found' })
      if (!MANAGES[actor.role]!.includes(invitation.role)) return send(res, 403, { error: 'not-allowed' })
      const invited = userOfEmail(invitation.email)
      if (project.members.some(member => member.userId === invited)) return send(res, 409, { error: 'already-member' })
      const offerId = randomBytes(16).toString('hex')
      offers.set(offerId, {
        offerId, userId, kind: 'invite', workspaceId: project.workspaceId, projectId: project.projectId, role: invitation.role,
        projectKind: project.kind,
        sites: [], email: invitation.email, title: project.title, manifest: null, blobs: [],
        status: 'pending', key: null, seenAt: null, bodies: new Map(),
      })
      return send(res, 201, { offerId, mailed: true })
    }
    if (req.method === 'POST' && path === '/offers' && (json() as { projectId?: string }).projectId !== undefined) {
      const handOver = json() as { projectId: string; memberId: string }
      const project = projects.get(handOver.projectId)
      const actor = project?.members.find(member => member.userId === userId)
      if (project === undefined || actor === undefined) return send(res, 404, { error: 'not-found' })
      if (actor.role !== 'owner') return send(res, 403, { error: 'not-allowed' })
      const email = emailOf(handOver.memberId)
      if (email === undefined || !project.members.some(member => member.userId === handOver.memberId)) return send(res, 409, { error: 'not-a-member' })
      const offerId = randomBytes(16).toString('hex')
      offers.set(offerId, {
        offerId, userId, kind: 'transfer', workspaceId: project.workspaceId, projectId: project.projectId, role: null,
        projectKind: project.kind, sites: [], email, title: project.title, manifest: null, blobs: [],
        status: 'pending', key: null, seenAt: null, bodies: new Map(),
      })
      return send(res, 201, { offerId, mailed: true })
    }
    if (req.method === 'POST' && path === '/offers') {
      const draft = json() as Pick<FakeOffer, 'kind' | 'workspaceId' | 'sites' | 'email' | 'title' | 'manifest' | 'blobs'>
      const owned = (siteId: string) => [...appSites.values()].some(site => site.siteId === siteId && site.userId === userId)
      if (!draft.sites.every(owned) || (draft.kind === 'copy' && draft.sites.length > 0)) return send(res, 400, { error: 'invalid-site' })
      const offerId = randomBytes(16).toString('hex')
      offers.set(offerId, {
        offerId, userId, kind: draft.kind, workspaceId: draft.workspaceId, projectId: null, role: null, projectKind: null,
        sites: draft.sites,
        email: draft.email, title: draft.title, manifest: draft.manifest, blobs: draft.blobs,
        status: 'uploading', key: null, seenAt: null, bodies: new Map(),
      })
      return send(res, 201, { offerId, missing: draft.blobs.map(blob => blob.hash), recipientKey: recipientKeyOf(draft.email) })
    }
    if (req.method === 'GET' && path === '/offers/sent') {
      return send(res, 200, {
        offers: [...offers.values()]
          .filter(offer => offer.userId === userId && (offer.status === 'pending' || offer.status === 'uploading'))
          .map(offer => ({
            offerId: offer.offerId, status: offer.status, recipientKey: recipientKeyOf(offer.email), sealed: offer.key !== null,
          })),
      })
    }
    if ((match = /^\/offers\/([0-9a-f]{32})(\/.*)?$/.exec(path)) !== null) {
      const offer = offers.get(match[1]!)
      if (offer === undefined) return send(res, 404, { error: 'not-found' })
      const rest = match[2] ?? ''
      const mine = offer.userId === userId
      // A project's owner and admins may cancel the invitations their role manages, as the sender may.
      const manages = offer.kind === 'invite' && offer.status === 'pending'
        && (MANAGES[projects.get(offer.projectId!)?.members.find(member => member.userId === userId)?.role ?? ''] ?? []).includes(offer.role!)
      const addressed = offer.email === emailOf(userId) && offer.status === 'pending'
      if (!mine && !addressed && !manages) return send(res, 404, { error: 'not-found' })
      let blob: RegExpMatchArray | null
      if ((blob = /^\/blobs\/([0-9a-f]{64})$/.exec(rest)) !== null) {
        const hash = blob[1]!
        if (req.method === 'PUT' && mine) {
          if (createHash('sha256').update(body).digest('hex') !== hash) return send(res, 400, { error: 'hash-mismatch' })
          offer.bodies.set(hash, body)
          return send(res, 200, { stored: true })
        }
        if (req.method === 'GET' && addressed) {
          const bytes = offer.bodies.get(hash)
          if (bytes === undefined) return send(res, 404, { error: 'not-found' })
          res.writeHead(200, { 'Content-Type': 'application/octet-stream' })
          res.end(bytes)
          return true
        }
      }
      if (req.method === 'POST' && rest === '/send' && mine) {
        const missing = offer.blobs.filter(entry => !offer.bodies.has(entry.hash)).map(entry => entry.hash)
        if (missing.length > 0) return send(res, 409, { error: 'missing-blobs', missing })
        offer.status = 'pending'
        offer.key = json().key as FakeOffer['key']
        return send(res, 200, { status: 'pending', mailed: true })
      }
      if (req.method === 'PUT' && rest === '/key' && (mine || manages)) {
        const { key: sent, keyId } = json() as { key: NonNullable<FakeOffer['key']>; keyId?: string }
        const key = keyId === undefined ? sent : { ...sent, keyId }
        const current = recipientKeyOf(offer.email)
        if (key.publicKey !== current) return send(res, 409, { error: 'key-changed', recipientKey: current })
        offer.key = key
        return send(res, 200, { sealed: true })
      }
      if (req.method === 'DELETE' && rest === '' && (mine || manages)) {
        offer.status = 'cancelled'
        return send(res, 200, { status: 'cancelled' })
      }
      if (req.method === 'GET' && rest === '' && addressed) {
        return send(res, 200, {
          offer: {
            offerId: offer.offerId, kind: offer.kind, title: offer.title, projectId: offer.projectId, projectKind: offer.projectKind,
            manifest: offer.manifest, blobs: offer.blobs,
            key: offer.key !== null && offer.key.publicKey === keys.get(userId) ? offer.key.sealed : null,
          },
        })
      }
      if (req.method === 'POST' && (rest === '/accept' || rest === '/decline') && addressed) {
        if (rest === '/accept' && offer.kind === 'transfer' && offer.projectId !== null) {
          const project = projects.get(offer.projectId)!
          const linked = [...appSites.values()].filter(site => project.sites.includes(site.siteId) && site.userId === offer.userId)
          if (linked.length > 0 && databaseLimit.has(userId)) return send(res, 409, { error: 'database-limit' })
          for (const site of linked) site.userId = userId
          for (const member of project.members) {
            if (member.userId === offer.userId) member.role = 'admin'
            if (member.userId === userId) member.role = 'owner'
          }
        } else if (rest === '/accept' && offer.kind === 'transfer') {
          const moving = [...appSites.values()].filter(site => offer.sites.includes(site.siteId) && site.userId === offer.userId)
          if (moving.length > 0 && databaseLimit.has(userId)) return send(res, 409, { error: 'database-limit' })
          for (const site of moving) site.userId = userId
        }
        if (rest === '/accept' && offer.kind === 'invite') {
          const project = projects.get(offer.projectId!)!
          project.members.push({ userId, role: offer.role!, joinedAt: new Date().toISOString() })
          if (offer.key !== null && offer.key.keyId === project.keyId) {
            project.keys.set(userId, { publicKey: offer.key.publicKey, sealed: offer.key.sealed })
          }
        }
        offer.status = rest === '/accept' ? 'accepted' : 'declined'
        offer.bodies.clear()
        return send(res, 200, { status: offer.status })
      }
    }
    return send(res, 404, { error: 'not-found' })
  }

  const projectsOf = (userId: string) => [...projects.values()]
    .filter(project => project.members.some(member => member.userId === userId))
    .map((project) => {
      const sealed = project.keys.get(userId)
      const holds = sealed !== undefined && sealed.publicKey === keys.get(userId)
      return {
        projectId: project.projectId, title: project.title, workspaceId: project.workspaceId, kind: project.kind,
        role: project.members.find(member => member.userId === userId)!.role,
        keyId: project.keyId, key: holds ? sealed.sealed : null,
        members: project.members.map(member => ({
          userId: member.userId, name: emailOf(member.userId) ?? '', image: `https://cdn.test/${member.userId}.png`, role: member.role,
          joinedAt: member.joinedAt,
        })),
        peers: project.peers,
        sites: project.sites,
        invites: ['owner', 'admin'].includes(project.members.find(member => member.userId === userId)!.role)
          ? [...offers.values()]
            .filter(offer => offer.kind === 'invite' && offer.projectId === project.projectId && offer.status === 'pending')
            .map(offer => ({
              offerId: offer.offerId, email: offer.email, role: offer.role!, at: new Date(0).toISOString(),
              publicKey: offer.key !== null && offer.key.publicKey === recipientKeyOf(offer.email) ? null : recipientKeyOf(offer.email),
            }))
          : [],
        unsealed: holds
          ? project.members
            .filter(member => keys.has(member.userId) && project.keys.get(member.userId)?.publicKey !== keys.get(member.userId))
            .map(member => ({ userId: member.userId, publicKey: keys.get(member.userId)! }))
          : [],
      }
    })
  const recipientKeyOf = (email: string) => {
    const recipient = userOfEmail(email)
    return recipient === undefined ? null : keys.get(recipient) ?? null
  }
  const list = (userId: string, withMentions: boolean) => {
    const received = [...offers.values()]
      .filter(offer => offer.email === emailOf(userId) && offer.status === 'pending')
      .map(offer => ({
        id: `offer:${offer.offerId}`, kind: 'offer', at: '2026-12-11T10:00:00.000Z', read: offer.seenAt !== null,
        from: { name: emailOf(offer.userId) ?? 'Someone' }, title: offer.title, offerId: offer.offerId, offerKind: offer.kind,
      }))
    const answered = [...offers.values()]
      .filter(offer => offer.userId === userId && (offer.status === 'accepted' || offer.status === 'declined'))
      .map(offer => ({
        id: `${offer.status}:${offer.offerId}`, kind: offer.status, at: '2026-12-11T11:00:00.000Z', read: false,
        from: { name: offer.email }, title: offer.title, offerId: offer.offerId, offerKind: offer.kind,
        // The API names no workspace in the answer to a transfer of a shared project, which its sender keeps.
        ...offer.kind === 'transfer' && offer.projectId !== null ? {} : { workspaceId: offer.workspaceId },
      }))
    const mentioned = withMentions
      ? mentions.filter(entry => entry.recipientId === userId).map(entry => ({
        id: `mention:${entry.mentionId}`, kind: 'mention', at: '2026-12-11T12:00:00.000Z', read: entry.read,
        from: { name: emailOf(entry.fromUserId) ?? '' }, title: entry.title, sessionId: entry.sessionId, projectId: entry.projectId,
      }))
      : []
    const items = [...mentioned, ...answered, ...received]
    return { items, unread: items.filter(item => !item.read).length }
  }

  const server = createServer((req, res) => {
    handle(req, res).catch((error: unknown) => { send(res, 500, { error: String(error) }) })
  })
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  const { port } = server.address() as AddressInfo
  return {
    url: `http://127.0.0.1:${port}/api`,
    offers,
    mentions,
    projects,
    keys,
    appCopies,
    appSites,
    databaseLimit,
    requests,
    refuseNext: (pattern, status, body) => { refusals.push({ pattern, status, body }) },
    holdNext: (pattern) => {
      const arrived: PromiseWithResolvers<void> = Promise.withResolvers()
      const released: PromiseWithResolvers<void> = Promise.withResolvers()
      holds.push({ pattern, arrived: arrived.resolve, released: released.promise })
      return { arrived: arrived.promise, release: released.resolve }
    },
    close: () => new Promise<void>((resolve, reject) => {
      server.closeAllConnections()
      server.close((error) => {
        if (error === undefined) resolve()
        else reject(error)
      })
    }),
  }
}
