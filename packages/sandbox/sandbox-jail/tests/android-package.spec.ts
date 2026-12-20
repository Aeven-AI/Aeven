/** The Android packaging of the hosted image against packages made here byte by byte, and Android's own signature rules. */
import { createHash, createVerify, generateKeyPairSync, sign } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

interface Entry { readonly name: string; readonly method: number; readonly data: Buffer }
interface AndroidPackage {
  changeManifest(
    file: Buffer, text: (value: string) => string | undefined, number: (id: number, value: number) => number | undefined,
  ): Buffer
  changeTable(file: Buffer, text: (value: string) => string | undefined, name: string): Buffer
  linkScheme(schemes: unknown, name: string): string
  readZip(zip: Buffer): Entry[]
  unpacked(entry: Entry): Buffer
  zipEntry(name: string, bytes: Buffer, pack?: boolean): Entry
  signedPackage(entries: readonly Entry[], key: string, certificate: Buffer): Buffer
}
const tools = await import(fileURLToPath(new URL('../host/android-package.mjs', import.meta.url))) as AndroidPackage

const words = (...values: number[]): Buffer => {
  const bytes = Buffer.alloc(values.length * 4)
  values.forEach((value, index) => { bytes.writeUInt32LE(value >>> 0, index * 4) })
  return bytes
}

/** A string pool as Android's compiler writes one. */
function pool(strings: readonly string[], utf8: boolean): Buffer {
  const parts = strings.map((text) => {
    if (!utf8) return Buffer.concat([Buffer.from(Uint16Array.of(text.length).buffer), Buffer.from(text, 'utf16le'), Buffer.alloc(2)])
    const size = (length: number): number[] => length < 0x80 ? [length] : [(length >> 8) | 0x80, length & 0xff]
    const bytes = Buffer.from(text)
    return Buffer.concat([Buffer.from([...size(text.length), ...size(bytes.length)]), bytes, Buffer.alloc(1)])
  })
  let at = 0
  const offsets = parts.map((part) => { const offset = at; at += part.length; return offset })
  const data = Buffer.concat([...parts, Buffer.alloc((4 - at % 4) % 4)])
  const start = 28 + strings.length * 4
  return Buffer.concat([words(0x001c0001, start + data.length, strings.length, 0, utf8 ? 0x101 : 1, start, 0, ...offsets), data])
}

/** Read a pool back, as Android does. */
function stringsOf(chunk: Buffer): string[] {
  const utf8 = (chunk.readUInt32LE(16) & 0x100) !== 0
  return Array.from({ length: chunk.readUInt32LE(8) }, (_, index) => {
    let at = chunk.readUInt32LE(20) + chunk.readUInt32LE(28 + index * 4)
    if (!utf8) return chunk.toString('utf16le', at + 2, at + 2 + chunk.readUInt16LE(at) * 2)
    at += (chunk[at] as number) < 0x80 ? 1 : 2
    const long = (chunk[at] as number) >= 0x80
    const size = long ? (((chunk[at] as number) & 0x7f) << 8) | (chunk[at + 1] as number) : chunk[at] as number
    at += long ? 2 : 1
    return chunk.toString('utf8', at, at + size)
  })
}

const VERSION_CODE = 0x0101021b

describe('the texts and numbers of an Android app', () => {
  it.each([true, false])('puts the app\'s own into a manifest, whose other strings and numbers stay (UTF-8: %s)', (utf8) => {
    // <element versionCode="1">, whose attribute's name is the pool's first string.
    const element = Buffer.concat([
      words(0x00100102, 56, 1, -1, -1, 1), Buffer.from(Uint16Array.of(20, 20, 1, 0, 0, 0).buffer), words(-1, 0, -1, 0x10000008, 1),
    ])
    const body = Buffer.concat([pool(['versionCode', 'app.base', 'keep me'], utf8), words(0x00080180, 12, VERSION_CODE), element])
    const manifest = Buffer.concat([words(0x00080003, 8 + body.length), body])
    const long = 'Ünïcode 应用 '.repeat(20)
    const raised = (id: number, value: number): number | undefined => id === VERSION_CODE ? value + 6 : undefined
    const made = tools.changeManifest(manifest, text => text === 'app.base' ? long : undefined, raised)
    expect(made.readUInt32LE(4)).toBe(made.length)
    expect(made.length % 4).toBe(0)
    const changed = made.subarray(8, 8 + made.readUInt32LE(12))
    expect(stringsOf(changed)).toEqual(['versionCode', long, 'keep me'])
    // The pool is no longer in order, which a reader that searches it has to know.
    expect(changed.readUInt32LE(16) & 1).toBe(0)
    expect(made.readUInt32LE(made.length - 4)).toBe(7)
  })

  it('names the app\'s resources after it, and refuses a name Android has no room for', () => {
    const name = Buffer.alloc(256)
    name.write('app.base', 'utf16le')
    const own = Buffer.concat([words(0x011c0200, 284, 0x7f), name, Buffer.alloc(16)])
    const strings = pool(['Base'], true)
    const table = Buffer.concat([words(0x000c0002, 12 + strings.length + own.length, 1), strings, own])
    const made = tools.changeTable(table, () => 'Bites', 'com.me.bites')
    const at = 12 + made.readUInt32LE(16)
    expect(stringsOf(made.subarray(12, at))).toEqual(['Bites'])
    expect(made.toString('utf16le', at + 12, at + 12 + 256).replace(/\0+$/, '')).toBe('com.me.bites')
    expect(() => tools.changeTable(table, () => undefined, 'a'.repeat(128))).toThrow('too long')
  })
})

describe('the link an installed app opens on', () => {
  it('is the one sign-in returns to, wherever the app lists it', () => {
    expect(tools.linkScheme(['bites', 'aeven-k1'], 'com.me.bites')).toBe('aeven-k1')
    expect(tools.linkScheme(['aeven-k1', 'bites'], 'com.me.bites')).toBe('aeven-k1')
  })

  it('is the app\'s own without sign-in, and its identifier without a usable one', () => {
    expect(tools.linkScheme('bites', 'com.me.bites')).toBe('bites')
    expect(tools.linkScheme(['no scheme', 'bites'], 'com.me.bites')).toBe('bites')
    expect(tools.linkScheme(undefined, 'com.me.bites')).toBe('com.me.bites')
  })
})

/** A certificate of a key, signed by itself, with no more than X.509 asks for. */
function certificateOf(privateKey: string, spki: Buffer): Buffer {
  const der = (tag: number, ...parts: Buffer[]): Buffer => {
    const body = Buffer.concat(parts)
    const size = body.length < 0x80 ? [body.length]
      : body.length < 0x100 ? [0x81, body.length] : [0x82, body.length >> 8, body.length & 0xff]
    return Buffer.concat([Buffer.from([tag, ...size]), body])
  }
  const algorithm = der(0x30, der(0x06, Buffer.from('2a864886f70d01010b', 'hex')), der(0x05))
  const time = (text: string): Buffer => der(0x17, Buffer.from(text))
  const body = der(0x30, der(0x02, Buffer.from([1])), algorithm, der(0x30), der(0x30, time('260101000000Z'), time('460101000000Z')), der(0x30), spki)
  return der(0x30, body, algorithm, der(0x03, Buffer.from([0]), sign('sha256', body, privateKey)))
}

/** The values of a part of the signature block, each after its length. */
function valuesOf(bytes: Buffer): Buffer[] {
  const values: Buffer[] = []
  for (let at = 0; at < bytes.length;) {
    const size = bytes.readUInt32LE(at)
    values.push(bytes.subarray(at + 4, at + 4 + size))
    at += 4 + size
  }
  return values
}

describe('a signed package', () => {
  it('holds the files aligned as Android reads them, and a signature over everything else in it', () => {
    const { privateKey, publicKey } = generateKeyPairSync('rsa', {
      modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'der' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    })
    const files: ReadonlyArray<readonly [string, Buffer, boolean]> = [
      ['assets/code.js', Buffer.from('code '.repeat(1000)), true], ['resources.arsc', Buffer.from('table'), false],
      ['lib/arm64-v8a/libapp.so', Buffer.alloc(50_000, 7), false],
      ['größe.png', Buffer.from('png'), true],
    ]
    const made = tools.signedPackage(files.map(file => tools.zipEntry(...file)), privateKey, certificateOf(privateKey, publicKey))
    const entries = tools.readZip(made)
    expect(entries.map(entry => [entry.name, tools.unpacked(entry)])).toEqual(files.map(([name, bytes]) => [name, bytes]))
    const offsetOf = (index: number): number => (entries[index] as Entry).data.byteOffset - made.byteOffset
    expect([(entries[0] as Entry).method, offsetOf(1) % 4, offsetOf(2) % 16384]).toEqual([8, 0, 0])

    // Android finds the block before the directory, and checks the package as if the directory stood in its place.
    const end = made.length - 22
    const directory = made.readUInt32LE(end + 16)
    expect(made.toString('latin1', directory - 16, directory)).toBe('APK Sig Block 42')
    const start = directory - Number(made.readBigUInt64LE(directory - 24)) - 8
    expect(made.readBigUInt64LE(start)).toBe(made.readBigUInt64LE(directory - 24))
    expect(made.readUInt32LE(start + 16)).toBe(0x7109871a)
    const [signer] = valuesOf(valuesOf(made.subarray(start + 20, directory - 24))[0] as Buffer) as [Buffer]
    const [signed, signatures, key] = valuesOf(signer) as [Buffer, Buffer, Buffer]
    const [signature] = valuesOf(signatures) as [Buffer]
    expect(key).toEqual(publicKey)
    expect(signature.readUInt32LE(0)).toBe(0x0103)
    expect(createVerify('sha256').update(signed).verify({ key, type: 'spki', format: 'der' }, signature.subarray(8))).toBe(true)

    const moved = Buffer.from(made.subarray(end))
    moved.writeUInt32LE(start, 16)
    const chunks = [made.subarray(0, start), made.subarray(directory, end), moved]
      .map(part => createHash('sha256').update(Buffer.concat([Buffer.from([0xa5]), words(part.length), part])).digest())
    const digest = createHash('sha256').update(Buffer.concat([Buffer.from([0x5a]), words(chunks.length), ...chunks])).digest()
    expect((valuesOf(valuesOf(signed)[0] as Buffer)[0] as Buffer).subarray(8)).toEqual(digest)
  })
})
