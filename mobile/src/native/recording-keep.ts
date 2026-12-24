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

const part = (name: string, kind: 'aac' | 'json' | 'm4a'): File => new File(folder, `${name}.${kind}`)
/** Delete a recording's files, all of them unless told which. */
function drop(name: string, kinds: readonly ('aac' | 'json' | 'm4a')[] = ['aac', 'json', 'm4a']): void {
  for (const kind of kinds) { const file = part(name, kind); if (file.exists) file.delete() }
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
    keep: (recording) => { if (current !== undefined) part(current, 'json').writeSync(JSON.stringify(recording)) },
    // The finished sound stays for the Recorder's player.
    drop: () => { if (current !== undefined) drop(current, ['aac', 'json']); current = undefined },
    left: async () => {
      const found: LeftRecording[] = []
      for (const name of before) {
        const words = part(name, 'json')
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
