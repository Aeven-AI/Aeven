/**
 * The three recording tool definitions over `ctx.recordings`, and the text each one returns. Times
 * are written in this Host's local time zone with its UTC offset, because the Recorder runs on the
 * user's own computer and the logged result has to stay unambiguous when replayed elsewhere. A
 * model-supplied id is branded without the store's UUID check: `get` only looks it up in the
 * account's entries, and `rename` writes only an id `get` found, so an id that is not a recording's
 * misses without naming a file.
 */

import type { Agent } from '@aeven/agent'
import { brandString } from '@aeven/brand'
import { defineTool, type ToolDefinition } from '@aeven/tools'
import type { RecordingId, RecordingSegment, Recordings, SavedRecording } from '@aeven/recordings'

const text = { schema: { type: 'string' }, render: (_args: unknown, value: string) => [{ type: 'text' as const, text: value }] } as const

/**
 * The account whose recordings a call reads: the session's signed-in owner, or the local owner
 * the Recorder saves under when nobody is signed in.
 * @param recordings - the store, which names its local owner.
 * @param agent - the calling agent; absent only for a call made outside a conversation.
 * @returns the owner key `ctx.recordings` stores the account under.
 */
export function ownerOf(recordings: Recordings, agent: Agent | undefined): string {
  return agent?.session.header.owner ?? recordings.localOwner
}

const pad = (value: number): string => String(Math.trunc(Math.abs(value))).padStart(2, '0')

/**
 * Write an instant as local `YYYY-MM-DDTHH:mm±hh:mm`.
 * @param epochMs - the instant.
 * @returns the local date and time with its UTC offset.
 */
function stamp(epochMs: number): string {
  const date = new Date(epochMs)
  const offset = -date.getTimezoneOffset()
  return `${String(date.getFullYear())}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
    + `${offset < 0 ? '-' : '+'}${pad(offset / 60)}:${pad(offset % 60)}`
}

/**
 * Write a length as hours, minutes, and seconds, dropping leading zero units.
 * @param ms - the length.
 * @returns text such as `1 h 4 min`, `3 min 12 s`, or `9 s`.
 */
function length(ms: number): string {
  const seconds = Math.round(ms / 1000)
  const h = Math.floor(seconds / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  const s = seconds % 60
  if (h > 0) return `${String(h)} h ${String(m)} min`
  if (m > 0) return `${String(m)} min ${String(s)} s`
  return `${String(s)} s`
}

/**
 * Write a segment's offset into the recording.
 * @param ms - milliseconds from the start.
 * @returns `mm:ss`, or `h:mm:ss` past the first hour.
 */
function offset(ms: number): string {
  const seconds = Math.floor(ms / 1000)
  const h = Math.floor(seconds / 3600)
  return `${h > 0 ? `${String(h)}:` : ''}${pad((seconds % 3600) / 60)}:${pad(seconds % 60)}`
}

/**
 * Name a segment's speaker the way the transcript shows it.
 * @param segment - one phrase.
 * @returns `You`, `Speaker N`, or `Others` for computer audio without a voice label.
 */
function speaker(segment: RecordingSegment): string {
  if (segment.speaker === 'me') return 'You'
  return segment.voice === undefined ? 'Others' : `Speaker ${String(segment.voice)}`
}

/**
 * Write one saved recording as a timestamped transcript.
 * @param recording - the recording.
 * @returns its title, start, length, speakers, and one line per phrase.
 */
export function formatRecording(recording: SavedRecording): string {
  const speakers = [...new Set(recording.segments.map(speaker))]
  const lines = recording.segments.filter(segment => segment.text.trim() !== '')
    .map(segment => `[${offset(segment.offsetMs)}] ${speaker(segment)}: ${segment.text.trim()}`)
  return [
    `# ${recording.title}`,
    `Recorded ${stamp(recording.startedAt)}, ${length(recording.durationMs)}. Speakers: ${speakers.join(', ')}.`,
    '',
    ...lines,
  ].join('\n')
}

/**
 * Build the recording tools.
 * @param recordings - the store every call reads and renames through.
 * @returns the three tool definitions.
 */
export function recordingTools(recordings: Recordings): ToolDefinition[] {
  return [
    defineTool({
      name: 'recording_list',
      description: 'List the user\'s saved recordings, newest first: meetings and calls the Recorder transcribed on their computer. Each entry gives the id for recording_read, the title, when it was recorded, its length, and its opening words. Pass query to keep only recordings whose title or transcript contains that text.',
      parameters: {
        query: { type: 'string', description: 'Keep recordings whose title or transcript contains this text, ignoring case.' },
        limit: { type: 'integer', description: 'Most recordings to return.' },
      },
      output: text,
      isConcurrencySafe: () => true,
      async execute(args, exec) {
        const owner = ownerOf(recordings, exec.agent)
        let summaries = await recordings.list(owner)
        const query = args.query?.trim().toLowerCase()
        if (query !== undefined && query !== '') {
          const matches = await Promise.all(summaries.map(async (summary) => {
            if (summary.title.toLowerCase().includes(query)) return true
            const recording = await recordings.get(owner, summary.id)
            return recording?.segments.some(segment => segment.text.toLowerCase().includes(query)) ?? false
          }))
          summaries = summaries.filter((_summary, index) => matches[index])
        }
        if (args.limit !== undefined && args.limit > 0) summaries = summaries.slice(0, args.limit)
        if (summaries.length === 0) return query === undefined || query === '' ? 'No saved recordings.' : `No saved recording contains “${args.query ?? ''}”.`
        return summaries.map(summary =>
          `- ${summary.title} — ${stamp(summary.startedAt)}, ${length(summary.durationMs)} (id ${summary.id})\n  ${summary.preview}`).join('\n')
      },
      presentCall: args => ({ card: 'generic', title: args.query === undefined ? 'List recordings' : `Search recordings for “${args.query}”`, kind: 'search', rawInput: args }),
    }),
    defineTool({
      name: 'recording_read',
      description: 'Read one saved recording\'s full transcript, one timestamped line per phrase. "You" is the user\'s microphone; "Speaker 1", "Speaker 2", and so on are the other voices from the computer\'s audio, numbered within this recording only; "Others" is computer audio that has no speaker label. Use it to summarize a meeting, write notes, or pull out decisions and action items.',
      parameters: {
        id: { type: 'string', required: true, description: 'Recording id from recording_list.' },
      },
      output: text,
      isConcurrencySafe: () => true,
      async execute(args, exec) {
        const recording = await recordings.get(ownerOf(recordings, exec.agent), brandString<RecordingId>(args.id))
        if (recording === undefined) throw new Error(`No saved recording has id ${args.id}; call recording_list for the current ids.`)
        return formatRecording(recording)
      },
      presentCall: () => ({ card: 'generic', title: 'Read recording', kind: 'read' }),
    }),
    defineTool({
      name: 'recording_rename',
      description: 'Rename a saved recording when the user asks for a title. The new title shows in the user\'s recordings list on all of their devices.',
      parameters: {
        id: { type: 'string', required: true, description: 'Recording id from recording_list.' },
        title: { type: 'string', required: true, description: 'The new title, at most 200 characters.' },
      },
      output: text,
      async execute(args, exec) {
        const title = args.title.trim()
        if (title === '') throw new Error('title must not be empty.')
        const owner = ownerOf(recordings, exec.agent)
        const id = brandString<RecordingId>(args.id)
        if (await recordings.get(owner, id) === undefined) throw new Error(`No saved recording has id ${args.id}; call recording_list for the current ids.`)
        const renamed = await recordings.rename(owner, id, title)
        return `Renamed the recording to “${renamed.title}”.`
      },
      presentCall: args => ({ card: 'generic', title: `Rename recording to “${args.title}”`, kind: 'edit' }),
    }),
  ]
}
