/**
 * The path pill shows a page from its site's folder, and a typed path names another page of the same site.
 */
import { describe, expect, it } from 'vitest'
import { loadedBySite, pageOf, siteOf, sitePath } from '../src/client/site-path.ts'

describe('the site path pill', () => {
  const site = siteOf('/Users/me/chats/shop/index.html')

  it('shows a page from the site folder', () => {
    expect(site).toBe('/Users/me/chats/shop')
    expect(sitePath(site, '/Users/me/chats/shop/index.html')).toBe('/index.html')
    expect(sitePath(site, '/Users/me/chats/shop/docs/a.html')).toBe('/docs/a.html')
    expect(sitePath('', 'about.html')).toBe('/about.html')
  })

  it('names another page of the site from a typed path', () => {
    expect(pageOf(site, '/about.html')).toBe('/Users/me/chats/shop/about.html')
    expect(pageOf(site, 'docs/a.html')).toBe('/Users/me/chats/shop/docs/a.html')
    expect(pageOf(site, '/docs/')).toBe('/Users/me/chats/shop/docs/index.html')
    expect(pageOf(site, '/')).toBe('/Users/me/chats/shop/index.html')
    expect(pageOf('site', '/about.html?x=1#top')).toBe('site/about.html')
  })

  it('names nothing for an empty path', () => {
    expect(pageOf(site, '   ')).toBeUndefined()
  })
})

describe('a file an open page may load', () => {
  it('is one of a kind pages load, inside the site folder', () => {
    expect(loadedBySite('/w/site/styles.css', '/w/site/')).toBe(true)
    expect(loadedBySite('/w/site/src/main.js', '/w/site')).toBe(true)
    expect(loadedBySite('/w/site/notes.md', '/w/site')).toBe(false)
    expect(loadedBySite('/w/site-two/styles.css', '/w/site')).toBe(false)
    expect(loadedBySite('/w/site/node_modules/three/three.js', '/w/site')).toBe(false)
    expect(loadedBySite('/w/site/.git/config.json', '/w/site')).toBe(false)
    expect(loadedBySite('/w/site/styles.css', null)).toBe(false)
  })
})
