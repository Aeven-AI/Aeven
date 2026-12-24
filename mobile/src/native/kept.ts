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
  for (const name of [...pending.keys()]) store(name)
  // Who leaves the app has seen it work, however short that was.
  if (starting.exists) starting.delete()
})

function store(name: string): void {
  const entry = pending.get(name)
  if (entry === undefined || folder === undefined) return
  clearTimeout(entry.timer)
  pending.delete(name)
  const file = new File(folder, plain(name))
  const value = entry.make()
  if (value === undefined) { if (file.exists) file.delete(); return }
  const text = JSON.stringify(value)
  if (text.length <= LONGEST) file.writeSync(text)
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
      pending.set(name, { make, timer: setTimeout(() => { idle(() => { store(name) }) }, STILL_MS) })
    },
  }
}

/** The start is over: what it read did not stop the app. */
export function started(): void {
  if (starting.exists) starting.delete()
  if (folder === undefined) return
  const files = folder.list().filter(entry => entry instanceof File)
  if (files.length <= MOST) return
  files.sort((a, b) => (b.modificationTime ?? 0) - (a.modificationTime ?? 0))
  for (const file of files.slice(MOST)) file.delete()
}

/** Delete everything kept, as the reader signs out. */
export function forgetKept(): void {
  for (const { timer } of pending.values()) clearTimeout(timer)
  pending.clear()
  folder = undefined
  if (root.exists) root.delete()
}
