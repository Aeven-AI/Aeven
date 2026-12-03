/**
 * The rendered view of a workspace HTML file: the page's own document with every workspace-relative stylesheet,
 * script, image and media source inlined, so it renders whole inside a frame sandboxed with `allow-scripts` alone.
 * ES modules are inlined too: each workspace module the page reaches, through relative imports or through its
 * import map, becomes one `data:` URL under a generated import map, and every import of it names that map's key.
 *
 * That frame has an opaque origin, so the page can neither reach the app's storage, cookies or `parent`, nor
 * navigate the top window, and it could not authenticate a request for its own files either: this module reads
 * them through the app instead, as the explorer's image view does, and hands them to the page as text or `data:`
 * URLs. Remote (`https:`) references load as written. Files the page's scripts load while running (`fetch`,
 * `XMLHttpRequest`, or an image or media element's `src` set from script) cannot be found in the document ahead of time;
 * a script the page receives first sends each such request to the app over `postMessage`, and {@link serveFrameFiles}
 * answers it with the file's bytes.
 * @module
 */

// The asm.js build: synchronous, no WebAssembly, so it runs under the client's content policy.
import { parse as parseModule } from 'es-module-lexer/js'
import { randomUUID } from '@aeven/util-crypto'

/** Reads one workspace file's bytes for the page. */
export type AssetReader = (path: string, signal: AbortSignal) => Promise<Blob | undefined>

/** Inclusive byte cap on one inlined file; a larger one is left out of the page. */
const MAX_ASSET_BYTES = 8 * 1024 * 1024

/** Inclusive byte cap on everything one page inlines. */
const MAX_PAGE_BYTES = 32 * 1024 * 1024

/**
 * What the page may load. Its inlined files need inline styles, scripts and `data:` URLs; files its scripts load
 * while running arrive as `blob:` URLs; remote files load over HTTPS. The frame's sandbox, not this policy, keeps
 * the page away from the app.
 */
const PREVIEW_POLICY = [
  "default-src 'none'",
  "script-src 'unsafe-inline' 'unsafe-eval' data: blob: https:",
  "style-src 'unsafe-inline' data: https:",
  'img-src data: blob: https:',
  'media-src data: blob: https:',
  'font-src data: https:',
  'connect-src blob: https:',
].join('; ')

/** Message field that marks a runtime file request or answer between a preview frame and the app. */
const FILE_CHANNEL = 'avnWorkspaceFile'

/**
 * Origin of the addresses a preview page and its inlined modules see as their own: a reserved name (RFC 2606) that
 * never resolves, so an address the bridge does not intercept fails instead of reaching a server. The address path is
 * the file's workspace path, so a relative URL resolved against it names the file it would on disk.
 */
const WORKSPACE_ORIGIN = 'https://workspace.invalid'

/**
 * The address a workspace file has inside a preview page.
 * @param path - the file's workspace path, workspace-relative or absolute.
 * @returns the address under {@link WORKSPACE_ORIGIN}.
 */
function workspaceAddress(path: string): string {
  return `${WORKSPACE_ORIGIN}/${path.split('/').filter(part => part !== '').map(encodeURIComponent).join('/')}`
}

/**
 * The script a preview page runs before its own: it routes the page's runtime requests for workspace files to the
 * app. A relative request, and one the page already resolved against its base URL, which {@link previewDocument} sets to
 * the page's {@link workspaceAddress}, name the file they would on disk; a request resolved against another http(s)
 * base of the same origin maps back the same way; a rooted one (`/x`) keeps the meaning static references give it.
 * Anything else loads as written.
 * @param token - the value every request carries, so only the document this module built is answered.
 * @param path - the page's workspace path.
 * @returns the script's text.
 */
function fileBridgeScript(token: string, path: string): string {
  return `(() => {
  const KEY = ${JSON.stringify(FILE_CHANNEL)}, TOKEN = ${JSON.stringify(token)};
  const ROOT = ${JSON.stringify(WORKSPACE_ORIGIN)}, PAGE = ${JSON.stringify(workspaceAddress(path))};
  const pending = new Map();
  let next = 0;
  addEventListener('message', (event) => {
    const data = event.data;
    if (event.source !== parent || data === null || typeof data !== 'object' || data[KEY] !== TOKEN) return;
    const settle = pending.get(data.id);
    if (settle === undefined) return;
    pending.delete(data.id);
    settle(data.body instanceof Blob ? data.body : undefined);
  });
  const base = document.baseURI.replace(/[?#].*$/, '');
  const folder = base.slice(0, base.lastIndexOf('/') + 1);
  let origin = 'null';
  try { origin = new URL(base).origin; } catch (error) { /* An opaque base: only relative requests are local. */ }
  const scheme = /^[a-z][a-z0-9+.-]*:/i;
  // The file a request names: { path } for a full workspace path, { reference } for a rooted reference.
  const local = (value) => {
    const text = String(value).trim();
    if (text === '' || text.startsWith('#')) return undefined;
    if (text.startsWith('/') && !text.startsWith('//')) return { reference: text };
    let url;
    try { url = new URL(text, scheme.test(text) || text.startsWith('//') ? base : PAGE); } catch (error) { return undefined; }
    if (url.origin !== ROOT) {
      if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.origin !== origin) return undefined;
      if (!url.href.startsWith(folder)) return { reference: url.pathname };
      url = new URL(url.href.slice(folder.length), PAGE);
    }
    try { return { path: decodeURIComponent(url.pathname) }; } catch (error) { return undefined; }
  };
  const file = (request) => new Promise((resolve) => {
    const id = ++next;
    pending.set(id, resolve);
    parent.postMessage({ [KEY]: TOKEN, id, ...request }, '*');
  });

  const nativeFetch = window.fetch.bind(window);
  window.fetch = (input, init) => {
    const request = input instanceof Request ? input : undefined;
    const method = String((init && init.method) || (request ? request.method : 'GET')).toUpperCase();
    const target = method === 'GET' || method === 'HEAD' ? local(request ? request.url : input) : undefined;
    if (target === undefined) return nativeFetch(input, init);
    return file(target).then((body) => body === undefined
      ? new Response(null, { status: 404, statusText: 'Not Found' })
      : new Response(method === 'HEAD' ? null : body, { status: 200, headers: { 'Content-Type': body.type || 'application/octet-stream', 'Content-Length': String(body.size) } }));
  };

  const xhr = XMLHttpRequest.prototype;
  const open = xhr.open, send = xhr.send, setHeader = xhr.setRequestHeader;
  const held = new WeakMap();
  // A synchronous request cannot wait for the app, so it loads as written.
  xhr.open = function (method, url, ...rest) {
    const request = String(method).toUpperCase() === 'GET' && rest[0] !== false ? local(url) : undefined;
    if (request === undefined) { held.delete(this); return open.call(this, method, url, ...rest); }
    held.set(this, { request, rest, headers: [] });
  };
  xhr.setRequestHeader = function (name, value) {
    const state = held.get(this);
    if (state === undefined) return setHeader.call(this, name, value);
    state.headers.push([name, value]);
  };
  xhr.send = function (body) {
    const state = held.get(this);
    if (state === undefined) return send.call(this, body);
    held.delete(this);
    file(state.request).then((blob) => {
      const url = URL.createObjectURL(blob === undefined ? new Blob() : blob);
      // A missing file is a revoked URL, which fails as a network error does.
      if (blob === undefined) URL.revokeObjectURL(url);
      else this.addEventListener('loadend', () => { URL.revokeObjectURL(url); }, { once: true });
      open.call(this, 'GET', url, ...state.rest);
      for (const [name, value] of state.headers) setHeader.call(this, name, value);
      send.call(this);
    });
  };

  // An element's src set from script, as a property or an attribute; the last value set wins.
  const latest = new WeakMap();
  const sourced = [HTMLImageElement, HTMLMediaElement, HTMLSourceElement, HTMLScriptElement];
  for (const kind of sourced) {
    const descriptor = Object.getOwnPropertyDescriptor(kind.prototype, 'src');
    if (descriptor === undefined || descriptor.set === undefined) continue;
    Object.defineProperty(kind.prototype, 'src', { ...descriptor, set(value) {
      latest.set(this, value);
      const request = local(value);
      if (request === undefined) return descriptor.set.call(this, value);
      file(request).then((blob) => {
        if (latest.get(this) !== value) return;
        descriptor.set.call(this, blob === undefined ? 'data:,' : URL.createObjectURL(blob));
      });
    } });
  }
  const setAttribute = Element.prototype.setAttribute;
  Element.prototype.setAttribute = function (name, value) {
    if (String(name).toLowerCase() === 'src' && sourced.some((kind) => this instanceof kind)) { this.src = value; return; }
    return setAttribute.call(this, name, value);
  };

  // A link to another page of the site opens that page in the pane: the app is asked to open the file, since the
  // frame cannot navigate to it. Links elsewhere, and to files that are not pages, behave as written.
  addEventListener('click', (event) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
    if (link === null) return;
    const href = link.getAttribute('href');
    const target = href === null ? undefined : local(href.replace(/[?#].*$/, '').replace(/\\/$/, '/index.html'));
    const named = target === undefined ? '' : (target.path ?? target.reference ?? '');
    if (!/\\.html?$/i.test(named)) return;
    event.preventDefault();
    parent.postMessage({ [KEY]: TOKEN, navigate: target }, '*');
  }, true);
})();`
}

/**
 * Answer the runtime file requests of the page {@link previewDocument} built for one frame, until `signal` aborts.
 * A request names either a full workspace path, from an address under {@link WORKSPACE_ORIGIN}, or a rooted
 * reference, which resolves as the page's static references do; the app reads the file under its own access rules.
 * @param frame - the frame rendering the page.
 * @param path - the page's workspace path.
 * @param read - reads one workspace file's bytes.
 * @param token - the token the page was built with.
 * @param signal - stops answering, and drops answers still being read, when the page goes away.
 * @param onNavigate - opens another page of the site that a link in the page names, by its workspace path.
 */
export function serveFrameFiles(
  frame: HTMLIFrameElement, path: string, read: AssetReader, token: string, signal: AbortSignal,
  onNavigate?: (path: string) => void,
): void {
  const folder = folderOf(path)
  const absolute = path.startsWith('/')
  // An address path is rooted at the workspace for a workspace page, and at the disk for a page outside it.
  const fileOf = (named: unknown, reference: unknown): string | undefined => typeof named === 'string' && named.startsWith('/')
    ? (absolute ? named : named.slice(1)) || undefined
    : typeof reference === 'string' && isWorkspaceReference(reference) ? resolveReference(folder, reference) : undefined
  const onMessage = (event: MessageEvent<unknown>): void => {
    const target = frame.contentWindow
    if (target === null || event.source !== target || typeof event.data !== 'object' || event.data === null) return
    const { [FILE_CHANNEL]: tag, id, path: named, reference, navigate } = event.data as Record<string, unknown>
    if (tag !== token) return
    if (typeof navigate === 'object' && navigate !== null) {
      const page = fileOf((navigate as Record<string, unknown>).path, (navigate as Record<string, unknown>).reference)
      if (page !== undefined) onNavigate?.(page)
      return
    }
    if (typeof id !== 'number') return
    const file = fileOf(named, reference)
    void (file === undefined ? Promise.resolve(undefined) : read(file, signal).catch(() => undefined)).then((blob) => {
      // The file reaches the page as a Blob rather than text inside its document, so no inlining cap applies; the
      // file route's own byte cap does.
      if (!signal.aborted) target.postMessage({ [FILE_CHANNEL]: token, id, body: blob }, '*')
    })
  }
  // The frame posts to the window that holds it: the app's own, or a tab {@link openPreviewTab} opened.
  const host = frame.ownerDocument.defaultView ?? window
  host.addEventListener('message', onMessage)
  signal.addEventListener('abort', () => { host.removeEventListener('message', onMessage) }, { once: true })
}

/** Whether a reference names a workspace file rather than a remote address, a fragment or inline data. */
function isWorkspaceReference(reference: string): boolean {
  const value = reference.trim()
  return value !== '' && !value.startsWith('#') && !value.startsWith('//') && !/^[a-z][a-z0-9+.-]*:/i.test(value)
}

/**
 * Resolve a page reference to a workspace path.
 * @param folder - folder of the referring file: workspace-relative, empty for the root, or absolute for a file
 * outside the workspace.
 * @param reference - the reference as written, without its query or fragment.
 * @returns the path, absolute when a relative reference starts from an absolute folder, or undefined for one that
 * climbs above its root.
 */
export function resolveReference(folder: string, reference: string): string | undefined {
  const clean = reference.split(/[?#]/)[0] ?? ''
  const rooted = clean.startsWith('/')
  const absolute = !rooted && folder.startsWith('/')
  const parts = rooted ? [] : folder.split('/').filter(part => part !== '')
  for (const part of decodeURIComponent(clean).split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..') {
      if (parts.pop() === undefined) return undefined
      continue
    }
    parts.push(part)
  }
  return (absolute ? '/' : '') + parts.join('/')
}

/** Folder of a workspace path. */
function folderOf(path: string): string {
  const slash = path.lastIndexOf('/')
  return slash < 0 ? '' : path.slice(0, slash)
}

/** A blob as a `data:` URL. */
function dataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => { resolve(typeof reader.result === 'string' ? reader.result : '') }
    reader.onerror = () => { reject(reader.error ?? new Error('read failed')) }
    reader.readAsDataURL(blob)
  })
}

/** One page's inlining budget and reader. */
class Inliner {
  private bytes = 0

  constructor(private readonly read: AssetReader, private readonly signal: AbortSignal) {}

  /** One workspace file within budget, or undefined when it is missing or too large. */
  private async blob(path: string): Promise<Blob | undefined> {
    const blob = await this.read(path, this.signal).catch(() => undefined)
    if (blob === undefined || blob.size > MAX_ASSET_BYTES || this.bytes + blob.size > MAX_PAGE_BYTES) return undefined
    this.bytes += blob.size
    return blob
  }

  async text(path: string): Promise<string | undefined> {
    return (await this.blob(path))?.text()
  }

  async url(path: string): Promise<string | undefined> {
    const blob = await this.blob(path)
    return blob === undefined ? undefined : dataUrl(blob)
  }

  /**
   * A stylesheet with its workspace `url(...)` references inlined, resolved against the stylesheet's own folder. A
   * quoted value is read whole, quotes of the other kind and parentheses included, so a `url()` written inside it, such
   * as an SVG filter reference inside a `data:` image, stays part of that value.
   */
  async css(text: string, folder: string): Promise<string> {
    const pattern = /url\(\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|([^'"()\s]+))\s*\)/g
    const found = [...text.matchAll(pattern)]
    const urls = await Promise.all(found.map(async (match) => {
      const reference = match[1] ?? match[2] ?? match[3] ?? ''
      if (!isWorkspaceReference(reference)) return undefined
      const path = resolveReference(folder, reference)
      return path === undefined ? undefined : this.url(path)
    }))
    let index = 0
    return text.replace(pattern, (whole) => {
      const url = urls[index++]
      return url === undefined ? whole : `url("${url}")`
    })
  }
}

/** Import-map key prefix naming an inlined workspace module; a bare specifier, so only the generated map resolves it. */
const MODULE_KEY_PREFIX = '@avn-workspace/'

/**
 * The public npm CDN a dependency module loads from when this device does not hold it: dependency folders
 * (`node_modules`) do not travel with file sync, so a page another device built names packages this copy lacks. The
 * module loads at the version the project's lock file records.
 */
const PACKAGE_CDN = 'https://cdn.jsdelivr.net/npm/'

/** The directory name npm installs dependencies in, as a path segment. */
const DEPENDENCIES = '/node_modules/'

/** Where the page's import map sends bare specifiers: exact keys, and prefix keys ending in `/`. */
interface PageImportMap {
  readonly exact: ReadonlyMap<string, string>
  readonly prefixes: ReadonlyArray<readonly [key: string, target: string]>
}

/**
 * The page's `imports` table, read from its import map scripts, which leave the document: the generated map replaces
 * them. Scoped maps are not read.
 */
function takeImportMap(doc: Document): PageImportMap {
  const exact = new Map<string, string>()
  const prefixes: Array<readonly [string, string]> = []
  for (const script of doc.querySelectorAll('script[type="importmap"]')) {
    let parsed: unknown
    try {
      parsed = JSON.parse(script.textContent)
    } catch {
      // A malformed map maps nothing, as the browser treats it.
      parsed = undefined
    }
    script.remove()
    const imports = typeof parsed === 'object' && parsed !== null ? (parsed as { imports?: unknown }).imports : undefined
    if (typeof imports !== 'object' || imports === null) continue
    for (const [key, target] of Object.entries(imports)) {
      if (typeof target !== 'string') continue
      if (key.endsWith('/')) prefixes.push([key, target])
      else exact.set(key, target)
    }
  }
  // The longest matching prefix wins, as in the browser.
  prefixes.sort((a, b) => b[0].length - a[0].length)
  return { exact, prefixes }
}

/**
 * The page's workspace ES modules, each read once and inlined as a `data:` URL keyed in the generated import map.
 * A module's imports are rewritten to keys rather than nested `data:` URLs, so a module many others import is
 * inlined once, and an import cycle needs no special case.
 */
class ModuleGraph {
  /** Generated import-map entries: module key → `data:` URL, or the CDN URL of a dependency this device lacks. */
  readonly entries = new Map<string, string>()
  private readonly seen = new Set<string>()
  private pending: Array<Promise<void>> = []
  /** Dependency modules this device lacks, by workspace path, with the CDN URL each loads from. */
  private readonly remote = new Map<string, string>()
  /** Each project's locked dependency versions, read once. */
  private readonly locks = new Map<string, Promise<ReadonlyMap<string, string>>>()

  constructor(private readonly inliner: Inliner, private readonly importMap: PageImportMap, private readonly pageFolder: string) {}

  /** The workspace path a specifier names from `folder`, or undefined for a remote, unmapped, or escaping one. */
  private resolve(specifier: string, folder: string): string | undefined {
    if (/^\.{0,2}\//.test(specifier)) return resolveReference(folder, specifier)
    if (/^[a-z][a-z0-9+.-]*:/i.test(specifier)) return undefined
    let target = this.importMap.exact.get(specifier)
    if (target === undefined) {
      const prefix = this.importMap.prefixes.find(([key]) => specifier.startsWith(key))
      if (prefix !== undefined) target = prefix[1] + specifier.slice(prefix[0].length)
    }
    // Import-map targets resolve against the page, as the browser resolves them against its base URL.
    return target !== undefined && isWorkspaceReference(target) ? resolveReference(this.pageFolder, target) : undefined
  }

  /** The import-map key of one workspace module. */
  private key(path: string): string {
    return MODULE_KEY_PREFIX + path.split('/').map(encodeURIComponent).join('/')
  }

  /**
   * Rewrite a module's workspace imports to their keys and queue each imported module for inlining. A module read
   * from its own file runs from a `data:` URL, so its `import.meta` is given that file's workspace address as `url`,
   * and `new URL('./model.glb', import.meta.url)` names the file beside it, which the runtime bridge then serves.
   * @param source - the module's text.
   * @param folder - the folder its relative specifiers resolve against.
   * @param file - the module's own workspace path; absent for a module written inside the page, whose `import.meta.url`
   * is the page's address already.
   * @returns the module text with every workspace specifier replaced by its key.
   */
  rewrite(source: string, folder: string, file?: string): string {
    let imports: ReturnType<typeof parseModule>[0]
    try {
      imports = parseModule(source)[0]
    } catch {
      // Text the lexer cannot read is not a module this page can run; it stays as written and fails as it would.
      return source
    }
    let out = ''
    let at = 0
    for (const entry of imports) {
      // `d` is -1 for a static import, the dynamic import's offset for `import()`, and -2 for `import.meta`.
      if (entry.d === -2) {
        if (file === undefined) continue
        out += `${source.slice(at, entry.s)}({ ...import.meta, url: ${JSON.stringify(workspaceAddress(file))} })`
        at = entry.e
        continue
      }
      if (entry.n === undefined || entry.d < -1) continue
      const path = this.resolve(entry.n, folder)
      if (path === undefined) continue
      this.include(path)
      const key = this.key(path)
      out += source.slice(at, entry.s) + (entry.d === -1 ? key : JSON.stringify(key))
      at = entry.e
    }
    return out + source.slice(at)
  }

  private include(path: string): void {
    if (this.seen.has(path)) return
    this.seen.add(path)
    this.pending.push(this.inliner.text(path).then(async (text) => {
      if (text === undefined) {
        const url = await this.packageUrl(path)
        if (url !== undefined) {
          this.remote.set(path, url)
          this.entries.set(this.key(path), url)
        }
        return
      }
      const rewritten = this.rewrite(text, folderOf(path), path)
      this.entries.set(this.key(path), await dataUrl(new Blob([rewritten], { type: 'text/javascript' })))
    }))
  }

  /**
   * Wait until every module reached so far, and every module those reach, is inlined; then point the page's own bare
   * specifiers at the CDN wherever they name a dependency this device lacks, since a module loaded from the CDN
   * imports them by name and must reach the same instance the page's modules use.
   */
  async settle(): Promise<void> {
    while (this.pending.length > 0) await Promise.all(this.pending.splice(0))
    if (this.remote.size === 0) return
    for (const [specifier, target] of this.importMap.exact) {
      const path = isWorkspaceReference(target) ? resolveReference(this.pageFolder, target) : undefined
      const url = path === undefined ? undefined : this.remote.get(path)
      if (url !== undefined) this.entries.set(specifier, url)
    }
    for (const [specifier, target] of this.importMap.prefixes) {
      const path = isWorkspaceReference(target) ? resolveReference(this.pageFolder, target) : undefined
      if (path === undefined || ![...this.remote.keys()].some(module => module.startsWith(`${path}/`))) continue
      const url = await this.packageUrl(`${path}/-`)
      if (url !== undefined) this.entries.set(specifier, url.slice(0, -1))
    }
  }

  /**
   * The CDN URL of a dependency module, at the version the project that installed it locked.
   * @param path - the module's workspace path, inside a `node_modules` folder.
   * @returns the URL, or undefined outside `node_modules` or when no version is recorded.
   */
  private async packageUrl(path: string): Promise<string | undefined> {
    const at = `/${path}`.lastIndexOf(DEPENDENCIES)
    if (at < 0) return undefined
    const project = path.slice(0, Math.max(0, at - 1))
    const segments = `/${path}`.slice(at + DEPENDENCIES.length).split('/')
    const width = segments[0]?.startsWith('@') === true ? 2 : 1
    const name = segments.slice(0, width).join('/')
    const file = segments.slice(width).join('/')
    if (name === '' || file === '') return undefined
    const version = (await this.versionsOf(project)).get(name)
    return version === undefined ? undefined : `${PACKAGE_CDN}${name}@${encodeURIComponent(version)}/${file}`
  }

  /** A project's dependency versions: exact ones from `package-lock.json`, else the ranges `package.json` declares. */
  private versionsOf(project: string): Promise<ReadonlyMap<string, string>> {
    let versions = this.locks.get(project)
    if (versions === undefined) {
      const file = (name: string) => (project === '' ? name : `${project}/${name}`)
      versions = Promise.all([this.inliner.text(file('package-lock.json')), this.inliner.text(file('package.json'))])
        .then(([lock, manifest]) => dependencyVersions(lock, manifest))
      this.locks.set(project, versions)
    }
    return versions
  }
}

/**
 * Dependency versions a project records: each package's installed version from `package-lock.json`, and for one the
 * lock file lacks, the range `package.json` declares.
 * @param lock - the lock file's text, when the project has one.
 * @param manifest - `package.json`'s text, when the project has one.
 * @returns versions by package name.
 */
export function dependencyVersions(lock: string | undefined, manifest: string | undefined): ReadonlyMap<string, string> {
  const versions = new Map<string, string>()
  const parse = (text: string | undefined): Record<string, unknown> | undefined => {
    if (text === undefined) return undefined
    try {
      const value: unknown = JSON.parse(text)
      return typeof value === 'object' && value !== null ? value as Record<string, unknown> : undefined
    } catch {
      // A file that is not JSON records no versions.
      return undefined
    }
  }
  const declared = parse(manifest)
  for (const field of ['devDependencies', 'dependencies']) {
    const entries = declared?.[field]
    if (typeof entries !== 'object' || entries === null) continue
    for (const [name, range] of Object.entries(entries)) if (typeof range === 'string') versions.set(name, range)
  }
  const packages = parse(lock)?.packages
  if (typeof packages === 'object' && packages !== null) {
    for (const [key, entry] of Object.entries(packages)) {
      const version = typeof entry === 'object' && entry !== null ? (entry as { version?: unknown }).version : undefined
      if (key.startsWith('node_modules/') && typeof version === 'string') versions.set(key.slice('node_modules/'.length), version)
    }
  }
  return versions
}

/** Attributes holding one workspace file the page shows, by element. */
const MEDIA_ATTRIBUTES: ReadonlyArray<readonly [selector: string, attribute: string]> = [
  ['img[src]', 'src'],
  ['source[src]', 'src'],
  ['video[src]', 'src'],
  ['video[poster]', 'poster'],
  ['audio[src]', 'src'],
  ['track[src]', 'src'],
  ['input[type="image"][src]', 'src'],
  ['link[rel~="icon"][href]', 'href'],
]

/**
 * Build the document a sandboxed frame renders for one workspace HTML file.
 * @param html - the file's text.
 * @param path - the file's workspace path, which its relative references resolve against.
 * @param read - reads one workspace file's bytes.
 * @param signal - abandons the build when the file view moves on.
 * @param token - the token the page's runtime file requests carry; {@link serveFrameFiles} answers only it.
 * @returns the complete document the frame loads from a `blob:` address.
 */
export async function previewDocument(html: string, path: string, read: AssetReader, signal: AbortSignal, token: string): Promise<string> {
  const doc = new DOMParser().parseFromString(html, 'text/html')
  const folder = folderOf(path)
  const inliner = new Inliner(read, signal)
  const work: Array<Promise<void>> = []

  // A fetch hint for a workspace file would load it from the app's address, which the page cannot reach; the file
  // itself reaches the page through the reference that uses it.
  for (const hint of doc.querySelectorAll('link[rel~="preload"][href], link[rel~="prefetch"][href], link[rel~="modulepreload"][href]')) {
    if (isWorkspaceReference(hint.getAttribute('href') ?? '')) hint.remove()
  }
  // A refresh would navigate the frame away from the page, to an address on the app's origin that serves no page
  // of the workspace; the preview shows the page itself, as with a redirect stub's own text and links.
  for (const refresh of doc.querySelectorAll('meta[http-equiv]')) {
    if (refresh.getAttribute('http-equiv')?.toLowerCase() === 'refresh') refresh.remove()
  }
  for (const link of doc.querySelectorAll<HTMLLinkElement>('link[rel~="stylesheet"][href]')) {
    const reference = link.getAttribute('href') ?? ''
    const target = isWorkspaceReference(reference) ? resolveReference(folder, reference) : undefined
    if (target === undefined) continue
    work.push(inliner.text(target).then(async (text) => {
      if (text === undefined) return
      const style = doc.createElement('style')
      const media = link.getAttribute('media')
      if (media !== null) style.setAttribute('media', media)
      style.textContent = await inliner.css(text, folderOf(target))
      link.replaceWith(style)
    }))
  }
  for (const style of doc.querySelectorAll('style')) {
    const text = style.textContent
    work.push(inliner.css(text, folder).then((inlined) => { style.textContent = inlined }))
  }
  const modules = new ModuleGraph(inliner, takeImportMap(doc), folder)
  for (const script of doc.querySelectorAll<HTMLScriptElement>('script[type="module"]:not([src])')) {
    script.textContent = modules.rewrite(script.textContent, folder)
  }
  for (const script of doc.querySelectorAll<HTMLScriptElement>('script[src]')) {
    const reference = script.getAttribute('src') ?? ''
    const target = isWorkspaceReference(reference) ? resolveReference(folder, reference) : undefined
    if (target === undefined) continue
    const module = script.getAttribute('type') === 'module'
    work.push(inliner.text(target).then((text) => {
      if (text === undefined) return
      script.removeAttribute('src')
      // A module keeps its type and imports through the generated map; `</script` inside the text would end the
      // element early.
      const source = module ? modules.rewrite(text, folderOf(target), target) : text
      script.textContent = source.replace(/<\/script/gi, '<\\/script')
    }))
  }
  for (const [selector, attribute] of MEDIA_ATTRIBUTES) {
    for (const element of doc.querySelectorAll(selector)) {
      const reference = element.getAttribute(attribute) ?? ''
      const target = isWorkspaceReference(reference) ? resolveReference(folder, reference) : undefined
      if (target === undefined) continue
      work.push(inliner.url(target).then((url) => { if (url !== undefined) element.setAttribute(attribute, url) }))
    }
  }
  for (const element of doc.querySelectorAll<HTMLElement>('[style]')) {
    const text = element.getAttribute('style') ?? ''
    if (!text.includes('url(')) continue
    work.push(inliner.css(text, folder).then((inlined) => { element.setAttribute('style', inlined) }))
  }
  await Promise.all(work)
  await modules.settle()
  signal.throwIfAborted()

  if (modules.entries.size > 0) {
    // The map must precede every module script, so it opens the head.
    const map = doc.createElement('script')
    map.setAttribute('type', 'importmap')
    map.textContent = JSON.stringify({ imports: Object.fromEntries(modules.entries) }).replace(/<\/script/gi, '<\\/script')
    doc.head.prepend(map)
  }
  // The frame loads the page from a `blob:` address, which no relative URL resolves against, so a page script's
  // `new Request('./model.glb')` would throw before the bridge saw it. The page's workspace address is its base
  // instead, and a URL resolved against it names the file the bridge reads; a base the page sets resolves against it.
  const base = doc.querySelector('base[href]') ?? doc.createElement('base')
  base.setAttribute('href', new URL(base.getAttribute('href') ?? '', workspaceAddress(path)).href)
  doc.head.prepend(base)
  // The bridge runs before every page script, so the page's first runtime request already goes through it.
  const bridge = doc.createElement('script')
  bridge.textContent = fileBridgeScript(token, path)
  doc.head.prepend(bridge)

  const policy = doc.createElement('meta')
  policy.setAttribute('http-equiv', 'Content-Security-Policy')
  policy.setAttribute('content', PREVIEW_POLICY)
  doc.head.prepend(policy)
  return `<!doctype html>\n${doc.documentElement.outerHTML}`
}

/**
 * Show a built preview page in a new browser tab. The tab holds one frame filling it, sandboxed with `allow-scripts`
 * alone as in the explorer, so the page keeps its opaque origin; this window keeps answering the page's runtime file
 * requests while it stays open, and a link to another page of the site builds that page in the same tab.
 * @param html - the page as {@link previewDocument} built it.
 * @param path - the page's workspace path.
 * @param token - the token the page was built with.
 * @param title - the tab's title.
 * @param read - reads one workspace file's bytes.
 */
export function openPreviewTab(html: string, path: string, token: string, title: string, read: AssetReader): void {
  // The handle is needed to fill the tab, so the tab is opened without `noopener`; its own document runs no page code.
  const opened = window.open('', '_blank')
  // A browser that refuses the tab, such as one blocking pop-ups, leaves the page in the explorer alone.
  if (opened === null) return
  // The tab's own globals: its `blob:` addresses live as long as the tab, not as long as this window.
  const tab = opened as Window & typeof globalThis
  const doc = tab.document
  doc.title = title
  // Styles are set through the CSS object model, which the app's content policy allows where a style element is not.
  doc.documentElement.style.cssText = 'height: 100%'
  doc.body.style.cssText = 'height: 100%; margin: 0; overflow: hidden'
  const frame = doc.createElement('iframe')
  frame.setAttribute('sandbox', 'allow-scripts')
  frame.title = title
  frame.style.cssText = 'display: block; width: 100%; height: 100%; border: none'
  doc.body.append(frame)
  let page: AbortController | undefined
  let address: string | undefined
  const show = (built: string, at: string, key: string): void => {
    page?.abort()
    if (address !== undefined) tab.URL.revokeObjectURL(address)
    const current = new AbortController()
    page = current
    // Read through a call: a check before an await does not hold after it.
    const stopped = (): boolean => current.signal.aborted
    serveFrameFiles(frame, at, read, key, current.signal, (target) => {
      void read(target, current.signal).then(async (blob) => {
        const text = await blob?.text()
        if (text === undefined || stopped()) return
        const next = randomUUID()
        const nextPage = await previewDocument(text, target, read, current.signal, next)
        if (!stopped()) show(nextPage, target, next)
      // A page that cannot be read or built leaves the current one showing, as a missing page does in the explorer.
      }).catch(() => undefined)
    })
    const url = tab.URL.createObjectURL(new tab.Blob([built], { type: 'text/html' }))
    address = url
    frame.src = url
  }
  show(html, path, token)
  tab.addEventListener('pagehide', () => { page?.abort() }, { once: true })
}
