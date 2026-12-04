/** Builders for small MP4 clips whose box layout the faststart specs control. */

/** One box: a 32-bit size, the four-letter type, then the parts end to end. */
export function box(type: string, ...parts: Uint8Array[]): Uint8Array {
  const size = 8 + parts.reduce((sum, part) => sum + part.byteLength, 0)
  const out = new Uint8Array(size)
  new DataView(out.buffer).setUint32(0, size)
  for (let index = 0; index < 4; index += 1) out[4 + index] = type.charCodeAt(index)
  let offset = 8
  for (const part of parts) {
    out.set(part, offset)
    offset += part.byteLength
  }
  return out
}

/** The parts laid end to end. */
export function concat(...parts: Uint8Array[]): Uint8Array {
  return box('xxxx', ...parts).subarray(8)
}

/** A chunk-offset table: `stco` with 32-bit entries or `co64` with 64-bit ones. */
export function offsets(type: 'stco' | 'co64', entries: readonly number[]): Uint8Array {
  const width = type === 'stco' ? 4 : 8
  const body = new Uint8Array(8 + entries.length * width)
  const view = new DataView(body.buffer)
  view.setUint32(4, entries.length)
  entries.forEach((entry, index) => {
    if (width === 4) view.setUint32(8 + index * 4, entry)
    else view.setBigUint64(8 + index * 8, BigInt(entry))
  })
  return box(type, body)
}

/** A `moov` box holding `table` at the sample-table depth a real clip uses. */
export function moov(table: Uint8Array): Uint8Array {
  return box('moov', box('trak', box('mdia', box('minf', box('stbl', table)))))
}

/** The entries of the first `type` table in `data`. */
export function readOffsets(data: Uint8Array, type: 'stco' | 'co64'): number[] {
  const tag = Array.from({ length: 4 }, (_, index) => type.charCodeAt(index))
  for (let at = 0; at + 8 <= data.byteLength; at += 1) {
    if (tag.every((byte, index) => data[at + index] === byte)) {
      const view = new DataView(data.buffer, data.byteOffset + at + 4)
      const count = view.getUint32(4)
      return Array.from({ length: count }, (_, index) =>
        type === 'stco' ? view.getUint32(8 + index * 4) : Number(view.getBigUint64(8 + index * 8)))
    }
  }
  throw new Error(`no ${type} box`)
}

/** The types of the top-level boxes of `data`, in order. */
export function topTypes(data: Uint8Array): string[] {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  const types: string[] = []
  for (let at = 0; at < data.byteLength; at += view.getUint32(at)) {
    types.push(String.fromCharCode(...data.subarray(at + 4, at + 8)))
  }
  return types
}

/** The `ftyp` box every fixture starts with. */
export const FTYP = box('ftyp', new TextEncoder().encode('isom\0\0\x02\0isom'))
/** The bytes of every fixture's `mdat`. */
export const MEDIA = Uint8Array.from({ length: 64 }, (_, index) => index)

/** A clip laid out as `ftyp`, `mdat`, `moov` whose table points at two chunks inside `mdat`. */
export function slowClip(type: 'stco' | 'co64'): { clip: Uint8Array; chunks: number[] } {
  const mdatStart = FTYP.byteLength
  const chunks = [mdatStart + 8, mdatStart + 8 + 32]
  return { clip: concat(FTYP, box('mdat', MEDIA), moov(offsets(type, chunks))), chunks }
}
