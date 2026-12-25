/**
 * Web boot kernel. It owns only the module system, Cordis loader, and a
 * framework-free boot page. The dynamic UI renderer receives the mount
 * point after every client entry activates.
 * @module @aeven/client-web/src/boot
 */
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import * as auth from '@aeven/client-ui-auth-aeven'
import type {
  BootManifest, ClientModuleCreateOptions, ClientModuleSystem, AvnWindow,
} from '@aeven/client-modules/client'
import type {} from '@aeven/client-ui-renderer/client'
import { BootPage } from './boot-page.ts'
import { startStaticModules } from './seed.ts'
import { STATE_LABELS } from './loader-status.ts'
import { fontsReady } from './fonts.ts'
import { hidePreloader, showPreloader } from './preloader.ts'
import { stashIncomingPrompt } from './incoming-prompt.ts'
import { showUpdatePopupOverScreens } from './update-popup.ts'
import { EARLY_READS } from './early-reads.ts'
import './base.css'

/** Browser operations replaced by jsdom tests: the module transport and the document load. */
export type BootSeams = Pick<ClientModuleCreateOptions, 'loadBundle'> & {
  /** Load the document again at its current address. */
  readonly reloadDocument?: () => void
}

/** A pass's session-end latch: the wait it holds, and what ends it. */
interface SessionEnd {
  readonly promise: Promise<void>
  /** Release the pass that is waiting for this session to end. */
  end(): void
}

/**
 * Build the latch a pass holds until its session ends.
 * @returns the wait, and the call that releases it.
 */
function sessionEndLatch(): SessionEnd {
  let end: () => void = () => {}
  const promise = new Promise<void>((resolve) => { end = resolve })
  return { promise, end }
}

/** Browser boot entry consumed by `apps/web`. */
export class AppWebEntry {
  private readonly container: HTMLElement
  private readonly seams: BootSeams | undefined
  private readonly page: BootPage
  private ctx: Context | undefined
  /** The document's module system, from the first application boot on. */
  private modules: ClientModuleSystem | undefined
  private manifest!: BootManifest
  /** The pass that owns the page, while it owns it. */
  private sessionEnd: SessionEnd | undefined
  /** The subscription that hears a session end. */
  private stopFollowingSession: (() => void) | undefined
  /** The app sign-in page, while it owns the page in place of the application. */
  private appAuthorize: auth.MountedAuthScreen | undefined

  /**
   * Draw the boot page; {@link run} starts the loader.
   * @param container - Application mount point.
   * @param seams - Optional module transport replacement.
   */
  constructor(container: HTMLElement, seams?: BootSeams) {
    this.container = container
    this.seams = seams
    this.page = new BootPage(container)
  }

  /**
   * Load and activate every client entry, then hand the mount point to the
   * UI renderer. Plugin failures remain visible on the boot page.
   *
   * The call resolves once the pass it started has settled. The document lives
   * on: a session that ends later disposes the plugin tree and runs the gate
   * again, so the reader reaches the sign-in screen without leaving the page
   * they are on. The session that follows starts in a new document.
   * @returns Resolves after application mount or failure rendering.
   */
  async run(): Promise<void> {
    // Before the gate: a sign-in screen rewrites the address, and a provider
    // redirect replaces the document, either of which would lose the fragment.
    stashIncomingPrompt()
    const { table: staticModules, rendering: renderingReady } = startStaticModules()
    const facesReady = fontsReady()
    this.stopFollowingSession = auth.onSessionEnded(() => { this.sessionEnd?.end() })
    await this.enterOnce(staticModules, renderingReady, facesReady)
    void this.followSessionEnds(staticModules, renderingReady, facesReady)
  }

  /**
   * Run the gate again for every session that ends, while the document lives.
   *
   * A pass that failed leaves no latch, which ends the following: the failure
   * stays on the page and there is nothing left to present over it.
   * @param staticModules - the platform module table the entries import.
   * @param renderingReady - the eagerly requested rendering primitives.
   * @param facesReady - the web fonts the first paint waits for.
   */
  private async followSessionEnds(
    staticModules: Record<string, unknown>,
    renderingReady: ReturnType<typeof startStaticModules>['rendering'],
    facesReady: Promise<unknown>,
  ): Promise<void> {
    while (await this.nextSessionEnd()) await this.enterOnce(staticModules, renderingReady, facesReady)
  }

  /**
   * Run the gate once and, if a session exists, boot the application.
   *
   * A document boots the application once: its module system cannot be created
   * again, and its plugin modules may hold what they read for the account that
   * left. A later pass that finds a session loads the document again instead,
   * under the cover.
   *
   * A pass ends when the session it presented ends, which the caller decides by
   * awaiting {@link nextSessionEnd}; every pass after the first therefore starts
   * at the gate again, on the container the previous pass's tree released.
   * @param staticModules - the platform module table the entries import.
   * @param renderingReady - the eagerly requested rendering primitives.
   * @param facesReady - the web fonts the first paint waits for.
   */
  private async enterOnce(
    staticModules: Record<string, unknown>,
    renderingReady: ReturnType<typeof startStaticModules>['rendering'],
    facesReady: Promise<unknown>,
  ): Promise<void> {
    this.sessionEnd = sessionEndLatch()
    try {
      // Boot-readiness gate: whichever bootstrap applies the injection table
      // settles this deferred once every row has taken effect — the served
      // index resolves it in the rendered tail, so the await returns on the
      // next microtask; an asynchronous bootstrap resolves it after its last
      // row, or rejects it into the failure rendering below. An absent global
      // means no bootstrap owns the document and there is nothing to wait for.
      await (globalThis as { __AVN_BOOT_READY__?: { promise: Promise<void> } }).__AVN_BOOT_READY__?.promise
      const win = globalThis as AvnWindow
      const moduleLoader = win.__ModuleLoader__
      if (moduleLoader === undefined) {
        throw new Error('web boot: window.__ModuleLoader__ bootstrap facade is missing')
      }
      // A pre-injected transport (the worker preview page) owns bundle bytes;
      // its loadBundle is the default and explicit seams still win. The global
      // is `ClientTransportHooks`, owned by @aeven/client-connection;
      // this structural slice reads one optional member without adding a
      // package edge.
      const transport = (globalThis as {
        __AVN_TRANSPORT__?: { loadBundle?: ClientModuleCreateOptions['loadBundle'] }
      }).__AVN_TRANSPORT__
      // Authentication runs here, before the plugin graph, so no client entry
      // ever sees an unauthenticated context — a plugin cannot be asked to
      // check, because by the time it could, it would already be running. It
      // waits the reader out rather than abandoning the boot: a session
      // established on a screen boots this document, where a document load
      // would restart the whole kernel to arrive at the same place.
      // Returns once a session exists. The gate restores the cover itself the
      // moment a screen settles — before the session re-read and the boot that
      // follow it — so the wait is covered from the point the reader commits,
      // not from the end of another round trip.
      const signedIn = await this.gateOnAuthentication()
      // An app site's sign-in page answers in place of the application and leaves for the app; it needs an
      // Aeven session, so a deployment without an Aeven authority boots the application as for any other path.
      if (signedIn && auth.isAppAuthorizeRoute(window.location.pathname)) {
        this.page.dispose()
        this.appAuthorize = auth.mountAppAuthorizeScreen(this.container, () => { hidePreloader() })
        return
      }

      if (this.modules !== undefined) {
        // Without a screen before it, as when another tab signed in as another account, the pass has no cover yet.
        await showPreloader(false)
        this.reloadDocument()
        return
      }

      const rendering = await renderingReady
      if ('error' in rendering) throw rendering.error
      Object.assign(staticModules, rendering.modules)
      // ClientModuleSystem snapshots staticModules into its seed Map. Create it
      // only after the eager rendering request has completed so every plugin
      // bundle sees the complete platform table during evaluation.
      const loadBundle = this.seams?.loadBundle ?? transport?.loadBundle
      const modules = moduleLoader.create({
        boot: win.__AVN_BOOT__,
        staticModules,
        ...loadBundle === undefined ? {} : { loadBundle },
      })
      this.modules = modules
      this.manifest = modules.manifest
      const prefetching = this.prefetchImmediateTier(modules)
      const ctx = new Context()
      this.ctx = ctx
      await this.runPluginBoot(ctx, modules, prefetching)
      await facesReady
      await this.mountApp(ctx)
      await this.awaitInitialShellData(ctx)
      hidePreloader()
    } catch (reason) {
      console.error(reason)
      // Cut the fade: the preloader is opaque and would otherwise cover the
      // failure report for its whole duration.
      hidePreloader(false)
      this.page.fail(reason instanceof Error ? reason.message : String(reason))
      // A failed pass is not one to wait on: the failure stays on the page.
      this.sessionEnd = undefined
    } finally {
      // The answers to requests the page sent before this code loaded serve its first data only: a call made after
      // the page has drawn is sent then.
      (globalThis as { __AVN_TRANSPORT__?: { early?: auth.EarlyAnswers } }).__AVN_TRANSPORT__?.early?.close()
    }
  }

  /** Load the document again at the address the reader is on. */
  private reloadDocument(): void {
    if (this.seams?.reloadDocument === undefined) window.location.reload()
    else this.seams.reloadDocument()
  }

  /**
   * Wait for the pass that owns the page to lose its session.
   * @returns true when a session ended and the gate is to run again.
   */
  private async nextSessionEnd(): Promise<boolean> {
    const end = this.sessionEnd
    if (end === undefined) return false
    await end.promise
    await this.leavePage()
    return true
  }

  /**
   * Release the running application, so the next pass owns a free container.
   *
   * Disposing the tree runs every effect's disposer, which is what takes the
   * mounted renderer off the page; the boot page keeps its own disposal.
   */
  private async leavePage(): Promise<void> {
    const ctx = this.ctx
    this.ctx = undefined
    this.appAuthorize?.unmount()
    this.appAuthorize = undefined
    if (ctx !== undefined) await ctx.fiber.dispose()
  }

  /**
   * Present the authentication surface until a session exists, and the naming
   * step when the reader Aeven restored has no name yet.
   *
   * The screens and the session they restore belong to whichever authority the
   * deployment configured; a harness with none configured reports `disabled`
   * and boots as it always has. Each screen settles once the reader has left it,
   * and the gate re-reads the session rather than trusting that the reader is
   * done — a session without a name lands on the step rather than the
   * application.
   *
   * The cover fades back in the moment a screen settles, over that screen and its
   * busy button, and the screen is removed once the cover is opaque: everything
   * after it — the session re-read, the plugin graph, the first shell data —
   * then happens behind an opaque cover instead of in front of a reader.
   * @returns true once an Aeven session exists, false when the deployment configured no Aeven authority.
   */
  private async gateOnAuthentication(): Promise<boolean> {
    // A session that ends while a screen is up stops that screen's wait: the
    // loop re-reads the session, finds none, and mounts the sign-in screen.
    const ended = this.sessionEnd?.promise ?? new Promise<void>(() => {})
    // The Desktop menu's Check for Updates… reaches this popup while a screen owns the page; the application's own
    // update entry takes over once the graph boots, so the popup comes off whichever way the gate returns.
    let removeUpdatePopup: (() => void) | undefined
    try {
      return await this.presentScreens(ended, () => { removeUpdatePopup ??= showUpdatePopupOverScreens() })
    } finally {
      removeUpdatePopup?.()
    }
  }

  /**
   * The gate's loop: re-read the session, and present the screen it calls for until one exists.
   * @param ended - settles when the pass's session ends while a screen is up.
   * @param onScreen - called each time a screen takes the page.
   * @returns true once an Aeven session exists, false when the deployment configured no Aeven authority.
   */
  private async presentScreens(ended: Promise<void>, onScreen: () => void): Promise<boolean> {
    for (;;) {
      const result = await auth.restoreSession()
      if (result.state === 'disabled') return false
      if (result.state === 'authenticated') {
        // Before the graph boots: the connection builds its caller once, from
        // whatever the transport hook holds at that moment.
        // A sign-in to an app reaches no Host, which would otherwise take its account for the browser's.
        if (auth.appSignInRunning()) auth.holdSession()
        else auth.installAuthenticatedTransport(EARLY_READS)
        // The reader is where the sign-in returns them, so an invitation is not kept for the next sign-in.
        auth.settleInvitationReturn()
        return true
      }
      // Read under the cover, so the sign-in screen names the invitation from its first paint.
      const invitation = result.state === 'unauthenticated' ? await auth.loadSignInInvitation(window.location.pathname) : undefined
      // A screen is the page now, so the boot's cover comes off it.
      hidePreloader()
      // Whatever was rendered into the mount point has to let go of it before
      // the next screen — or the application — renders there.
      this.page.dispose()
      onScreen()
      if (result.state === 'pendingDeletion') {
        // Every Aeven API but the account routes refuses this account, so the application cannot run; the screen
        // settles once the reader restores it or signs out, and the next pass reads which.
        const step = auth.mountRestoreScreen(this.container, result.purgeAt)
        await Promise.race([step.authenticated, ended])
        await showPreloader()
        step.unmount()
      } else if (result.state === 'unnamed') {
        // The name is what the account menu and every session that follows call
        // the reader by, and the API holds none for them yet: the step stands
        // between them and the application, as it does in the Aeven client.
        const step = auth.mountNameScreen(this.container, window.location.pathname + window.location.search)
        await Promise.race([step.authenticated, ended])
        await showPreloader()
        step.unmount()
      } else {
        const pathname = window.location.pathname
        // A provider sign-in raises the cover from the press on, and lowers it
        // when the reader comes back without finishing.
        const cover = { show: () => { void showPreloader() }, hide: () => { hidePreloader() } }
        // An address that is not itself an authentication screen is remembered,
        // so signing in returns the reader to what they asked for.
        let screen = auth.mountAuthScreen(this.container, pathname, cover)
        if (screen === undefined) {
          auth.requireSignIn(pathname + window.location.search, invitation?.registered === false)
          screen = auth.mountAuthScreen(this.container, window.location.pathname, cover)
        }
        if (screen === undefined) throw new Error('web boot: no authentication screen owns the page')
        const exit = await Promise.race([screen.authenticated, ended.then(() => 'here' as const)])
        // The reader has committed and the button still shows its progress: the
        // cover fades in over that screen, which comes off only once the cover
        // is opaque, so the page never shows empty between the two. A reader
        // returning from another window is not watching this one, and finds the
        // cover already up rather than this screen fading out under it.
        await showPreloader(exit === 'here')
        screen.unmount()
      }
    }
  }

  /** Dispose the client plugin tree and whichever page owns the mount point. */
  async dispose(): Promise<void> {
    // Nothing left to present over: the following loop stops at this pass.
    this.sessionEnd = undefined
    this.stopFollowingSession?.()
    this.stopFollowingSession = undefined
    await this.leavePage()
    this.page.dispose()
  }

  /**
   * Hold the static preloader until the first sidebar lists and selected
   * conversation history have arrived. Compositions without `uiWorkspace`
   * reveal immediately after mount.
   * @param ctx - Boot context after plugin activation.
   */
  private async awaitInitialShellData(ctx: Context): Promise<void> {
    // Read structurally through a locally typed view of `get`: this package
    // declares no dependencies, so the providing plugin's Context declaration
    // is not in scope to key the lookup by name.
    const source = ctx as unknown as {
      get(name: 'uiWorkspace'): { whenInitialDataReady?: () => Promise<void> } | undefined
    }
    await source.get('uiWorkspace')?.whenInitialDataReady?.()
    await afterPaint()
  }


  /** Mount through a dependency fiber so replacing uiRenderer remounts the application. */
  private async mountApp(ctx: Context): Promise<void> {
    const mounted = ctx.inject(['uiRenderer'], (scope) => {
      scope.effect(() => scope.uiRenderer.mount(this.container), 'web boot: application mount')
    })
    await mounted
  }

  /** Prefetch stage-one bundles and their dynamic requests before concurrent plugin imports. */
  private async prefetchImmediateTier(modules: ClientModuleSystem): Promise<void> {
    await Promise.all(this.manifest.plugins
      .filter(row => row.immediately)
      .map(row => modules.prefetch(row.id).catch((_prefetchError: unknown) => {
        // Prefetch only starts transport early; the Loader import retries and reports this bundle failure.
      })))
  }

  /** Mount the Loader, create all graph entries, await quiescence, and audit activation. */
  private async runPluginBoot(ctx: Context, modules: ClientModuleSystem, prefetching: Promise<void>): Promise<void> {
    await ctx.plugin(Loader)
    const loader = ctx.loader
    loader.internal = modules as never

    ctx.on('internal/status', (fiber) => {
      const entry = fiber.entry
      if (entry === undefined || entry.fiber === undefined) return
      this.page.setState(entry.options.name, STATE_LABELS[entry.fiber.state])
    })

    const rows = this.manifest.plugins.map(row => row.id)
    this.page.setTotal(rows.length)
    await prefetching
    await Promise.all(rows.map(async (name) => {
      this.page.setState(name, 'loading')
      const id = await loader.create({ name })
      if (loader.resolve(id).fiber === undefined) this.page.setState(name, 'failed')
    }))

    await loader.await()
    this.assertEntriesActive(ctx)
  }

  /** Reject entries that failed import/apply or still wait on missing services. */
  private assertEntriesActive(ctx: Context): void {
    const failures: string[] = []
    for (const entry of ctx.loader.entries()) {
      const name = entry.options.name
      if (entry.fiber === undefined) {
        failures.push(`${name}: import failed (see console for the import error)`)
        continue
      }
      const state = STATE_LABELS[entry.fiber.state]
      if (state === 'active') continue
      if (state === 'pending') {
        const missing = Object.keys(entry.fiber.inject).filter(service => ctx.get(service) === undefined)
        failures.push(`${name}: pending (waiting for service${missing.length === 1 ? '' : 's'}: ${missing.join(', ') || 'unknown'})`)
      } else {
        failures.push(`${name}: ${state}`)
      }
    }
    if (failures.length > 0) {
      throw new Error(`web boot: ${String(failures.length)} entr${failures.length === 1 ? 'y' : 'ies'} did not activate\n${failures.join('\n')}`)
    }
  }
}

/** Yield one macrotask so the mounted shell can commit the arrived data. */
function afterPaint(): Promise<void> {
  return new Promise((resolve) => { setTimeout(resolve, 0) })
}
