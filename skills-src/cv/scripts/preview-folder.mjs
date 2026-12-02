/**
 * Where an exporter writes its preview pictures: a new folder per export under the preview root.
 *
 * @module preview-folder
 */
import { chmodSync, mkdirSync, mkdtempSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

/**
 * The folder preview pictures go under: `$AVN_EXPORT_PREVIEW_DIR`, relative to the home folder
 * unless absolute, where a sandbox keeps the system temp folder from the tools that read images;
 * the system temp folder otherwise.
 * @returns the preview root, created when configured.
 */
function previewRoot() {
  const configured = process.env.AVN_EXPORT_PREVIEW_DIR
  if (!configured) return tmpdir()
  const dir = resolve(homedir(), configured)
  mkdirSync(dir, { recursive: true })
  return dir
}

/**
 * A new preview folder under the preview root. `mkdtemp` creates it with mode 0700, which clears the ACL mask of a
 * configured preview root shared through ACLs, so the folder is given group access there: the Host that shows the
 * previews to the model reads them as another user. In the system temp folder it stays 0700.
 * @param prefix - the folder name's prefix.
 * @returns the folder's path.
 */
export function previewFolder(prefix) {
  const dir = mkdtempSync(join(previewRoot(), prefix))
  if (process.env.AVN_EXPORT_PREVIEW_DIR) chmodSync(dir, 0o770)
  return dir
}
