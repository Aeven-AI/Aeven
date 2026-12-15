/** Which web browsers run the Recorder. */

/** The part of `navigator` that names the browser: User-Agent Client Hints, which only Chromium browsers expose. */
export interface BrowserBrands {
  readonly userAgentData?: {
    readonly mobile: boolean
    readonly brands: readonly { readonly brand: string }[]
  }
}

/**
 * Whether this browser records meetings: a desktop Chromium browser, such as Chrome or Edge, which shares a tab's
 * or screen's audio and runs the speaker labels on WebGPU. Firefox and Safari expose no client hints and
 * share no meeting audio.
 * @param navigator - the page's navigator.
 * @returns true in a desktop Chromium browser.
 */
export function recordsMeetings(navigator: BrowserBrands): boolean {
  const data = navigator.userAgentData
  return data !== undefined && !data.mobile && data.brands.some(({ brand }) => brand === 'Chromium')
}
