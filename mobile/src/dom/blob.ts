/**
 * Files and blobs for the web client's sources. React Native's own `Blob` refuses bytes, so these hold either bytes or
 * the address of a file on the phone; an object URL is that address, or a cache file the bytes are written to.
 */

import { File as DiskFile, Directory, Paths } from 'expo-file-system'

type Part = Uint8Array | string | NativeBlob

const encoder = new TextEncoder()
function bytesOf(part: Exclude<Part, NativeBlob>): Uint8Array { return typeof part === 'string' ? encoder.encode(part) : part }

export class NativeBlob {
  private parts: readonly Part[]
  readonly type: string
  readonly size: number
  /** Address of the phone's file this blob is, when it is one. */
  readonly uri: string | undefined

  constructor(parts: Iterable<unknown> = [], options: { type?: string; uri?: string; size?: number } = {}) {
    this.parts = [...parts].map((part) => {
      if (part instanceof ArrayBuffer) return new Uint8Array(part)
      if (ArrayBuffer.isView(part)) return new Uint8Array(part.buffer, part.byteOffset, part.byteLength).slice()
      return part instanceof NativeBlob ? part : String(part)
    })
    this.type = (options.type ?? '').toLowerCase()
    this.uri = options.uri
    this.size = options.size ?? this.parts.reduce((sum, part) => sum + (part instanceof NativeBlob ? part.size : bytesOf(part).length), 0)
  }

  async bytes(): Promise<Uint8Array> {
    if (this.uri !== undefined) return await new DiskFile(this.uri).bytes()
    const chunks = await Promise.all(this.parts.map(async part => part instanceof NativeBlob ? await part.bytes() : bytesOf(part)))
    return join(chunks)
  }
  /** The bytes without waiting; a phone's file is read in place. */
  bytesSync(): Uint8Array {
    if (this.uri !== undefined) return new DiskFile(this.uri).bytesSync()
    return join(this.parts.map(part => part instanceof NativeBlob ? part.bytesSync() : bytesOf(part)))
  }
  async arrayBuffer(): Promise<ArrayBuffer> { const bytes = await this.bytes(); return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer }
  async text(): Promise<string> { return new TextDecoder().decode(await this.bytes()) }
  slice(start = 0, end = this.size, type = ''): NativeBlob { return new NativeBlob([this.bytesSync().slice(start, end)], { type }) }
  stream(): ReadableStream<Uint8Array> {
    return new ReadableStream({ start: async (controller) => { controller.enqueue(await this.bytes()); controller.close() } })
  }
}

function join(chunks: readonly Uint8Array[]): Uint8Array {
  if (chunks.length === 1) return chunks[0] as Uint8Array
  const out = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0))
  let at = 0
  for (const chunk of chunks) { out.set(chunk, at); at += chunk.length }
  return out
}

export class NativeFile extends NativeBlob {
  readonly name: string
  readonly lastModified: number
  readonly webkitRelativePath = ''
  constructor(parts: Iterable<unknown>, name: string, options: { type?: string; uri?: string; size?: number; lastModified?: number } = {}) {
    super(parts, options)
    this.name = name
    this.lastModified = options.lastModified ?? Date.now()
  }
}

/** A phone's file as the web client's `File`. */
export function fileAt(uri: string, name: string, type: string | undefined, size?: number | null): NativeFile {
  return new NativeFile([], name, { uri, type: type ?? typeOf(name), size: size ?? new DiskFile(uri).size })
}

const TYPES: Readonly<Record<string, string>> = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', heic: 'image/heic', svg: 'image/svg+xml', pdf: 'application/pdf',
  mp4: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', mp3: 'audio/mpeg', m4a: 'audio/mp4', wav: 'audio/wav', ogg: 'audio/ogg', txt: 'text/plain', md: 'text/markdown', html: 'text/html', json: 'application/json', zip: 'application/zip', csv: 'text/csv',
}
export function typeOf(name: string): string { return TYPES[name.split('.').at(-1)?.toLowerCase() ?? ''] ?? '' }
export function extensionOf(type: string): string { return Object.entries(TYPES).find(([, value]) => value === type.split(';')[0])?.[0] ?? 'bin' }

const objects = new Map<string, DiskFile>()
let folder: Directory | undefined
let objectIds = 0

export function createObjectURL(blob: NativeBlob): string {
  if (blob.uri !== undefined) return blob.uri
  if (folder === undefined) {
    folder = new Directory(Paths.cache, 'objects')
    // Objects of an earlier run have no reader left.
    if (folder.exists) folder.delete()
    folder.create({ intermediates: true })
  }
  const file = new DiskFile(folder, `${String(++objectIds)}.${extensionOf(blob.type)}`)
  file.create({ overwrite: true })
  file.writeSync(blob.bytesSync())
  objects.set(file.uri, file)
  return file.uri
}
export function revokeObjectURL(url: string): void {
  const file = objects.get(url)
  if (file === undefined) return
  objects.delete(url)
  // An image or a player may still be reading it in this frame.
  setTimeout(() => { if (file.exists) file.delete() }, 5000)
}

/** The callback reader older code uses. */
export class NativeFileReader {
  result: string | ArrayBuffer | null = null
  error: Error | null = null
  readyState = 0
  onload: ((event: { target: NativeFileReader }) => void) | null = null
  onerror: ((event: { target: NativeFileReader }) => void) | null = null
  onloadend: ((event: { target: NativeFileReader }) => void) | null = null
  private readonly listeners = new Map<string, Set<(event: { target: NativeFileReader }) => void>>()
  addEventListener(type: string, listener: (event: { target: NativeFileReader }) => void): void { this.listeners.set(type, (this.listeners.get(type) ?? new Set()).add(listener)) }
  removeEventListener(type: string, listener: (event: { target: NativeFileReader }) => void): void { this.listeners.get(type)?.delete(listener) }
  abort(): void { this.readyState = 2 }
  readAsText(blob: NativeBlob): void { this.read(blob.text()) }
  readAsArrayBuffer(blob: NativeBlob): void { this.read(blob.arrayBuffer()) }
  readAsDataURL(blob: NativeBlob): void { this.read(blob.bytes().then(bytes => `data:${blob.type === '' ? 'application/octet-stream' : blob.type};base64,${base64(bytes)}`)) }
  private read(work: Promise<string | ArrayBuffer>): void {
    this.readyState = 1
    const tell = (type: 'load' | 'error' | 'loadend'): void => {
      this[`on${type}`]?.({ target: this })
      for (const listener of [...this.listeners.get(type) ?? []]) listener({ target: this })
    }
    void work.then((result) => { this.result = result; this.readyState = 2; tell('load') }, (error: unknown) => { this.error = error instanceof Error ? error : new Error(String(error)); this.readyState = 2; tell('error') }).then(() => { tell('loadend') })
  }
}

export function base64(bytes: Uint8Array): string {
  let text = ''
  for (let at = 0; at < bytes.length; at += 0x8000) text += String.fromCharCode(...bytes.subarray(at, at + 0x8000))
  return btoa(text)
}

/** A blob in a form keeps its own class; React Native's form takes a phone's file by address. */
export class NativeFormData extends FormData {
  override append(name: string, value: unknown, fileName?: string): void {
    if (!(value instanceof NativeBlob)) { super.append(name, value as string); return }
    const title = fileName ?? (value instanceof NativeFile ? value.name : 'blob')
    super.append(name, { uri: createObjectURL(value), name: title, type: value.type === '' ? 'application/octet-stream' : value.type } as unknown as Blob)
  }
}
