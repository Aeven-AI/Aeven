import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { recordRender, type RenderedFilm } from '@aeven/motion'
import { currentFilm, filmPath, REVIEW_RENDER } from '../src/film.ts'

const dirs: string[] = []

/** A composition folder whose `index.html` was last modified at `sourceTime`. */
async function composition(sourceTime: Date): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'avn-film-'))
  dirs.push(root)
  const dir = join(root, 'launch')
  await mkdir(join(dir, 'renders'), { recursive: true })
  await writeFile(join(dir, 'index.html'), '<html></html>')
  await utimes(join(dir, 'index.html'), sourceTime, sourceTime)
  return dir
}

/** Write a rendered file modified at `time` and record it at `quality`. */
async function rendered(path: string, bytes: string, time: Date, quality: 'high' | 'draft'): Promise<void> {
  await writeFile(path, bytes)
  await utimes(path, time, time)
  await recordRender({ outputPath: path, bytes: bytes.length, durationSeconds: 4, width: 1920, height: 1080 }, quality)
}

/** A renderer that writes `bytes` and counts its calls. */
function renderer(bytes: string): { calls: number; render: (outputPath: string) => Promise<RenderedFilm> } {
  const state = {
    calls: 0,
    render: async (outputPath: string): Promise<RenderedFilm> => {
      state.calls += 1
      await writeFile(outputPath, bytes)
      return { outputPath, bytes: bytes.length, durationSeconds: 6, width: 1280, height: 720 }
    },
  }
  return state
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
})

describe('currentFilm', () => {
  const edited = new Date('2026-12-01T10:00:00Z')
  const after = new Date('2026-12-01T10:05:00Z')
  const before = new Date('2026-12-01T09:55:00Z')

  it('copies the last review when no source file changed since', async () => {
    const dir = await composition(edited)
    await rendered(join(dir, REVIEW_RENDER), 'review-bytes', after, 'high')
    const fake = renderer('rendered')
    const film = await currentFilm(dir, 'high', fake.render)
    expect(fake.calls).toBe(0)
    expect(film).toMatchObject({ outputPath: filmPath(dir), durationSeconds: 4, width: 1920, height: 1080 })
    expect(await readFile(filmPath(dir), 'utf8')).toBe('review-bytes')
  })

  it('renders when the folder changed after the last review', async () => {
    const dir = await composition(edited)
    await rendered(join(dir, REVIEW_RENDER), 'review-bytes', before, 'high')
    const fake = renderer('rendered')
    const film = await currentFilm(dir, 'high', fake.render)
    expect(fake.calls).toBe(1)
    expect(film).toMatchObject({ outputPath: filmPath(dir), durationSeconds: 6, width: 1280, height: 720 })
    expect(await readFile(filmPath(dir), 'utf8')).toBe('rendered')
  })

  it('renders when the last review was made at another quality', async () => {
    const dir = await composition(edited)
    await rendered(join(dir, REVIEW_RENDER), 'review-bytes', after, 'draft')
    const fake = renderer('rendered')
    await currentFilm(dir, 'high', fake.render)
    expect(fake.calls).toBe(1)
  })

  it('keeps the film it already brought up to date', async () => {
    const dir = await composition(edited)
    await rendered(filmPath(dir), 'film-bytes', after, 'high')
    const fake = renderer('rendered')
    const film = await currentFilm(dir, 'high', fake.render)
    expect(fake.calls).toBe(0)
    expect(film.outputPath).toBe(filmPath(dir))
    expect(await readFile(filmPath(dir), 'utf8')).toBe('film-bytes')
  })
})
