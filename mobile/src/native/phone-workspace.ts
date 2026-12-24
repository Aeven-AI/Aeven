/**
 * Keeps the workspace of the chat that is open as a folder on the phone, in the app's own documents, and mirrors it
 * with the workspace's files on the Host: when the chat opens, when the app comes back to the front, and when a reply
 * in the chat ends. Only folder workspaces have files to keep.
 */

import { Directory, File, Paths } from 'expo-file-system'
import { document, window } from '../dom/document'
import { copyInFront, type CopyChange, type PhoneCopy } from './phone-workspace-files'
import { hostTransfer, mirrorWorkspace, type CloudFiles } from './workspace-mirror-ends'

/** The largest file moved: what the Host receives in one request by default. */
const MAX_BYTES = 64 * 1024 * 1024
/** Files moved at the same time: enough to hide a request's waiting time without crowding the chat's own requests. */
const AT_ONCE = 4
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

/**
 * The folder a workspace is kept in: named after its title when first kept, and the same folder afterwards, also
 * when the workspace is renamed.
 */
function folderOf(workspace: Workspace): Directory {
  const root = new Directory(Paths.document, 'Workspaces')
  const bound = new File(kept(), `${workspace.workspaceId}.folder`)
  if (bound.exists) return new Directory(root, bound.textSync())
  const base = workspace.title.replace(/[/\\:*?"<>|\0]/gu, ' ').trim().replace(/^\.+/u, '') || 'Workspace'
  let name = base
  for (let count = 2; new Directory(root, name).exists; count += 1) name = `${base} ${String(count)}`
  bound.create({ intermediates: true })
  bound.writeSync(name)
  return new Directory(root, name)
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
    const [bound, state, root] = ['folder', 'json', 'root'].map(end => new File(kept(), `${workspace.workspaceId}.${end}`)) as [File, File, File]
    if (!bound.exists || !state.exists || !root.exists) return undefined
    const copy = { folder: new Directory(Paths.document, 'Workspaces', bound.textSync()), hostRoot: root.textSync() }
    if (!copy.folder.exists) return undefined
    copies.set(workspace.workspaceId, copy)
    return copy
  }

  const server = copyInFront(service, {
    copyOf,
    changed: (session) => { if (session === following?.session) void pass() },
    listed: (session) => { if (session === following?.session && !running && Date.now() - passed > LISTED_GAP_MS) void pass() },
    follow: (session, tell) => {
      const reader = { session, tell }
      readers.add(reader)
      return () => { readers.delete(reader) }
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
        folder: folderOf(workspace),
        stateFile: new File(kept(), `${workspace.workspaceId}.json`),
        files,
        transfer: hostTransfer(session),
        session,
        signal: stop.signal,
        device: deviceName(),
        maxBytes: MAX_BYTES,
        atOnce: AT_ONCE,
      })
      passed = Date.now()
      const root = new File(kept(), `${workspace.workspaceId}.root`)
      if (hostRoot !== undefined && !(root.exists && root.textSync() === hostRoot)) {
        root.create({ overwrite: true })
        root.writeSync(hostRoot)
        copies.delete(workspace.workspaceId)
      }
      const changes: CopyChange[] = [
        ...[...result.pulled, ...Object.values(result.conflicts)].map(path => ({ path, kind: 'changed' as const })),
        ...result.removedOnPhone.map(path => ({ path, kind: 'deleted' as const })),
      ]
      if (changes.length > 0) for (const reader of readers) if (workspaceOf(reader.session)?.workspaceId === workspace.workspaceId) reader.tell(changes)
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
    const stops = [sessions.list.subscribe(follow), workspaces.list.subscribe(() => { if (unlisted) void pass() })]
    document.addEventListener('visibilitychange', back)
    window.fileOnPhone = fileOnPhone
    follow()
    return () => {
      for (const stop of stops) stop()
      document.removeEventListener('visibilitychange', back)
      window.fileOnPhone = undefined
      following?.stop.abort()
      following = undefined
    }
  }, 'phone-workspace: mirror of the open chat')
}
