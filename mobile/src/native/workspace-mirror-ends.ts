/**
 * The two ends `workspace-mirror.ts` works between: a folder in the app's own storage, and a workspace's folder as a
 * Host's file calls reach it. A pass's state is kept beside the phone's folders, one file per workspace.
 */

import { Directory, File, Paths } from 'expo-file-system'
import { window } from '../dom/document'
import { workspaceFileUrl } from '../../../packages/client/ui-primitives/src/workspace-file-url'
import { breather } from './phone-files'
import { mirror, type MirrorEntry, type MirrorPort, type MirrorResult, type MirrorSide, type MirrorState } from './workspace-mirror'

/** A Host's answer: the value, or a refusal with its code. */
type Answer<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: { readonly code: string; readonly message: string } }

/** The file calls of a Host the mirror uses, as `remote.workspaceFiles` has them, for one session's workspace. */
export interface CloudFiles {
  list(session: string, path: string, signal: AbortSignal): Promise<Answer<{ readonly entries: ReadonlyArray<{ readonly name: string; readonly type: string; readonly size: number | null; readonly stamp: string | null }>; readonly truncated?: boolean }>>
  createFolder(session: string, folder: string, name: string, signal: AbortSignal): Promise<Answer<unknown>>
  deleteEntry(session: string, path: string, signal: AbortSignal): Promise<Answer<unknown>>
}

/** How a file's bytes travel between the phone and the Host. */
export interface CloudTransfer {
  /** Write a file of the workspace to a file on the phone, replacing it. */
  download(path: string, to: File, signal: AbortSignal): Promise<void>
  /** Write a file on the phone to the workspace, in a folder that exists there, replacing the file there or making it. */
  upload(path: string, from: File, signal: AbortSignal): Promise<void>
}

/** A refusal of the Host, with its code for the caller. */
export class CloudRefusal extends Error {
  constructor(readonly code: string, message: string) { super(message) }
}

const valueOf = <T>(answer: Answer<T>): T => {
  if (answer.ok) return answer.value
  throw new CloudRefusal(answer.error.code, answer.error.message)
}
const parentOf = (path: string): string => path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : ''
const nameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1)

/**
 * A folder of the app's own storage as one side.
 * @param folder - the folder; it must exist.
 * @returns the side, the file a path names, and the stamp of the file there now.
 */
export function phoneSide(folder: Directory): { readonly side: MirrorSide; fileAt(path: string): File; stampAt(path: string): string | undefined } {
  const directory = (path: string): Directory => path === '' ? folder : new Directory(folder, ...path.split('/'))
  const fileAt = (path: string): File => new File(folder, ...path.split('/'))
  const stampOf = (file: File): string => `${String(file.modificationTime ?? 0)}:${String(file.size ?? 0)}`
  const stampAt = (path: string): string | undefined => { const file = fileAt(path); return file.exists ? stampOf(file) : undefined }
  const breathe = breather()
  const side: MirrorSide = {
    list: async (path) => {
      await breathe()
      return directory(path).list().map((child): MirrorEntry => child instanceof File
        ? { name: child.name, type: 'file', stamp: stampOf(child), size: child.size ?? 0 }
        : { name: child.name, type: 'directory', stamp: '' })
    },
    stamp: path => Promise.resolve(stampAt(path)),
    createFolder: (path) => { directory(path).create({ intermediates: true, idempotent: true }); return Promise.resolve() },
    remove: (path) => {
      const asFolder = directory(path)
      if (asFolder.exists) asFolder.delete()
      else { const file = fileAt(path); if (file.exists) file.delete() }
      return Promise.resolve()
    },
  }
  return { side, fileAt, stampAt }
}

/**
 * A workspace's folder on a Host as the other side.
 * @param files - the Host's file calls.
 * @param session - a session of the workspace, which the calls are made for.
 * @param signal - ends the calls.
 * @returns the side.
 */
export function cloudSide(files: CloudFiles, session: string, signal: AbortSignal): MirrorSide {
  const partial = new Set<string>()
  const entriesOf = async (path: string) => {
    const { entries, truncated } = valueOf(await files.list(session, path, signal))
    if (truncated === true) partial.add(path)
    return entries
  }
  const createFolder = async (path: string): Promise<void> => {
    if (path === '') return
    await createFolder(parentOf(path))
    const made = await files.createFolder(session, parentOf(path), nameOf(path), signal)
    if (!made.ok && made.error.code !== 'workspace-file/exists') valueOf(made)
  }
  return {
    partial,
    list: async (path) => (await entriesOf(path)).flatMap((entry): MirrorEntry[] => entry.type === 'file'
      ? [{ name: entry.name, type: 'file', stamp: entry.stamp ?? String(entry.size), size: entry.size ?? 0 }]
      : entry.type === 'directory' ? [{ name: entry.name, type: 'directory', stamp: '' }] : []),
    stamp: async (path) => {
      const listed = await files.list(session, parentOf(path), signal)
      if (!listed.ok) return undefined
      const entry = listed.value.entries.find(candidate => candidate.name === nameOf(path) && candidate.type === 'file')
      return entry === undefined ? undefined : entry.stamp ?? String(entry.size)
    },
    createFolder,
    remove: async (path) => {
      const removed = await files.deleteEntry(session, path, signal)
      if (!removed.ok && removed.error.code !== 'workspace-file/not-found') valueOf(removed)
    },
  }
}

/** The options of one run. */
export interface MirrorRun {
  /** The folder on the phone; it is made when missing. */
  readonly folder: Directory
  /** Where the state of the last pass is kept. */
  readonly stateFile: File
  readonly files: CloudFiles
  readonly transfer: CloudTransfer
  readonly session: string
  readonly signal: AbortSignal
  /** Seven capitals or digits naming this phone in a conflict copy's name. */
  readonly device: string
  /** The largest file moved, in bytes: what the Host receives in one request. */
  readonly maxBytes: number
  /** How many files are moved at the same time. */
  readonly atOnce: number
  /** A file above this size, in bytes, is moved beside none of its like. */
  readonly aloneBytes: number
}

/** Files on their way, outside the folders the reader sees. */
const arriving = (): Directory => new Directory(Paths.cache, 'mirror')
let arrivals = 0
/** Another file for each download: several are under way at the same time. */
function arrival(): File {
  const folder = arriving()
  folder.create({ intermediates: true, idempotent: true })
  return new File(folder, `${String(Date.now())}-${String(++arrivals)}`)
}

/** Delete what an app that ended during a download left behind. Called before the first pass. */
export function clearArrivals(): void { if (arriving().exists) arriving().delete() }

/**
 * Run one pass between a folder on the phone and a workspace on a Host, and keep its state.
 * @param run - both ends.
 * @returns what the pass did.
 */
export async function mirrorWorkspace(run: MirrorRun): Promise<MirrorResult> {
  const { folder, stateFile, files, transfer, session, signal } = run
  // A folder that is gone while its state was kept was removed as a whole, not file by file: the pass starts as for a
  // folder never mirrored, so the workspace's files come back and none is removed from the Host.
  const fresh = !folder.exists
  if (fresh) folder.create({ intermediates: true, idempotent: true })
  const phone = phoneSide(folder)
  const cloud = cloudSide(files, session, signal)
  const made = new Set([''])
  const port: MirrorPort = {
    cloud,
    phone: phone.side,
    pull: async (path, replaces) => {
      const whole = arrival()
      try {
        await transfer.download(path, whole, signal)
        // From here to the move nothing else runs, so no change of the reader's comes between.
        signal.throwIfAborted()
        if (phone.stampAt(path) !== replaces) throw new Error(`"${path}" changed on the phone during its download`)
      } catch (error) {
        if (whole.exists) whole.delete()
        throw error
      }
      const target = phone.fileAt(path)
      if (!target.parentDirectory.exists) target.parentDirectory.create({ intermediates: true, idempotent: true })
      whole.moveSync(target, { overwrite: true })
    },
    push: async (path) => {
      const parent = parentOf(path)
      if (!made.has(parent)) await cloud.createFolder(parent)
      made.add(parent)
      await transfer.upload(path, phone.fileAt(path), signal)
    },
    same: async (path) => {
      const theirs = arrival()
      try {
        await transfer.download(path, theirs, signal)
        return await theirs.digest('SHA-256') === await phone.fileAt(path).digest('SHA-256')
      } finally {
        if (theirs.exists) theirs.delete()
      }
    },
    renameOnPhone: async (from, to) => { await phone.fileAt(from).move(phone.fileAt(to)) },
  }
  // The state is written beside its file and then takes its place, so an app that ends meanwhile leaves one of the two whole.
  const next = new File(stateFile.parentDirectory, `${stateFile.name}.next`)
  const last = fresh ? undefined : [stateFile, next].find(file => file.exists)
  let before: MirrorState = {}
  if (last !== undefined) {
    try {
      before = JSON.parse(await last.text()) as MirrorState
    } catch {
      // A first state cut short by the app's end reads as none: the pass then compares the files themselves.
    }
  }
  const result = await mirror(port, before, { signal, now: () => new Date(), device: run.device, maxBytes: run.maxBytes, atOnce: run.atOnce, aloneBytes: run.aloneBytes })
  next.create({ intermediates: true, overwrite: true })
  await next.write(JSON.stringify(result.state))
  next.moveSync(stateFile, { overwrite: true })
  return result
}

/**
 * A workspace's files over the Host's own file route, signed in as the app is.
 * @param session - a session of the workspace.
 * @returns the transfer.
 * @throws CloudRefusal with the answer's status for a file the Host does not give or take.
 */
export function hostTransfer(session: string): CloudTransfer {
  const send = window['fetch'] as typeof fetch
  const answered = async (path: string, response: Response): Promise<Response> => {
    if (response.ok) return response
    throw new CloudRefusal(String(response.status), `"${path}": ${await response.text()}`)
  }
  return {
    download: async (path, to, signal) => {
      const response = await answered(path, await send(workspaceFileUrl(session, path), { credentials: 'include', signal }))
      if (!to.exists) to.create()
      await to.write(new Uint8Array(await response.arrayBuffer()))
    },
    upload: async (path, from, signal) => {
      await answered(path, await send(workspaceFileUrl(session, path), { method: 'POST', credentials: 'include', body: await from.bytes(), signal }))
    },
  }
}
