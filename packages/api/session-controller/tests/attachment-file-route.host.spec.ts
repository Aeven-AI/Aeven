import type { Context } from '@deepseek-ai/cordis'
import type { SessionEvent } from '@aeven/session'
import { describe, expect, it } from 'vitest'
import { registerFileReadRoute } from '../src/file-uploads.ts'
import { citedAttachments } from '../src/cited-attachments.ts'
import { producedMediaType } from '../src/produced-copies.ts'

const DIGEST = '2abf4a2f07dfbed60e7930cdbda278b33583587ef42616851e8109f333815503'
const BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x01, 0x02, 0x03, 0x04])
const URL_INLINE = `http://localhost/api/attachment-file?sessionId=s-1&id=sha256:${DIGEST}`

/** What the session log cites the copy as. */
type Cited = { mediaType: string; name?: string } | undefined

/**
 * Mount the route over a double store and return it with the ranges the store was asked for.
 * @param cited - how the session cites the copy.
 * @param held - whether the store holds the copy; `'fetched'` holds it only after the account delivered it.
 * @returns the registered request handler and the ranges read.
 */
function routeFor(cited: Cited, held: boolean | 'fetched' = true) {
  let route: ((request: Request) => Promise<Response>) | undefined
  let present = held === true
  const ranges: [number, number][] = []
  registerFileReadRoute({
    connection: {
      fetch: {
        register: (entry: { fetch: (request: Request) => Promise<Response> }) => {
          route = entry.fetch
          return () => {}
        },
      },
    },
    effect: (register: () => void) => { register() },
    attachments: {
      objectBytes: () => Promise.resolve(present ? BYTES.byteLength : undefined),
      retrieveObject: () => {
        if (held === 'fetched') present = true
        return Promise.resolve(present)
      },
      async* readObjectRange(_id: string, start: number, end: number) {
        ranges.push([start, end])
        await Promise.resolve()
        yield BYTES.subarray(start, end + 1)
      },
    },
  } as unknown as Context, () => Promise.resolve(cited))
  if (route === undefined) throw new Error('File route was not registered')
  return { route, ranges }
}

describe('the stored-original route', () => {
  it('serves a copy the session cites as a file', async () => {
    const response = await routeFor({ mediaType: 'application/pdf', name: 'report.pdf' }).route(new Request(URL_INLINE))

    expect(response.status).toBe(200)
    expect(response.headers.get('Content-Type')).toBe('application/pdf')
    expect(response.headers.get('Content-Disposition')).toContain('filename="report.pdf"')
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(BYTES)
  })

  it('serves a produced image whose copy the session cites as an image, for its row, its link, and its download', async () => {
    const { route } = routeFor({ mediaType: 'image/jpeg', name: 'Rainbow_High_Set_of_6_Dolls.jpg' })
    const inline = await route(new Request(URL_INLINE))
    const download = await route(new Request(`${URL_INLINE}&download=1`))

    expect(inline.status).toBe(200)
    expect(inline.headers.get('Content-Type')).toBe('image/jpeg')
    expect(new Uint8Array(await inline.arrayBuffer())).toEqual(BYTES)
    expect(download.headers.get('Content-Disposition')).toContain('attachment; filename="Rainbow_High_Set_of_6_Dolls.jpg"')
  })

  it('names an image copy stored without a name after its digest', async () => {
    const response = await routeFor({ mediaType: 'image/jpeg' }).route(new Request(URL_INLINE))

    expect(response.headers.get('Content-Disposition')).toContain('filename="2abf4a2f07df.jpg"')
  })

  it('reads only the range a player asks for', async () => {
    const { route, ranges } = routeFor({ mediaType: 'video/mp4', name: 'film.mp4' })
    const response = await route(new Request(URL_INLINE, { headers: { Range: 'bytes=2-5' } }))

    expect(response.status).toBe(206)
    expect(response.headers.get('Content-Range')).toBe('bytes 2-5/8')
    expect(response.headers.get('Content-Length')).toBe('4')
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(BYTES.subarray(2, 6))
    expect(ranges).toEqual([[2, 5]])
  })

  it('answers a range past the end as unsatisfiable and a HEAD without reading', async () => {
    const { route, ranges } = routeFor({ mediaType: 'video/mp4', name: 'film.mp4' })
    const past = await route(new Request(URL_INLINE, { headers: { Range: 'bytes=8-' } }))
    const head = await route(new Request(URL_INLINE, { method: 'HEAD' }))

    expect(past.status).toBe(416)
    expect(head.headers.get('Content-Length')).toBe('8')
    expect(ranges).toEqual([])
  })

  it('fetches a copy another device stored before serving it', async () => {
    const response = await routeFor({ mediaType: 'video/mp4', name: 'film.mp4' }, 'fetched').route(new Request(URL_INLINE))

    expect(response.status).toBe(200)
  })

  it('answers a cited copy no device delivers as missing', async () => {
    const response = await routeFor({ mediaType: 'video/mp4', name: 'film.mp4' }, false).route(new Request(URL_INLINE))

    expect(response.status).toBe(404)
    await expect(response.json()).resolves.toMatchObject({ code: 'ATTACHMENT_NOT_FOUND' })
  })

  it('refuses a copy the session cites neither as a file nor as an image', async () => {
    const response = await routeFor(undefined).route(new Request(URL_INLINE))

    expect(response.status).toBe(404)
    await expect(response.json()).resolves.toMatchObject({ code: 'ATTACHMENT_NOT_REFERENCED' })
  })
})

describe('copies named only in produced files', () => {
  /** A tool result whose produced files name a copy, as a desktop records an image it wrote without sharing it. */
  function result(path: string, attachmentId: string): SessionEvent {
    const meta = { producedFiles: [{ path, created: true, attachmentId }] }
    return { type: 'tool/result', seq: 1, time: 0, data: { meta } } as unknown as SessionEvent
  }

  it('finds the produced file a copy belongs to, by its base name, from the latest result naming it', async () => {
    const events = [
      result('/Users/elizabethtrejo/.aeven/chats/draft.jpg', 'sha256:3cd4'),
      result('/Users/elizabethtrejo/.aeven/chats/Rainbow_High_Set_of_6_Dolls_preview.jpg', 'sha256:3cd4'),
      result('C:\\Users\\e\\other.png', 'sha256:9eb1'),
    ]

    const { produced } = await citedAttachments(events)
    expect(produced.get('sha256:3cd4')).toBe('Rainbow_High_Set_of_6_Dolls_preview.jpg')
    expect(produced.get('sha256:9eb1')).toBe('other.png')
    expect(produced.get('sha256:none')).toBeUndefined()
  })

  it('takes the media type the produced name declares, bytes for an unknown one', () => {
    expect(producedMediaType('Rainbow.JPG')).toBe('image/jpeg')
    expect(producedMediaType('deck.pptx')).toBe('application/vnd.openxmlformats-officedocument.presentationml.presentation')
    expect(producedMediaType('notes')).toBe('application/octet-stream')
    expect(producedMediaType('model.blend')).toBe('application/octet-stream')
  })
})
