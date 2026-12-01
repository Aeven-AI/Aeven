/**
 * The HyperFrames film player that the chat's film card and the Files pane share: the page's credentialed Host
 * fetch, and the player element, created outside JSX, which has no type for the custom element. The caller imports
 * `@hyperframes/player` for its side effect, which registers the element.
 * @module
 */
import type { ClipMedia } from './video-playback.ts'

/** The HyperFrames player element, driven through the same members as a video element. */
export type FilmPlayerElement = HTMLElement & ClipMedia

/** The frame a film takes before its composition reports its own size. */
export const FILM_DEFAULT_RATIO = 16 / 9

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

/**
 * A player for one film. Its frame drops `allow-same-origin`, so the composition's scripts run in an opaque origin,
 * apart from the app.
 * @param html - the film's bundled page.
 * @param onReady - called when the composition loads, with its width over its height, or undefined when it reports
 * no size.
 * @returns the player, not yet attached.
 */
export function createFilmPlayer(html: string, onReady: (ratio: number | undefined) => void): FilmPlayerElement {
  const player = document.createElement('hyperframes-player') as FilmPlayerElement
  player.setAttribute('sandbox-origin', 'opaque')
  player.setAttribute('srcdoc', html)
  player.addEventListener('ready', (event) => {
    const detail = (event as CustomEvent<{ compositionWidth?: number; compositionHeight?: number }>).detail
    const width = detail.compositionWidth ?? 0
    const height = detail.compositionHeight ?? 0
    onReady(width > 0 && height > 0 ? width / height : undefined)
  })
  return player
}
