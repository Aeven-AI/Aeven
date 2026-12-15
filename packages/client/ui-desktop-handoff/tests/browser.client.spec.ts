/** `recordsMeetings`: which web browsers run the Recorder instead of offering the desktop app. */
import { expect, it } from 'vitest'
import { recordsMeetings } from '../src/client/browser.ts'

const brands = (...names: string[]) => names.map(brand => ({ brand }))

it('records in desktop Chrome and Edge, which name Chromium among their brands', () => {
  expect(recordsMeetings({ userAgentData: { mobile: false, brands: brands('Google Chrome', 'Chromium', 'Not A(Brand') } })).toBe(true)
  expect(recordsMeetings({ userAgentData: { mobile: false, brands: brands('Microsoft Edge', 'Chromium', 'Not A(Brand') } })).toBe(true)
})

it('offers the desktop app in Firefox and Safari, which expose no client hints', () => {
  expect(recordsMeetings({})).toBe(false)
})

it('offers the desktop app on a phone, even in Chrome', () => {
  expect(recordsMeetings({ userAgentData: { mobile: true, brands: brands('Google Chrome', 'Chromium') } })).toBe(false)
})

it('offers the desktop app in a browser whose brands name no Chromium', () => {
  expect(recordsMeetings({ userAgentData: { mobile: false, brands: brands('Not A(Brand') } })).toBe(false)
})
