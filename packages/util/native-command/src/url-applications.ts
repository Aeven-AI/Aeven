/** Web addresses opened in a chosen application, such as a page of a local site in a browser the reader picked. */
import { runNativeCommand } from './runner.ts'
import { linuxMimeApplications } from './file-applications-linux.ts'
import { nativeFileManager } from './path-opener.ts'
import type { PathOpenerInternals } from './path-opener.ts'

/** AppKit runs inside the system JXA host; the address arrives as argv, never executable source. */
const MAC_URL_APPLICATIONS = `
ObjC.import('AppKit');
function run(argv) {
  var urls = $.NSWorkspace.sharedWorkspace.URLsForApplicationsToOpenURL($.NSURL.URLWithString(argv[0]));
  var paths = [];
  for (var i = 0; i < urls.count; i++) paths.push(ObjC.unwrap(urls.objectAtIndex(i).path));
  return JSON.stringify(paths);
}`

/**
 * Open an `http` or `https` address in an application registered for its scheme. The application identifiers are
 * the ones the file association query returns, so a browser listed for a page opens that page's address instead.
 * @param url - absolute `http` or `https` address.
 * @param application - identifier returned by the file association query.
 * @param signal - caller lifetime, propagated to query and launch.
 * @param internals - platform and command adapter for deterministic tests.
 * @returns true after the system launcher accepts the address; false when the application is not registered for
 * the scheme, or the desktop names no scheme handlers (Windows and WSL), so the caller opens the file instead.
 * @throws Error for an address that is not `http` or `https`.
 */
export async function openNativeUrlApplication(
  url: string, application: string, signal: AbortSignal, internals: PathOpenerInternals = {},
): Promise<boolean> {
  const scheme = new URL(url).protocol.slice(0, -1)
  if (scheme !== 'http' && scheme !== 'https') throw new Error('Only http and https addresses open in an application')
  signal.throwIfAborted()
  const platform = internals.platform ?? process.platform
  const run = internals.run ?? runNativeCommand
  if (platform === 'darwin') {
    const { stdout } = await run('osascript', ['-l', 'JavaScript', '-e', MAC_URL_APPLICATIONS, url], signal)
    const handlers: unknown = JSON.parse(stdout)
    if (!Array.isArray(handlers) || !handlers.includes(application)) return false
    await run('open', ['-a', application, url], signal)
    return true
  }
  if (platform !== 'linux' || nativeFileManager(internals) === 'explorer') return false
  const handlers = await linuxMimeApplications(`x-scheme-handler/${scheme}`, signal, run, internals.env ?? process.env)
  if (!handlers.some(handler => handler.id === application)) return false
  await run('gio', ['launch', application, url], signal)
  return true
}
