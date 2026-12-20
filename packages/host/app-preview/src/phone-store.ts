/**
 * The way of a phone app to TestFlight and the App Store: what stands in its way, the build that is on its way, and
 * what Apple says of the one it holds. Apple is asked each time, so every device whose person gave it the key tells
 * the same, and only the key itself is kept here, with the account's other credentials on this device.
 * @module
 */
import { renderSVG } from 'uqr'
import { AppStore, AppStoreError, appStoreKeyProblem, type AppStoreKey, type AppStoreKeyProblem } from './app-store.ts'
import type { DevProject } from './dev-server.ts'
import type { PhoneBuilds } from './phone-builds.ts'
import { diskFiles, ensureIdentifier, readIdentifier } from './phone-listing.ts'

/** Where an app stands on its way to iPhones. */
export type PhoneStoreState =
  /** iPhone apps are built on a Mac only. */
  | { readonly step: 'no-mac' }
  /** Xcode or CocoaPods is missing. */
  | { readonly step: 'no-tools' }
  /** The person's App Store Connect key is needed; `problem` is what is wrong with the last one. */
  | { readonly step: 'key'; readonly problem?: AppStoreKeyProblem | 'refused' }
  /** Nothing is on its way; `added` once the app is in App Store Connect. */
  | { readonly step: 'start'; readonly added?: true }
  /** The person has to add the app, with this identifier, in App Store Connect, which no key may do. */
  | { readonly step: 'record'; readonly identifier: string }
  | { readonly step: 'building' }
  /** `detail` is what the build or Apple said, empty when it said nothing. */
  | { readonly step: 'failed'; readonly detail: string }
  /** Apple prepares the build. */
  | { readonly step: 'processing' }
  /**
   * The build is in TestFlight. `qr` is an SVG document of TestFlight's own address in the App Store, `app` the app's
   * id in App Store Connect, and `store` Apple's name for the state of its App Store version, once there is one.
   */
  | { readonly step: 'testing'; readonly url: string; readonly qr: string; readonly app: string; readonly store?: string }

/** What {@link PhoneStore} needs from its plugin. */
export interface PhoneStoreOptions {
  readonly builds: PhoneBuilds
  /** Whether this computer builds iPhone apps, or what it lacks. */
  readonly tools: () => Promise<'ready' | 'no-mac' | 'no-tools'>
  /** The person's key, as stored on this device. */
  readonly readKey: (user: string | undefined) => Promise<AppStoreKey | undefined>
  /** Store the person's key on this device. */
  readonly writeKey: (key: AppStoreKey, user: string | undefined) => Promise<void>
  /** Origin of App Store Connect's API. */
  readonly origin: string
  /** Budget for one of its answers, in milliseconds. */
  readonly timeoutMs: number
}

/** One app on its way. */
export interface StoreApp {
  readonly project: DevProject
  readonly name: string
  /** What names the app on every device. */
  readonly place: string
  readonly user: string | undefined
}

/** Where an iPhone gets TestFlight. */
const TESTFLIGHT = 'https://apps.apple.com/app/testflight/id899247664'

/** Answers Apple gives a key that may not do what was asked. */
const REFUSED = new Set([401, 403])

/** Takes phone apps to TestFlight and tells how they stand there. */
export class PhoneStore {
  /** @param options - the builds, the key's place and Apple's address. */
  constructor(private readonly options: PhoneStoreOptions) {}

  /**
   * Tell where an app stands.
   * @param app - the app.
   * @param signal - aborts the questions to Apple.
   * @returns the state.
   */
  async state(app: StoreApp, signal: AbortSignal): Promise<PhoneStoreState> {
    return await this.answered(app, async (store) => {
      const build = this.options.builds.state(app.project, 'ios')
      if (build.state === 'building') return { step: 'building' }
      if (build.state === 'failed') return { step: 'failed', detail: build.detail }
      const identifier = await readIdentifier(diskFiles(app.project.root))
      const id = identifier === undefined ? undefined : await store.app(identifier, signal)
      if (id === undefined) return { step: 'start' }
      const [newest, state] = await Promise.all([store.newestBuild(id, signal), store.storeState(id, signal)])
      // A build Apple just received takes a while to show in its list; one another device or Xcode sent later replaces it.
      if (build.state === 'sent' && newest?.version !== build.version && (newest?.uploaded ?? 0) < build.at) return { step: 'processing' }
      switch (newest?.state) {
        case undefined: return { step: 'start', added: true }
        case 'processing': return { step: 'processing' }
        case 'refused': return { step: 'failed', detail: '' }
        case 'ready': return {
          step: 'testing', url: TESTFLIGHT, qr: renderSVG(TESTFLIGHT, { border: 2 }), app: id, ...state === undefined ? {} : { store: state },
        }
      }
    })
  }

  /**
   * Take an app one build further: register it with Apple, and build and send it once its record is there.
   * @param app - the app.
   * @param signal - aborts the questions to Apple; a build that started goes on.
   * @returns where the app stands now.
   */
  async start(app: StoreApp, signal: AbortSignal): Promise<PhoneStoreState> {
    return await this.answered(app, async (store, key) => await this.advance(app, store, key, signal))
  }

  /**
   * Take the person's key, after Apple accepted it for all the app's way asks of it; a key of another role reads the
   * account and may not register an app.
   * @param app - the app that needs it.
   * @param key - the key as entered.
   * @param signal - aborts the questions to Apple.
   * @returns where the app stands with the key, or what is wrong with it; a refused key is not stored.
   */
  async enter(app: StoreApp, key: AppStoreKey, signal: AbortSignal): Promise<PhoneStoreState> {
    const problem = appStoreKeyProblem(key)
    if (problem !== undefined) return { step: 'key', problem }
    return await this.answered(app, async (store) => {
      await store.app('app.aeven.none', signal)
      let told: PhoneStoreState
      try {
        told = await this.advance(app, store, key, signal)
      } catch (error) {
        // What stands in the way of the app is no fault of the key.
        if (error instanceof AppStoreError && !REFUSED.has(error.status)) await this.options.writeKey(key, app.user)
        throw error
      }
      await this.options.writeKey(key, app.user)
      return told
    }, key)
  }

  /** Register an app with Apple, and build and send it once its record is there. */
  private async advance(app: StoreApp, store: AppStore, key: AppStoreKey, signal: AbortSignal): Promise<PhoneStoreState> {
    const identifier = await ensureIdentifier(diskFiles(app.project.root), app.place)
    const team = await store.team(identifier, app.name, signal)
    const id = await store.app(identifier, signal)
    if (id === undefined) return { step: 'record', identifier }
    await store.testOwnBuilds(id, signal)
    const build = this.options.builds.start(app.project, app.name, { target: 'ios', team, key })
    return typeof build === 'string' ? { step: 'failed', detail: '' } : { step: 'building' }
  }

  private store(key: AppStoreKey): AppStore {
    return new AppStore(key, { origin: this.options.origin, timeoutMs: this.options.timeoutMs })
  }

  /** Ask with the person's key, the stored one unless it is given, once nothing on this computer stands in the way. */
  private async answered(
    app: StoreApp, ask: (store: AppStore, key: AppStoreKey) => Promise<PhoneStoreState>, given?: AppStoreKey,
  ): Promise<PhoneStoreState> {
    const tools = await this.options.tools()
    if (tools !== 'ready') return { step: tools }
    const key = given ?? await this.options.readKey(app.user)
    if (key === undefined) return { step: 'key' }
    try {
      return await ask(this.store(key), key)
    } catch (error) {
      if (!(error instanceof AppStoreError)) throw error
      return REFUSED.has(error.status) ? { step: 'key', problem: 'refused' } : { step: 'failed', detail: error.message }
    }
  }
}
