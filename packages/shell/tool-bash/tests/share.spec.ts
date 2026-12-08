import { describe, expect, it } from 'vitest'
import type { AttachmentStore } from '@aeven/attachment'
import type { FileSystem, FsTarget } from '@aeven/fs'
import { shareOutputs } from '../src/share.ts'

describe('shareOutputs', () => {
  it('reports a produced file the Host may not read instead of failing the command', async () => {
    const target = { displayPath: '/work/app/public/hero.pdf', targetKey: 'hero' } as unknown as FsTarget
    const fs = {
      stat: () => Promise.resolve({ type: 'file', size: 4 }),
      contains: () => true,
      readBytes: () => Promise.reject(Object.assign(new Error("EACCES: permission denied, open '/work/app/public/hero.pdf'"), { code: 'EACCES' })),
    } as unknown as FileSystem
    const attachments = {
      imageLimits: { mediaTypes: [], maxImageBytes: 1 }, fileLimits: { maxFileBytes: 1024 },
    } as unknown as AttachmentStore
    const shared = await shareOutputs(attachments, fs, { images: true }, [target], new AbortController().signal, { files: 10, bytes: 1024 })
    expect(shared.refs).toEqual([undefined])
    expect(shared.unshared).toEqual([{ path: '/work/app/public/hero.pdf', reason: "EACCES: permission denied, open '/work/app/public/hero.pdf'" }])
  })
})
