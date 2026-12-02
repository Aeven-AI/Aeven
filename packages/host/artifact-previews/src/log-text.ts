/**
 * Text files rebuilt from a Session log, for card pictures of files that are not on this device: the content a file
 * tool wrote, with the edits recorded after it applied in order.
 * @module @aeven/host-artifact-previews/log-text
 */
import type { SessionEvent } from '@aeven/session'
import { previewKind } from './kinds.ts'

/** One replacement an edit call records. */
interface Replacement {
  readonly from: string
  readonly to: string
  readonly all: boolean
}

/**
 * The arguments of a tool call, parsed.
 * @param raw - the call's arguments as the model sent them.
 * @returns the arguments, or undefined when they are not a JSON object.
 */
function argumentsOf(raw: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(raw)
    return typeof parsed === 'object' && parsed !== null ? parsed as Record<string, unknown> : undefined
  } catch {
    // Unreadable arguments changed no file this rebuild knows of.
    return undefined
  }
}

/** The replacements of one `edit` file entry: its single form, then its list form. */
function replacementsOf(entry: Record<string, unknown>): Replacement[] {
  const list: Replacement[] = []
  if (typeof entry.old_string === 'string' && entry.old_string !== '') {
    list.push({ from: entry.old_string, to: typeof entry.new_string === 'string' ? entry.new_string : '', all: entry.replace_all === true })
  }
  if (Array.isArray(entry.edits)) {
    for (const edit of entry.edits as unknown[]) {
      if (typeof edit !== 'object' || edit === null) continue
      const record = edit as Record<string, unknown>
      if (typeof record.old_string !== 'string' || record.old_string === '') continue
      list.push({ from: record.old_string, to: typeof record.new_string === 'string' ? record.new_string : '', all: record.replace_all === true })
    }
  }
  return list
}

/**
 * Rebuild the Markdown and text files a Session log writes whole: `write` and `str_replace_editor` create set a
 * file's text, and `edit` and `str_replace_editor` str_replace change it. Only calls whose result succeeded count.
 * @param events - the Session's whole log.
 * @returns each rebuilt file's text, by the path as the calls name it.
 */
export function rebuildTexts(events: readonly SessionEvent[]): Map<string, string> {
  const failed = new Set<string>()
  for (const event of events) {
    if (event.type === 'tool/result' && event.data.message.content[0].isError) failed.add(String(event.data.message.source.callId))
  }
  const texts = new Map<string, string>()
  const change = (path: unknown, replacements: readonly Replacement[]): void => {
    if (typeof path !== 'string') return
    let text = texts.get(path)
    if (text === undefined) return
    for (const { from, to, all } of replacements) text = all ? text.split(from).join(to) : text.replace(from, () => to)
    texts.set(path, text)
  }
  for (const event of events) {
    if (event.type !== 'tool/call' || failed.has(String(event.data.callId))) continue
    const args = argumentsOf(event.data.arguments)
    if (args === undefined) continue
    switch (event.data.name) {
      case 'write':
        if (typeof args.file_path === 'string' && typeof args.content === 'string' && previewKind(args.file_path) === 'text') {
          texts.set(args.file_path, args.content)
        }
        break
      case 'edit':
        change(args.file_path, replacementsOf(args))
        if (Array.isArray(args.files)) {
          for (const entry of args.files as unknown[]) {
            if (typeof entry === 'object' && entry !== null) change((entry as Record<string, unknown>).file_path, replacementsOf(entry as Record<string, unknown>))
          }
        }
        break
      case 'str_replace_editor':
        if (args.command === 'create' && typeof args.path === 'string' && typeof args.file_text === 'string' && previewKind(args.path) === 'text') {
          texts.set(args.path, args.file_text)
        } else if (args.command === 'str_replace' && typeof args.old_str === 'string' && args.old_str !== '') {
          change(args.path, [{ from: args.old_str, to: typeof args.new_str === 'string' ? args.new_str : '', all: false }])
        }
        break
      default:
        break
    }
  }
  return texts
}
