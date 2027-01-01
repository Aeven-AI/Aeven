/**
 * What the app showed last, kept on the phone: the chat and Workspace lists and the chats opened, drawn at the next
 * start until the server answers.
 *
 * The files lie in the app's cache folder, which no backup copies and the system may empty. They belong to one reader and
 * one version of the app; those of another are deleted. A start that did not finish deletes them as well, so a value
 * that stops the app does so once.
 */

import { AppState } from 'react-native'
import Constants from 'expo-constants'
import { Directory, File, Paths } from 'expo-file-system'
import type { KeptValues } from '@aeven/client-connection/client'
import { window } from '../dom/document'

/** A value that keeps changing, as a reply that is being written does, is stored once it has been still for this long. */
const STILL_MS = 2000
/** Values kept; the ones written longest ago go first. */
const MOST = 40
/** A longer value would take longer to read than the server takes to answer. */
const LONGEST = 6_000_000

const root = new Directory(Paths.cache, 'kept')
const starting = new File(root, 'starting')
const plain = (name: string): string => name.replaceAll(/[^\w-]+/gu, '_')

/** Values waiting to be stored, and where: the folder of the reader who is signed in. */
const pending = new Map<string, { readonly make: () => unknown; readonly timer: ReturnType<typeof setTimeout> }>()
let folder: Directory | undefined
AppState.addEventListener('change', (state) => {
  if (state !== 'background') return
  // The system may stop the app at any moment from here on, so nothing is left to another thread.
  for (const name of [...pending.keys()]) { const made = take(name); if (made !== undefined) { turns.set(name, {}); made.file.writeSync(made.text) } }
  // Who leaves the app has seen it work, however short that was.
  if (starting.exists) starting.delete()
})

/** The latest write of each value; an older one that ends later is dropped. */
const turns = new Map<string, object>()
let writes = 0

/** Take a value off the waiting ones, with the file it goes to; undefined when nothing is to be written. */
function take(name: string): { readonly file: File; readonly text: string } | undefined {
  const entry = pending.get(name)
  if (entry === undefined || folder === undefined) return undefined
  clearTimeout(entry.timer)
  pending.delete(name)
  const file = new File(folder, plain(name))
  const value = entry.make()
  if (value === undefined) { turns.set(name, {}); if (file.exists) file.delete(); return undefined }
  const text = JSON.stringify(value)
  return text.length <= LONGEST ? { file, text } : undefined
}

/** Store a value on the storage's own thread, beside its file, whose place it takes once it is whole. */
async function store(name: string): Promise<void> {
  const made = take(name)
  const own = folder
  if (made === undefined || own === undefined) return
  const turn = {}
  turns.set(name, turn)
  // No value's own name holds a dot.
  const aside = new File(own, `${plain(name)}.${String(++writes)}`)
  try {
    await aside.write(made.text)
    // The reader may have signed out meanwhile, or a newer value been stored.
    if (folder === own && turns.get(name) === turn) aside.moveSync(made.file, { overwrite: true })
    else if (aside.exists) aside.delete()
  } catch { /* The folder was deleted under the write, or the storage is full: the next start asks the server. */ }
}

/**
 * Open the kept values of a reader, for the start that begins now.
 * @param reader - the reader's id.
 * @returns the values; {@link started} says when the start is over, {@link forgetKept} deletes them.
 */
export function keptValues(reader: string): KeptValues {
  const own = folder = new Directory(root, plain(`${reader}-${Constants.expoConfig?.version ?? ''}`))
  if (root.exists && (starting.exists || !own.exists)) root.delete()
  own.create({ intermediates: true, idempotent: true })
  starting.create({ overwrite: true })
  return {
    read: async (name) => {
      const file = new File(own, plain(name))
      if (!file.exists) return undefined
      // A file the system emptied or cut short reads as nothing kept.
      try { return JSON.parse(await file.text()) as unknown } catch { return undefined }
    },
    write: (name, make) => {
      clearTimeout(pending.get(name)?.timer)
      const idle = window.requestIdleCallback as (run: () => void) => number
      pending.set(name, { make, timer: setTimeout(() => { idle(() => { void store(name) }) }, STILL_MS) })
    },
  }
}

/** The start is over: what it read did not stop the app. */
export function started(): void {
  if (starting.exists) starting.delete()
  if (folder === undefined) return
  const all = folder.list().filter(entry => entry instanceof File)
  // Left by an app that ended during a write. One of this start that is under way fails for it and is made again at the next change.
  for (const file of all) if (file.name.includes('.')) file.delete()
  const files = all.filter(file => !file.name.includes('.'))
  if (files.length <= MOST) return
  files.sort((a, b) => (b.modificationTime ?? 0) - (a.modificationTime ?? 0))
  for (const file of files.slice(MOST)) file.delete()
}

/** Delete everything kept, as the reader signs out. */
export function forgetKept(): void {
  for (const { timer } of pending.values()) clearTimeout(timer)
  pending.clear()
  turns.clear()
  folder = undefined
  if (root.exists) root.delete()
}
