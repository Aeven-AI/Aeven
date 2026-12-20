/**
 * Makes an Android app out of one built before: another app's files, name and identifier put into its package, which is
 * signed anew. Nothing is compiled, so it needs neither the Android SDK nor Java, whose tools do not run on every
 * processor.
 * @module
 */
import { createHash, createSign, X509Certificate } from 'node:crypto'
import { deflateRawSync, inflateRawSync } from 'node:zlib'

const UTF8 = 0x100
const SORTED = 0x1
const STRING_POOL = 0x0001
const START_ELEMENT = 0x0102
const TABLE_PACKAGE = 0x0200
const RESOURCE_MAP = 0x0180
/** The longest package name a resource table holds, in characters, with its closing zero. */
const PACKAGE_NAME_UNITS = 128
const LINK_SCHEME = /^[a-z][a-z0-9+.-]*$/i

/**
 * The one link scheme an installed app opens on. The package holds a place for one, so of several the app gets the one
 * Æven's sign-in page returns to, which starts with `aeven-`; without it a person who signed in would stay in the browser.
 */
export function linkScheme(schemes, name) {
  const usable = [schemes].flat().filter(value => typeof value === 'string' && LINK_SCHEME.test(value))
  return usable.find(value => value.startsWith('aeven-')) ?? usable[0] ?? name
}

/** Change the strings of a string pool chunk. Its styled strings come first and keep their places. */
function changePool(chunk, change) {
  const headerSize = chunk.readUInt16LE(2)
  const count = chunk.readUInt32LE(8)
  const styles = chunk.readUInt32LE(12)
  const flags = chunk.readUInt32LE(16)
  const stringsStart = chunk.readUInt32LE(20)
  const stylesStart = chunk.readUInt32LE(24)
  const utf8 = (flags & UTF8) !== 0
  const parts = []
  const offsets = []
  let length = 0
  for (let index = 0; index < count; index += 1) {
    let at = stringsStart + chunk.readUInt32LE(headerSize + index * 4)
    const start = at
    let text
    let end
    if (utf8) {
      at += (chunk[at] & 0x80) === 0 ? 1 : 2
      const long = (chunk[at] & 0x80) !== 0
      const size = long ? ((chunk[at] & 0x7f) << 8) | chunk[at + 1] : chunk[at]
      at += long ? 2 : 1
      text = chunk.toString('utf8', at, at + size)
      end = at + size + 1
    } else {
      const long = (chunk.readUInt16LE(at) & 0x8000) !== 0
      const units = long ? ((chunk.readUInt16LE(at) & 0x7fff) << 16) | chunk.readUInt16LE(at + 2) : chunk.readUInt16LE(at)
      at += long ? 4 : 2
      text = chunk.toString('utf16le', at, at + units * 2)
      end = at + units * 2 + 2
    }
    const changed = change(text)
    const part = changed === undefined || changed === text ? chunk.subarray(start, end) : pooled(changed, utf8)
    offsets.push(length)
    parts.push(part)
    length += part.length
  }
  const padding = (4 - length % 4) % 4
  const styleData = styles === 0 ? Buffer.alloc(0) : chunk.subarray(stylesStart)
  const head = Buffer.from(chunk.subarray(0, stringsStart))
  offsets.forEach((offset, index) => { head.writeUInt32LE(offset, headerSize + index * 4) })
  // The strings are no longer in order, which nothing reading this pool relies on.
  head.writeUInt32LE(flags & ~SORTED, 16)
  if (styles !== 0) head.writeUInt32LE(stringsStart + length + padding, 24)
  const made = Buffer.concat([head, ...parts, Buffer.alloc(padding), styleData])
  made.writeUInt32LE(made.length, 4)
  return made
}

/** A string as a pool holds it. */
function pooled(text, utf8) {
  if (utf8) {
    const bytes = Buffer.from(text, 'utf8')
    const size = length => length < 0x80 ? [length] : [(length >> 8) | 0x80, length & 0xff]
    if (bytes.length > 0x7fff) throw new Error('The text is too long for an Android package.')
    return Buffer.concat([Buffer.from([...size(text.length), ...size(bytes.length)]), bytes, Buffer.from([0])])
  }
  if (text.length > 0x7fff) throw new Error('The text is too long for an Android package.')
  const size = Buffer.alloc(2)
  size.writeUInt16LE(text.length)
  return Buffer.concat([size, Buffer.from(text, 'utf16le'), Buffer.alloc(2)])
}

/** The chunks of a compiled resource file after its header, each a view of it. */
function chunksOf(file) {
  const chunks = []
  for (let at = file.readUInt16LE(2); at < file.length;) {
    const size = file.readUInt32LE(at + 4)
    if (size < 8) throw new Error('The Android package is damaged.')
    chunks.push(file.subarray(at, at + size))
    at += size
  }
  return chunks
}

/** Join a compiled resource file's header and chunks again. */
function joined(file, chunks) {
  const made = Buffer.concat([file.subarray(0, file.readUInt16LE(2)), ...chunks])
  made.writeUInt32LE(made.length, 4)
  return made
}

/**
 * Change a compiled manifest: its strings, and the numbers of attributes it states.
 * @param file - the manifest.
 * @param text - the string to put in place of one; undefined keeps it.
 * @param number - the number to put in place of one, by the attribute's resource id; undefined keeps it.
 * @returns the changed manifest.
 */
export function changeManifest(file, text, number) {
  const chunks = chunksOf(file)
  const ids = chunks.find(chunk => chunk.readUInt16LE(0) === RESOURCE_MAP)
  return joined(file, chunks.map((chunk) => {
    const type = chunk.readUInt16LE(0)
    if (type === STRING_POOL) return changePool(chunk, text)
    if (type !== START_ELEMENT || ids === undefined) return chunk
    const made = Buffer.from(chunk)
    const start = 16 + made.readUInt16LE(24)
    const size = made.readUInt16LE(26)
    const count = made.readUInt16LE(28)
    for (let index = 0; index < count; index += 1) {
      const at = start + index * size
      const name = made.readUInt32LE(at + 4)
      const id = 8 + name * 4 < ids.length ? ids.readUInt32LE(8 + name * 4) : 0
      const value = number(id, made.readUInt32LE(at + 16))
      if (value !== undefined) made.writeUInt32LE(value >>> 0, at + 16)
    }
    return made
  }))
}

/**
 * Change a compiled resource table: the values its strings hold, and the name of the app's own package.
 * @param file - the table, `resources.arsc`.
 * @param text - the string to put in place of one; undefined keeps it.
 * @param name - the app's identifier, which Android looks the app's own resources up by.
 * @returns the changed table.
 */
export function changeTable(file, text, name) {
  if (name.length >= PACKAGE_NAME_UNITS) throw new Error('The app\'s identifier is too long for Android.')
  return joined(file, chunksOf(file).map((chunk) => {
    const type = chunk.readUInt16LE(0)
    if (type === STRING_POOL) return changePool(chunk, text)
    if (type !== TABLE_PACKAGE) return chunk
    const made = Buffer.from(chunk)
    made.fill(0, 12, 12 + PACKAGE_NAME_UNITS * 2)
    made.write(name, 12, 'utf16le')
    return made
  }))
}

const STORED = 0
const DEFLATED = 8
/** The sizes native libraries and other stored files are aligned to, so Android reads them in place. */
const PAGE = 16384
const WORD = 4

/**
 * Read a ZIP's entries without unpacking them.
 * @param zip - the archive.
 * @returns the entries in their order: name, method, checksum, sizes and the bytes as stored.
 */
export function readZip(zip) {
  let end = zip.length - 22
  while (end >= 0 && zip.readUInt32LE(end) !== 0x06054b50) end -= 1
  if (end < 0) throw new Error('The Android package is damaged.')
  const entries = []
  let at = zip.readUInt32LE(end + 16)
  for (let left = zip.readUInt16LE(end + 10); left > 0; left -= 1) {
    const nameLength = zip.readUInt16LE(at + 28)
    const local = zip.readUInt32LE(at + 42)
    const size = zip.readUInt32LE(at + 20)
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28)
    entries.push({
      name: zip.toString('utf8', at + 46, at + 46 + nameLength), method: zip.readUInt16LE(at + 10), crc: zip.readUInt32LE(at + 16),
      unpacked: zip.readUInt32LE(at + 24), data: zip.subarray(start, start + size),
    })
    at += 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32)
  }
  return entries
}

/** The content of an entry. */
export const unpacked = ({ method, data }) => method === DEFLATED ? inflateRawSync(data) : Buffer.from(data)

const CRC = new Uint32Array(256).map((_, byte) => {
  let value = byte
  for (let bit = 0; bit < 8; bit += 1) value = (value & 1) === 0 ? value >>> 1 : (value >>> 1) ^ 0xedb88320
  return value
})

/** A file as an entry, packed when that makes it smaller. */
export function zipEntry(name, bytes, pack = true) {
  let crc = 0xffffffff
  for (const byte of bytes) crc = (crc >>> 8) ^ CRC[(crc ^ byte) & 0xff]
  const packed = pack ? deflateRawSync(bytes) : bytes
  const smaller = packed.length < bytes.length
  return { name, method: smaller ? DEFLATED : STORED, crc: (crc ^ 0xffffffff) >>> 0, unpacked: bytes.length, data: smaller ? packed : bytes }
}

/** Write a ZIP as its three parts, which a signature covers one by one. */
function writeZip(entries) {
  const files = []
  const directory = []
  let at = 0
  for (const { name, method, crc, unpacked, data } of entries) {
    const bytes = Buffer.from(name, 'utf8')
    const start = at + 30 + bytes.length
    const alignment = method !== STORED ? 1 : name.endsWith('.so') ? PAGE : WORD
    const padding = (alignment - start % alignment) % alignment
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    const common = Buffer.alloc(26)
    common.writeUInt16LE(method === STORED ? 10 : 20, 0)
    common.writeUInt16LE(0x0800, 2)
    common.writeUInt16LE(method, 4)
    // 1 January 1981, the date Android's own tools write: the same files make the same package.
    common.writeUInt16LE(0x0221, 8)
    common.writeUInt32LE(crc, 10)
    common.writeUInt32LE(data.length, 14)
    common.writeUInt32LE(unpacked, 18)
    common.writeUInt16LE(bytes.length, 22)
    common.copy(local, 4)
    local.writeUInt16LE(padding, 28)
    files.push(local, bytes, Buffer.alloc(padding), data)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    common.copy(central, 6, 0, 24)
    central.writeUInt32LE(at, 42)
    directory.push(central, bytes)
    at = start + padding + data.length
  }
  const content = Buffer.concat(files)
  const index = Buffer.concat(directory)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(index.length, 12)
  end.writeUInt32LE(content.length, 16)
  return { files: content, directory: index, end }
}

const uint32 = (value) => {
  const bytes = Buffer.alloc(4)
  bytes.writeUInt32LE(value)
  return bytes
}
/** Values after their joint length, as Android's signature block holds them. */
const sized = (...values) => {
  const body = Buffer.concat(values)
  return Buffer.concat([uint32(body.length), body])
}

/** Android's identifier of an RSA signature (PKCS #1 v1.5) over SHA-256, and of the signature scheme it is used in. */
const RSA_SHA256 = 0x0103
const SCHEME_V2 = 0x7109871a
const CHUNK = 1024 * 1024

/**
 * Write a package signed with Android's signature scheme v2, which every version from Android 7 on checks.
 * @param entries - the files, as {@link readZip} and {@link zipEntry} make them.
 * @param key - the private key, PEM.
 * @param certificate - its certificate, DER.
 * @returns the package.
 */
export function signedPackage(entries, key, certificate) {
  const { files, directory, end } = writeZip(entries)
  const digests = []
  // The end record is covered as it reads without the signature, when the directory follows the files directly.
  for (const part of [files, directory, end]) {
    for (let at = 0; at < part.length; at += CHUNK) {
      const chunk = part.subarray(at, at + CHUNK)
      digests.push(createHash('sha256').update(Buffer.from([0xa5])).update(uint32(chunk.length)).update(chunk).digest())
    }
  }
  const digest = createHash('sha256').update(Buffer.from([0x5a])).update(uint32(digests.length)).update(Buffer.concat(digests)).digest()
  const signer = createSign('RSA-SHA256')
  const publicKey = new X509Certificate(certificate).publicKey.export({ type: 'spki', format: 'der' })
  const signed = Buffer.concat([
    sized(sized(uint32(RSA_SHA256), sized(digest))),
    sized(sized(certificate)),
    sized(),
  ])
  const signature = signer.update(signed).sign(key)
  const value = sized(sized(sized(signed), sized(sized(uint32(RSA_SHA256), sized(signature))), sized(publicKey)))
  const pair = Buffer.concat([Buffer.alloc(8), uint32(SCHEME_V2), value])
  pair.writeBigUInt64LE(BigInt(pair.length - 8))
  const size = Buffer.alloc(8)
  size.writeBigUInt64LE(BigInt(pair.length + 24))
  const block = Buffer.concat([size, pair, size, Buffer.from('APK Sig Block 42', 'latin1')])
  const moved = Buffer.from(end)
  moved.writeUInt32LE(files.length + block.length, 16)
  return Buffer.concat([files, block, directory, moved])
}
