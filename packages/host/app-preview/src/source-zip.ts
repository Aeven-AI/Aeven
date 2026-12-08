/**
 * A zip archive of files read one at a time as the download asks for them, for an app's Download source: the Host
 * holds one file's bytes at a time, whatever the archive's size.
 * @module
 */

import { Zip, ZipDeflate } from 'fflate'

/** One file of the archive: its name inside the archive, `/`-separated, and what reads it. */
export interface ZipSourceEntry<T> {
  readonly name: string
  readonly file: T
}

/**
 * Stream a zip of the entries, reading each file only when the download has taken the bytes before it.
 * @param entries - the files, in archive order.
 * @param read - reads one file's bytes.
 * @param signal - aborts the reads; the stream then fails with the signal's reason.
 * @returns the archive's bytes.
 */
export function zipStream<T>(
  entries: readonly ZipSourceEntry<T>[], read: (file: T, signal: AbortSignal) => Promise<Uint8Array>, signal: AbortSignal,
): ReadableStream<Uint8Array> {
  const zip = new Zip()
  let next = 0
  return new ReadableStream<Uint8Array>({
    start(controller) {
      zip.ondata = (error, chunk, final) => {
        if (error !== null) {
          controller.error(error)
          return
        }
        controller.enqueue(chunk)
        if (final) controller.close()
      }
    },
    async pull() {
      signal.throwIfAborted()
      const entry = entries[next]
      if (entry === undefined) {
        zip.end()
        return
      }
      next += 1
      const bytes = await read(entry.file, signal)
      const file = new ZipDeflate(entry.name, { level: 6 })
      zip.add(file)
      file.push(bytes, true)
    },
    cancel() {
      zip.terminate()
    },
  }, { highWaterMark: 0 })
}
