/**
 * Placement of a workspace that arrived from another device: the location hint a publishing device records, the
 * directory a receiving device picks for the workspace's files, and whether this device's disk can take them.
 * @module @aeven/workspace/placement
 */
import { existsSync } from 'node:fs'
import { mkdir, readFile, readdir, statfs, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'

/** Numbered alternatives to a taken directory name tried under the placement root. */
const NUMBERED_NAMES = 100

/** The file in a workspace's directory that names the workspace, so another device recognizes its own copy. */
export const WORKSPACE_MARKER = '.aeven-workspace'

/**
 * A directory's path relative to this device's home directory, `/`-separated, which another device turns into its own
 * path when it places the workspace.
 * @param path - absolute directory on this device.
 * @returns the hint, or undefined for the home directory itself or a directory outside it.
 */
export function locationHint(path: string): string | undefined {
  const rel = relative(homedir(), path)
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) return undefined
  return rel.split(sep).join('/')
}

/** A directory name Windows refuses or changes: reserved characters, a trailing dot or space, or a device's name. */
const NOT_ON_WINDOWS = /[<>:"|?*\u0001-\u001f]|[. ]$|^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/iu

/**
 * The directory a location hint names on this device.
 * @param hint - a hint {@link locationHint} returned on any device; another device wrote it, so it is checked here.
 * @param platform - this device's platform.
 * @returns the absolute directory under this device's home directory, or undefined for a hint that would leave it or
 *   that names a directory this platform cannot make.
 */
export function hintedDirectory(hint: string, platform: NodeJS.Platform = process.platform): string | undefined {
  const segments = hint.split('/')
  if (platform === 'win32' && segments.some(segment => NOT_ON_WINDOWS.test(segment))) return undefined
  if (segments.some(segment => segment === '' || segment === '.' || segment === '..' || /[\\:\u0000]/u.test(segment))) return undefined
  return join(homedir(), ...segments)
}

/**
 * The folder of a Host's managed account folder (`<managedRoot>/<owner>`) that holds the Host's copies of the
 * account's folder workspaces, one subfolder per workspace. File sync leaves it out of the account folder it carries
 * (`@aeven/file-sync-syncthing` ignores it by name): each workspace syncs through its own folder or Git.
 */
export const MANAGED_PROJECTS_FOLDER = '.aeven-projects'

/**
 * The folder beside a Host's managed workspace copies where its transfer folders live: copies and checkpoints of the
 * account's repositories. No session's jail mounts it, so only the Host and the one command it hands a transfer
 * folder to reach what it holds.
 */
export const MANAGED_TRANSFER_FOLDER = '.transfer'

/**
 * The folder of a Host's managed root (`<managedRoot>/.projects`) that holds one copy of each shared project the
 * Host's accounts work on, one subfolder per project id. It lies beside the account folders, never inside one, so
 * the Host's multi-account jail admits each member's commands to a project's folder without its account folder.
 */
export const MANAGED_SHARED_PROJECTS_FOLDER = '.projects'

/** A shared project's id as the Aeven API names it. */
const PROJECT_ID = /^[0-9a-f]{32}$/u

/**
 * The directory a Host serving many accounts keeps its one copy of a shared project in, created here when missing:
 * `<managedRoot>/.projects/<project id>`. Every member account on the Host binds its workspace of the project to it.
 * @param managedRoot - the absolute directory holding each account's managed folder.
 * @param projectId - the project's id, 32 lowercase hex characters.
 * @returns the directory.
 * @throws when the project id is malformed.
 */
export async function placeManagedProject(managedRoot: string, projectId: string): Promise<string> {
  if (!PROJECT_ID.test(projectId)) throw new Error(`no managed directory for project '${projectId}'`)
  const directory = join(managedRoot, MANAGED_SHARED_PROJECTS_FOLDER, projectId)
  await mkdir(directory, { recursive: true, mode: 0o770 })
  return directory
}

/**
 * The directory a Host serving many accounts gives a workspace of one account, created here: `<managedRoot>/<owner>/
 * .aeven-projects/<workspace id>` when it is free, otherwise the same name numbered. A directory is free when it does
 * not exist or is empty, so files a session left there before the workspace arrived are never mixed with it.
 * @param managedRoot - the absolute directory holding each account's managed folder.
 * @param owner - the account, a plain path segment.
 * @param workspace - the workspace id, a plain path segment.
 * @returns the created or empty directory.
 * @throws when every candidate is taken, or the owner or workspace id is not a plain path segment.
 */
export async function placeManagedWorkspace(managedRoot: string, owner: string, workspace: string): Promise<string> {
  if (!PATH_SEGMENT.test(owner) || !PATH_SEGMENT.test(workspace)) throw new Error(`no managed directory for workspace '${workspace}'`)
  const parent = join(managedRoot, owner, MANAGED_PROJECTS_FOLDER)
  for (let index = 1; index <= NUMBERED_NAMES; index += 1) {
    const candidate = join(parent, index === 1 ? workspace : `${workspace}-${String(index)}`)
    if (await isFree(candidate)) {
      await mkdir(candidate, { recursive: true, mode: 0o770 })
      return candidate
    }
  }
  throw new Error(`no free directory for workspace '${workspace}' under ${parent}`)
}

/** An owner or workspace id usable as one directory name. */
const PATH_SEGMENT = /^[A-Za-z0-9_-]{1,128}$/u

/**
 * Pick the directory a received workspace's files take here and create it: the hinted directory when it is free,
 * otherwise the title under the placement root, numbered when the name is taken. A directory is free when it does
 * not exist or is empty, so files already there are never mixed with the workspace's.
 * @param title - the workspace title.
 * @param hint - the publishing device's location hint, when it recorded one.
 * @param root - the placement root.
 * @returns the created or empty directory.
 */
export async function placeWorkspace(title: string, hint: string | undefined, root: string): Promise<string> {
  for (const candidate of placementCandidates(title, hint, root)) {
    if (await isFree(candidate)) {
      await mkdir(candidate, { recursive: true })
      return candidate
    }
  }
  throw new Error(`no free directory for workspace '${title}' under ${root}`)
}

/**
 * Whether receiving this many bytes under the placement root leaves the disk's reserve free: a share of the disk, but
 * never more than a fixed size, so a large disk is not held to a reserve of tens of gigabytes.
 * @param root - the placement root, which need not exist yet.
 * @param bytes - the size to receive.
 * @param minFreeDiskRatio - the share of the disk, from 0 to 1, that must stay free.
 * @param maxFreeDiskBytes - the most free space the reserve asks for, however large the disk.
 * @returns whether the files fit.
 */
export async function fitsDisk(root: string, bytes: number, minFreeDiskRatio: number, maxFreeDiskBytes: number): Promise<boolean> {
  let probe = root
  while (!existsSync(probe) && dirname(probe) !== probe) probe = dirname(probe)
  const disk = await statfs(probe)
  return disk.bavail * disk.bsize - bytes >= Math.min(disk.blocks * disk.bsize * minFreeDiskRatio, maxFreeDiskBytes)
}

/**
 * Find a directory on this device that already holds a workspace's files: a placement candidate whose marker names
 * the workspace.
 * @param workspace - the workspace id.
 * @param title - the workspace title.
 * @param hint - the publishing device's location hint, when it recorded one.
 * @param root - the placement root.
 * @returns the marked directory, or undefined when none holds the workspace.
 */
export async function markedDirectory(
  workspace: string,
  title: string,
  hint: string | undefined,
  root: string,
): Promise<string | undefined> {
  for (const candidate of placementCandidates(title, hint, root)) {
    if (!existsSync(candidate)) continue
    if (await namesWorkspace(candidate, workspace)) return candidate
  }
  return undefined
}

/**
 * Record in a workspace's directory which workspace it holds; an existing marker is left as it is.
 * @param directory - the workspace's directory.
 * @param workspace - the workspace id.
 */
export async function writeMarker(directory: string, workspace: string): Promise<void> {
  await writeFile(join(directory, WORKSPACE_MARKER), `${JSON.stringify({ workspace })}\n`, { flag: 'wx' }).catch((error: unknown) => {
    // `wx` refuses an existing marker, which stays: it may name a workspace this directory held first.
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
  })
}

/**
 * Whether a directory's marker names a workspace, so the directory holds the workspace's files.
 * @param directory - the directory, which may not exist.
 * @param workspace - the workspace id.
 * @returns whether the marker is there and names it.
 */
export async function namesWorkspace(directory: string, workspace: string): Promise<boolean> {
  return await readMarker(directory) === workspace
}

/** The workspace id a directory's marker names, or undefined without a readable marker. */
async function readMarker(directory: string): Promise<string | undefined> {
  let text: string
  try {
    text = await readFile(join(directory, WORKSPACE_MARKER), 'utf8')
  } catch {
    // No marker, or one this device cannot read: the directory is not recognized.
    return undefined
  }
  try {
    const parsed: unknown = JSON.parse(text)
    return typeof parsed === 'object' && parsed !== null && 'workspace' in parsed && typeof parsed.workspace === 'string'
      ? parsed.workspace
      : undefined
  } catch {
    // Another device or the user wrote something else into the file; it names no workspace.
    return undefined
  }
}

/** The directories a received workspace may take, in order: the hinted directory, then the title under the root. */
function placementCandidates(title: string, hint: string | undefined, root: string): string[] {
  const candidates: string[] = []
  const hinted = hint === undefined ? undefined : hintedDirectory(hint)
  if (hinted !== undefined) candidates.push(hinted)
  const name = directoryName(title)
  for (let index = 1; index <= NUMBERED_NAMES; index += 1) {
    candidates.push(join(root, index === 1 ? name : `${name} (${String(index)})`))
  }
  return candidates
}

/**
 * A workspace title as one directory name on every platform: separators, reserved characters, and trailing dots
 * replaced, and a name Windows keeps for a device marked.
 */
function directoryName(title: string): string {
  const cleaned = title.replace(/[<>:"/\\|?*\u0000-\u001f]/gu, '-').replace(/[. ]+$/u, '').trim()
  if (cleaned === '') return 'Workspace'
  return NOT_ON_WINDOWS.test(cleaned) ? `_${cleaned}` : cleaned
}

async function isFree(path: string): Promise<boolean> {
  if (!existsSync(path)) return true
  try {
    return (await readdir(path)).length === 0
  } catch {
    // A path that exists but cannot be listed, such as a file, is not a free directory.
    return false
  }
}
