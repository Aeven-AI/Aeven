/** `Image` and `DOMParser`: constructors the client uses apart from the mounted tree. */

import { Image as NativeImage } from 'react-native'
import { addressOf, DomEvent, DomTarget, window } from './document'

/** `new Image()`: loads a picture ahead of its use, into the cache mounted images read. */
export class PictureLoader extends DomTarget {
  onload: ((event: DomEvent) => void) | null = null
  onerror: ((event: DomEvent) => void) | null = null
  complete = false
  naturalWidth = 0
  naturalHeight = 0
  crossOrigin: string | null = null
  private address = ''
  private work: Promise<void> = Promise.resolve()
  constructor(public width = 0, public height = 0) { super() }
  get src(): string { return this.address }
  set src(value: string) {
    this.address = addressOf(value)
    this.complete = false
    this.work = this.load(this.address)
    // `decode()` reports the failure to whoever asks; the events tell everyone else.
    this.work.catch(() => {})
  }
  decode(): Promise<void> { return this.work }
  private async load(uri: string): Promise<void> {
    const headers = typeof window.imageHeaders === 'function' ? (window.imageHeaders as (url: string) => Record<string, string> | undefined)(uri) : undefined
    try {
      const { width, height } = headers === undefined ? await NativeImage.getSize(uri) : await NativeImage.getSizeWithHeaders(uri, headers)
      if (this.address !== uri) return
      Object.assign(this, { naturalWidth: width, naturalHeight: height, complete: true })
      this.tell('load')
    } catch (error) {
      if (this.address === uri) this.tell('error')
      throw error
    }
  }
  private tell(type: 'load' | 'error'): void {
    const event = new DomEvent(type)
    this[`on${type}`]?.(event)
    this.emit(event, false)
  }
}

/** `DOMParser`. The library behind it is loaded by the first page that is read, not as the app starts. */
export class PageParser {
  parseFromString(text: string, type: string): unknown {
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- an import would load it with the app
    const { DOMParser } = require('linkedom') as typeof import('linkedom')
    return new DOMParser().parseFromString(text, type as 'text/html')
  }
}
