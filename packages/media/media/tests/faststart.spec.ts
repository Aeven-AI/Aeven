import { describe, expect, it } from 'vitest'
import { fastStartMp4 } from '../src/faststart.ts'
import { FTYP, MEDIA, box, concat, moov, offsets, readOffsets, slowClip, topTypes } from './mp4-fixture.ts'

describe('fastStartMp4', () => {
  it.each(['stco', 'co64'] as const)('moves moov ahead of mdat and shifts %s chunk offsets by its length', (type) => {
    const { clip, chunks } = slowClip(type)
    const moovLength = moov(offsets(type, chunks)).byteLength
    const fast = fastStartMp4(clip)
    expect(topTypes(fast)).toEqual(['ftyp', 'moov', 'mdat'])
    expect(fast.byteLength).toBe(clip.byteLength)
    expect(readOffsets(fast, type)).toEqual(chunks.map(chunk => chunk + moovLength))
    const chunk = readOffsets(fast, type)[1]!
    expect(fast.subarray(chunk, chunk + 4)).toEqual(MEDIA.subarray(32, 36))
  })

  it('returns a clip whose moov already leads unchanged', () => {
    const clip = concat(FTYP, moov(offsets('stco', [100])), box('mdat', MEDIA))
    expect(fastStartMp4(clip)).toBe(clip)
  })

  it('returns a fragmented clip unchanged', () => {
    const clip = concat(FTYP, box('mdat', MEDIA), box('moof', new Uint8Array(8)), moov(offsets('stco', [40])))
    expect(fastStartMp4(clip)).toBe(clip)
  })

  it('returns bytes that are not an MP4 unchanged', () => {
    const webm = Uint8Array.of(0x1A, 0x45, 0xDF, 0xA3, 0, 0, 0, 0, 1, 2, 3)
    expect(fastStartMp4(webm)).toBe(webm)
  })

  it('returns a clip whose moov box tree does not parse unchanged', () => {
    const { clip } = slowClip('stco')
    const broken = clip.slice()
    // The trak size now runs past moov.
    const trak = FTYP.byteLength + 8 + MEDIA.byteLength + 8
    new DataView(broken.buffer).setUint32(trak, 0xFFFF)
    expect(fastStartMp4(broken)).toBe(broken)
  })
})
