/** JavaScript and platform features the web client uses that React Native's engine leaves out. Imported before anything else. */

import { requireOptionalNativeModule } from 'expo'
import * as Crypto from 'expo-crypto'

const scope = globalThis as unknown as Record<string, unknown>
const define = (target: object, name: PropertyKey, value: unknown): void => {
  if (!(name in target)) Object.defineProperty(target, name, { value, configurable: true, writable: true })
}

define(Symbol, 'dispose', Symbol.for('Symbol.dispose'))
define(Symbol, 'asyncDispose', Symbol.for('Symbol.asyncDispose'))

scope['crypto'] ??= {
  getRandomValues: Crypto.getRandomValues,
  randomUUID: Crypto.randomUUID,
  subtle: {
    digest: async (algorithm: string | { name: string }, data: BufferSource): Promise<ArrayBuffer> =>
      await Crypto.digest((typeof algorithm === 'string' ? algorithm : algorithm.name) as Crypto.CryptoDigestAlgorithm, data),
  },
}

define(Array.prototype, 'toSorted', function toSorted<T>(this: readonly T[], compare?: (a: T, b: T) => number): T[] { return [...this].sort(compare) })
define(Array, 'fromAsync', async <T>(source: AsyncIterable<T> | Iterable<T>): Promise<T[]> => {
  const out: T[] = []
  for await (const value of source) out.push(value)
  return out
})

async function readBlob(blob: Blob): Promise<ArrayBuffer> {
  const url = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => { resolve(reader.result as string) }
    reader.onerror = () => { reject(reader.error ?? new Error('The file could not be read')) }
    reader.readAsDataURL(blob)
  })
  const text = atob(url.slice(url.indexOf(',') + 1))
  const bytes = new Uint8Array(text.length)
  for (let index = 0; index < text.length; index++) bytes[index] = text.charCodeAt(index)
  return bytes.buffer
}
define(Blob.prototype, 'arrayBuffer', function arrayBuffer(this: Blob) { return readBlob(this) })
define(Blob.prototype, 'text', async function text(this: Blob) { return new TextDecoder().decode(await readBlob(this)) })

const intl = Intl as unknown as Record<string, unknown>
intl['ListFormat'] ??= class ListFormat {
  constructor(private readonly locale: string | readonly string[] = 'en', private readonly options: { type?: string } = {}) {}
  format(items: Iterable<string>): string {
    const list = [...items]
    const language = String(Array.isArray(this.locale) ? this.locale[0] : this.locale).slice(0, 2)
    const either = this.options.type === 'disjunction'
    if (language === 'zh') return list.length < 2 ? list.join('') : `${list.slice(0, -1).join('、')}${either ? '或' : '和'}${list.at(-1) ?? ''}`
    const word = language === 'es' ? either ? 'o' : 'y' : either ? 'or' : 'and'
    if (list.length < 3) return list.join(` ${word} `)
    return `${list.slice(0, -1).join(', ')}${language === 'es' ? '' : ','} ${word} ${list.at(-1) ?? ''}`
  }
}
const names = requireOptionalNativeModule<{ languageName?: (code: string, reader: string) => string }>('AevenMotion')
if (names?.languageName !== undefined) {
  intl['DisplayNames'] ??= class DisplayNames {
    private readonly reader: string
    constructor(locales: string | readonly string[], { type }: { type: string }) {
      if (type !== 'language') throw new RangeError(`Only the names of languages are known, not of a ${type}`)
      this.reader = (typeof locales === 'string' ? locales : locales[0]) ?? 'en'
    }
    of(code: string): string { return names.languageName?.(code, this.reader) || code }
  }
}
