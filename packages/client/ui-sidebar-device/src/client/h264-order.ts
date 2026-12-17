/**
 * States in an H.264 header that its pictures arrive in the order they are shown.
 *
 * Simulators are encoded live, without pictures that refer to later ones, but
 * the encoder's sequence parameter set (SPS) does not say so. A decoder then
 * holds several pictures back in case one belongs before them. A still screen
 * sends only a few pictures a second, so each one held delays what a tap shows
 * by that interval. The SPS field read and written here is the optional
 * `bitstream_restriction` of ITU-T H.264 Annex E.
 */

/** Profiles whose SPS carries the chroma and scaling fields. */
const HIGH_PROFILES: ReadonlySet<number> = new Set([100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134, 135])

/** The SPS's value for a sample aspect ratio given as two numbers. */
const EXTENDED_ASPECT_RATIO = 255

/** Reads an SPS bit by bit, without the bytes that keep start codes out of it. */
class BitReader {
  position = 0
  private readonly bytes: number[] = []

  constructor(escaped: Uint8Array) {
    let zeros = 0
    for (const byte of escaped) {
      if (zeros >= 2 && byte === 3) {
        zeros = 0
        continue
      }
      zeros = byte === 0 ? zeros + 1 : 0
      this.bytes.push(byte)
    }
  }

  bit(): number {
    const byte = this.bytes[this.position >> 3]
    if (byte === undefined) throw new RangeError('The SPS ends early.')
    const value = (byte >> (7 - (this.position & 7))) & 1
    this.position += 1
    return value
  }

  bits(count: number): number {
    let value = 0
    for (let index = 0; index < count; index += 1) value = value * 2 + this.bit()
    return value
  }

  /** One unsigned Exp-Golomb value; a signed one has the same length. */
  golomb(): number {
    let zeros = 0
    while (this.bit() === 0) zeros += 1
    return 2 ** zeros - 1 + this.bits(zeros)
  }
}

/** Writes bits and returns them with the bytes that keep start codes out. */
class BitWriter {
  private readonly out: number[] = []

  bits(value: number, count: number): void {
    for (let index = count - 1; index >= 0; index -= 1) this.out.push(Math.floor(value / 2 ** index) % 2)
  }

  golomb(value: number): void {
    const length = Math.floor(Math.log2(value + 1))
    this.bits(0, length)
    this.bits(value + 1, length + 1)
  }

  finish(): Uint8Array {
    this.out.push(1)
    while (this.out.length % 8 !== 0) this.out.push(0)
    const escaped: number[] = []
    let zeros = 0
    for (let index = 0; index < this.out.length; index += 8) {
      const byte = Number.parseInt(this.out.slice(index, index + 8).join(''), 2)
      if (zeros >= 2 && byte <= 3) {
        escaped.push(3)
        zeros = 0
      }
      zeros = byte === 0 ? zeros + 1 : 0
      escaped.push(byte)
    }
    return Uint8Array.from(escaped)
  }
}

function skipScalingLists(reader: BitReader, count: number): void {
  for (let list = 0; list < count; list += 1) {
    if (reader.bit() === 0) continue
    let last = 8
    let next = 8
    for (let index = 0; index < (list < 6 ? 16 : 64); index += 1) {
      if (next === 0) break
      const code = reader.golomb()
      next = (last + (code % 2 === 1 ? (code + 1) / 2 : -code / 2) + 256) % 256
      if (next !== 0) last = next
    }
  }
}

function skipHrd(reader: BitReader): void {
  const count = reader.golomb() + 1
  reader.bits(8)
  for (let index = 0; index < count; index += 1) {
    reader.golomb()
    reader.golomb()
    reader.bit()
  }
  reader.bits(20)
}

/** Move past the VUI fields before `bitstream_restriction_flag`. */
function skipVui(reader: BitReader): void {
  if (reader.bit() === 1 && reader.bits(8) === EXTENDED_ASPECT_RATIO) reader.bits(32)
  if (reader.bit() === 1) reader.bit()
  if (reader.bit() === 1) {
    reader.bits(4)
    if (reader.bit() === 1) reader.bits(24)
  }
  if (reader.bit() === 1) {
    reader.golomb()
    reader.golomb()
  }
  if (reader.bit() === 1) reader.bits(65)
  const nal = reader.bit()
  if (nal === 1) skipHrd(reader)
  const vcl = reader.bit()
  if (vcl === 1) skipHrd(reader)
  if (nal === 1 || vcl === 1) reader.bit()
  reader.bit()
}

/**
 * Rewrite one SPS so it states that no picture is shown out of order.
 * @param sps - the SPS NAL unit, starting at its header byte.
 * @returns the new SPS, or the same one when it already carries the statement's field.
 */
function orderedSps(sps: Uint8Array): Uint8Array {
  const reader = new BitReader(sps)
  reader.bits(8)
  const profile = reader.bits(8)
  reader.bits(16)
  reader.golomb()
  if (HIGH_PROFILES.has(profile)) {
    const chroma = reader.golomb()
    if (chroma === 3) reader.bit()
    reader.golomb()
    reader.golomb()
    reader.bit()
    if (reader.bit() === 1) skipScalingLists(reader, chroma === 3 ? 12 : 8)
  }
  reader.golomb()
  const orderType = reader.golomb()
  if (orderType === 0) reader.golomb()
  else if (orderType === 1) {
    reader.bit()
    reader.golomb()
    reader.golomb()
    const count = reader.golomb()
    for (let index = 0; index < count; index += 1) reader.golomb()
  }
  const referenceFrames = reader.golomb()
  reader.bit()
  reader.golomb()
  reader.golomb()
  if (reader.bit() === 0) reader.bit()
  reader.bit()
  if (reader.bit() === 1) for (let index = 0; index < 4; index += 1) reader.golomb()
  const beforeVui = reader.position
  const hasVui = reader.bit() === 1
  if (hasVui) {
    skipVui(reader)
    const beforeRestriction = reader.position
    if (reader.bit() === 1) return sps
    reader.position = beforeRestriction
  }

  const writer = new BitWriter()
  const kept = hasVui ? reader.position : beforeVui
  reader.position = 0
  for (let index = 0; index < kept; index += 1) writer.bits(reader.bit(), 1)
  // A VUI with each of its eight optional parts absent, when the SPS had none.
  if (!hasVui) writer.bits(0b1_0000_0000, 9)
  writer.bits(0b11, 2)
  writer.golomb(0)
  writer.golomb(0)
  writer.golomb(16)
  writer.golomb(16)
  writer.golomb(0)
  writer.golomb(referenceFrames)
  return writer.finish()
}

/**
 * State in a decoder description that its pictures arrive in the order they are shown.
 * @param description - the stream's avcC record.
 * @returns the record with its first SPS rewritten, or the same record when it cannot be read.
 */
export function inDisplayOrder(description: Uint8Array): Uint8Array {
  try {
    const length = ((description[6] ?? 0) << 8) | (description[7] ?? 0)
    const sps = orderedSps(description.subarray(8, 8 + length))
    const rest = description.subarray(8 + length)
    const rewritten = new Uint8Array(8 + sps.length + rest.length)
    rewritten.set(description.subarray(0, 6))
    rewritten[6] = sps.length >> 8
    rewritten[7] = sps.length & 0xff
    rewritten.set(sps, 8)
    rewritten.set(rest, 8 + sps.length)
    return rewritten
  } catch (error) {
    // A truncated SPS: the decoder plays the stream as sent, or refuses it and the pane falls back to MJPEG.
    if (error instanceof RangeError) return description
    throw error
  }
}
