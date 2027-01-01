/**
 * Keeps the workspace of the chat that is open as a folder on the phone, in the app's own documents, and mirrors it
 * with the workspace's files on the Host: when the chat opens, when the app comes back to the front, and when a reply
 * in the chat ends. Only folder workspaces have files to keep.
 *
 * The folders belong to the account that is signed in. At a sign-out they move out of the Files app to a hidden folder of
 * that account, with everything in them, and its next sign-in brings them back.
 */

import { Directory, File, Paths } from 'expo-file-system'
import { publishedReader } from '@aeven/client-ui-auth-aeven'
import { document, window } from '../dom/document'
import { copyInFront, type CopyChange, type PhoneCopy } from './phone-workspace-files'
import { clearArrivals, hostTransfer, mirrorWorkspace, type CloudFiles } from './workspace-mirror-ends'

/** The largest file moved: what the Host receives in one request by default. */
const MAX_BYTES = 64 * 1024 * 1024
/** Files moved at the same time: enough to hide a request's waiting time without crowding the chat's own requests. */
const AT_ONCE = 4
/** A file above this size moves beside none of its like, so the files on their way take little more memory than the largest. */
const ALONE_BYTES = 8 * 1024 * 1024
/** A reader listing the root starts a pass when the last one ended longer ago than this. */
const LISTED_GAP_MS = 30_000

interface Workspace { readonly workspaceId: string; readonly kind: string; readonly title: string; readonly sessionIds: readonly string[] }
interface Workspaces { readonly list: { getSnapshot(): { readonly items: readonly Workspace[] }; subscribe(listener: () => void): () => void } }
interface Sessions {
  readonly list: {
    getSnapshot(): { readonly current: string | undefined; readonly byId: Readonly<Record<string, { readonly running: boolean } | undefined>> }
    subscribe(listener: () => void): () => void
  }
}
interface Scope { get(name: string): object | undefined; effect(make: () => () => void, label: string): void }

/** Where the app keeps what it knows about its folders; a name starting with a dot stays out of the Files app. */
const kept = (): Directory => new Directory(Paths.document, '.aeven-workspaces')
/** The folders of the account that is signed in, which the Files app shows on an iPhone and iPad. */
const shown = (): Directory => new Directory(Paths.document, 'Workspaces')
/** What belongs to one account: the state of its folders and, while it is not signed in, the folders. */
const ownOf = (reader: string): Directory => new Directory(kept(), reader)
const restingOf = (reader: string): Directory => new Directory(ownOf(reader), 'Workspaces')
/** Folders from before they belonged to an account, until the account whose workspace one is signs in. */
const unclaimed = (): Directory => new Directory(kept(), 'Workspaces')

/** Seven capitals or digits naming this phone in a conflict copy's name, made once. */
function deviceName(): string {
  const file = new File(kept(), 'device')
  if (file.exists) return file.textSync()
  const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  const made = Array.from({ length: 7 }, () => letters[Math.floor(Math.random() * letters.length)]).join('')
  file.create({ intermediates: true })
  file.writeSync(made)
  return made
}

/** A name nothing in a folder has: the one asked for, or that with a number. */
function freeName(folder: Directory, base: string): string {
  const taken = new Set(folder.exists ? folder.list().map(entry => entry.name.toLowerCase()) : [])
  let name = base
  for (let count = 2; taken.has(name.toLowerCase()); count += 1) name = `${base} ${String(count)}`
  return name
}

/** Move what is in a folder to another. An entry there that has the same name takes a free one; nothing is deleted. */
function moveAll(from: Directory, to: Directory): void {
  if (!from.exists) return
  to.create({ intermediates: true, idempotent: true })
  for (const entry of from.list()) {
    const { name } = entry
    to.list().find(other => other.name.toLowerCase() === name.toLowerCase())?.rename(freeName(to, name))
    if (entry instanceof Directory) entry.moveSync(new Directory(to, name))
    else entry.moveSync(new File(to, name))
  }
}

/**
 * Let the folders of one account stand in the Files app, and put away those of the account before it. Every step can
 * be repeated, so an app that ends in between goes on at its next start.
 * @param reader - the account that is signed in, or undefined when none is.
 */
export function showFoldersOf(reader: string | undefined): void {
  const holder = new File(kept(), 'reader')
  const before = holder.exists ? holder.textSync() : ''
  if (before !== (reader ?? '')) {
    if (before !== '') moveAll(shown(), restingOf(before))
    holder.create({ intermediates: true, overwrite: true })
    holder.writeSync(reader ?? '')
  }
  if (reader !== undefined) moveAll(restingOf(reader), shown())
}

/**
 * Put the folders from before they belonged to an account out of sight; {@link claim} brings each one back.
 * @returns the ids of their workspaces.
 */
export function putUnclaimedAway(): Set<string> {
  const ids = new Set<string>()
  if (!kept().exists) return ids
  // Once an account has been noted, a folder on show is that account's own.
  const noted = new File(kept(), 'reader').exists
  for (const entry of kept().list()) {
    if (!(entry instanceof File) || !entry.name.endsWith('.folder')) continue
    ids.add(entry.name.slice(0, -'.folder'.length))
    if (noted) continue
    const name = entry.textSync()
    const folder = new Directory(shown(), name)
    if (!folder.exists || new Directory(unclaimed(), name).exists) continue
    unclaimed().create({ intermediates: true, idempotent: true })
    folder.moveSync(new Directory(unclaimed(), name))
  }
  return ids
}

/**
 * Give a folder from before they belonged to an account to the account that has its workspace, with what the last pass left.
 * @param reader - the account that is signed in.
 * @param workspaceId - one of its workspaces.
 */
export function claim(reader: string, workspaceId: string): void {
  const old = (end: string): File => new File(kept(), `${workspaceId}.${end}`)
  const own = (end: string): File => new File(ownOf(reader), `${workspaceId}.${end}`)
  if (!old('folder').exists) return
  const folder = new Directory(unclaimed(), old('folder').textSync())
  // An account that began the folder anew keeps the new one, and the old one stays where it is.
  const name = own('folder').exists ? own('folder').textSync() : freeName(shown(), folder.name)
  if (!folder.exists || new Directory(shown(), name).exists) return
  shown().create({ intermediates: true, idempotent: true })
  ownOf(reader).create({ intermediates: true, idempotent: true })
  for (const end of ['json', 'root']) if (old(end).exists) old(end).moveSync(own(end), { overwrite: true })
  own('folder').create({ overwrite: true })
  own('folder').writeSync(name)
  folder.moveSync(new Directory(shown(), name))
  old('folder').delete()
}

/**
 * The folder a workspace is kept in: named after its title when first kept, and the same folder afterwards, also
 * when the workspace is renamed.
 */
function folderOf(reader: string, workspace: Workspace): Directory {
  const bound = new File(ownOf(reader), `${workspace.workspaceId}.folder`)
  if (bound.exists) return new Directory(shown(), bound.textSync())
  const name = freeName(shown(), workspace.title.replace(/[/\\:*?"<>|\0]/gu, ' ').trim().replace(/^\.+/u, '') || 'Workspace')
  bound.create({ intermediates: true })
  bound.writeSync(name)
  return new Directory(shown(), name)
}

export const name = 'phone-workspace'
export const inject = ['remote', 'remote.workspaceFiles', 'workspaces', 'sessions']

/**
 * Follow the open chat and mirror its workspace.
 * @param ctx - the client's context, with the Host's file calls and the workspaces.
 */
export function apply(ctx: Scope): void {
  const service = ctx.get('remote.workspaceFiles')
  if (service === undefined) return
  const workspaces = ctx.get('workspaces') as Workspaces
  const sessions = ctx.get('sessions') as Sessions
  // A deployment without sign-in has one reader, who has no id.
  const reader = (publishedReader()?.userId ?? 'local').replaceAll(/[^\w-]+/gu, '_')
  const own = ownOf(reader)
  clearArrivals()
  const waiting = putUnclaimedAway()
  showFoldersOf(reader)
  /** Take back the folders of this reader's workspaces that no account has claimed. */
  const claimListed = (): void => {
    if (waiting.size === 0) return
    for (const { workspaceId } of workspaces.list.getSnapshot().items) {
      if (!waiting.delete(workspaceId)) continue
      try {
        claim(reader, workspaceId)
      } catch (error) {
        // Storage refused a move; the folder stays where it is for the next start, and until then the Host answers for it.
        console.warn('[phone-workspace]', error instanceof Error ? error.message : error)
      }
    }
  }
  claimListed()
  let following: { readonly session: string; readonly stop: AbortController } | undefined
  let running = false
  let again = false
  // The chat's workspace was not in the list yet: the pass waits for the list.
  let unlisted = false
  // When the last pass ended, for a reader that lists the root while none runs.
  let passed = 0
  const readers = new Set<{ readonly session: string; tell(changes: readonly CopyChange[]): void }>()
  const copies = new Map<string, PhoneCopy>()
  const workspaceOf = (session: string): Workspace | undefined => workspaces.list.getSnapshot().items.find(item => item.sessionIds.includes(session))

  /** The copy of a session's workspace, once a pass has finished for it and its root on the Host is known. */
  const copyOf = (session: string): PhoneCopy | undefined => {
    const workspace = workspaceOf(session)
    if (workspace?.kind !== 'folder') return undefined
    const known = copies.get(workspace.workspaceId)
    if (known !== undefined) return known.folder.exists ? known : undefined
    const [bound, state, root] = ['folder', 'json', 'root'].map(end => new File(own, `${workspace.workspaceId}.${end}`)) as [File, File, File]
    if (!bound.exists || !state.exists || !root.exists) return undefined
    const copy = { folder: new Directory(shown(), bound.textSync()), hostRoot: root.textSync() }
    if (!copy.folder.exists) return undefined
    copies.set(workspace.workspaceId, copy)
    return copy
  }

  const server = copyInFront(service, {
    copyOf,
    changed: (session) => { if (session === following?.session) void pass() },
    listed: (session) => { if (session === following?.session && !running && Date.now() - passed > LISTED_GAP_MS) void pass() },
    follow: (session, tell) => {
      const told = { session, tell }
      readers.add(told)
      return () => { readers.delete(told) }
    },
  }) as unknown as CloudFiles

  /** One pass for the open chat's workspace; a pass asked for while one runs follows it. */
  const pass = async (): Promise<void> => {
    if (following === undefined) return
    if (running) { again = true; return }
    running = true
    const { session, stop } = following
    try {
      const workspace = workspaces.list.getSnapshot().items.find(item => item.sessionIds.includes(session))
      unlisted = workspace === undefined
      if (workspace?.kind !== 'folder') return
      let hostRoot: string | undefined
      // The mirror reads the Host itself, never the copy in front of it; its listing of the root names the root.
      const files: CloudFiles = {
        list: async (...asked) => {
          const answer = await server.list(...asked)
          if (asked[1] === '' && answer.ok) hostRoot = (answer.value as { readonly root?: string }).root
          return answer
        },
        createFolder: (...asked) => server.createFolder(...asked),
        deleteEntry: (...asked) => server.deleteEntry(...asked),
      }
      const result = await mirrorWorkspace({
        folder: folderOf(reader, workspace),
        stateFile: new File(own, `${workspace.workspaceId}.json`),
        files,
        transfer: hostTransfer(session),
        session,
        signal: stop.signal,
        device: deviceName(),
        maxBytes: MAX_BYTES,
        atOnce: AT_ONCE,
        aloneBytes: ALONE_BYTES,
      })
      passed = Date.now()
      const root = new File(own, `${workspace.workspaceId}.root`)
      if (hostRoot !== undefined && !(root.exists && root.textSync() === hostRoot)) {
        root.create({ overwrite: true })
        root.writeSync(hostRoot)
        copies.delete(workspace.workspaceId)
      }
      const changes: CopyChange[] = [
        ...[...result.pulled, ...Object.values(result.conflicts)].map(path => ({ path, kind: 'changed' as const })),
        ...result.removedOnPhone.map(path => ({ path, kind: 'deleted' as const })),
      ]
      if (changes.length > 0) for (const { session: told, tell } of readers) if (workspaceOf(told)?.workspaceId === workspace.workspaceId) tell(changes)
    } catch (error) {
      if (!stop.signal.aborted) console.warn('[phone-workspace]', error instanceof Error ? error.message : error)
    } finally {
      running = false
      if (again) { again = false; void pass() }
    }
  }

  // Whether the open chat was answering when the list last told: files a reply wrote are fetched when it ends.
  let answering = false

  /**
   * Follow the chat that is open. The Host's change stream is not read: on Æven Cloud its first reader has the server
   * walk the whole workspace, which a chat that only opens must not cost.
   */
  const follow = (): void => {
    const { current: session, byId } = sessions.list.getSnapshot()
    const was = answering
    answering = session !== undefined && byId[session]?.running === true
    if (session === following?.session) {
      if (was && !answering) void pass()
      return
    }
    following?.stop.abort()
    following = session === undefined ? undefined : { session, stop: new AbortController() }
    void pass()
  }

  // Pictures, films and sounds of a kept workspace come from the phone's copy; an address found there once stays.
  const onPhone = new Map<string, string>()
  const served = `${window.location.origin}/api/workspace-file?`
  const fileOnPhone = (url: string): string => {
    if (!url.startsWith(served)) return url
    const known = onPhone.get(url)
    if (known !== undefined) return known
    const asked = new URL(url).searchParams
    const [session, path] = [asked.get('sessionId'), asked.get('path')]
    const copy = session === null || path === null || asked.has('download') ? undefined : copyOf(session)
    if (copy === undefined || path === null) return url
    const inside = path === copy.hostRoot ? undefined : path.startsWith(`${copy.hostRoot}/`) ? path.slice(copy.hostRoot.length + 1) : path.startsWith('/') ? undefined : path
    const file = inside === undefined ? undefined : new File(copy.folder, ...inside.split('/'))
    if (file?.exists !== true) return url
    onPhone.set(url, file.uri)
    return file.uri
  }

  const back = (): void => { if (document.visibilityState === 'visible') void pass() }
  ctx.effect(() => {
    const stops = [sessions.list.subscribe(follow), workspaces.list.subscribe(() => { claimListed(); if (unlisted) void pass() })]
    document.addEventListener('visibilitychange', back)
    window.fileOnPhone = fileOnPhone
    follow()
    return () => {
      for (const stop of stops) stop()
      document.removeEventListener('visibilitychange', back)
      window.fileOnPhone = undefined
      following?.stop.abort()
      following = undefined
      try {
        showFoldersOf(undefined)
      } catch (error) {
        // Storage refused a move. The sign-out goes on, and the next start puts the rest away before it shows another account's.
        console.warn('[phone-workspace]', error instanceof Error ? error.message : error)
      }
    }
  }, 'phone-workspace: mirror of the open chat')
}
