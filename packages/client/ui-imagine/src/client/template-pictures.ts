/**
 * Where a template gallery's pictures are fetched from.
 *
 * Every deployment's web assets hold each template's cover, its first picture. A deployment whose assets stop
 * there, such as the desktop application, names an origin holding the rest in the Host's `templatePicturesUrl`.
 */

/** What the Imagine Host half states in the served page; absent when it names no pictures origin. */
interface ImagineClientConfig {
  readonly templatePicturesUrl?: string
}

/**
 * The URL of one template picture.
 * @param path - the picture's path under the web assets, such as `slide-templates/<id>/slide-02.webp`.
 * @param index - the picture's zero-based position in its template.
 * @returns the absolute URL: the page's own assets for a cover or when no pictures origin is stated, otherwise that origin.
 */
export function templatePictureUrl(path: string, index: number): string {
  const origin = (globalThis as { __AVN_IMAGINE__?: ImagineClientConfig }).__AVN_IMAGINE__?.templatePicturesUrl
  return new URL(path, index === 0 || origin === undefined ? document.baseURI : `${origin}/`).href
}
