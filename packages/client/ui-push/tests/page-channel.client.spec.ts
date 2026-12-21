// @vitest-environment jsdom
/**
 * Which pages notifications can reach: on an iPhone or iPad only a Home Screen web app, never a Safari tab or the
 * overlay a Home Screen web app shows another site in, where every permission request is refused.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { pageChannel } from '../src/client/device.ts'

/**
 * Describe the device the page runs on.
 * @param standalone - Safari's `navigator.standalone`, absent outside iOS and iPadOS.
 * @param touchPoints - `navigator.maxTouchPoints`.
 */
function device(standalone: boolean | undefined, touchPoints: number): void {
  if (standalone === undefined) Reflect.deleteProperty(navigator, 'standalone')
  else Object.defineProperty(navigator, 'standalone', { configurable: true, value: standalone })
  Object.defineProperty(navigator, 'maxTouchPoints', { configurable: true, value: touchPoints })
}

beforeEach(() => {
  vi.stubGlobal('Notification', { permission: 'default' })
  vi.stubGlobal('PushManager', {})
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: new EventTarget() })
})

afterEach(() => {
  vi.unstubAllGlobals()
  Reflect.deleteProperty(navigator, 'standalone')
  Reflect.deleteProperty(navigator, 'maxTouchPoints')
  Reflect.deleteProperty(navigator, 'serviceWorker')
})

describe('the notifications channel of a browser page', () => {
  it('is web push in an iPhone Home Screen web app', () => {
    device(true, 5)
    expect(pageChannel()).toBe('web')
  })

  it('is none on an iPhone page outside a Home Screen web app', () => {
    device(false, 5)
    expect(pageChannel()).toBeUndefined()
  })

  it('is web push in Safari on a Mac and in other browsers', () => {
    device(false, 0)
    expect(pageChannel()).toBe('web')
    device(undefined, 10)
    expect(pageChannel()).toBe('web')
  })
})
