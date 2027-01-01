// @vitest-environment jsdom
import { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SlotRegistry } from '@aeven/client-ui-renderer/client'
import { stubSettingsScope } from '@aeven/client-test-runtime'
import { apply as applyLocale, inject as localeInject } from '@aeven/client-locale/client'
import type { AevenReader } from '@aeven/client-ui-auth-aeven'
import { apply, inject } from '../src/client/index.ts'
import { apply as applyNode } from '../src/index.ts'
import { en, NS, zh } from '../src/client/locales.ts'
import type { AccountMenuInjected } from '../src/client/AccountMenu.tsx'
import type { AccountSectionInjected } from '../src/client/AccountSection.tsx'

const Empty = () => null

interface Scope {
  __AVN_AEVEN_READER__?: AevenReader
}

const scope = globalThis as Scope

function utilityIds(ctx: Context): (string | undefined)[] {
  return ctx.slots.entries('shell.corner').map(entry => entry.options.id)
}

function injectedFace(ctx: Context): AccountMenuInjected {
  const entry = ctx.slots.entries('shell.corner')
    .find(e => e.options.id === 'aeven-account')
  return entry?.inject?.() as unknown as AccountMenuInjected
}

function sectionFace(ctx: Context): AccountSectionInjected {
  const entry = ctx.slots.entries('settings.section')
    .find(e => e.options.id === 'account')
  return entry?.inject?.() as unknown as AccountSectionInjected
}

async function baseContext(): Promise<Context> {
  const ctx = new Context()
  await ctx.plugin(SlotRegistry).await()
  ctx.provide('connection', { api: { settings: {} }, isLoopback: false } as never)
  ctx.provide('remote', { $on: () => () => {} } as never)
  ctx.provide('settingsScope', { bind: () => stubSettingsScope().scope } as never)
  await ctx.plugin({ inject: localeInject, apply: applyLocale }).await()
  return ctx
}

function declareSeats(ctx: Context): () => void {
  return ctx.slots.register({
    name: 'root',
    children: {
      'shell.corner': { kind: 'list', scope: 'root' },
      'settings.section': { kind: 'list', scope: 'root' },
    },
  } as never, Empty)
}

afterEach(() => {
  delete scope.__AVN_AEVEN_READER__
})

describe('ui-account-aeven browser half', () => {
  it('declares only the services used by registration', () => {
    expect(inject).toEqual(['slots', 'locale'])
  })

  it('keeps the node half empty, so the Loader can address the browser feature', () => {
    expect(() => { applyNode() }).not.toThrow()
  })

  it('ships key-identical dictionaries', () => {
    expect(Object.keys(en).sort()).toEqual(Object.keys(zh).sort())
    expect(NS).toBe('account.aeven')
  })

  it('waits for the navigation-band declaration and tears its entry down', async () => {
    const ctx = await baseContext()
    const fiber = ctx.plugin({ inject: [...inject], apply })
    await fiber.await()
    expect(utilityIds(ctx)).toEqual([])

    const utilities = declareSeats(ctx)
    expect(utilityIds(ctx)).toEqual(['aeven-account'])

    await fiber.dispose()
    expect(utilityIds(ctx)).toEqual([])
    utilities()
  })

  it('drives Notifications through the projectOffer Remote, once one is mounted', async () => {
    const ctx = await baseContext()
    await ctx.plugin({ inject: [...inject], apply }).await()
    declareSeats(ctx)
    const face = injectedFace(ctx)
    // Without the Remote this deployment has no notifications and the row is absent.
    expect(face.notifications()).toBeUndefined()

    const list = { items: [{ id: 'offer:a', kind: 'offer', at: 1, read: false, from: 'Sam', title: 'Plan', offerId: 'a', offerKind: 'copy', projectKind: null }], unread: 1 }
    const refused = (code: string) => ({ ok: true, value: { ok: false, error: { code } } })
    const remote = {
      notifications: vi.fn(async () => ({ ok: true, value: { ok: true, value: list } })),
      markRead: vi.fn(async () => ({ ok: false, error: { code: 'transport', message: 'gone' } })),
      accept: vi.fn()
        .mockResolvedValueOnce({ ok: true, value: { ok: true, value: { workspaceId: 'ws' } } })
        .mockResolvedValueOnce({ ok: true, value: { ok: true, value: { workspaceId: 'ws', sessionId: 'session-1' } } })
        .mockResolvedValueOnce(refused('locked'))
        .mockResolvedValueOnce(refused('waiting-for-sender'))
        .mockResolvedValueOnce(refused('database-limit'))
        .mockResolvedValueOnce(refused('unavailable'))
        .mockResolvedValueOnce({ ok: false, error: { code: 'transport', message: 'gone' } }),
      decline: vi.fn(async () => ({ ok: true, value: { ok: true, value: { declined: true } } })),
    }
    ctx.provide('remote.projectOffer', remote as never)
    const operations = face.notifications()
    // The same object on every render, so the menu's effects keyed on it run once.
    expect(face.notifications()).toBe(operations)
    await expect(operations?.list()).resolves.toEqual(list)
    await expect(operations?.markRead(['offer:a'])).resolves.toBeUndefined()
    expect(remote.markRead).toHaveBeenCalledWith({ ids: ['offer:a'] })
    const answers = []
    for (let i = 0; i < 7; i++) answers.push(await operations?.accept('a'))
    expect(answers).toEqual([
      {}, { sessionId: 'session-1' }, { failure: 'locked' }, { failure: 'waiting-for-sender' }, { failure: 'database-limit' },
      { failure: 'failed' }, { failure: 'failed' },
    ])
    expect(remote.accept).toHaveBeenCalledWith({ offerId: 'a' })
    await expect(operations?.decline('a')).resolves.toBeUndefined()
    expect(remote.decline).toHaveBeenCalledWith({ offerId: 'a' })
  })

  it('follows changes to the notifications through the reader\'s account socket', async () => {
    const listeners = new Set<() => void>()
    scope.__AVN_AEVEN_READER__ = {
      userId: 'u-6', signOut: () => Promise.resolve(), setDisplayName: () => Promise.reject(new Error('unused')), setLocale: () => Promise.reject(new Error('unused')), invitation: () => Promise.reject(new Error('unused')), pictureUrl: () => undefined, onLocale: () => () => {},
      onNotifications: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
      setImage: () => Promise.reject(new Error('unused')), removeImage: () => Promise.reject(new Error('unused')), mfa: () => Promise.resolve({ enabled: false }), cloud: () => Promise.reject(new Error('unused')), cloudResponse: () => Promise.reject(new Error('unused')), account: () => Promise.reject(new Error('unused')), safety: () => Promise.reject(new Error('unused')), installOffer: () => undefined, installApp: () => Promise.reject(new Error('unused')),
    }
    const ctx = await baseContext()
    await ctx.plugin({ inject: [...inject], apply }).await()
    declareSeats(ctx)
    ctx.provide('remote.projectOffer', { notifications: vi.fn(), markRead: vi.fn(), accept: vi.fn(), decline: vi.fn() } as never)
    const heard = vi.fn()
    const stop = injectedFace(ctx).notifications()?.follow(heard)
    for (const listener of listeners) listener()
    expect(heard).toHaveBeenCalledOnce()
    stop?.()
    expect(listeners.size).toBe(0)
  })

  it('reports no reader until the gate states one', async () => {
    const ctx = await baseContext()
    await ctx.plugin({ inject: [...inject], apply }).await()
    declareSeats(ctx)
    const face = injectedFace(ctx)
    expect(face.reader()).toBeUndefined()

    scope.__AVN_AEVEN_READER__ = {
      userId: 'u-1',
      displayName: 'Ollie',
      imageUrl: 'https://media.test/u-1.png',
      accountUrl: 'https://aeven.test/account/',
      signOut: () => Promise.resolve(),
      setDisplayName: () => Promise.reject(new Error('unused')),
      setLocale: () => Promise.reject(new Error('unused')),
      invitation: () => Promise.reject(new Error('unused')), pictureUrl: () => undefined,
      onLocale: () => () => {}, onNotifications: () => () => {},
      setImage: () => Promise.reject(new Error('unused')),
      removeImage: () => Promise.reject(new Error('unused')),
      mfa: () => Promise.resolve({ enabled: false }),
      cloud: () => Promise.reject(new Error('unused')), cloudResponse: () => Promise.reject(new Error('unused')), account: () => Promise.reject(new Error('unused')), safety: () => Promise.reject(new Error('unused')),
      installOffer: () => undefined,
      installApp: () => Promise.reject(new Error('unused')),
    }
    expect(face.reader()).toEqual({
      userId: 'u-1',
      displayName: 'Ollie',
      imageUrl: 'https://media.test/u-1.png',
    })
  })

  it('keeps account management inside the app even when a web client is configured', async () => {
    const ctx = await baseContext()
    scope.__AVN_AEVEN_READER__ = {
      userId: 'u-4',
      accountUrl: 'https://aeven.test/account/',
      signOut: () => Promise.resolve(),
      setDisplayName: () => Promise.reject(new Error('unused')),
      setLocale: () => Promise.reject(new Error('unused')),
      invitation: () => Promise.reject(new Error('unused')), pictureUrl: () => undefined,
      onLocale: () => () => {}, onNotifications: () => () => {},
      setImage: () => Promise.reject(new Error('unused')),
      removeImage: () => Promise.reject(new Error('unused')),
      mfa: () => Promise.resolve({ enabled: false }),
      cloud: () => Promise.reject(new Error('unused')), cloudResponse: () => Promise.reject(new Error('unused')), account: () => Promise.reject(new Error('unused')), safety: () => Promise.reject(new Error('unused')),
      installOffer: () => undefined,
      installApp: () => Promise.reject(new Error('unused')),
    }
    await ctx.plugin({ inject: [...inject], apply }).await()
    declareSeats(ctx)
    expect(sectionFace(ctx)).not.toHaveProperty('accountUrl')
  })

  it('leaves the Account page unlinked when the deployment names no web client', async () => {
    const ctx = await baseContext()
    scope.__AVN_AEVEN_READER__ = { userId: 'u-5', signOut: () => Promise.resolve(), setDisplayName: () => Promise.reject(new Error('unused')), setLocale: () => Promise.reject(new Error('unused')), invitation: () => Promise.reject(new Error('unused')), pictureUrl: () => undefined, onLocale: () => () => {}, onNotifications: () => () => {}, setImage: () => Promise.reject(new Error('unused')), removeImage: () => Promise.reject(new Error('unused')), mfa: () => Promise.resolve({ enabled: false }), cloud: () => Promise.reject(new Error('unused')), cloudResponse: () => Promise.reject(new Error('unused')), account: () => Promise.reject(new Error('unused')), safety: () => Promise.reject(new Error('unused')), installOffer: () => undefined, installApp: () => Promise.reject(new Error('unused')) }
    await ctx.plugin({ inject: [...inject], apply }).await()
    declareSeats(ctx)
    expect(sectionFace(ctx)).not.toHaveProperty('accountUrl')
  })

  it('carries only the facts the deployment stated', async () => {
    const ctx = await baseContext()
    await ctx.plugin({ inject: [...inject], apply }).await()
    declareSeats(ctx)
    scope.__AVN_AEVEN_READER__ = { userId: 'u-2', signOut: () => Promise.resolve(), setDisplayName: () => Promise.reject(new Error('unused')), setLocale: () => Promise.reject(new Error('unused')), invitation: () => Promise.reject(new Error('unused')), pictureUrl: () => undefined, onLocale: () => () => {}, onNotifications: () => () => {}, setImage: () => Promise.reject(new Error('unused')), removeImage: () => Promise.reject(new Error('unused')), mfa: () => Promise.resolve({ enabled: false }), cloud: () => Promise.reject(new Error('unused')), cloudResponse: () => Promise.reject(new Error('unused')), account: () => Promise.reject(new Error('unused')), safety: () => Promise.reject(new Error('unused')), installOffer: () => undefined, installApp: () => Promise.reject(new Error('unused')) }
    expect(injectedFace(ctx).reader()).toEqual({ userId: 'u-2' })
  })

  it('asks the settings shell to open, and names the section when it is given one', async () => {
    const ctx = await baseContext()
    await ctx.plugin({ inject: [...inject], apply }).await()
    declareSeats(ctx)
    const listener = vi.fn()
    ctx.on('settings/open', listener)
    injectedFace(ctx).openSettings()
    expect(listener).toHaveBeenCalledOnce()
    injectedFace(ctx).openSettings('account')
    expect(listener).toHaveBeenLastCalledWith('account')
  })

  it('signs out and reloads the page onto the gate', async () => {
    const assign = vi.fn()
    vi.stubGlobal('window', { location: { assign } })
    const signOut = vi.fn(() => Promise.resolve())
    const ctx = await baseContext()
    await ctx.plugin({ inject: [...inject], apply }).await()
    declareSeats(ctx)

    injectedFace(ctx).signOut()
    expect(signOut).not.toHaveBeenCalled()

    scope.__AVN_AEVEN_READER__ = { userId: 'u-3', signOut, setDisplayName: () => Promise.reject(new Error('unused')), setLocale: () => Promise.reject(new Error('unused')), invitation: () => Promise.reject(new Error('unused')), pictureUrl: () => undefined, onLocale: () => () => {}, onNotifications: () => () => {}, setImage: () => Promise.reject(new Error('unused')), removeImage: () => Promise.reject(new Error('unused')), mfa: () => Promise.resolve({ enabled: false }), cloud: () => Promise.reject(new Error('unused')), cloudResponse: () => Promise.reject(new Error('unused')), account: () => Promise.reject(new Error('unused')), safety: () => Promise.reject(new Error('unused')), installOffer: () => undefined, installApp: () => Promise.reject(new Error('unused')) }
    injectedFace(ctx).signOut()
    await Promise.resolve()
    await Promise.resolve()
    expect(signOut).toHaveBeenCalledOnce()
    expect(assign).toHaveBeenCalledWith('/')
    vi.unstubAllGlobals()
  })

  describe('the account language', () => {
    /** A reader for these cases, with the account's language and a listener seat. */
    function readerWith(locale: string | undefined): { follow: (locale: string) => void; stopped: () => boolean } {
      const state = { listener: undefined as ((locale: string) => void) | undefined, stopped: false }
      scope.__AVN_AEVEN_READER__ = {
        userId: 'u-7',
        ...locale === undefined ? {} : { locale },
        onLocale: (listener) => {
          state.listener = listener
          return () => { state.stopped = true }
        },
        onNotifications: () => () => {},
        signOut: () => Promise.resolve(),
        setDisplayName: () => Promise.reject(new Error('unused')),
        setLocale: () => Promise.reject(new Error('unused')),
        invitation: () => Promise.reject(new Error('unused')), pictureUrl: () => undefined,
        setImage: () => Promise.reject(new Error('unused')),
        removeImage: () => Promise.reject(new Error('unused')),
        mfa: () => Promise.resolve({ enabled: false }),
        cloud: () => Promise.reject(new Error('unused')), cloudResponse: () => Promise.reject(new Error('unused')), account: () => Promise.reject(new Error('unused')), safety: () => Promise.reject(new Error('unused')),
        installOffer: () => undefined,
        installApp: () => Promise.reject(new Error('unused')),
      }
      return {
        follow: (next) => { state.listener?.(next) },
        stopped: () => state.stopped,
      }
    }

    it('boots in the language the account reads in', async () => {
      readerWith('es')
      const ctx = await baseContext()
      await ctx.plugin({ inject: [...inject], apply }).await()

      expect(ctx.locale.getSnapshot().active).toBe('es')
    })

    it('follows a language the account socket reports, until the plugin is disposed', async () => {
      const reader = readerWith(undefined)
      const ctx = await baseContext()
      const fiber = ctx.plugin({ inject: [...inject], apply })
      await fiber.await()

      reader.follow('zh')
      expect(ctx.locale.getSnapshot().active).toBe('zh')

      // A language this app does not offer leaves the active one in place.
      reader.follow('fr')
      expect(ctx.locale.getSnapshot().active).toBe('zh')

      await fiber.dispose()
      expect(reader.stopped()).toBe(true)
    })
  })
})
