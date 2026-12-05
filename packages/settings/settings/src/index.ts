/**
 * Service Definition for the user-settings capability seam (`ctx.settings`). Providers store one raw document of
 * per-namespace sections; plugins register a namespace schema and read the
 * resolved value, which layers schema defaults, the registrant's composition
 * `base`, and the user document section, in that order.
 * @module @aeven/settings
 */

import { Context, Service } from '@deepseek-ai/cordis'
import type z from '@deepseek-ai/schemastery'
import { deepEqualJson, deepFreeze } from '@aeven/util-values'
import { redactSecrets } from './redact.ts'
import type { RedactedSecret } from './redact.ts'
import type { SettingsNamespace, SettingsUpdateSource } from './types.ts'

export { redactSecrets } from './redact.ts'
export type { RedactedSecret, RedactedValue } from './redact.ts'
export type { SettingsNamespace, SettingsUpdateSource } from './types.ts'

const NAMESPACE_PATTERN = /^[a-z][a-z0-9-]*$/
type LowercaseLetter = 'a' | 'b' | 'c' | 'd' | 'e' | 'f' | 'g' | 'h' | 'i' | 'j' | 'k' | 'l' | 'm'
  | 'n' | 'o' | 'p' | 'q' | 'r' | 's' | 't' | 'u' | 'v' | 'w' | 'x' | 'y' | 'z'
type DecimalDigit = '0' | '1' | '2' | '3' | '4' | '5' | '6' | '7' | '8' | '9'
type NamespaceCharacter = LowercaseLetter | DecimalDigit | '-'
type ValidNamespaceTail<Value extends string> = Value extends ''
  ? true
  : Value extends `${NamespaceCharacter}${infer Rest}`
    ? ValidNamespaceTail<Rest>
    : false
type SettingsNamespaceInput<Value extends string> = Value extends SettingsNamespace
  ? Value
  : string extends Value
    ? string
    : Value extends `${LowercaseLetter}${infer Rest}`
      ? ValidNamespaceTail<Rest> extends true ? Value : never
      : never

function parseSettingsNamespace(value: string): SettingsNamespace {
  if (!NAMESPACE_PATTERN.test(value)) {
    throw new TypeError(`settings namespace "${value}" must match ${String(NAMESPACE_PATTERN)}`)
  }
  return value as SettingsNamespace
}

/** When a namespace's changes take effect for its owner. */
export type SettingsApplies = 'live' | 'restart'

/**
 * Who a namespace's user section belongs to: `account` sections are the same on every device of the signed-in
 * account and account sync carries them; `device` sections describe one machine, such as ports, paths, and
 * device support, and stay on it.
 */
export type SettingsReach = 'account' | 'device'

/** Registration options beyond the namespace schema. */
export interface SettingsRegisterOptions<T> {
  /** Composition-layer values resolved below the user layer (entry-config subset). */
  base?: Partial<T>
  /** Owner's effect timing, surfaced to configuration UIs; defaults to `live`. */
  applies?: SettingsApplies
  /** Whether the section belongs to the account or to this device; defaults to `device`. */
  reach?: SettingsReach
  /**
   * Keep each signed-in account's own section on a provider with {@link SettingsProvider.accountSections}, where
   * the namespace registers with `account` reach; any other provider registers it with {@link reach}.
   */
  perAccount?: boolean
  /**
   * Reject a resolved section the owner could not act on, for constraints its
   * schema cannot express — a cross-field requirement, or one field's validity
   * depending on another's. Throwing here refuses the *write* that produced the
   * value, so a caller learns at `update`/`replace`/`mutate` instead of storing
   * something that would silently disable the owner.
   *
   * Kept separate from the schema because the schema is also what a
   * configuration surface renders and what an absent section resolves through;
   * folding a cross-field check into it would change both.
   *
   * Once the owner is registered, a stored section that fails this keeps the
   * namespace's last good value and warns, exactly as a schema failure does,
   * so an externally edited document cannot strand a running owner. At
   * registration there is no last good value yet, so a stored section that
   * already fails rejects the registration itself — again exactly as a schema
   * failure does.
   * @param value - the resolved section, schema-valid by construction.
   */
  validate?: (value: T) => void
}

/** One registered namespace as surfaced to configuration UIs. */
export interface SettingsDescriptor {
  // TODO(settings-namespace-vocabulary): Rename `ns` to `namespace` across the
  // public API, provider contract, implementations, tests, and consumers.
  /** The registered namespace. */
  ns: SettingsNamespace
  /** Serialized schemastery schema (`schema.toJSON()`). */
  schema: unknown
  /** Current resolved value. */
  value: unknown
  /**
   * Monotonic revision of the raw user section this descriptor was read at.
   * Send it back as `expectedRevision` on a write to refuse a stale one.
   */
  revision: number
  /** Registrant's composition `base` layer (detached), when one was declared. */
  base?: unknown
  /**
   * Raw user section from the stored document (detached), when one exists and
   * is well-formed; a field's presence here is what marks it user-overridden.
   */
  user?: unknown
  /** Owner's declared effect timing. */
  applies: SettingsApplies
  /** Whether the section belongs to the account or to this device. */
  reach: SettingsReach
  /**
   * Whether account sync carries the section to the account's other devices: true only for a namespace its owner
   * declared with `reach: 'account'`. A `perAccount` namespace keeps each account's own section on this provider
   * without travelling.
   */
  synced: boolean
  /** Schema-declared secret positions; present only under `redactSecrets`. */
  secrets?: RedactedSecret[]
}

/** Options for {@link SettingsProvider.describe}. */
export interface SettingsDescribeOptions {
  /**
   * Strip `role('secret')` fields from `value`/`base`/`user` and enumerate
   * them in each descriptor's `secrets`. Every wire surface MUST pass this;
   * the verbatim default exists for same-process configuration UIs only.
   */
  redactSecrets?: boolean
}

/** Owner-facing handle for one registered namespace. */
export interface SettingsScope<T> {
  /** Current resolved value: schema defaults, then `base`, then the user layer. */
  get(): T
  /**
   * Observe committed changes to this namespace's resolved value. Invocations
   * of one callback run asynchronously, one at a time, in commit order; a
   * rejection is contained and logged like a sync throw. After the disposer
   * returns, no further invocation starts — one already queued is skipped;
   * one already started still settles, and service disposal waits for it.
   * @param callback - invoked after each commit with the next and previous values.
   * @returns the disposer removing this observer.
   */
  watch(callback: (next: T, prev: T) => void | Promise<void>): () => void
  /**
   * Merge a partial patch into this namespace's user layer and persist it.
   * @param patch - plain-object patch over the user section; JSON-compatible data
   * only (non-JSON values reject with their path before anything persists).
   */
  update(patch: object): Promise<void>
  /**
   * Replace this namespace's user section wholesale; absent keys re-inherit
   * the composition `base` and schema defaults (`replace({})` resets all).
   * @param section - the complete next user section; JSON-compatible data only,
   * as for {@link update}.
   */
  replace(section: object): Promise<void>
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    settings: SettingsProvider
  }
}

/**
 * A write refused because the namespace moved since the caller read it. The
 * Service Definition's serialized write queue orders writes; it cannot tell a fresh writer
 * from one holding a stale snapshot, which is what this reports.
 */
export class SettingsConflictError extends Error {
  /** Stable machine code for wire layers mapping this to their own taxonomy. */
  readonly code = 'SETTINGS_CONFLICT'
  /** The revision the write expected. */
  readonly expected: number
  /** The revision the namespace actually stands at. */
  readonly actual: number

  /**
   * @param ns - the namespace whose write was refused.
   * @param expected - the revision the caller sent.
   * @param actual - the revision now stored.
   */
  constructor(ns: SettingsNamespace, expected: number, actual: number) {
    super(`settings namespace "${ns}" changed since it was read (expected revision ${String(expected)}, now ${String(actual)})`)
    this.name = 'SettingsConflictError'
    this.expected = expected
    this.actual = actual
  }
}

/** Whether a value is a plain data object (not an array, null, or class instance). */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const proto: unknown = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

/**
 * One path-addressed edit to a namespace's user section. Path mutation exists
 * for a caller holding an INCOMPLETE view of the section — a configuration UI
 * reads the redacted descriptor, which by construction never received the
 * `role('secret')` fields. Such a caller can name the field it means without
 * restating the section: a wholesale `replace` rebuilt from a redacted
 * document silently deletes every secret the wire never returned.
 */
export type SettingsPathOp =
  | { op: 'set'; path: readonly string[]; value: unknown }
  | { op: 'unset'; path: readonly string[] }

/** Apply one path op to a detached section, returning the next section. */
function applyPathOp(section: Record<string, unknown>, op: SettingsPathOp): Record<string, unknown> {
  const [head, ...rest] = op.path
  // The empty path addresses the section itself.
  if (head === undefined) {
    if (op.op === 'unset') return {}
    if (!isPlainObject(op.value)) {
      throw new TypeError('settings mutate: setting the section root requires a plain object')
    }
    return { ...op.value }
  }
  if (rest.length === 0) {
    if (op.op === 'set') return { ...section, [head]: op.value }
    const { [head]: _removed, ...kept } = section
    return kept
  }
  const child = section[head]
  if (!isPlainObject(child)) {
    // Unsetting through an absent path is already satisfied; setting through
    // one creates the intermediate objects it needs.
    if (op.op === 'unset') return section
    return { ...section, [head]: applyPathOp({}, { ...op, path: rest }) }
  }
  return { ...section, [head]: applyPathOp(child, { ...op, path: rest }) }
}

/** Human label for a value that lossless JSON cannot represent (numbers reject inline). */
function describeRejected(value: unknown): string {
  if (value === undefined) return 'undefined'
  if (typeof value === 'object' && value !== null) {
    const proto = Object.getPrototypeOf(value) as { constructor?: { name?: string } } | null
    const name = proto?.constructor?.name
    return name === undefined || name === 'Object' ? 'a non-plain object' : `a ${name}`
  }
  return `a ${typeof value}`
}

/**
 * Detach and validate one write input in a single walk before persistence:
 * only JSON data (plain objects, arrays, strings, finite numbers,
 * booleans, `null`) may reach a provider document. `structuredClone` alone
 * would admit Dates, Maps, BigInts, and cycles that YAML/JSON storage then
 * silently distorts on the reload round-trip. `undefined` entries in objects
 * are skipped — the same sparse-patch semantics as {@link mergeLayers} — while
 * an `undefined` array entry is rejected rather than coerced.
 * @param root - plain-object write input (caller-checked).
 * @param reject - builds the validation error from a value label and its `$`-rooted path.
 * @returns the detached JSON-compatible clone.
 */
function cloneJsonShaped(
  root: Record<string, unknown>,
  reject: (label: string, path: string) => TypeError,
): Record<string, unknown> {
  const visiting = new WeakSet<object>()
  const clone = (value: unknown, path: string): unknown => {
    if (value === null || typeof value === 'string' || typeof value === 'boolean') return value
    if (typeof value === 'number') {
      if (!Number.isFinite(value)) throw reject('a non-finite number', path)
      return value
    }
    if (Array.isArray(value)) {
      if (visiting.has(value)) throw reject('a circular reference', path)
      visiting.add(value)
      const entries = value.map((entry, index) => clone(entry, `${path}[${index}]`))
      // Un-mark on exit so one object referenced twice without a cycle passes.
      visiting.delete(value)
      return entries
    }
    if (isPlainObject(value)) {
      if (visiting.has(value)) throw reject('a circular reference', path)
      visiting.add(value)
      // TODO(settings-json-properties): Use property-safe construction here and
      // in mergeLayers so valid JSON keys such as "__proto__" remain own data.
      const out: Record<string, unknown> = {}
      for (const [key, entry] of Object.entries(value)) {
        if (entry === undefined) continue
        out[key] = clone(entry, `${path}.${key}`)
      }
      visiting.delete(value)
      return out
    }
    throw reject(describeRejected(value), path)
  }
  return clone(root, '$') as Record<string, unknown>
}

/**
 * Layer `over` onto `under`: plain objects merge recursively, every other
 * value (arrays included) replaces the lower layer wholesale. `over` never
 * carries `undefined` entries — sections come from parsed documents and write
 * snapshots pass {@link cloneJsonShaped}, which strips them so a sparse patch
 * cannot erase lower keys.
 */
function mergeLayers(under: unknown, over: unknown): unknown {
  if (over === undefined) return under
  if (!isPlainObject(under) || !isPlainObject(over)) return over
  const merged: Record<string, unknown> = { ...under }
  for (const [key, value] of Object.entries(over)) {
    merged[key] = key in merged ? mergeLayers(merged[key], value) : value
  }
  return merged
}

/** One registered watcher and its serialized invocation chain. */
interface SettingsWatcher {
  callback: (next: never, prev: never) => void | Promise<void>
  /** Settled tail: invocations of this callback run one at a time, in commit order. */
  tail: Promise<void>
  /** Cleared by the disposer: a queued invocation checks this before starting. */
  active: boolean
}

/** One live namespace registration owned by a registrant fiber. */
interface SettingsRegistration {
  ns: SettingsNamespace
  schema: z<unknown>
  base: unknown
  applies: SettingsApplies
  reach: SettingsReach
  synced: boolean
  /** Owner-supplied check for constraints the schema cannot express. */
  validate?: (value: unknown) => void
  resolved: unknown
  /**
   * Monotonic counter over this namespace's RAW user section — bumped by any
   * change to what is stored, including one whose resolved value is
   * unchanged (adding an override equal to the composition base). Editors
   * carry it as `expectedRevision` to detect a concurrent write, and the
   * document event carries it so another tab learns a field went from
   * inherited to overridden.
   */
  revision: number
  watchers: Set<SettingsWatcher>
}

/**
 * Abstract settings service. Providers implement raw-document storage
 * (`load`/`persist`) and push external changes through {@link Settings.publish};
 * the base class owns namespace registration, resolution, validation, change
 * detection, and the `settings/updated` commit event.
 */
export abstract class SettingsProvider extends Service {
  private readonly registrations = new Map<SettingsNamespace, SettingsRegistration>()
  /** Latest published raw document; empty until the provider's first publish. */
  private document: Record<string, unknown> = {}
  /** Per-namespace write chains; settled tails, so a failure never poisons the queue. */
  private readonly writeQueues = new Map<string, Promise<unknown>>()
  /** Each account's own sections, once read; see {@link accountSections}. */
  private readonly accountLoads = new Map<string, Promise<Record<string, unknown>>>()
  /** The same sections once read, for {@link cachedValueFor}; each holds the object writes update in place. */
  private readonly accountSnapshots = new Map<string, Record<string, unknown>>()
  /** Revision of each account section, keyed by {@link accountKey}; counted from 0 per process like the document's. */
  private readonly accountRevisions = new Map<string, number>()
  /** In-flight watcher invocation segments, drained by the dispose teardown. */
  private readonly pendingTails = new Set<Promise<void>>()
  /** Set at service dispose: refuse new writes while queued ones drain. */
  private stopped = false

  /** Opaque read of {@link stopped}: control flow cannot narrow it across awaits. */
  private isStopped(): boolean {
    return this.stopped
  }

  constructor(ctx: Context) {
    super(ctx, 'settings')
  }

  /**
   * Load the provider's document once and publish it before the service
   * becomes injectable, and register the write-drain teardown. Providers with
   * their own init (watchers, connections) delegate here first via
   * `yield* super[Service.init]()`; their disposers then run before the drain.
   */
  async* [Service.init](): AsyncGenerator<() => Promise<void> | void, void, void> {
    yield async () => {
      // Teardown: refuse new writes and new watcher starts, then wait until
      // every queued write chain and every started watcher invocation settles
      // so disposal completes only once storage and observers are quiescent.
      // Invocations queued but not yet started skip via the stopped check.
      this.stopped = true
      await Promise.allSettled([...this.writeQueues.values(), ...this.pendingTails])
    }
    this.publish(await this.load())
  }

  /** Whether {@link update} may persist through this provider. */
  abstract readonly writable: boolean

  /**
   * Absolute path of the provider's user-editable document, when its storage
   * is one local file. Configuration surfaces use this only as availability
   * metadata; the guarded open operation resolves the path again Host-side.
   * Non-file providers leave it undefined and expose no open-document affordance.
   * @returns the absolute local document path, or undefined for non-file storage.
   */
  get documentPath(): string | undefined {
    return undefined
  }

  /**
   * Prepare the provider's user-editable document for a native editor. File
   * providers may materialize an absent document before returning its path;
   * non-file providers return undefined.
   * @returns the absolute local document path, or undefined for non-file storage.
   */
  prepareDocument(): Promise<string | undefined> {
    return Promise.resolve(this.documentPath)
  }

  /**
   * Read the provider's current raw document (namespace to raw section).
   * @returns the detached raw document.
   */
  protected abstract load(): Promise<Record<string, unknown>>

  /**
   * Durably store one namespace's merged user section.
   * @param ns - the namespace being written.
   * @param section - the complete merged user section to store.
   */
  protected abstract persist(ns: SettingsNamespace, section: Record<string, unknown>): Promise<void>

  /**
   * Register a namespace schema and receive its owner scope. The registration
   * is an effect on the calling plugin's fiber: disposing that fiber removes
   * the namespace and its observers. An invalid stored section fails the
   * registration itself — the earliest point where the schema can judge it.
   * @param ns - unique namespace; duplicate registration fails loud.
   * @param schema - schemastery schema resolving this namespace's value.
   * @param options - composition `base` layer and effect timing.
   * @returns the owner scope for reads, observation, and updates.
   * @throws {TypeError} when `ns` is not a lowercase hyphenated identifier.
   */
  register<const Namespace extends string, T>(
    ns: Namespace & SettingsNamespaceInput<Namespace>,
    schema: z<T>,
    options?: SettingsRegisterOptions<T>,
  ): SettingsScope<T> {
    const parsedNs = parseSettingsNamespace(ns)
    if (this.registrations.has(parsedNs)) {
      throw new Error(`settings namespace "${parsedNs}" is already registered`)
    }
    const registration: SettingsRegistration = {
      ns: parsedNs,
      schema: schema as z<unknown>,
      base: options?.base,
      applies: options?.applies ?? 'live',
      reach: options?.perAccount === true && this.accountSections ? 'account' : options?.reach ?? 'device',
      synced: options?.reach === 'account',
      ...options?.validate === undefined
        ? {}
        : { validate: options.validate as (value: unknown) => void },
      resolved: deepFreeze(this.resolve(schema, options?.base, this.section(parsedNs), options?.validate)),
      revision: 0,
      watchers: new Set(),
    }
    this.ctx.effect(() => {
      this.registrations.set(parsedNs, registration)
      // TODO(settings-registration-quiescence): Deactivate every watcher and await
      // its tail on disposal so callbacks cannot outlive the registrant fiber.
      return () => this.registrations.delete(parsedNs)
    }, `settings.register(${JSON.stringify(String(parsedNs))})`)
    return {
      get: () => registration.resolved as T,
      watch: (callback) => {
        const watcher: SettingsWatcher = { callback: callback, tail: Promise.resolve(), active: true }
        registration.watchers.add(watcher)
        return () => {
          watcher.active = false
          registration.watchers.delete(watcher)
        }
      },
      update: patch => this.update(parsedNs, patch),
      replace: section => this.replace(parsedNs, section),
    }
  }

  /**
   * Attach one optional-settings consumer to this provider. The consumer
   * registers its composition entry as the base layer while this provider is
   * present, then falls back to that entry if the provider detaches.
   * @param owner - consumer context whose unload suppresses fallback work.
   * @param ns - consumer-owned settings namespace.
   * @param schema - schema resolving the namespace.
   * @param entry - composition entry used as the base and fallback value.
   * @param hooks - source sink, change notification, and optional validation.
   * @throws {TypeError} when `ns` is not a lowercase hyphenated identifier.
   */
  installSection<const Namespace extends string, T>(
    owner: Context,
    ns: Namespace & SettingsNamespaceInput<Namespace>,
    schema: z<T>,
    entry: T,
    hooks: SettingsSectionHooks<T>,
  ): void {
    const scope = this.register<Namespace, T>(ns, schema, {
      base: entry,
      ...hooks.validate === undefined ? {} : { validate: hooks.validate },
      ...hooks.reach === undefined ? {} : { reach: hooks.reach },
      ...hooks.perAccount === undefined ? {} : { perAccount: hooks.perAccount },
    })
    hooks.setSource(() => scope.get())
    this.ctx.effect(() => () => {
      // Losing the provider leaves the consumer running; unloading the
      // consumer does not, so only the former needs fallback work.
      if (isUnloading(owner)) return
      hooks.setSource(() => entry)
      hooks.onChange()
    })
    hooks.onChange()
    scope.watch(() => {
      if (isUnloading(owner)) return
      hooks.onChange()
    })
  }

  /**
   * Describe every registered namespace for configuration surfaces, including
   * the composition `base` and raw user layers so a form can mark which fields
   * the user overrode (presence in `user`) and what a reset returns to.
   * @param options - redaction switch; wire surfaces must redact.
   * @returns one descriptor per registered namespace, in registration order.
   */
  describe(options?: SettingsDescribeOptions): SettingsDescriptor[] {
    return [...this.registrations.values()].map((registration) => {
      let user: Record<string, unknown> | undefined
      try {
        user = this.section(registration.ns)
      } catch {
        user = undefined
      }
      return this.descriptorOf(registration, registration.resolved, user, registration.revision, options)
    })
  }

  /**
   * Whether `account`-reach namespaces resolve per signed-in account on this provider: each account's own section
   * of such a namespace overrides the stored document's section for that account, and writes by that account land
   * in its own section. A provider that stores account sections overrides it; the default keeps one section per
   * namespace for every account.
   * @returns whether account sections are kept.
   */
  get accountSections(): boolean {
    return false
  }

  /**
   * Read one account's own sections, keyed by namespace. Called once per account; the provider caches the answer.
   * @param _owner - the account.
   * @returns its sections; an account that stored none answers `{}`.
   */
  protected loadAccount(_owner: string): Promise<Record<string, unknown>> {
    return Promise.resolve({})
  }

  /**
   * Store one account's own section of a namespace durably.
   * @param _owner - the account.
   * @param ns - the namespace.
   * @param _section - its complete new section.
   * @returns resolution after durability.
   */
  protected persistAccount(_owner: string, ns: SettingsNamespace, _section: Record<string, unknown>): Promise<void> {
    return Promise.reject(new Error(`settings provider keeps no account sections: "${ns}" cannot be written for an account`))
  }

  /**
   * Describe every namespace as `owner` sees it: an `account`-reach namespace resolves with the account's own
   * section over the document's, and reports that section as `user`. Without account sections, or without an
   * owner, it is {@link describe}.
   * @param owner - the signed-in account, when one is acting.
   * @param options - redaction for wire surfaces.
   * @returns one descriptor per registered namespace.
   */
  async describeFor(owner: string | undefined, options?: SettingsDescribeOptions): Promise<SettingsDescriptor[]> {
    if (owner === undefined || !this.accountSections) return this.describe(options)
    const sections = await this.accountDocument(owner)
    return this.describe(options).map((descriptor) => {
      const registration = this.registrations.get(descriptor.ns)
      if (registration === undefined || registration.reach !== 'account') return descriptor
      const own = this.accountSection(sections, registration.ns)
      let value: unknown
      try {
        value = deepFreeze(this.resolveFor(registration, own))
      } catch {
        // An account section a newer schema rejects resolves as the document's value until the account rewrites it.
        return descriptor
      }
      return this.descriptorOf(registration, value, own, this.accountRevision(owner, registration.ns), options)
    })
  }

  /**
   * Resolve one namespace as `owner` sees it; see {@link describeFor}.
   * @param ns - the namespace.
   * @param owner - the account, when one is known.
   * @returns the resolved value, or undefined for an unregistered namespace.
   */
  async valueFor<const Namespace extends string>(
    ns: Namespace & SettingsNamespaceInput<Namespace>,
    owner: string | undefined,
  ): Promise<unknown> {
    const registration = this.registrations.get(parseSettingsNamespace(ns))
    if (registration === undefined) return undefined
    if (owner === undefined || !this.accountSections || registration.reach !== 'account') return registration.resolved
    const own = this.accountSection(await this.accountDocument(owner), registration.ns)
    return own === undefined ? registration.resolved : deepFreeze(this.resolveFor(registration, own))
  }

  /**
   * Resolve one namespace as `owner` sees it from what is already read, without waiting: an answer for a request
   * that cannot wait, such as a page render. An account whose sections were not read yet answers the document's
   * value, and the read starts so the next call answers the account's own.
   * @param ns - the namespace.
   * @param owner - the account, when one is known.
   * @returns the resolved value, or undefined for an unregistered namespace.
   */
  cachedValueFor<const Namespace extends string>(
    ns: Namespace & SettingsNamespaceInput<Namespace>,
    owner: string | undefined,
  ): unknown {
    const registration = this.registrations.get(parseSettingsNamespace(ns))
    if (registration === undefined) return undefined
    if (owner === undefined || !this.accountSections || registration.reach !== 'account') return registration.resolved
    const sections = this.accountSnapshots.get(owner)
    if (sections === undefined) {
      void this.accountDocument(owner).catch(() => undefined)
      return registration.resolved
    }
    const own = this.accountSection(sections, registration.ns)
    if (own === undefined) return registration.resolved
    try {
      return deepFreeze(this.resolveFor(registration, own))
    } catch {
      // A stored section the schema rejects resolves as the document's value, as describeFor answers it.
      return registration.resolved
    }
  }

  /**
   * Read one account's own section of an `account`-reach namespace.
   * @param owner - the account.
   * @param ns - the namespace.
   * @returns the stored section, or undefined when the account stored none.
   */
  async accountSectionOf<const Namespace extends string>(
    owner: string,
    ns: Namespace & SettingsNamespaceInput<Namespace>,
  ): Promise<Record<string, unknown> | undefined> {
    return this.accountSection(await this.accountDocument(owner), parseSettingsNamespace(ns))
  }

  /**
   * Write one account's own section of an `account`-reach namespace, the account-scoped counterpart of
   * {@link update}, {@link replace}, and {@link mutate}. Each write emits `settings/document-updated` with the
   * account's revision and `settings/account-updated` with the account.
   * @param owner - the account.
   * @param ns - the namespace; it must be registered with `reach: 'account'`.
   * @param mode - merge a patch, replace the section, or apply path ops.
   * @param input - the patch, the section, or the ops.
   * @param expectedRevision - the account revision the caller read; undefined writes unconditionally.
   * @returns resolution after durability.
   * @throws when the provider keeps no account sections, the namespace is not account-reach, or the revision moved.
   */
  writeFor<const Namespace extends string>(
    owner: string,
    ns: Namespace & SettingsNamespaceInput<Namespace>,
    mode: 'merge' | 'replace' | 'mutate',
    input: object,
    expectedRevision?: number,
  ): Promise<void> {
    const parsedNs = parseSettingsNamespace(ns)
    const registration = this.registrations.get(parsedNs)
    if (registration === undefined) throw new Error(`settings namespace "${parsedNs}" is not registered`)
    if (!this.accountSections) throw new Error(`settings provider keeps no account sections: "${parsedNs}" cannot be written for an account`)
    if (registration.reach !== 'account') throw new Error(`settings namespace "${parsedNs}" belongs to the device, not to an account`)
    if (this.isStopped()) throw new Error(`settings service is disposed: "${parsedNs}" cannot be written`)
    if (mode === 'mutate') checkPathOps(parsedNs, input)
    else if (!isPlainObject(input)) throw new TypeError(`settings write for "${parsedNs}" must be a plain object`)
    const snapshot = cloneJsonShaped(mode === 'mutate' ? { ops: input } : input as Record<string, unknown>, (label, path) =>
      new TypeError(`settings write for "${parsedNs}" must contain only JSON-compatible data (found ${label} at ${path})`))
    const key = accountKey(owner, parsedNs)
    const previous = this.writeQueues.get(key) ?? Promise.resolve()
    const run = previous.catch(() => undefined).then(async () => {
      const sections = await this.accountDocument(owner)
      const revision = this.accountRevision(owner, parsedNs)
      if (expectedRevision !== undefined && expectedRevision !== revision) {
        throw new SettingsConflictError(parsedNs, expectedRevision, revision)
      }
      const current = this.accountSection(sections, parsedNs) ?? {}
      const section = mode === 'merge'
        ? mergeLayers(current, snapshot) as Record<string, unknown>
        : mode === 'replace'
          ? snapshot
          : (snapshot['ops'] as SettingsPathOp[]).reduce(applyPathOp, current)
      // Validates before anything is stored: a section the schema rejects never reaches the account.
      this.resolveFor(registration, section)
      await this.persistAccount(owner, parsedNs, section)
      sections[parsedNs] = section
      if (deepEqualJson(current, section)) return
      const next = revision + 1
      this.accountRevisions.set(key, next)
      this.emitDocumentUpdated(parsedNs, next)
      this.ctx.emit('settings/account-updated', owner, parsedNs)
    })
    this.writeQueues.set(key, run)
    return run
  }

  /** The account's sections, read from the provider once. */
  private accountDocument(owner: string): Promise<Record<string, unknown>> {
    let loading = this.accountLoads.get(owner)
    if (loading === undefined) {
      loading = this.loadAccount(owner)
      this.accountLoads.set(owner, loading)
      void loading.then((sections) => { this.accountSnapshots.set(owner, sections) }, () => undefined)
      // A failed read is retried by the next caller instead of being cached.
      loading.catch(() => { if (this.accountLoads.get(owner) === loading) this.accountLoads.delete(owner) })
    }
    return loading
  }

  private accountSection(sections: Record<string, unknown>, ns: SettingsNamespace): Record<string, unknown> | undefined {
    const section = sections[ns]
    return isPlainObject(section) ? section : undefined
  }

  private accountRevision(owner: string, ns: SettingsNamespace): number {
    return this.accountRevisions.get(accountKey(owner, ns)) ?? 0
  }

  /** Resolve a namespace with an account section over the document's section. */
  private resolveFor(registration: SettingsRegistration, own: Record<string, unknown> | undefined): unknown {
    return this.resolve(registration.schema, mergeLayers(registration.base, this.section(registration.ns)), own, registration.validate)
  }

  private descriptorOf(
    registration: SettingsRegistration,
    value: unknown,
    user: Record<string, unknown> | undefined,
    revision: number,
    options: SettingsDescribeOptions | undefined,
  ): SettingsDescriptor {
    const base = registration.base === undefined ? undefined : structuredClone(registration.base)
    const detachedUser = user === undefined ? undefined : structuredClone(user)
    const descriptor: SettingsDescriptor = {
      ns: registration.ns,
      schema: registration.schema.toJSON(),
      value,
      revision,
      ...base === undefined ? {} : { base },
      ...detachedUser === undefined ? {} : { user: detachedUser },
      applies: registration.applies,
      reach: registration.reach,
      synced: registration.synced,
    }
    if (options?.redactSecrets !== true) return descriptor
    const schema = registration.schema as z<never>
    const redacted = redactSecrets(schema, value)
    return {
      ...descriptor,
      value: redacted.value,
      ...base === undefined ? {} : { base: redactSecrets(schema, base).value },
      ...detachedUser === undefined ? {} : { user: redactSecrets(schema, detachedUser).value },
      secrets: redacted.secrets,
    }
  }

  /**
   * Read one registered namespace's resolved value for this device, ignoring any account's own section.
   * @param ns - the namespace.
   * @returns the resolved value, or undefined for an unregistered namespace.
   */
  get<const Namespace extends string>(ns: Namespace & SettingsNamespaceInput<Namespace>): unknown {
    return this.registrations.get(parseSettingsNamespace(ns))?.resolved
  }

  /**
   * Merge a patch into one registered namespace's user layer, validate the
   * resolved candidate, persist through the provider, then commit and emit.
   * A validation failure rejects before anything is persisted. Writes to one
   * namespace are serialized: concurrent updates apply in call order, each
   * merging over the previous write's committed section.
   * @param ns - the registered namespace to update.
   * @param patch - plain-object patch over the user section.
   * @param expectedRevision - the descriptor `revision` the caller read; a
   *   namespace that moved past it rejects with {@link SettingsConflictError}.
   * @throws {TypeError} when `ns` is not a lowercase hyphenated identifier.
   */
  async update<const Namespace extends string>(
    ns: Namespace & SettingsNamespaceInput<Namespace>,
    patch: object,
    expectedRevision?: number,
  ): Promise<void> {
    return this.write(parseSettingsNamespace(ns), patch, 'merge', expectedRevision)
  }

  /**
   * Replace one registered namespace's user section wholesale, validate,
   * persist, then commit and emit. Keys absent from `section` fall back to the
   * composition `base` and schema defaults — this is the removal/reset path a
   * merge-only patch cannot express (`replace({})` re-inherits everything).
   * @param ns - the registered namespace to replace.
   * @param section - the complete next user section.
   * @param expectedRevision - the descriptor `revision` the caller read; a
   *   namespace that moved past it rejects with {@link SettingsConflictError}.
   * @throws {TypeError} when `ns` is not a lowercase hyphenated identifier.
   */
  async replace<const Namespace extends string>(
    ns: Namespace & SettingsNamespaceInput<Namespace>,
    section: object,
    expectedRevision?: number,
  ): Promise<void> {
    return this.write(parseSettingsNamespace(ns), section, 'replace', expectedRevision)
  }

  /**
   * Apply path-addressed edits to one registered namespace's user section,
   * validate, persist, then commit and emit. The ops are applied to the
   * section as it stands when the write reaches the front of the queue, so a
   * caller never has to restate fields it did not touch — and, crucially,
   * cannot delete fields it never saw. This is the write path for any caller
   * holding a redacted view; `replace` remains the wholesale reset.
   * @param ns - the registered namespace to edit.
   * @param ops - ordered path edits; later ops observe earlier ones.
   * @param expectedRevision - the descriptor `revision` the caller read; a
   *   namespace that moved past it rejects with {@link SettingsConflictError}.
   * @throws {TypeError} when `ns` is not a lowercase hyphenated identifier.
   */
  async mutate<const Namespace extends string>(
    ns: Namespace & SettingsNamespaceInput<Namespace>,
    ops: readonly SettingsPathOp[],
    expectedRevision?: number,
  ): Promise<void> {
    const parsedNs = parseSettingsNamespace(ns)
    checkPathOps(parsedNs, ops)
    return this.write(parsedNs, ops, 'mutate', expectedRevision)
  }

  /** Validate a write, then queue it on the namespace's serialized write chain. */
  private write(
    ns: SettingsNamespace,
    input: object,
    mode: 'merge' | 'replace' | 'mutate',
    expectedRevision?: number,
  ): Promise<void> {
    const verb = mode === 'merge' ? 'update' : mode === 'replace' ? 'replace' : 'mutate'
    const registration = this.registrations.get(ns)
    if (registration === undefined) {
      throw new Error(`settings namespace "${ns}" is not registered`)
    }
    if (this.isStopped()) {
      throw new Error(`settings service is disposed: "${ns}" cannot be written`)
    }
    if (!this.writable) {
      throw new Error(`settings provider is read-only: "${ns}" cannot be updated in-process`)
    }
    // A mutate's ops array is wrapped so one JSON-shape walk covers both
    // shapes; merge/replace carry the section itself.
    let payload: Record<string, unknown>
    if (mode === 'mutate') {
      payload = { ops: input }
    } else {
      if (!isPlainObject(input)) throw new TypeError(`settings ${verb} for "${ns}" must be a plain object`)
      payload = input
    }
    // Snapshot at call time: the queue must never read a caller-owned object
    // the caller may keep mutating while the write waits its turn. The same
    // walk rejects values that JSON cannot preserve (see cloneJsonShaped).
    const snapshot = cloneJsonShaped(payload, (label, path) =>
      new TypeError(`settings ${verb} for "${ns}" must contain only JSON-compatible data (found ${label} at ${path})`))
    const previous = this.writeQueues.get(ns) ?? Promise.resolve()
    // Chain past a failed predecessor: one rejected write must not poison the
    // namespace queue for every later caller.
    const run = previous.catch(() => undefined).then(async () => {
      if (this.isStopped()) {
        throw new Error(`settings service was disposed before the queued "${ns}" ${verb} ran`)
      }
      if (this.registrations.get(ns) !== registration) {
        throw new Error(`settings namespace "${ns}" registration was disposed before the queued ${verb} ran`)
      }
      // Every mode derives from the section as it stands NOW, at the front of
      // the queue — never from whatever the caller last saw.
      const current = this.section(ns) ?? {}
      // The revision check belongs HERE, not at call time: the queue orders
      // writes but cannot tell a fresh writer from one holding a snapshot
      // that a predecessor already superseded.
      if (expectedRevision !== undefined && expectedRevision !== registration.revision) {
        throw new SettingsConflictError(ns, expectedRevision, registration.revision)
      }
      const section = mode === 'merge'
        ? mergeLayers(current, snapshot) as Record<string, unknown>
        : mode === 'replace'
          ? snapshot
          : (snapshot['ops'] as SettingsPathOp[]).reduce(applyPathOp, current)
      const next = deepFreeze(this.resolve(registration.schema, registration.base, section, registration.validate))
      await this.persist(ns, section)
      // The write reached storage either way; the cache must say so. Commit
      // only when this registration is still the namespace owner — a fiber
      // disposed (or replaced) mid-persist must not receive the notification.
      this.document[ns] = section
      // TODO(settings-replacement-resync): Re-resolve any replacement registration
      // from this persisted section so an old in-flight write cannot leave it stale.
      if (this.registrations.get(ns) === registration && !this.isStopped()) {
        this.bumpRevision(registration, current, section)
        this.commit(registration, next, 'update')
      }
    })
    this.writeQueues.set(ns, run)
    return run
  }

  /**
   * Provider hook: commit a complete raw document observed in storage. Each
   * registered namespace re-resolves; an invalid section keeps that
   * namespace's last good value and warns, other namespaces still commit.
   * @param doc - the detached raw document (unregistered sections preserved).
   * @param source - change origin; defaults to `provider`.
   */
  protected publish(doc: Record<string, unknown>, source: SettingsUpdateSource = 'provider'): void {
    // Read every raw section BEFORE swapping the document, so the revision
    // bump below compares what was stored with what now is — an external edit
    // moves the revision exactly like an in-process write.
    const before = new Map<SettingsNamespace, unknown>()
    for (const registration of this.registrations.values()) {
      try {
        before.set(registration.ns, this.section(registration.ns))
      } catch {
        // A malformed stored section is not a readable "before"; treating it
        // as absent still bumps against any well-formed replacement.
        before.set(registration.ns, undefined)
      }
    }
    this.document = doc
    for (const registration of this.registrations.values()) {
      let next: unknown
      try {
        next = deepFreeze(this.resolve(registration.schema, registration.base, this.section(registration.ns), registration.validate))
      } catch (error) {
        this.ctx.logger.warn('settings: keeping last good "%s" after invalid stored section', registration.ns)
        this.ctx.logger.warn(error)
        continue
      }
      this.bumpRevision(registration, before.get(registration.ns), this.section(registration.ns))
      this.commit(registration, next, source)
    }
  }

  /** Read one namespace's raw user section, rejecting non-object sections. */
  private section(ns: SettingsNamespace): Record<string, unknown> | undefined {
    const section = this.document[ns]
    if (section === undefined) return undefined
    if (!isPlainObject(section)) {
      throw new TypeError(`settings section "${ns}" must be an object of keys`)
    }
    return section
  }

  /** Resolve one namespace value: schema defaults, then `base`, then the user layer. */
  private resolve<T>(
    schema: z<T>,
    base: unknown,
    section: Record<string, unknown> | undefined,
    validate?: (value: T) => void,
  ): T {
    // The merged candidate is untyped by construction; the schema call is the
    // runtime validation that admits it into T.
    const value = schema(mergeLayers(base, section) as never)
    // The owner's own check runs on the admitted value, so it sees defaults
    // and the composition base exactly as the owner will.
    validate?.(value)
    return value
  }

  /**
   * Advance a namespace's revision when its RAW section changed, and announce
   * it. Deliberately independent of {@link commit}'s resolved-value equality:
   * storing an override equal to the composition base leaves the resolved
   * value alone but changes what the document says, which is exactly what a
   * configuration surface must re-read.
   */
  private bumpRevision(registration: SettingsRegistration, before: unknown, after: unknown): void {
    if (deepEqualJson(before, after)) return
    registration.revision += 1
    this.emitDocumentUpdated(registration.ns, registration.revision)
  }

  /** Contained fan-out of `settings/document-updated`, mirroring {@link commit}'s. */
  private emitDocumentUpdated(ns: SettingsNamespace, revision: number): void {
    let invariantFailure: unknown
    const args = ['settings/document-updated', ns, revision]
    for (const listener of this.ctx.events.dispatch('emit', args) as Array<(...listenerArgs: unknown[]) => unknown>) {
      try {
        const returned = listener(ns, revision)
        if (returned != null && typeof (returned as PromiseLike<unknown>).then === 'function') {
          void Promise.resolve(returned as PromiseLike<unknown>).then(undefined, (error: unknown) => {
            this.warnListenerFailure(ns, error)
          })
        }
      } catch (error) {
        if ((error as { code?: unknown } | null)?.code === 'INVARIANT') {
          invariantFailure ??= error
          continue
        }
        this.warnListenerFailure(ns, error)
      }
    }
    if (invariantFailure !== undefined) throw invariantFailure as Error
  }

  /** Commit a resolved value when changed: swap, notify watchers, emit the event. */
  private commit(registration: SettingsRegistration, next: unknown, source: SettingsUpdateSource): void {
    const prev = registration.resolved
    if (deepEqualJson(next, prev)) return
    registration.resolved = next
    for (const watcher of [...registration.watchers]) {
      // Serialize per watcher: invocations of one callback run one at a time
      // in commit order, so a slow stale invocation can never apply after a
      // newer one. Sync throws and async rejections land in the same handler.
      // The activity check runs when the queued invocation would start, so a
      // disposer (or service stop) that ran while it waited prevents the
      // start entirely; started invocations drain at service dispose.
      const segment = watcher.tail
        .then(() => {
          if (!watcher.active || this.isStopped()) return
          return watcher.callback(next as never, prev as never)
        })
        .then(() => undefined, (error: unknown) => {
          this.warnWatcherFailure(registration.ns, error)
        })
      watcher.tail = segment
      this.pendingTails.add(segment)
      void segment.then(() => this.pendingTails.delete(segment))
    }
    // Fan the event out one listener at a time (the plain emit stops at the
    // first throwing listener, starving the rest). Invariant violations are
    // harness-fatal by design and rethrow after every listener ran; any other
    // failure is contained so one broken observer cannot wedge the commit
    // path (and, through it, a provider's reload loop).
    let invariantFailure: unknown
    const args = ['settings/updated', registration.ns, next, prev, source]
    for (const listener of this.ctx.events.dispatch('emit', args) as Array<(...listenerArgs: unknown[]) => unknown>) {
      try {
        const returned = listener(registration.ns, next, prev, source)
        if (returned != null && typeof (returned as PromiseLike<unknown>).then === 'function') {
          // An emit listener may still be an async function; its rejection
          // cannot reach the synchronous INVARIANT rethrow below, so it is
          // contained here instead of becoming an unhandled rejection.
          void Promise.resolve(returned as PromiseLike<unknown>).then(undefined, (error: unknown) => {
            this.warnListenerFailure(registration.ns, error)
          })
        }
      } catch (error) {
        if ((error as { code?: unknown } | null)?.code === 'INVARIANT') {
          invariantFailure ??= error
          continue
        }
        this.warnListenerFailure(registration.ns, error)
      }
    }
    if (invariantFailure !== undefined) throw invariantFailure as Error
  }

  /** Contained-watcher diagnostic shared by the sync and async failure paths. */
  private warnWatcherFailure(ns: SettingsNamespace, error: unknown): void {
    this.ctx.logger.warn('settings: watcher for "%s" failed', ns)
    this.ctx.logger.warn(error)
  }

  /** Contained-listener diagnostic shared by the sync and async failure paths. */
  private warnListenerFailure(ns: SettingsNamespace, error: unknown): void {
    this.ctx.logger.warn('settings: a settings/updated listener for "%s" failed', ns)
    this.ctx.logger.warn(error)
  }
}

/**
 * Value mirror of the `FiberState` members {@link isUnloading} compares
 * against: a const enum has no runtime object to import, and the value is
 * needed at runtime (same rationale as the CLI boot driver's mirror).
 */
/**
 * Refuse path ops that are not `{ op: 'set' | 'unset', path: string[] }`.
 * @param ns - the namespace, for the message.
 * @param ops - the ops a caller passed.
 * @throws TypeError for any malformed op.
 */
function checkPathOps(ns: SettingsNamespace, ops: unknown): void {
  if (!Array.isArray(ops)) throw new TypeError(`settings mutate for "${ns}" must be an array of path ops`)
  for (const op of ops) {
    if (!isPlainObject(op) || (op['op'] !== 'set' && op['op'] !== 'unset')) {
      throw new TypeError(`settings mutate for "${ns}" ops must be {op:'set'|'unset', path}`)
    }
    if (!Array.isArray(op['path']) || (op['path'] as unknown[]).some(part => typeof part !== 'string')) {
      throw new TypeError(`settings mutate for "${ns}" op paths must be arrays of strings`)
    }
  }
}

/**
 * The key of one account's section of a namespace in the write queues and revision table; the NUL byte cannot
 * occur in a namespace, so it never collides with a document namespace.
 */
function accountKey(owner: string, ns: SettingsNamespace): string {
  return `${owner}\0${ns}`
}

const FIBER_DISPOSED = 4
const FIBER_UNLOADING = 5

/** Whether the consumer's own fiber is tearing down (not just losing the settings service). */
function isUnloading(ctx: Context): boolean {
  const state: number = ctx.fiber.state
  return state === FIBER_UNLOADING || state === FIBER_DISPOSED
}

/** Hooks a consumer hands to {@link SettingsProvider.installSection}. */
export interface SettingsSectionHooks<T> {
  /**
   * Receive the active configuration source: the resolved settings scope
   * while one is attached, the composition entry otherwise. Called before
   * the matching `onChange` at attach and at detach.
   * @param current - thunk returning the currently authoritative value.
   */
  setSource(current: () => T): void
  /**
   * Re-judge anything derived from the source — registration-level facts,
   * memoized resolutions — after an attach, a detach, or a committed change.
   */
  onChange(): void
  /**
   * Reject a resolved section this consumer could not act on, for constraints
   * its schema cannot express. See {@link SettingsRegisterOptions.validate}.
   * @param value - the resolved section, schema-valid by construction.
   */
  validate?: (value: T) => void
  /** Whether the section belongs to the account or to this device; defaults to `device`. */
  reach?: SettingsReach
  /**
   * Keep each signed-in account's own section on a provider with {@link SettingsProvider.accountSections}, where
   * the namespace registers with `account` reach; any other provider registers it with {@link reach}.
   */
  perAccount?: boolean
}

export default SettingsProvider
