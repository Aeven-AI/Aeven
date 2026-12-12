/** An attachment store held in memory for session sync specs. */
import { createHash } from 'node:crypto'
import { AttachmentError } from '@aeven/attachment'

/** Content-addressed objects held in memory, verified on import like the local store. */
export class MemoryAttachments {
  readonly objects = new Map<string, Uint8Array>()

  hold(data: Uint8Array): string {
    const id = `sha256:${createHash('sha256').update(data).digest('hex')}`
    this.objects.set(id, data)
    return id
  }

  hasObject(id: string): Promise<boolean> {
    return Promise.resolve(this.objects.has(id))
  }

  readObject(id: string): Promise<Uint8Array> {
    const data = this.objects.get(id)
    return data === undefined ? Promise.reject(new Error('missing')) : Promise.resolve(data)
  }

  objectBytes(id: string): Promise<number | undefined> {
    return Promise.resolve(this.objects.get(id)?.byteLength)
  }

  async* readObjectRange(id: string, start: number, end: number): AsyncGenerator<Uint8Array> {
    const data = this.objects.get(id)
    if (data === undefined) throw new Error('missing')
    await Promise.resolve()
    yield data.subarray(start, end + 1)
  }

  importObject(id: string, data: Uint8Array): Promise<void> {
    if (`sha256:${createHash('sha256').update(data).digest('hex')}` !== id) {
      return Promise.reject(new AttachmentError('corrupt', 'ATTACHMENT_CORRUPT'))
    }
    this.objects.set(id, data)
    return Promise.resolve()
  }

  async importObjectStream(id: string, chunks: AsyncIterable<Uint8Array>): Promise<void> {
    const parts: Uint8Array[] = []
    for await (const chunk of chunks) parts.push(chunk)
    await this.importObject(id, new Uint8Array(Buffer.concat(parts)))
  }
}
