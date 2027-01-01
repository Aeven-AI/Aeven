/**
 * The recording under way, kept on the phone in case the system ends the app: its sound, written as it comes, and beside
 * it the transcript so far. The files lie in the app's cache folder, which no backup copies, one folder for each reader.
 */

import { Directory, File, Paths } from 'expo-file-system'
import type { LeftRecording, RecordingKeep } from '@aeven/client-ui-sidebar-meeting/client'
import { recorder } from '../../modules/recorder'
import { NativeBlob } from '../dom/blob'

const root = new Directory(Paths.cache, 'recording')
let folder = root
let current: string | undefined

/** `next` is the transcript while it is being written; it takes the place of `json` once it is whole. */
type Kind = 'aac' | 'json' | 'next' | 'm4a'
const part = (name: string, kind: Kind): File => new File(folder, `${name}.${kind}`)
/** Delete a recording's files, all of them unless told which. */
function drop(name: string, kinds: readonly Kind[] = ['aac', 'json', 'next', 'm4a']): void {
  for (const kind of kinds) { const file = part(name, kind); if (file.exists) file.delete() }
}

/** Keep the words beside the sound. The last whole transcript stays until the new one is written. */
function keepWords(name: string, recording: unknown): void {
  try {
    // The system may empty the cache folder while the app runs; the sound already written is then gone with it.
    folder.create({ intermediates: true, idempotent: true })
    const next = part(name, 'next')
    next.create({ overwrite: true })
    next.writeSync(JSON.stringify(recording))
    next.moveSync(part(name, 'json'), { overwrite: true })
  } catch (error) {
    // A full or refused storage costs the kept copy; the recording goes on, and the next words try again.
    console.warn('[recording] keep', error instanceof Error ? error.message : error)
  }
}

/** Address of the sound file of a recording that starts now. */
export function nextSound(): string {
  folder.create({ intermediates: true, idempotent: true })
  current = String(Date.now())
  return part(current, 'aac').uri
}

/**
 * Keep the recordings of a reader, for the start that begins now.
 * @param reader - the reader's id.
 * @returns what the Recorder writes to, and what an earlier run left.
 */
export function recordingKeep(reader: string): RecordingKeep {
  folder = new Directory(root, reader.replaceAll(/[^\w-]+/gu, '_'))
  current = undefined
  const before = folder.exists ? [...new Set(folder.list().map(entry => entry.name.replace(/\.\w+$/u, '')))] : []
  return {
    keep: (recording) => { if (current !== undefined) keepWords(current, recording) },
    // The finished sound stays for the Recorder's player.
    drop: () => { if (current !== undefined) drop(current, ['aac', 'json', 'next']); current = undefined },
    left: async () => {
      const found: LeftRecording[] = []
      for (const name of before) {
        // An app that ended between the two steps of a write left the whole transcript under its other name.
        const words = part(name, part(name, 'json').exists ? 'json' : 'next')
        // Without words there is nothing to save; one that was saved left only its finished sound, for its player.
        const sound = words.exists && part(name, 'aac').exists ? await recorder?.finishFile(part(name, 'aac').uri) : undefined
        if (sound == null) { drop(name); continue }
        try {
          found.push({
            ...JSON.parse(await words.text()) as Pick<LeftRecording, 'startedAt' | 'segments'>, durationMs: Math.round(sound.seconds * 1000),
            audio: new NativeBlob([], { type: 'audio/mp4', uri: sound.uri, size: sound.size }) as unknown as Blob, drop: () => { drop(name) },
          })
        } catch { /* The app ended while it wrote the words. */ drop(name) }
      }
      return found
    },
  }
}
