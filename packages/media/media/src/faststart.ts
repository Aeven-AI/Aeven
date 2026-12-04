/**
 * Fast start for MP4 clips: the `moov` box, which holds the index a player needs before it can show a frame, moved
 * ahead of the `mdat` media data, as `qt-faststart` and ffmpeg's `-movflags +faststart` do. A browser then plays the
 * clip from its first bytes instead of fetching its end first. The media data is not touched; only the chunk offsets
 * in `stco` and `co64` move by the length of the relocated `moov`.
 * @module @aeven/media/faststart
 */

/** One top-level or child box: its type and where it sits. */
interface Box {
  readonly type: string
  readonly start: number
  readonly size: number
  /** Length of the box header: 8, or 16 for a 64-bit size. */
  readonly header: number
}

/** Boxes on the path from `moov` to the sample tables whose chunk offsets move. */
const CONTAINERS = new Set(['moov', 'trak', 'mdia', 'minf', 'stbl', 'edts'])

/**
 * Read the boxes laid end to end in `data[from, to)`.
 * @param data - the file.
 * @param from - first byte of the run.
 * @param to - end of the run.
 * @returns the boxes, or undefined when a size runs past the run or is not a box size.
 */
function boxes(data: Uint8Array, from: number, to: number): Box[] | undefined {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  const found: Box[] = []
  let offset = from
  while (offset < to) {
    if (offset + 8 > to) return undefined
    let size = view.getUint32(offset)
    let header = 8
    if (size === 1) {
      if (offset + 16 > to) return undefined
      const large = view.getBigUint64(offset + 8)
      if (large > BigInt(Number.MAX_SAFE_INTEGER)) return undefined
      size = Number(large)
      header = 16
    } else if (size === 0) {
      size = to - offset
    }
    if (size < header || offset + size > to) return undefined
    const type = String.fromCharCode(...data.subarray(offset + 4, offset + 8))
    found.push({ type, start: offset, size, header })
    offset += size
  }
  return found
}

/**
 * Move every chunk offset inside `moov` that points into `[from, to)` by `shift`, in place.
 * @param moov - a copy of the `moov` box.
 * @param from - first file byte whose position moves.
 * @param to - end of the moving range.
 * @param shift - how far those bytes move.
 * @returns false when an offset would leave a 32-bit `stco` or the box tree is not readable.
 */
function shiftOffsets(moov: Uint8Array, from: number, to: number, shift: number): boolean {
  const view = new DataView(moov.buffer, moov.byteOffset, moov.byteLength)
  const walk = (start: number, end: number): boolean => {
    const children = boxes(moov, start, end)
    if (children === undefined) return false
    for (const child of children) {
      const body = child.start + child.header
      if (CONTAINERS.has(child.type)) {
        if (!walk(body, child.start + child.size)) return false
        continue
      }
      if (child.type !== 'stco' && child.type !== 'co64') continue
      // Full box: version and flags (4 bytes), then the entry count.
      if (body + 8 > child.start + child.size) return false
      const count = view.getUint32(body + 4)
      const width = child.type === 'stco' ? 4 : 8
      if (body + 8 + count * width > child.start + child.size) return false
      for (let index = 0; index < count; index += 1) {
        const at = body + 8 + index * width
        if (width === 4) {
          const offset = view.getUint32(at)
          if (offset < from || offset >= to) continue
          if (offset + shift > 0xFFFFFFFF) return false
          view.setUint32(at, offset + shift)
        } else {
          const offset = Number(view.getBigUint64(at))
          if (offset < from || offset >= to) continue
          view.setBigUint64(at, BigInt(offset + shift))
        }
      }
    }
    return true
  }
  return walk(8, moov.byteLength)
}

/**
 * Put an MP4 clip's `moov` box ahead of its media data so it plays while it downloads.
 * @param data - the clip's bytes.
 * @returns a new array with `moov` first when the clip carried it after `mdat`; the same array when it already starts
 * fast, is fragmented, is not an MP4 this rewrite understands, or would need its 32-bit offsets widened.
 */
export function fastStartMp4(data: Uint8Array): Uint8Array {
  const top = boxes(data, 0, data.byteLength)
  if (top === undefined || top[0]?.type !== 'ftyp') return data
  const mdat = top.find(box => box.type === 'mdat')
  const moovBox = top.find(box => box.type === 'moov')
  // A fragmented clip indexes each fragment where it sits, and its `moov` already leads.
  if (mdat === undefined || moovBox === undefined || moovBox.start < mdat.start || top.some(box => box.type === 'moof')) return data
  // Compact 64-bit headers are read but not rewritten; such a `moov` stays where it is.
  if (moovBox.header !== 8 || moovBox.start + moovBox.size > data.byteLength) return data
  const relocated = data.slice(moovBox.start, moovBox.start + moovBox.size)
  const insertAt = mdat.start
  if (!shiftOffsets(relocated, insertAt, moovBox.start, moovBox.size)) return data
  const out = new Uint8Array(data.byteLength)
  out.set(data.subarray(0, insertAt), 0)
  out.set(relocated, insertAt)
  out.set(data.subarray(insertAt, moovBox.start), insertAt + moovBox.size)
  out.set(data.subarray(moovBox.start + moovBox.size), moovBox.start + moovBox.size)
  return out
}
