/**
 * App Store Connect, asked as the person whose API key it is: the app's identifier and record, the builds Apple holds
 * of it, and who tests them. Apple keeps all of it, so every device of the person that holds the key reads one truth
 * and nothing about a build is stored here.
 * @module
 */
import { createPrivateKey, sign } from 'node:crypto'

/** An App Store Connect API key, as the person created it under Users and Access. */
export interface AppStoreKey {
  readonly issuerId: string
  readonly keyId: string
  /** The `.p8` file's text. */
  readonly privateKey: string
}

/** Why a key is not one Apple could have issued. */
export type AppStoreKeyProblem = 'issuer' | 'key-id' | 'file'

/** How Apple's newest build of an app stands. */
export interface AppStoreBuild {
  /** The build number. */
  readonly version: string
  /** Apple still prepares it, testers can install it, or Apple refused it. */
  readonly state: 'processing' | 'ready' | 'refused'
  /** When Apple received it, in milliseconds since the epoch; 0 while Apple states no time. */
  readonly uploaded: number
}

/** An answer of App Store Connect that is no success. */
export class AppStoreError extends Error {
  /**
   * @param status - the HTTP status; 401 and 403 mean the key may not do this.
   * @param message - what Apple said.
   */
  constructor(readonly status: number, message: string) {
    super(message)
    this.name = 'AppStoreError'
  }
}

/** App Store Connect gave no answer: the computer is offline, or the answer took too long. */
export class AppStoreUnreachableError extends Error {
  /** @param cause - what the request ended with. */
  constructor(cause: unknown) {
    super('App Store Connect did not answer.', { cause })
    this.name = 'AppStoreUnreachableError'
  }
}

/** Settings of one {@link AppStore}. */
export interface AppStoreOptions {
  /** Origin of the API, `https://api.appstoreconnect.apple.com`. */
  readonly origin: string
  /** Budget for one request, in milliseconds. */
  readonly timeoutMs: number
}

/** One resource of an answer. */
interface Resource {
  readonly id: string
  readonly attributes?: Readonly<Record<string, unknown>>
}

/** How long one token is valid, in seconds; Apple refuses more than 20 minutes. */
const TOKEN_SECONDS = 600

/** Apple's answer to a resource that is there already. */
const CONFLICT = 409

/**
 * Check a key's fields before it is used or stored.
 * @param key - the fields as typed and the file as chosen.
 * @returns the first field Apple could not have issued, or undefined.
 */
export function appStoreKeyProblem(key: AppStoreKey): AppStoreKeyProblem | undefined {
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(key.issuerId)) return 'issuer'
  if (!/^[A-Z0-9]{10}$/.test(key.keyId)) return 'key-id'
  try {
    return createPrivateKey(key.privateKey).asymmetricKeyType === 'ec' ? undefined : 'file'
  } catch {
    // The file holds no private key.
    return 'file'
  }
}

/**
 * Sign the token one request presents.
 * @param key - the key.
 * @param now - the time it is signed at, in milliseconds since the epoch.
 * @returns the token.
 */
export function appStoreToken(key: AppStoreKey, now: number): string {
  const part = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString('base64url')
  const issued = Math.floor(now / 1000)
  const head = `${part({ alg: 'ES256', kid: key.keyId, typ: 'JWT' })}.${part({
    iss: key.issuerId, iat: issued, exp: issued + TOKEN_SECONDS, aud: 'appstoreconnect-v1',
  })}`
  const signature = sign('sha256', Buffer.from(head), { key: createPrivateKey(key.privateKey), dsaEncoding: 'ieee-p1363' })
  return `${head}.${signature.toString('base64url')}`
}

/** App Store Connect for one key. */
export class AppStore {
  /**
   * @param key - the person's key.
   * @param options - the API's origin and deadline.
   */
  constructor(private readonly key: AppStoreKey, private readonly options: AppStoreOptions) {}

  /**
   * Register an app's identifier unless it is, and read the team it belongs to.
   * @param identifier - the bundle identifier.
   * @param name - the app's name, which names the identifier in the developer account.
   * @param signal - aborts the requests.
   * @returns the team's id, which signs the app.
   */
  async team(identifier: string, name: string, signal: AbortSignal): Promise<string> {
    const found = (await this.list(`/v1/bundleIds?filter[identifier]=${encodeURIComponent(identifier)}&limit=200`, signal))
      // The filter also answers identifiers that only start with this one.
      .find(entry => entry.attributes?.identifier === identifier)
    const entry = found ?? (await this.request('POST', '/v1/bundleIds', signal, {
      data: {
        type: 'bundleIds',
        // Apple takes letters, digits and spaces only.
        attributes: { identifier, name: name.replace(/[^A-Za-z0-9 ]/g, '').trim() || 'App', platform: 'IOS' },
      },
    }) as { readonly data: Resource }).data
    const team = entry.attributes?.seedId
    if (typeof team !== 'string') throw new AppStoreError(502, 'Apple named no team for the app.')
    return team
  }

  /**
   * Find the app's record, which only the person can create, in App Store Connect.
   * @param identifier - the bundle identifier.
   * @param signal - aborts the request.
   * @returns the record's id, or undefined while there is none.
   */
  async app(identifier: string, signal: AbortSignal): Promise<string | undefined> {
    return (await this.list(`/v1/apps?filter[bundleId]=${encodeURIComponent(identifier)}&limit=200`, signal))
      .find(entry => entry.attributes?.bundleId === identifier)?.id
  }

  /**
   * Read the newest build Apple holds of an app.
   * @param app - the record's id.
   * @param signal - aborts the request.
   * @returns the build, or undefined before the first one.
   */
  async newestBuild(app: string, signal: AbortSignal): Promise<AppStoreBuild | undefined> {
    const [build] = await this.list(`/v1/builds?filter[app]=${app}&sort=-uploadedDate&limit=1`, signal)
    if (build === undefined) return undefined
    const state = build.attributes?.processingState
    return {
      version: typeof build.attributes?.version === 'string' ? build.attributes.version : '',
      state: state === 'VALID' ? 'ready' : state === 'PROCESSING' ? 'processing' : 'refused',
      uploaded: Date.parse(String(build.attributes?.uploadedDate)) || 0,
    }
  }

  /**
   * Read where an app's newest App Store version stands.
   * @param app - the record's id.
   * @param signal - aborts the request.
   * @returns Apple's name for the state, such as `WAITING_FOR_REVIEW`, or undefined before the first version.
   */
  async storeState(app: string, signal: AbortSignal): Promise<string | undefined> {
    const created = (entry: Resource): number => Date.parse(String(entry.attributes?.createdDate)) || 0
    // This list takes no order, so the newest is found here.
    const [version] = [...await this.list(`/v1/apps/${app}/appStoreVersions?filter[platform]=IOS&limit=200`, signal)]
      .sort((left, right) => created(right) - created(left))
    const state = version?.attributes?.appVersionState ?? version?.attributes?.appStoreState
    return typeof state === 'string' ? state : undefined
  }

  /**
   * Make sure the account holder tests every build of an app, through a group of the team's own testers, whose builds
   * need no review. TestFlight then offers each build on their iPhone.
   * @param app - the record's id.
   * @param signal - aborts the requests.
   */
  async testOwnBuilds(app: string, signal: AbortSignal): Promise<void> {
    const groups = await this.list(`/v1/apps/${app}/betaGroups?limit=200`, signal)
    const own = groups.find(group => group.attributes?.isInternalGroup === true && group.attributes.hasAccessToAllBuilds === true)
    // A group an earlier start made has no tester when adding the account holder failed.
    if (own !== undefined && (await this.list(`/v1/betaGroups/${own.id}/betaTesters?limit=1`, signal)).length > 0) return
    const holder = (await this.list('/v1/users?filter[roles]=ACCOUNT_HOLDER&limit=1', signal))[0]?.attributes
    const group = own ?? await this.ownGroup(app, groups, signal)
    if (typeof holder?.username !== 'string') return
    const ofGroup = [{ type: 'betaGroups', id: group.id }]
    try {
      await this.request('POST', '/v1/betaTesters', signal, {
        data: {
          type: 'betaTesters',
          attributes: { email: holder.username, firstName: holder.firstName, lastName: holder.lastName },
          relationships: { betaGroups: { data: ofGroup } },
        },
      })
    } catch (error) {
      if (!(error instanceof AppStoreError) || error.status !== CONFLICT) throw error
      // The account holder tests another app already, and only joins the group.
      const [tester] = await this.list(`/v1/betaTesters?filter[email]=${encodeURIComponent(holder.username)}&limit=1`, signal)
      if (tester === undefined) throw error
      await this.request('POST', `/v1/betaTesters/${tester.id}/relationships/betaGroups`, signal, { data: ofGroup })
    }
  }

  /** Make the group whose testers get every build of an app. */
  private async ownGroup(app: string, groups: readonly Resource[], signal: AbortSignal): Promise<Resource> {
    // A group of another kind may have the name already, which Apple takes once per app.
    const names = new Set(groups.map(group => group.attributes?.name))
    let name = 'Team'
    for (let number = 2; names.has(name); number += 1) name = `Team ${String(number)}`
    return (await this.request('POST', '/v1/betaGroups', signal, {
      data: {
        type: 'betaGroups',
        attributes: { name, isInternalGroup: true, hasAccessToAllBuilds: true },
        relationships: { app: { data: { type: 'apps', id: app } } },
      },
    }) as { readonly data: Resource }).data
  }

  /** Read a list's first page. */
  private async list(path: string, signal: AbortSignal): Promise<readonly Resource[]> {
    const { data } = await this.request('GET', path, signal) as { readonly data?: unknown }
    return Array.isArray(data) ? data as Resource[] : []
  }

  /** Ask the API once. */
  private async request(method: 'GET' | 'POST', path: string, signal: AbortSignal, body?: unknown): Promise<unknown> {
    const asked = fetch(new URL(path, this.options.origin), {
      method,
      headers: {
        authorization: `Bearer ${appStoreToken(this.key, Date.now())}`,
        ...body === undefined ? {} : { 'content-type': 'application/json' },
      },
      ...body === undefined ? {} : { body: JSON.stringify(body) },
      signal: AbortSignal.any([signal, AbortSignal.timeout(this.options.timeoutMs)]),
    })
    const unanswered = (error: unknown): never => {
      signal.throwIfAborted()
      throw new AppStoreUnreachableError(error)
    }
    const response = await asked.catch(unanswered)
    const answer = await response.json().catch((error: unknown) => {
      // An answer that is not JSON, such as an empty one, says nothing but its status.
      return error instanceof SyntaxError ? null : unanswered(error)
    }) as
      { readonly errors?: ReadonlyArray<{ detail?: unknown; title?: unknown }> } | null
    if (response.ok) return answer ?? {}
    const said = answer?.errors?.[0]
    const reason = [said?.detail, said?.title].find(text => typeof text === 'string')
    throw new AppStoreError(response.status, reason ?? `App Store Connect answered ${String(response.status)}.`)
  }
}
