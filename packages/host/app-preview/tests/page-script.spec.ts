import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'
import { CHANNEL, pageScript } from '../src/pages.ts'

/**
 * A framed page loaded at an address, and what a click on a link with the given `href` does there; `routedTo` is the
 * address the page's router moved to before the click.
 */
function click(pathname: string, href: string, routedTo?: string) {
  const posted: Record<string, unknown>[] = []
  const listeners = new Map<string, (event: unknown) => void>()
  // Stands in for the DOM's Element, which the script tests a click's target against.
  const Element = function Element() {} as unknown as new () => object
  const origin = 'https://calm-otter-sings.aeven.test'
  const frame = { name: '' }
  const location = { pathname, search: '', hash: '', origin }
  runInNewContext(pageScript(), {
    window: frame,
    parent: { postMessage: (message: Record<string, unknown>) => { posted.push(message) } },
    location,
    history: { state: null, pushState: () => {}, replaceState: () => {} },
    sessionStorage: { removeItem: () => {} },
    CSSStyleSheet: class { replaceSync(): void {} },
    document: { adoptedStyleSheets: [], readyState: 'complete', baseURI: `${origin}${pathname}` },
    addEventListener: (type: string, listener: (event: unknown) => void) => { listeners.set(type, listener) },
    Element,
    URL,
  })
  if (routedTo !== undefined) location.pathname = routedTo
  const link = Object.assign(new Element(), {
    closest: () => link,
    hasAttribute: () => false,
    getAttribute: (name: string) => name === 'href' ? href : null,
  })
  let prevented = false
  listeners.get('click')?.({ defaultPrevented: false, button: 0, target: link, preventDefault: () => { prevented = true } })
  return { prevented, navigations: posted.filter(message => message[CHANNEL] === 'navigate').map(message => message.path) }
}

describe('a click on a link in a framed page', () => {
  it('leaves a link to a part of the page shown at its folder address to the browser', () => {
    expect(click('/', '/#shop')).toEqual({ prevented: false, navigations: [] })
    expect(click('/', '#shop')).toEqual({ prevented: false, navigations: [] })
    expect(click('/salon/', '/salon/index.html#prices')).toEqual({ prevented: false, navigations: [] })
  })

  it('hands a link to another page of the site to the app', () => {
    expect(click('/', '/about.html')).toEqual({ prevented: true, navigations: ['/about.html'] })
    expect(click('/index.html', '/docs/')).toEqual({ prevented: true, navigations: ['/docs/index.html'] })
  })

  it('leaves an app route that is no page file to the page', () => {
    expect(click('/', '/book')).toEqual({ prevented: false, navigations: [] })
  })

  it('leaves a client-routed app\'s link to its entry page to the app, wherever its router moved', () => {
    expect(click('/', '/#treatments', '/prices')).toEqual({ prevented: false, navigations: [] })
    expect(click('/prices', '/#treatments')).toEqual({ prevented: false, navigations: [] })
    expect(click('/prices', '/')).toEqual({ prevented: false, navigations: [] })
    expect(click('/prices', '/about.html')).toEqual({ prevented: true, navigations: ['/about.html'] })
    expect(click('/about.html', '/', '/about.html')).toEqual({ prevented: true, navigations: ['/index.html'] })
  })
})
