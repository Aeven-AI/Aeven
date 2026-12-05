/**
 * The page's credentialed Host fetch.
 * @module
 */

/**
 * Call the Host under the page's own credential, the way attachment uploads do.
 * @param input - Host route URL.
 * @param init - request options.
 * @returns the Host's response.
 */
export function hostFetch(input: URL, init: RequestInit = {}): Promise<Response> {
  const transport = (window as Window & {
    __AVN_TRANSPORT__?: { fetch(input: URL, init: RequestInit): Promise<Response> }
  }).__AVN_TRANSPORT__
  return transport === undefined ? globalThis.fetch(input, init) : transport.fetch(input, init)
}
