/**
 * Access of the Host's user to files a confined command created. With `commandUser`, the account folders' ACLs grant
 * the Host's user access through the ACL mask, which is a file's group permission bits: a file created with mode
 * `0600`, or a folder created with `0700`, such as one from `mkdtemp`, clears the mask, so the Host can neither read,
 * preview, nor sync it. Only the file's owner may change its mode, so the repair runs as the sandbox user, in a jail.
 *
 * @module @aeven/sandbox-jail/host-access
 */

/**
 * Folder names the repair leaves closed: OpenSSH and GnuPG refuse keys and homes other users can read.
 */
export const PRIVATE_FOLDERS: readonly string[] = ['.ssh', '.gnupg']

const pruned = PRIVATE_FOLDERS.map(name => `-name ${name}`).join(' -o ')

/**
 * Give group read to the caller's own files and full group access to its own folders under each root, which opens
 * the ACL mask for the users the ACL names. It stays on each root's filesystem and does not follow symbolic links.
 */
const SCRIPT = [
  'me=$(id -u)',
  'for root do',
  `  find "$root" -xdev \\( ${pruned} \\) -prune -o -user "$me" -type d ! -perm -070 -exec chmod g+rwx {} + -o -user "$me" -type f ! -perm -040 -exec chmod g+r {} +`,
  'done',
].join('\n')

/**
 * The command that opens a command user's files under some roots to the users the folders' ACLs name.
 * @param roots - absolute directories the command user's commands could write.
 * @returns the argv, to run as the files' owner.
 */
export function hostAccessArgv(roots: readonly string[]): string[] {
  return ['/bin/sh', '-c', SCRIPT, 'host-access', ...roots]
}
