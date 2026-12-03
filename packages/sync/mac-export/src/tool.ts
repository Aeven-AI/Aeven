/**
 * The model-facing `export_on_mac` tool over {@link MacExport.make}: on a Host without Pages or Keynote, such as
 * Aeven Cloud, it has the user's Mac make the Pages file of a CV page or the Keynote file of a deck page. The made
 * file joins the turn's created or edited files through `producedFiles`, as a declared bash output does.
 *
 * @module @aeven/mac-export/tool
 */

import type { Context } from '@deepseek-ai/cordis'
import { isAbsolute, relative, resolve } from 'node:path'
import { defineTool } from '@aeven/tools'
import { sessionDirectory } from '@aeven/working-directory'
import type {} from './index.ts'
import type { MacExportFormat, MacExportOutcome } from './types.ts'

export const name = 'tool-mac-export'
export const inject = ['tools', 'macExport']

/** The app that opens each format, in the words the model and the user read. */
const APP: Readonly<Record<MacExportFormat, string>> = { pages: 'Pages', keynote: 'Keynote' }

/** The tool's canonical result: the model-facing text and the file it made. */
interface MacExportValue {
  text: string
  producedFiles?: { path: string; created: boolean }[]
}

/**
 * The model-facing text for one outcome.
 * @param outcome - how the request ended.
 * @param format - the requested format.
 * @param path - the made file as the result names it, when one was made.
 * @returns the tool result text.
 */
export function renderMacExportOutcome(outcome: MacExportOutcome, format: MacExportFormat, path?: string): string {
  const app = APP[format]
  switch (outcome.kind) {
    case 'made':
      return `${outcome.mac} made ${path ?? outcome.path}. Hand it over with the other files.`
    case 'no-mac':
      return `No Mac of the user with ${app} and the Æven desktop app is online, so no ${app} file was made. Hand over the other files and say in one line that the ${app} file needs their Mac with Æven running.`
    case 'failed':
      return `${outcome.mac} made no ${app} file: ${outcome.message}. Hand over the other files and tell the user why in one line.`
    case 'timeout':
      return outcome.stage === 'answer'
        ? `${outcome.mac} did not answer in time, so no ${app} file was made. Hand over the other files and say the ${app} file can be made later from their Mac.`
        : `${outcome.mac} made the ${app} file, but it has not arrived here yet; file sync brings it to the user's devices. Hand over the other files and say the ${app} file follows in the same folder.`
  }
}

/**
 * Register the `export_on_mac` tool.
 * @param ctx - the plugin context.
 */
export function apply(ctx: Context): void {
  ctx.tools.register(defineTool({
    name: 'export_on_mac',
    description: 'Make the Pages file of a CV page or the Keynote file of a deck page on the user\'s Mac, for when this environment cannot make it: '
      + 'the exporter printed "Pages file not made" or "Keynote file not made". The user\'s Mac with the Æven desktop app makes it from the page and it appears beside the page. '
      + 'Call it once per page, after the export made the other files, and hand over what it reports.',
    parameters: {
      file: { type: 'string', required: true, description: 'The CV page (cv.html) or deck page that the export used, as an absolute path or relative to the working directory.' },
      format: { type: 'string', required: true, enum: ['pages', 'keynote'], description: 'pages for a CV, keynote for a deck.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          text: { type: 'string', required: true },
          producedFiles: {
            type: 'array',
            items: {
              type: 'object', additionalProperties: false,
              properties: { path: { type: 'string', required: true }, created: { type: 'boolean', required: true } },
            },
          },
        },
      },
      render: (_args: unknown, value: MacExportValue) => [{ type: 'text' as const, text: value.text }],
      presentationMeta: (_args: unknown, value: MacExportValue) =>
        value.producedFiles === undefined ? {} : { producedFiles: value.producedFiles },
    },
    async execute(args, exec): Promise<MacExportValue> {
      const agent = exec.agent
      if (agent === undefined) throw new Error('export_on_mac needs a calling agent')
      const owner = agent.session.header.owner
      if (owner === undefined) throw new Error('export_on_mac needs a conversation of a signed-in account')
      const { file, format } = args
      const cwd = sessionDirectory(ctx, agent.session)
      if (!isAbsolute(file) && cwd === undefined) throw new Error(`"${file}" is relative and this conversation has no working directory`)
      const source = isAbsolute(file) ? file : resolve(cwd as string, file)
      const outcome = await ctx.macExport.make(owner, format, source, exec.signal)
      if (outcome.kind !== 'made') return { text: renderMacExportOutcome(outcome, format) }
      // Readers know the conversation folder, not the Host's paths, as with a declared bash output.
      const inside = cwd === undefined ? undefined : relative(cwd, outcome.path)
      const path = inside === undefined || inside.startsWith('..') || isAbsolute(inside) ? outcome.path : inside
      return { text: renderMacExportOutcome(outcome, format, path), producedFiles: [{ path, created: outcome.created }] }
    },
  }))
}
