/**
 * Card pictures made with programs installed on the Host: poppler's `pdftocairo` draws a PDF's first page, and
 * LibreOffice turns an Office or iWork file into a PDF. Each run works in its own private directory under the
 * deployment's scratch directory, with a minimal environment, under the deployment's runner argv when it names one,
 * such as a jail, and is killed when its time runs out.
 * @module @aeven/host-artifact-previews/tools
 */
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)

/** How the deployment runs a preview program. */
export interface ToolRun {
  /** Argv the program runs under, such as a jail that sees only `/usr` and `directory`; empty runs it directly. */
  readonly runner: readonly string[]
  /** Directory each run's private working directory is made in. */
  readonly directory: string
  /** Wall-clock limit for one run, in milliseconds. */
  readonly timeoutMs: number
}

/**
 * Run one program to its exit in a private working directory, removed afterwards.
 * @param tool - the deployment's runner, scratch directory and time limit.
 * @param signal - ends the program.
 * @param work - writes the input into the directory, returns the argv to run and reads the output after the exit.
 * @returns what `work`'s reader returns.
 * @throws Error when the program exits with a failure, is killed at the time limit, or leaves no output.
 */
async function inScratch<T>(
  tool: ToolRun,
  signal: AbortSignal,
  work: (directory: string) => Promise<{ argv: readonly string[]; read: () => Promise<T> }>,
): Promise<T> {
  const directory = await mkdtemp(join(tool.directory, 'preview-'))
  try {
    const { argv, read } = await work(directory)
    const [program, ...args] = [...tool.runner, ...argv] as [string, ...string[]]
    await run(program, args, {
      cwd: directory,
      // The program gets none of the Host's environment: only where to find programs and a home it may write.
      env: { PATH: '/usr/local/bin:/usr/bin:/bin:/opt/homebrew/bin', HOME: directory, TMPDIR: directory },
      timeout: tool.timeoutMs,
      killSignal: 'SIGKILL',
      maxBuffer: 1024 * 1024,
      signal,
    })
    return await read()
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

/**
 * Draw a PDF's first page with `pdftocairo`.
 * @param program - the `pdftocairo` executable.
 * @param data - the PDF's bytes.
 * @param width - the width of the drawing in pixels; its height follows the page.
 * @param tool - how the deployment runs the program.
 * @param signal - ends the drawing.
 * @returns the page as a PNG.
 */
export function pdfFirstPage(program: string, data: Uint8Array, width: number, tool: ToolRun, signal: AbortSignal): Promise<Uint8Array> {
  return inScratch(tool, signal, async (directory) => {
    await writeFile(join(directory, 'in.pdf'), data)
    return {
      argv: [program, '-png', '-singlefile', '-f', '1', '-l', '1', '-scale-to-x', String(width), '-scale-to-y', '-1', join(directory, 'in.pdf'), join(directory, 'out')],
      read: async () => new Uint8Array(await readFile(join(directory, 'out.png'))),
    }
  })
}

/**
 * Turn an Office or iWork file into a PDF with LibreOffice, which keeps its profile in the run's own directory, so
 * runs never share state and none is left behind.
 * @param program - the `soffice` executable.
 * @param data - the file's bytes.
 * @param extension - the file's extension, which tells LibreOffice the format.
 * @param tool - how the deployment runs the program.
 * @param signal - ends the conversion.
 * @returns the PDF's bytes.
 */
export function officeToPdf(program: string, data: Uint8Array, extension: string, tool: ToolRun, signal: AbortSignal): Promise<Uint8Array> {
  return inScratch(tool, signal, async (directory) => {
    const input = join(directory, `in.${extension}`)
    await writeFile(input, data)
    return {
      argv: [
        program, '--headless', '--norestore', '--nolockcheck', `-env:UserInstallation=file://${join(directory, 'profile')}`,
        '--convert-to', 'pdf', '--outdir', directory, input,
      ],
      read: async () => new Uint8Array(await readFile(join(directory, 'in.pdf'))),
    }
  })
}

/**
 * Take one representative frame from the start of a video with ffmpeg, which picks the most typical of its first
 * frames rather than a fade-in's black first one.
 * @param program - the `ffmpeg` executable.
 * @param data - the video's bytes.
 * @param extension - the video's extension, which tells ffmpeg the container.
 * @param width - the width of the frame in pixels; its height follows the video.
 * @param tool - how the deployment runs the program.
 * @param signal - ends the run.
 * @returns the frame as a PNG.
 */
export function videoFrame(
  program: string, data: Uint8Array, extension: string, width: number, tool: ToolRun, signal: AbortSignal,
): Promise<Uint8Array> {
  return inScratch(tool, signal, async (directory) => {
    const input = join(directory, `in.${extension}`)
    await writeFile(input, data)
    return {
      argv: [
        program, '-hide_banner', '-loglevel', 'error', '-nostdin', '-i', input,
        '-vf', `thumbnail=60,scale=${String(width)}:-2`, '-frames:v', '1', join(directory, 'out.png'),
      ],
      read: async () => new Uint8Array(await readFile(join(directory, 'out.png'))),
    }
  })
}
