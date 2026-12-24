/**
 * Puts the phone's copy of a workspace in front of the Host's file calls (`remote.workspaceFiles`), so the Files pane
 * and every other reader of a workspace's files get them from the phone: at once, and without a connection.
 *
 * A session whose workspace has no finished copy on the phone is answered by the Host as before. With a copy, listing,
 * reading, counting and searching read the phone; a path the copy does not hold (a name the mirror leaves out, a file
 * above its size limit) is asked of the Host, for a change too. Saving, creating, renaming, copying and deleting
 * otherwise change the phone's copy, and the mirror brings the change to the Host. Earlier versions and stored copies stay the Host's.
 *
 * The callers keep the Host's paths: an absolute path under the workspace's root on the Host names the same file in
 * the copy, and answers name the Host's root and absolute paths again.
 */

import type { Directory } from 'expo-file-system'

import { phoneFiles } from './phone-files'

type Call = (...args: never[]) => unknown
interface Failure { readonly ok: false; readonly error: { readonly code: string } }
type Answer = { readonly ok: true; readonly value: unknown } | Failure

/** A workspace's finished copy on the phone and the workspace's root on the Host. */
export interface PhoneCopy { readonly folder: Directory; readonly hostRoot: string }
/** One change of the copy, in the form of the Host's change stream. */
export interface CopyChange { readonly path: string; readonly kind: 'created' | 'changed' | 'deleted' }

/** What the mirror's owner gives and hears. */
export interface CopyOwner {
  /** The copy a session's workspace has, or undefined while the Host answers for it. */
  copyOf(session: string): PhoneCopy | undefined
  /** A file call changed the copy of a session's workspace. */
  changed(session: string): void
  /** A reader listed the root of a session's workspace, as a pane does when it opens or is refreshed. */
  listed(session: string): void
  /** Hear what the mirror changes in the copy of a session's workspace; the returned function stops it. */
  follow(session: string, tell: (changes: readonly CopyChange[]) => void): () => void
}

/** How long the first question about a workspace's write access waits for the Host before the copy answers alone. */
const ACCESS_WAIT_MS = 2000

/** Calls that read, with the place of their path among the arguments. */
const READS: Readonly<Record<string, number>> = { list: 1, read: 1, open: 1, count: 1, search: 2 }
/** Calls that change the copy. */
const CHANGES: Readonly<Record<string, number>> = { write: 1, createFile: 1, createFolder: 1, rename: 1, duplicate: 1, deleteEntry: 1 }

/**
 * Replace the file calls of a Host by ones that ask the phone's copy first.
 * @param files - the client's `remote.workspaceFiles`; its calls are replaced in place.
 * @param owner - the mirror's owner.
 * @returns the Host's own calls, for the mirror itself.
 */
export function copyInFront(files: object, owner: CopyOwner): Record<string, Call> {
  const server: Record<string, Call> = {}
  const local = new Map<string, ReturnType<typeof phoneFiles>>()
  const localOf = (copy: PhoneCopy): ReturnType<typeof phoneFiles> => {
    let found = local.get(copy.folder.uri)
    if (found === undefined) local.set(copy.folder.uri, found = phoneFiles(copy.folder))
    return found
  }
  /** A path as the copy names it, or undefined for one outside the workspace. */
  const inside = (path: string, hostRoot: string): string | undefined => {
    if (path === hostRoot) return ''
    if (path.startsWith(`${hostRoot}/`)) return path.slice(hostRoot.length + 1)
    return path.startsWith('/') ? undefined : path
  }
  /** An answer of the copy with the Host's root and absolute paths in it. */
  const asHost = (answer: Answer, phoneRoot: string, hostRoot: string): Answer => {
    if (!answer.ok || typeof answer.value !== 'object' || answer.value === null) return answer
    const value = { ...answer.value } as Record<string, unknown>
    for (const key of ['root', 'absolutePath']) {
      const path = value[key]
      if (typeof path === 'string' && (path === phoneRoot || path.startsWith(`${phoneRoot}/`))) value[key] = hostRoot + path.slice(phoneRoot.length)
    }
    return { ok: true, value }
  }

  const replace = (method: string, make: (ask: Call) => Call): void => {
    const own = Object.getOwnPropertyDescriptor(files, method)
    if (own?.get === undefined) throw new Error(`The file call ${method} is missing`)
    const ask = ((...args: never[]) => (own.get?.call(files) as Call)(...args)) as Call
    server[method] = ask
    Object.defineProperty(files, method, { configurable: true, enumerable: true, get: () => make(ask) })
  }

  for (const [method, at] of Object.entries({ ...READS, ...CHANGES })) {
    const changes = method in CHANGES
    replace(method, ask => (async (...args: unknown[]): Promise<unknown> => {
      const session = args[0] as string
      const copy = owner.copyOf(session)
      const path = copy === undefined ? undefined : inside(args[at] as string, copy.hostRoot)
      if (copy === undefined || path === undefined) return (ask as (...all: unknown[]) => unknown)(...args)
      const phone = localOf(copy)
      const asked = [...args]
      asked[at] = path
      const answer = asHost(await (phone.workspaceFiles[method as keyof typeof phone.workspaceFiles] as (...all: unknown[]) => Promise<Answer>)(...asked), phone.root, copy.hostRoot)
      // What the copy does not hold is the Host's to answer: a name the mirror leaves out, a file above its limit.
      if (!answer.ok && answer.error.code === 'workspace-file/not-found') return (ask as (...all: unknown[]) => unknown)(...args)
      if (changes && answer.ok) owner.changed(session)
      else if (method === 'list' && path === '') owner.listed(session)
      return answer
    }) as Call)
  }

  // Whether the workspace may be changed and whether a delete can be undone are the Host's to say: the mirror brings
  // every change there. Without a connection the Host's last answer stands, and before any answer a delete counts as final.
  const allowed = new Map<string, { readonly writable: boolean; readonly reason: unknown; readonly trash: boolean }>()
  replace('access', ask => (async (session: string, ...rest: unknown[]): Promise<unknown> => {
    const copy = owner.copyOf(session)
    if (copy === undefined) return (ask as (...all: unknown[]) => unknown)(session, ...rest)
    const told = Promise.resolve((ask as (...all: unknown[]) => unknown)(session, ...rest)).then((host) => {
      const answer = host as Answer
      if (answer.ok) allowed.set(copy.hostRoot, answer.value as { readonly writable: boolean; readonly reason: unknown; readonly trash: boolean })
    }, () => undefined)
    // The first answer is waited for briefly; later ones only renew what is known.
    if (!allowed.has(copy.hostRoot)) await Promise.race([told, new Promise((resolve) => { setTimeout(resolve, ACCESS_WAIT_MS) })])
    return { ok: true, value: { ...allowed.get(copy.hostRoot) ?? { writable: true, reason: null, trash: false }, watch: true } }
  }) as Call)

  replace('changes', ask => ((session: string, signal: AbortSignal): unknown => {
    if (owner.copyOf(session) === undefined) return (ask as (...all: unknown[]) => unknown)(session, signal)
    return (async function* followed(): AsyncGenerator<{ readonly changes: readonly CopyChange[] }> {
      const waiting: Array<readonly CopyChange[]> = []
      let wake: () => void = () => {}
      const stop = owner.follow(session, (changes) => { waiting.push(changes); wake() })
      const ended = (): void => { wake() }
      signal.addEventListener('abort', ended, { once: true })
      try {
        // The opening batch is empty and confirms the watch, as the Host's does.
        yield { changes: [] }
        while (!signal.aborted) {
          const next = waiting.shift()
          if (next !== undefined) yield { changes: next }
          else await new Promise<void>((resolve) => { wake = resolve })
        }
      } finally {
        stop()
        signal.removeEventListener('abort', ended)
      }
    })()
  }) as Call)

  return server
}
