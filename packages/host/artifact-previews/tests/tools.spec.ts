/**
 * The programs that draw card pictures: each run works in its own directory under the scratch directory, removed
 * afterwards, under the deployment's runner, and a failing or missing program rejects.
 */
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { officeToPdf, pdfFirstPage, type ToolRun } from '../src/tools.ts'

const dirs: string[] = []
afterEach(async () => { await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))) })

/**
 * A scratch directory and a runner that stands in for both programs: it writes `pdftocairo`'s `<prefix>.png`, or
 * LibreOffice's PDF beside its input, each holding the input's bytes after a marker, and fails for the program `fail`.
 */
async function standIn(): Promise<ToolRun> {
  const directory = await mkdtemp(join(tmpdir(), 'preview-tools-'))
  dirs.push(directory)
  const script = join(directory, 'stand-in.mjs')
  await writeFile(script, [
    'import { readFileSync, writeFileSync } from "node:fs"',
    'import { dirname, join } from "node:path"',
    'const [program, ...args] = process.argv.slice(2)',
    'if (program === "fail") process.exit(3)',
    'const input = args.find(arg => /[/\\\\]in\\.[a-z]+$/u.test(arg))',
    'const marked = Buffer.concat([Buffer.from(program + ":"), readFileSync(input)])',
    'if (program === "pdftocairo") writeFileSync(args.at(-1) + ".png", marked)',
    'else writeFileSync(join(dirname(input), "in.pdf"), marked)',
  ].join('\n'))
  return { runner: [process.execPath, script], directory, timeoutMs: 10_000 }
}

const signal = (): AbortSignal => new AbortController().signal
const text = (bytes: Uint8Array): string => new TextDecoder().decode(bytes)

describe('preview programs', () => {
  it('draws a PDF page through the runner and leaves no working directory behind', async () => {
    const tool = await standIn()
    const page = await pdfFirstPage('pdftocairo', new TextEncoder().encode('%PDF'), 960, tool, signal())
    expect(text(page)).toBe('pdftocairo:%PDF')
    expect((await readdir(tool.directory)).filter(name => name.startsWith('preview-'))).toEqual([])
  })

  it('turns an Office file into a PDF, naming its format by the extension', async () => {
    const tool = await standIn()
    expect(text(await officeToPdf('soffice', new TextEncoder().encode('docx bytes'), 'docx', tool, signal()))).toBe('soffice:docx bytes')
  })

  it('rejects when the program fails, and removes its working directory', async () => {
    const tool = await standIn()
    await expect(pdfFirstPage('fail', new Uint8Array([1]), 960, tool, signal())).rejects.toThrow()
    expect((await readdir(tool.directory)).filter(name => name.startsWith('preview-'))).toEqual([])
  })

  it('reports a program that is not installed as ENOENT', async () => {
    const tool = { ...await standIn(), runner: [] }
    await expect(pdfFirstPage(join(tool.directory, 'no-such-program'), new Uint8Array([1]), 960, tool, signal()))
      .rejects.toMatchObject({ code: 'ENOENT' })
  })
})
