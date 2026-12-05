// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { stubSettingsScope, type StubSettingsScope } from '@aeven/client-test-runtime'
import type {
  ThemeSettings,
  ThemeSnapshot,
  ThemeTokenOverrides,
} from '@aeven/client-ui-theme/client'
import { ThemeRuntime } from '@aeven/client-ui-theme/client'
import { DEFAULT_FONT_SIZE, DEFAULT_MOBILE_FONT_SIZE, MOBILE_DEVICE_QUERY } from '../src/theme-settings.ts'

/** A media query list whose match the test flips, firing its change listeners. */
interface FakeMedia extends MediaQueryList {
  flip: (matches: boolean) => void
}

/**
 * Stub matchMedia so the mobile-device query matches as given and every other query does not.
 * @param mobile - whether the device starts out mobile.
 * @returns the mobile query list, which the test can flip.
 */
function stubMobile(mobile: boolean): FakeMedia {
  const listeners = new Set<() => void>()
  const state = { matches: mobile }
  const mobileMedia = {
    get matches() { return state.matches },
    addEventListener: (_type: string, listener: () => void) => { listeners.add(listener) },
    removeEventListener: (_type: string, listener: () => void) => { listeners.delete(listener) },
    flip: (matches: boolean) => {
      state.matches = matches
      for (const listener of listeners) listener()
    },
  } as unknown as FakeMedia
  const other = { matches: false, addEventListener: () => {}, removeEventListener: () => {} } as unknown as MediaQueryList
  vi.stubGlobal('matchMedia', vi.fn((query: string) => query === MOBILE_DEVICE_QUERY ? mobileMedia : other))
  return mobileMedia
}

const make = (host = stubSettingsScope<ThemeSettings>()): {
  ctx: Context
  theme: ThemeRuntime
  events: ThemeSnapshot[]
  host: StubSettingsScope<ThemeSettings>
} => {
  const ctx = new Context()
  const events: ThemeSnapshot[] = []
  ctx.on('theme/change', (snapshot) => { events.push(snapshot) })
  return { ctx, theme: new ThemeRuntime(ctx, host.scope), events, host }
}

describe('ThemeRuntime', () => {
  it('defaults to the system preference resolved against prefers-color-scheme', () => {
    const { theme } = make()
    const snapshot = theme.getTheme()
    expect(snapshot.preference).toBe('system')
    expect(snapshot.fontSize).toBe(DEFAULT_FONT_SIZE)
    // jsdom matchMedia is absent; system resolves to light.
    expect(snapshot.active.id).toBe('light')
    expect(snapshot.active.colorScheme).toBe('light')
    expect(snapshot.themes.map(t => t.id)).toEqual(['light', 'dark'])
  })

  it('seeds the initial font size from the boot-script body variable, ignoring junk', () => {
    // The Host boot script writes the durable size on body before any plugin
    // runs; the first snapshot must match it so activation never flashes the
    // default. The seeded size is deliberately not the default, or reading the
    // variable and ignoring it would look the same.
    document.body.style.setProperty('--avn-content-font-size', '14px')
    try {
      expect(make().theme.getTheme().fontSize).toBe(14)
      document.body.style.setProperty('--avn-content-font-size', '99px')
      expect(make().theme.getTheme().fontSize).toBe(DEFAULT_FONT_SIZE)
    } finally {
      document.body.style.removeProperty('--avn-content-font-size')
    }
  })

  it('setFontSize switches, writes through the scope, and republishes; same value is a no-op', () => {
    const { theme, events, host } = make()
    theme.setFontSize(17)
    expect(theme.getTheme().fontSize).toBe(17)
    expect(host.set).toHaveBeenCalledWith('fontSize', 17)
    expect(events).toHaveLength(1)
    theme.setFontSize(17)
    expect(events).toHaveLength(1)
    expect(host.set).toHaveBeenCalledOnce()
  })

  it('rejects out-of-range and fractional font sizes', () => {
    const { theme, events, host } = make()
    for (const px of [11, 25, 14.5, Number.NaN]) {
      expect(() => { theme.setFontSize(px) }).toThrow('outside 12..24')
    }
    expect(events).toHaveLength(0)
    expect(host.set).not.toHaveBeenCalled()
  })

  it('adopts a published Host font size without writing it back', () => {
    const { theme, events, host } = make()
    host.publish({ status: 'ready', value: { preference: 'system', fontSize: 12, mobileFontSize: 17 }, revision: 1, writable: true })
    expect(theme.getTheme().fontSize).toBe(12)
    expect(events).toHaveLength(1)
    expect(host.set).not.toHaveBeenCalled()
  })

  it('setTheme switches, writes through the scope, republishes, and keeps DOM untouched', () => {
    const { theme, events, host } = make()
    theme.setTheme('dark')
    expect(theme.getTheme().preference).toBe('dark')
    expect(theme.getTheme().active.colorScheme).toBe('dark')
    expect(host.set).toHaveBeenCalledWith('preference', 'dark')
    expect(events).toHaveLength(1)
    expect(events[0]).toBe(theme.getTheme())
    // The service never touches presentation state.
    expect(document.body.hasAttribute('data-ds-dark-theme')).toBe(false)
    // Same-value set is a no-op (no extra event).
    theme.setTheme('dark')
    expect(events).toHaveLength(1)
    expect(host.set).toHaveBeenCalledOnce()
  })

  it('adopts a published Host section without writing it back', () => {
    const { theme, events, host } = make()
    host.publish({ status: 'ready', value: { preference: 'dark', fontSize: 14, mobileFontSize: 17 }, revision: 1, writable: true })
    expect(theme.getTheme().preference).toBe('dark')
    expect(events).toHaveLength(1)
    expect(host.set).not.toHaveBeenCalled()
    host.publish({ value: { preference: 'dark', fontSize: 14, mobileFontSize: 17 }, revision: 2 })
    expect(events).toHaveLength(1)
  })

  it('adopts a section already standing at construction', () => {
    const host = stubSettingsScope<ThemeSettings>()
    host.publish({ status: 'ready', value: { preference: 'dark', fontSize: 14, mobileFontSize: 17 }, revision: 1, writable: true })
    const { theme } = make(host)
    expect(theme.getTheme().preference).toBe('dark')
  })

  it('throws on unknown setTheme ids, duplicate registration, and the system id', () => {
    const { theme } = make()
    expect(() => { theme.setTheme('sepia') }).toThrow('not registered')
    expect(() => theme.register({ id: 'light', colorScheme: 'light', tokens: {} })).toThrow('already registered')
    expect(() => theme.register({ id: 'system', colorScheme: 'light', tokens: {} })).toThrow('preference')
  })

  it('registered themes join the snapshot; disposing the active one resets to default', () => {
    const { theme, events, host } = make()
    const dispose = theme.register({ id: 'sepia', colorScheme: 'light', tokens: { '--dsw-alias-bg-base': 'red' } })
    expect(theme.getTheme().themes.map(t => t.id)).toEqual(['light', 'dark', 'sepia'])
    theme.setTheme('sepia')
    expect(theme.getTheme().active.tokens['--dsw-alias-bg-base']).toBe('red')
    dispose()
    expect(theme.getTheme().preference).toBe('system')
    expect(theme.getTheme().themes.map(t => t.id)).toEqual(['light', 'dark'])
    // Custom ids are in-process extension themes; only the built-in product
    // preferences cross the Host settings schema.
    expect(host.set).not.toHaveBeenCalled()
    // register + set + dispose = three publishes; disposer is idempotent.
    expect(events.length).toBe(3)
    dispose()
    expect(events.length).toBe(3)
  })

  it('disposing an inactive theme keeps the active preference', () => {
    const { theme } = make()
    const dispose = theme.register({ id: 'sepia', colorScheme: 'light', tokens: {} })
    theme.setTheme('dark')
    dispose()
    expect(theme.getTheme().preference).toBe('dark')
  })

  it('revision increases monotonically across every publish', () => {
    const { theme, events } = make()
    theme.setTheme('dark')
    theme.setTheme('light')
    const dispose = theme.register({ id: 'sepia', colorScheme: 'dark', tokens: {} })
    dispose()
    expect(events.map(e => e.revision)).toEqual([1, 2, 3, 4])
  })

  it('stacks reversible token overrides in call order and selects the active palette value', () => {
    const { theme } = make()
    const firstTokens: ThemeTokenOverrides = {
      '--shared': { light: 'first-light', dark: 'first-dark' },
      '--first': { light: 'first-only-light', dark: 'first-only-dark' },
    }
    const disposeFirst = theme.overrideTokens('first', firstTokens)
    firstTokens['--shared']!.light = 'mutated-after-call'
    const disposeSecond = theme.overrideTokens('second', {
      '--shared': { light: 'second-light', dark: 'second-dark' },
    })

    expect(theme.getTheme().active.tokens).toMatchObject({
      '--first': 'first-only-light',
      '--shared': 'second-light',
    })
    theme.setTheme('dark')
    expect(theme.getTheme().active.tokens).toMatchObject({
      '--first': 'first-only-dark',
      '--shared': 'second-dark',
    })

    disposeSecond()
    expect(theme.getTheme().active.tokens['--shared']).toBe('first-dark')
    disposeFirst()
    expect(theme.getTheme().active.tokens['--shared']).toBeUndefined()
  })

  it('replacing one source leaves its stale disposer harmless', () => {
    const { theme, events } = make()
    const stale = theme.overrideTokens('package', {
      '--old': { light: 'old-light', dark: 'old-dark' },
    })
    const current = theme.overrideTokens('package', {
      '--new': { light: 'new-light', dark: 'new-dark' },
    })
    stale()
    expect(theme.getTheme().active.tokens).toEqual({ '--new': 'new-light' })
    current()
    current()
    expect(theme.getTheme().active.tokens).toEqual({})
    expect(events).toHaveLength(3)
  })

  it('exports sorted built-in, registered, and override-only token descriptions as copies', () => {
    const { theme } = make()
    theme.register({
      id: 'custom',
      colorScheme: 'light',
      tokens: {
        '--dsw-alias-bg-base': 'duplicate-built-in',
        '--registered': 'registered',
      },
    })
    theme.overrideTokens('package', {
      '--registered': { light: 'duplicate-registered', dark: 'duplicate-registered' },
      semanticAccent: { light: 'pink', dark: 'red' },
    })

    const tokens = theme.exportInspectTokens()
    expect(tokens.map(token => token.name)).toEqual([...tokens.map(token => token.name)].sort())
    expect(tokens.find(token => token.name === '--registered')).toMatchObject({
      valueType: 'CSS value',
      cssVariable: '--registered',
    })
    const semantic = tokens.find(token => token.name === 'semanticAccent')
    expect(semantic).toMatchObject({ valueType: 'CSS value' })
    expect(semantic).not.toHaveProperty('cssVariable')
    expect(tokens.filter(token => token.name === '--dsw-alias-bg-base')).toHaveLength(1)

    tokens[0]!.description = 'caller mutation'
    expect(theme.exportInspectTokens()[0]!.description).not.toBe('caller mutation')
  })

  it('rejects every malformed token override value with a teaching error', () => {
    const { theme } = make()
    const override = (value: unknown): void => {
      theme.overrideTokens('package', { '--bad': value } as unknown as ThemeTokenOverrides)
    }
    expect(() => { override('red') }).toThrow(/bare string.*light.*dark/)
    for (const value of [1, null, {}, { light: 1, dark: 'dark' }, { light: 'light' }]) {
      expect(() => { override(value) }).toThrow(/must map to a \{ light, dark \} pair/)
    }
  })

  it('context dispose releases the scope subscription', async () => {
    const { ctx, host } = make()
    expect(host.listenerCount()).toBe(1)
    await ctx.fiber.dispose()
    expect(host.listenerCount()).toBe(0)
  })

  describe('prefers-color-scheme resolution (stubbed matchMedia)', () => {
    type Listener = () => void
    const stubMedia = (initialMatches: boolean) => {
      const listeners = new Set<Listener>()
      const media = {
        matches: initialMatches,
        addEventListener: (_: 'change', fn: Listener) => { listeners.add(fn) },
        removeEventListener: (_: 'change', fn: Listener) => { listeners.delete(fn) },
        flip() {
          this.matches = !this.matches
          for (const fn of listeners) fn()
        },
        listenerCount: () => listeners.size,
      }
      const other = { matches: false, addEventListener: () => {}, removeEventListener: () => {} }
      vi.stubGlobal('matchMedia', (query: string) => query === MOBILE_DEVICE_QUERY ? other : media)
      return media
    }

    afterEach(() => { vi.unstubAllGlobals() })

    it('system resolves against the media query and follows OS flips', () => {
      const media = stubMedia(true)
      const { theme, events } = make()
      expect(theme.getTheme().preference).toBe('system')
      expect(theme.getTheme().active.id).toBe('dark')
      media.flip()
      expect(theme.getTheme().active.id).toBe('light')
      expect(events).toHaveLength(1)
    })

    it('OS flips do not republish while a concrete preference is set', () => {
      const media = stubMedia(false)
      const { theme, events } = make()
      theme.setTheme('light')
      expect(events).toHaveLength(1)
      media.flip()
      expect(events).toHaveLength(1)
      expect(theme.getTheme().active.id).toBe('light')
    })

    it('context dispose releases the media listener', async () => {
      const media = stubMedia(false)
      const { ctx } = make()
      expect(media.listenerCount()).toBe(1)
      await ctx.fiber.dispose()
      expect(media.listenerCount()).toBe(0)
    })
  })
})

describe('ThemeRuntime mobile font size', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    document.body.style.removeProperty('--avn-content-font-size')
  })

  it('applies the regular size off mobile and the mobile size on a mobile device', () => {
    stubMobile(false)
    const desktop = make().theme.getTheme()
    expect(desktop.fontSize).toBe(DEFAULT_FONT_SIZE)
    expect(desktop.mobileFontSize).toBe(DEFAULT_MOBILE_FONT_SIZE)
    stubMobile(true)
    const mobile = make().theme.getTheme()
    expect(mobile.fontSize).toBe(DEFAULT_MOBILE_FONT_SIZE)
    expect(mobile.regularFontSize).toBe(DEFAULT_FONT_SIZE)
    // 17 → 15px, two steps under the applied body size.
    expect(mobile.secondaryFontSize).toBe(15)
  })

  it('seeds the painted boot-script size into the mobile slot on a mobile device', () => {
    stubMobile(true)
    document.body.style.setProperty('--avn-content-font-size', '20px')
    const snapshot = make().theme.getTheme()
    expect(snapshot.mobileFontSize).toBe(20)
    expect(snapshot.regularFontSize).toBe(DEFAULT_FONT_SIZE)
    expect(snapshot.fontSize).toBe(20)
  })

  it('setMobileFontSize writes its own field and changes only what a mobile device applies', () => {
    stubMobile(false)
    const { theme, events, host } = make()
    theme.setMobileFontSize(19)
    expect(host.set).toHaveBeenCalledWith('mobileFontSize', 19)
    expect(theme.getTheme().mobileFontSize).toBe(19)
    expect(theme.getTheme().fontSize).toBe(DEFAULT_FONT_SIZE)
    expect(events).toHaveLength(1)
    theme.setMobileFontSize(19)
    expect(events).toHaveLength(1)
    expect(() => { theme.setMobileFontSize(25) }).toThrow('outside 12..24')
  })

  it('republishes when the device starts or stops matching the mobile query', () => {
    const media = stubMobile(false)
    const { theme, events } = make()
    media.flip(true)
    expect(theme.getTheme().fontSize).toBe(DEFAULT_MOBILE_FONT_SIZE)
    expect(events).toHaveLength(1)
    media.flip(false)
    expect(theme.getTheme().fontSize).toBe(DEFAULT_FONT_SIZE)
    expect(events).toHaveLength(2)
    // Equal sizes leave the applied size unchanged, so a flip publishes nothing.
    theme.setMobileFontSize(DEFAULT_FONT_SIZE)
    media.flip(true)
    expect(events).toHaveLength(3)
  })

  it('adopts a published Host mobile size without writing it back', () => {
    stubMobile(true)
    const { theme, host } = make()
    host.publish({ status: 'ready', value: { preference: 'system', fontSize: 16, mobileFontSize: 21 }, revision: 1, writable: true })
    expect(theme.getTheme().fontSize).toBe(21)
    expect(host.set).not.toHaveBeenCalled()
  })
})
