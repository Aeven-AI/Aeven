/**
 * Git remote URLs as they cross devices: published without credentials, and compared by host and path so the SSH and
 * HTTPS forms of one repository match.
 * @module @aeven/workspace-git-sync/remote
 */

/**
 * Hosts whose repository paths ignore case, so `Org/Repo` and `org/repo` name one repository there; any other host's
 * paths keep their case, since a self-hosted server may tell them apart.
 */
const CASE_INSENSITIVE_HOSTS = new Set(['github.com', 'gitlab.com', 'bitbucket.org'])

/** `user@host:path`, Git's scp-like SSH form; a single-letter host is a Windows drive, not a host. */
const SCP_LIKE = /^(?:([^@/]+)@)?([^:/]{2,}):(?!\/\/)(.+)$/u

/** URL schemes another device can reach; `file:` and local paths name this device's disk. */
const NETWORK_SCHEMES = new Set(['ssh:', 'git:', 'http:', 'https:', 'git+ssh:', 'ssh+git:'])

interface ParsedRemote {
  host: string
  /** An HTTP(S) URL's explicit port, which names a different server on the host; an SSH port does not name one. */
  port?: string
  path: string
  /** The URL to publish: an HTTP URL without user name or password, an SSH URL without a password. */
  published: string
}

function parse(url: string): ParsedRemote | undefined {
  const trimmed = url.trim()
  const scp = SCP_LIKE.exec(trimmed)
  if (scp !== null && !trimmed.includes('://')) {
    const [, user, host = '', full = ''] = scp
    // Anything after `?` or `#` is not part of an SSH path; a signed or token query never travels.
    const path = full.replace(/[?#].*$/su, '')
    return { host, path, published: `${user === undefined ? '' : `${user}@`}${host}:${path}` }
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    // Neither a URL nor the scp-like form: a local path, which no other device can clone from.
    return undefined
  }
  if (!NETWORK_SCHEMES.has(parsed.protocol) || parsed.hostname === '') return undefined
  const http = parsed.protocol === 'http:' || parsed.protocol === 'https:'
  if (http) parsed.username = ''
  parsed.password = ''
  // A query or fragment can carry a token or a signature; the receiving device authenticates with its own credentials.
  parsed.search = ''
  parsed.hash = ''
  return {
    host: parsed.hostname,
    ...http && parsed.port !== '' ? { port: parsed.port } : {},
    path: decodeURIComponent(parsed.pathname),
    published: parsed.toString(),
  }
}

/**
 * A remote URL fit to publish to the account's other devices.
 * @param url - the URL the repository's configuration records for the remote.
 * @returns the URL without credentials, or undefined for a remote only this device can reach.
 */
export function publicRemote(url: string): string | undefined {
  return parse(url)?.published
}

/**
 * The form two remote URLs share when they name one repository: the lower-case host with an HTTP(S) URL's explicit
 * port, and the path without `.git` and surrounding slashes, lower-case only on a host whose paths ignore case; no
 * scheme, user, or SSH port.
 * @param url - any remote URL.
 * @returns the comparison key, or undefined for a remote only this device can reach.
 */
export function remoteKey(url: string): string | undefined {
  const remote = parse(url)
  if (remote === undefined) return undefined
  const host = remote.host.toLowerCase()
  const trimmed = remote.path.replace(/^\/?~?\/*/u, '').replace(/\/+$/u, '').replace(/\.git$/u, '')
  const path = CASE_INSENSITIVE_HOSTS.has(host) ? trimmed.toLowerCase() : trimmed
  return `${host}${remote.port === undefined ? '' : `:${remote.port}`}/${path}`
}

/**
 * The HTTPS form of a remote, the one form a confined command reaches: its jail has no network of its own, and its
 * egress proxy carries Git over HTTPS alone.
 * @param url - a remote URL in any network form another device published.
 * @returns `https://<host>/<path>`, with an HTTP(S) URL's explicit port, or undefined for a remote only one device can
 * reach.
 */
export function httpsRemote(url: string): string | undefined {
  const remote = parse(url)
  if (remote === undefined) return undefined
  const path = remote.path.replace(/^\/+/u, '')
  return path === '' ? undefined : `https://${remote.host}${remote.port === undefined ? '' : `:${remote.port}`}/${path}`
}
