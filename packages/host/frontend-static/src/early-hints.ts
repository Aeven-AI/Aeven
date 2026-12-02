/**
 * `Link` header for index responses, listing the shell's own content-hashed files so a CDN in front of the Host
 * can send them as 103 Early Hints while the index is still being rendered and fetched.
 * @module @aeven/host-frontend-static/early-hints
 */

/** Matches one opening `<script>` or `<link>` tag. */
const TAG = /<(script|link)\b([^>]*)>/gi

/** Matches one `name="value"` or bare `name` attribute. */
const ATTRIBUTE = /([a-z-]+)(?:\s*=\s*"([^"]*)")?/gi

/** Matches a dist-relative or root-relative URL under the content-hashed `assets/` directory. */
const HASHED_ASSET = /^\.?\/assets\/[^\s"<>]+$/

/**
 * Read a tag's attributes into a lower-cased map; a bare attribute maps to the empty string.
 * @param source - the text between the tag name and its closing `>`.
 * @returns the attribute map.
 */
function attributes(source: string): Map<string, string> {
  const map = new Map<string, string>()
  for (const [, name = '', value = ''] of source.matchAll(ATTRIBUTE)) map.set(name.toLowerCase(), value)
  return map
}

/**
 * The preload hint one tag asks for, or undefined when the tag loads nothing the shell needs before it runs.
 * @param tag - the tag name, `script` or `link`.
 * @param attrs - the tag's attributes.
 * @returns the `rel`/`as` parameters and the URL attribute that names the file.
 */
function hintFor(tag: string, attrs: Map<string, string>): { url: string | undefined; params: string } | undefined {
  if (tag === 'script') {
    return attrs.get('type') === 'module' ? { url: attrs.get('src'), params: 'rel=preload; as=script' } : undefined
  }
  const rel = attrs.get('rel')
  if (rel === 'modulepreload') return { url: attrs.get('href'), params: 'rel=preload; as=script' }
  if (rel === 'stylesheet') return { url: attrs.get('href'), params: 'rel=preload; as=style' }
  if (rel === 'preload' && (attrs.get('as') === 'style' || attrs.get('as') === 'font')) {
    const type = attrs.get('type')
    return { url: attrs.get('href'), params: `rel=preload; as=${attrs.get('as') ?? ''}${type === undefined ? '' : `; type=${type}`}` }
  }
  return undefined
}

/**
 * Build the `Link` header value for an index page: one `rel=preload` entry per module script, module preload,
 * stylesheet, and style or font preload whose URL lies under `assets/`. Each file is listed once, root-relative,
 * and keeps the tag's `crossorigin` so the hinted request matches the one the page makes. Plugin batches and
 * other URLs outside `assets/` are left out: their revisions change at every Host start, and a CDN replays the
 * header it cached from an earlier response.
 * @param html - the rendered index document.
 * @returns the header value, or undefined when the page names no such file.
 */
export function shellPreloadLink(html: string): string | undefined {
  const entries = new Map<string, string>()
  for (const [, tag = '', source = ''] of html.matchAll(TAG)) {
    const attrs = attributes(source)
    const hint = hintFor(tag.toLowerCase(), attrs)
    if (hint?.url === undefined || !HASHED_ASSET.test(hint.url)) continue
    const path = hint.url.startsWith('.') ? hint.url.slice(1) : hint.url
    if (entries.has(path)) continue
    entries.set(path, `<${path}>; ${hint.params}${attrs.has('crossorigin') ? '; crossorigin' : ''}`)
  }
  return entries.size === 0 ? undefined : [...entries.values()].join(', ')
}
