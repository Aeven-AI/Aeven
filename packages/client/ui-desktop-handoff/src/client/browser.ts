/** Which web browsers run the Recorder. */

/** The part of `navigator` that names the browser: User-Agent Client Hints, which only Chromium browsers expose. */
export interface BrowserBrands {
  readonly userAgentData?: {
    readonly brands: readonly { readonly brand: string }[]
  }
}

/**
 * Whether this browser runs the Recorder: a Chromium browser, such as Chrome or Edge. On a computer it shares a
 * tab's or screen's audio and labels its speakers; on Android it records the microphone. Firefox and Safari, and
 * Chrome on iOS, which runs Safari's engine, expose no client hints.
 * @param navigator - the page's navigator.
 * @returns true in a Chromium browser.
 */
export function recordsMeetings(navigator: BrowserBrands): boolean {
  return navigator.userAgentData?.brands.some(({ brand }) => brand === 'Chromium') ?? false
}
