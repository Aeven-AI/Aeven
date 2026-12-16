/** `recordsMeetings`: which web browsers run the Recorder instead of offering the desktop app. */
import { expect, it } from 'vitest'
import { recordsMeetings } from '../src/client/browser.ts'

const brands = (...names: string[]) => names.map(brand => ({ brand }))

it('records in Chrome and Edge, which name Chromium among their brands, on a computer and on Android', () => {
  expect(recordsMeetings({ userAgentData: { brands: brands('Google Chrome', 'Chromium', 'Not A(Brand') } })).toBe(true)
  expect(recordsMeetings({ userAgentData: { brands: brands('Microsoft Edge', 'Chromium', 'Not A(Brand') } })).toBe(true)
})

it('offers the desktop app in Firefox, Safari and Chrome on iOS, which expose no client hints', () => {
  expect(recordsMeetings({})).toBe(false)
})

it('offers the desktop app in a browser whose brands name no Chromium', () => {
  expect(recordsMeetings({ userAgentData: { brands: brands('Not A(Brand') } })).toBe(false)
})
