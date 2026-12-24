/**
 * Keeps a folder on the phone and a workspace's folder in Æven Cloud the same. The cloud passes the files on to the
 * account's other devices as it does for every folder workspace, so the phone needs no file transport of its own.
 *
 * One pass compares both folders with what the last pass left (`MirrorState`). A file changed on one side goes to the
 * other; a file deleted on one side since the last pass is deleted on the other, unless it changed there meanwhile, in
 * which case it comes back. A file changed on both sides keeps the cloud's version under its name and the phone's
 * beside it as `<name>.sync-conflict-<date>-<time>-<device><ext>`, the name file sync gives such a copy on every device,
 * so the account's other devices list it as a conflict too. Folders follow their files; an empty folder is made or
 * removed like a file. The names file sync leaves out on a Host are left out here.
 *
 * The pass itself touches no storage and no network: both come in as `MirrorPort`, so the same pass runs between a
 * phone folder and a Host and, for its checks, between two folders.
 */

/** One entry of a folder as a side lists it. A file's stamp differs whenever its bytes may. */
export interface MirrorEntry { readonly name: string; readonly type: 'file' | 'directory'; readonly stamp: string; readonly size?: number | undefined }

/** One of the two folders. Paths are relative, with `/` between names; the root is the empty path. */
export interface MirrorSide {
  /** @returns the entries of a folder that exists. */
  list(path: string): Promise<readonly MirrorEntry[]>
  /** @returns the stamp of a file now, or undefined when none is there. */
  stamp(path: string): Promise<string | undefined>
  /** Make a folder and the folders above it; one that exists stays. */
  createFolder(path: string): Promise<void>
  /** Remove a file, or a folder with what is in it; nothing there is not an error. */
  remove(path: string): Promise<void>
}

/** Both folders and what moves a file between them. A move makes the folders above its target. */
export interface MirrorPort {
  readonly cloud: MirrorSide
  readonly phone: MirrorSide
  /** Copy a file of the cloud's folder over the phone's. */
  pull(path: string): Promise<void>
  /** Copy a file of the phone's folder over the cloud's. */
  push(path: string): Promise<void>
  /** @returns whether a file present on both sides holds the same bytes. */
  same(path: string): Promise<boolean>
  /** Give a file of the phone's folder another name in its folder. */
  renameOnPhone(from: string, to: string): Promise<void>
}

/** What the last pass left: for each file both stamps it had then, for each folder that it was there. */
export type MirrorState = Record<string, { readonly cloud: string; readonly phone: string } | 'folder'>

/** What one pass did. */
export interface MirrorResult {
  readonly state: MirrorState
  readonly pulled: readonly string[]
  readonly pushed: readonly string[]
  readonly removedOnPhone: readonly string[]
  readonly removedInCloud: readonly string[]
  /** The conflict copies made, by the path of the file they stand beside. */
  readonly conflicts: Readonly<Record<string, string>>
  /** Files larger than the pass moves, left as they are on both sides. */
  readonly tooLarge: readonly string[]
  /** Files a step failed for, with the reason; the next pass takes them up again. */
  readonly failed: Readonly<Record<string, string>>
}

/** Names left out wherever they stand, as file sync leaves them out on a Host; `*.tmp` goes by its ending. */
const IGNORED = new Set([
  '.git', 'node_modules', '.venv', 'venv', '__pycache__', 'target', '.next', '.turbo', '.cache', '.npm', '.local',
  '.aeven-projects', '.aeven-cli', '.DS_Store', 'Thumbs.db', '.stversions', '.stfolder', '.stignore', '.aeven-workspace',
])
const ignored = (name: string): boolean => IGNORED.has(name) || name.endsWith('.tmp')

type Found = Omit<MirrorEntry, 'name'>
type Tree = Map<string, Found>

/** Every entry below a side's root, by path. */
async function walk(side: MirrorSide, signal: AbortSignal): Promise<Tree> {
  const tree: Tree = new Map()
  const queue = ['']
  for (let head = 0; head < queue.length; head++) {
    signal.throwIfAborted()
    const folder = queue[head] as string
    for (const entry of await side.list(folder)) {
      if (ignored(entry.name)) continue
      const path = folder === '' ? entry.name : `${folder}/${entry.name}`
      tree.set(path, { type: entry.type, stamp: entry.stamp, size: entry.size })
      if (entry.type === 'directory') queue.push(path)
    }
  }
  return tree
}

const two = (value: number): string => String(value).padStart(2, '0')

/**
 * The name of a conflict copy beside a file.
 * @param path - the file's path.
 * @param at - when the conflict was found.
 * @param device - seven capitals or digits naming the device whose version the copy is.
 * @returns the copy's path.
 */
export function conflictPath(path: string, at: Date, device: string): string {
  const slash = path.lastIndexOf('/') + 1
  const name = path.slice(slash)
  const dot = name.lastIndexOf('.')
  const stem = dot > 0 ? name.slice(0, dot) : name
  const date = `${String(at.getFullYear())}${two(at.getMonth() + 1)}${two(at.getDate())}-${two(at.getHours())}${two(at.getMinutes())}${two(at.getSeconds())}`
  return `${path.slice(0, slash)}${stem}.sync-conflict-${date}-${device}${dot > 0 ? name.slice(dot) : ''}`
}

/**
 * Run one pass.
 * @param port - both folders.
 * @param before - what the last pass left; empty for folders never mirrored.
 * @param options - `signal` ends the pass between two files; `now` and `device` name conflict copies; a file above
 * `maxBytes` on either side is not moved; `atOnce` files are moved at the same time.
 * @returns the state to keep for the next pass and what was done. A file whose step fails keeps the state it had, and
 * the pass goes on with the next. A pass the signal ends throws and keeps nothing, so the next one finds the files it
 * moved unchanged on both sides and only records them.
 */
export async function mirror(
  port: MirrorPort, before: MirrorState,
  options: { readonly signal: AbortSignal; readonly now: () => Date; readonly device: string; readonly maxBytes: number; readonly atOnce: number },
): Promise<MirrorResult> {
  const { signal } = options
  const [cloud, phone] = await Promise.all([walk(port.cloud, signal), walk(port.phone, signal)])
  const state: MirrorState = {}
  const pulled: string[] = []
  const pushed: string[] = []
  const removedOnPhone: string[] = []
  const removedInCloud: string[] = []
  const conflicts: Record<string, string> = {}
  const tooLarge: string[] = []
  const failed: Record<string, string> = {}

  /** Files sent this pass with the phone's stamp they had; the cloud's stamps are read per folder once all are sent. */
  const sent = new Map<string, string>()
  const pull = async (path: string, inCloud: string): Promise<void> => {
    await port.pull(path)
    pulled.push(path)
    const onPhone = await port.phone.stamp(path)
    if (onPhone !== undefined) state[path] = { cloud: inCloud, phone: onPhone }
  }
  const push = async (path: string): Promise<void> => {
    const onPhone = await port.phone.stamp(path)
    await port.push(path)
    pushed.push(path)
    if (onPhone !== undefined) sent.set(path, onPhone)
  }

  const files = new Set<string>()
  for (const [path, entry] of cloud) if (entry.type === 'file') files.add(path)
  for (const [path, entry] of phone) if (entry.type === 'file') files.add(path)
  for (const [path, kept] of Object.entries(before)) if (kept !== 'folder') files.add(path)

  const step = async (path: string): Promise<void> => {
    const inCloud = cloud.get(path)
    const onPhone = phone.get(path)
    const kept = before[path]
    const last = kept === undefined || kept === 'folder' ? undefined : kept
    // A name that is a file on one side and a folder on the other is left as it is.
    if (inCloud?.type === 'directory' || onPhone?.type === 'directory') return
    if ((inCloud?.size ?? 0) > options.maxBytes || (onPhone?.size ?? 0) > options.maxBytes) {
      tooLarge.push(path)
      if (last !== undefined) state[path] = last
      return
    }
    try {
      await one(path, inCloud, onPhone, last)
    } catch (error) {
      signal.throwIfAborted()
      failed[path] = error instanceof Error ? error.message : String(error)
      if (last !== undefined) state[path] = last
    }
  }
  const paths = [...files].sort()
  let next = 0
  const worker = async (): Promise<void> => {
    while (next < paths.length) {
      signal.throwIfAborted()
      await step(paths[next++] as string)
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, options.atOnce) }, worker))

  // One listing per folder that received files gives the stamps the cloud keeps for them.
  const listed = new Map<string, Promise<readonly MirrorEntry[]>>()
  for (const [path, onPhone] of sent) {
    const slash = path.lastIndexOf('/')
    const folder = slash < 0 ? '' : path.slice(0, slash)
    let entries = listed.get(folder)
    if (entries === undefined) listed.set(folder, entries = port.cloud.list(folder).catch(() => []))
    const inCloud = (await entries).find(entry => entry.name === path.slice(slash + 1))?.stamp
    if (inCloud !== undefined) state[path] = { cloud: inCloud, phone: onPhone }
  }
  for (const list of [pulled, pushed, removedOnPhone, removedInCloud, tooLarge]) list.sort()

  /** Bring one file's two sides together. */
  async function one(path: string, inCloud: Found | undefined, onPhone: Found | undefined, last: { cloud: string; phone: string } | undefined): Promise<void> {
    if (inCloud !== undefined && onPhone !== undefined) {
      const cloudChanged = last === undefined || inCloud.stamp !== last.cloud
      const phoneChanged = last === undefined || onPhone.stamp !== last.phone
      if (!cloudChanged && !phoneChanged && last !== undefined) state[path] = last
      else if (cloudChanged && !phoneChanged) await pull(path, inCloud.stamp)
      else if (!cloudChanged && phoneChanged) await push(path)
      else if (await port.same(path)) state[path] = { cloud: inCloud.stamp, phone: onPhone.stamp }
      else {
        const copy = conflictPath(path, options.now(), options.device)
        await port.renameOnPhone(path, copy)
        await pull(path, inCloud.stamp)
        await push(copy)
        conflicts[path] = copy
      }
    } else if (inCloud !== undefined) {
      // Gone from the phone: deleted there since the last pass, unless the cloud's changed meanwhile or is new.
      if (last !== undefined && inCloud.stamp === last.cloud) { await port.cloud.remove(path); removedInCloud.push(path) }
      else await pull(path, inCloud.stamp)
    } else if (onPhone !== undefined) {
      if (last !== undefined && onPhone.stamp === last.phone) { await port.phone.remove(path); removedOnPhone.push(path) }
      else await push(path)
    }
  }

  // Folders, deepest first, so one whose last file left is found empty.
  const gone = new Set([...removedInCloud, ...removedOnPhone])
  const holds = (tree: Tree, folder: string): boolean => [...tree.keys()].some(path => path.startsWith(`${folder}/`) && !gone.has(path))
  const folders = new Set<string>()
  for (const [path, entry] of cloud) if (entry.type === 'directory') folders.add(path)
  for (const [path, entry] of phone) if (entry.type === 'directory') folders.add(path)
  for (const path of [...folders].sort((left, right) => right.split('/').length - left.split('/').length || (left < right ? -1 : 1))) {
    signal.throwIfAborted()
    const inCloud = cloud.get(path)?.type === 'directory'
    const onPhone = phone.get(path)?.type === 'directory'
    if (cloud.get(path)?.type === 'file' || phone.get(path)?.type === 'file') continue
    if (inCloud && onPhone) { state[path] = 'folder'; continue }
    const [tree, side, removed] = inCloud ? [cloud, port.cloud, removedInCloud] as const : [phone, port.phone, removedOnPhone] as const
    const other = inCloud ? port.phone : port.cloud
    // It was on both sides and one removed it: it goes from the other too, once nothing is left in it.
    if (before[path] === 'folder' && !holds(tree, path)) { await side.remove(path); removed.push(path); gone.add(path); continue }
    await other.createFolder(path)
    state[path] = 'folder'
  }

  return { state, pulled, pushed, removedOnPhone, removedInCloud, conflicts, tooLarge, failed }
}
