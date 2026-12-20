/**
 * The `turnDeliverables` projection unit: every Turn's produced files, folded from the whole log with the same
 * readers the client's turn-scoped `deliverables` Definition uses. A client that pages history in windows holds a
 * long Turn's closing message without the `turn/start` that Definition starts from, so it cannot rebuild the
 * Turn's produced files from the events it holds; it reads this value instead.
 *
 * A background job's completion notice that carries the job's output lists the files the job wrote; they join the
 * newest started Turn, which the notice enters.
 *
 * Entries fold per Turn by path and declaration, so the value grows with distinct files, not with edits. Each Turn
 * also records the composition folders its motion calls named, so a reader's list can leave a film's sources out. A
 * `session/rewind` drops entries and folders first recorded at or after its target.
 *
 * @module @aeven/session-turn-outline/deliverables-projection
 */

import { z } from 'zod'
import type { ZodType } from 'zod'
import type { ImageAttachmentRef } from '@aeven/attachment'
import { isAppendSurfaceEvent } from '@aeven/session/surface'
import type { ProjectionDefinition } from '@aeven/session-projection'
import {
  appliedCalls, declaredOutputs, filmFolder, isRecord, mutationCalls, noticeOutputs, resultText, settledMutation, sharedImages,
  type FilmFolder, type MutationCall, type ProducedPath,
} from './produced.ts'
import type { TurnDeliverables, TurnDeliverablesState } from './types.ts'

const lineCountsSchema = z.object({ added: z.number(), deleted: z.number() })

const imageSchema = z.custom<ImageAttachmentRef>(
  value => isRecord(value) && typeof value.attachmentId === 'string',
)

const producedPathSchema: ZodType<ProducedPath> = z.object({
  seq: z.number(),
  path: z.string(),
  created: z.boolean(),
  counts: lineCountsSchema.optional(),
  attachmentId: z.string().optional(),
  image: imageSchema.optional(),
  appEntry: z.boolean().optional(),
  declared: z.literal(true).optional(),
  shell: z.literal(true).optional(),
  built: z.literal(true).optional(),
  opened: z.literal(true).optional(),
})

const filmFolderSchema: ZodType<FilmFolder> = z.object({ seq: z.number(), folder: z.string() })

const turnDeliverablesSchema: ZodType<readonly TurnDeliverables[]> = z.array(z.object({
  turn: z.number().int(),
  produced: z.array(producedPathSchema).readonly(),
  films: z.array(filmFolderSchema).readonly().optional(),
})).readonly()

const mutationCallSchema: ZodType<MutationCall> = z.object({
  name: z.string(),
  path: z.string(),
  lines: z.number().optional(),
  creates: z.boolean(),
  appEntry: z.boolean().optional(),
})

const stateSchema: ZodType<TurnDeliverablesState> = z.object({
  calls: z.record(z.string(), z.array(mutationCallSchema).readonly()),
  turns: turnDeliverablesSchema,
  turn: z.number().int().optional(),
})

const EMPTY: TurnDeliverablesState = { calls: {}, turns: [] }

/**
 * Fold one mutation into a Turn's entries: a path seen with the same declaration keeps its first seq and
 * creation, sums line counts while both sides recorded them, and takes the newest stored copy.
 */
function foldInto(produced: readonly ProducedPath[], next: ProducedPath): readonly ProducedPath[] {
  if (next.appEntry !== undefined) return [...produced, next]
  const index = produced.findIndex(entry => entry.appEntry === undefined && entry.path === next.path && entry.declared === next.declared
    && entry.built === next.built && entry.opened === next.opened)
  if (index < 0) return [...produced, next]
  const seen = produced[index] as ProducedPath
  const counts = seen.counts === undefined || next.counts === undefined
    ? undefined
    : { added: seen.counts.added + next.counts.added, deleted: seen.counts.deleted + next.counts.deleted }
  // The newest stored copy wins, with the image reference that came with it.
  const copy = next.attachmentId === undefined ? seen : next
  const merged: ProducedPath = {
    seq: seen.seq,
    path: seen.path,
    created: seen.created,
    ...counts === undefined ? {} : { counts },
    ...copy.attachmentId === undefined ? {} : { attachmentId: copy.attachmentId },
    ...copy.image === undefined ? {} : { image: copy.image },
    ...seen.declared === true ? { declared: true as const } : {},
    // A path any file tool wrote is no guess.
    ...seen.shell === true && next.shell === true ? { shell: true as const } : {},
    ...seen.built === true ? { built: true as const } : {},
    ...seen.opened === true ? { opened: true as const } : {},
  }
  return produced.map((entry, at) => (at === index ? merged : entry))
}

/** Add a Turn's new entries, and draw images other results shared for copies already listed. */
function withTurn(
  turns: readonly TurnDeliverables[],
  turn: number,
  additions: readonly ProducedPath[],
  images: ReadonlyMap<string, ImageAttachmentRef>,
): readonly TurnDeliverables[] {
  const index = turns.findIndex(entry => entry.turn === turn)
  const current = index < 0 ? [] : (turns[index] as TurnDeliverables).produced
  let produced = current
  for (const addition of additions) produced = foldInto(produced, addition)
  // A copy shared by another result of the Turn, such as the image the agent viewed after writing it, is drawn too.
  const drawn = produced.map((entry) => {
    const image = entry.image === undefined && entry.attachmentId !== undefined ? images.get(entry.attachmentId) : undefined
    return image === undefined ? entry : { ...entry, image }
  })
  if (drawn.some((entry, at) => entry !== produced[at])) produced = drawn
  if (produced === current) return turns
  const films = index < 0 ? undefined : (turns[index] as TurnDeliverables).films
  const next: TurnDeliverables = films === undefined ? { turn, produced } : { turn, produced, films }
  if (index < 0) return [...turns, next]
  return turns.map((entry, at) => (at === index ? next : entry))
}

/** Record a composition folder a motion call of a Turn named, once per folder. */
function withFilm(turns: readonly TurnDeliverables[], turn: number, film: FilmFolder): readonly TurnDeliverables[] {
  const index = turns.findIndex(entry => entry.turn === turn)
  if (index < 0) return [...turns, { turn, produced: [], films: [film] }]
  const entry = turns[index] as TurnDeliverables
  if (entry.films?.some(seen => seen.folder === film.folder) === true) return turns
  const next = { ...entry, films: [...entry.films ?? [], film] }
  return turns.map((candidate, at) => (at === index ? next : candidate))
}

/** The `turnDeliverables` unit registered on `ctx.sessionProjections` (exported for the unit spec). */
export const turnDeliverablesProjectionDefinition = {
  key: 'turnDeliverables',
  stateVersion: 7,
  stateSchema,
  init: () => EMPTY,
  apply: (state, event) => {
    switch (event.type) {
      case 'turn/start':
        return { ...state, turn: event.data.turn }
      case 'user/message': {
        if (state.turn === undefined) return state
        const declared = noticeOutputs(event.seq, event.data.source)
        if (declared === undefined || declared.length === 0) return state
        return { ...state, turns: withTurn(state.turns, state.turn, declared, new Map()) }
      }
      case 'tool/call': {
        const folder = filmFolder(event.data.name, event.data.arguments)
        if (folder !== undefined) return { ...state, turns: withFilm(state.turns, event.data.turn, { seq: event.seq, folder }) }
        const calls = mutationCalls(event.data.name, event.data.arguments)
        if (calls.length === 0) return state
        return { ...state, calls: { ...state.calls, [String(event.data.callId)]: calls } }
      }
      case 'tool/result': {
        if (!isAppendSurfaceEvent(event)) return state
        const callId = String(event.data.message.source.callId)
        const pending = state.calls[callId]
        const calls = pending === undefined ? state.calls : Object.fromEntries(Object.entries(state.calls).filter(([id]) => id !== callId))
        const result = event.data.message.content[0]
        const content = result.content as readonly unknown[]
        const text = resultText(content)
        const applied = appliedCalls(pending ?? [], text, result.isError === true)
        if (result.isError === true && applied.length === 0) return calls === state.calls ? state : { ...state, calls }
        const { meta } = event.data
        const images = sharedImages(content)
        const declared = declaredOutputs(event.seq, meta, content)
        const additions = declared
          ?? applied.map(call => ({ seq: event.seq, path: call.path, ...settledMutation(call, text, meta) }))
        const turns = additions.length === 0 && images.size === 0
          ? state.turns
          : withTurn(state.turns, event.data.turn, additions, images)
        return calls === state.calls && turns === state.turns ? state : { ...state, calls, turns }
      }
      case 'session/rewind': {
        const target = event.data.seq
        const turns = state.turns
          .map((entry): TurnDeliverables => {
            const films = entry.films?.filter(film => film.seq < target)
            const produced = entry.produced.filter(file => file.seq < target)
            return films === undefined || films.length === 0 ? { turn: entry.turn, produced } : { turn: entry.turn, produced, films }
          })
          .filter(entry => entry.produced.length > 0 || entry.films !== undefined)
        const unchanged = turns.length === state.turns.length
          && turns.every((entry, at) => entry.produced.length === (state.turns[at] as TurnDeliverables).produced.length
            && entry.films?.length === (state.turns[at] as TurnDeliverables).films?.length)
        return unchanged && Object.keys(state.calls).length === 0 ? state : { ...state, calls: {}, turns: unchanged ? state.turns : turns }
      }
      default:
        return state
    }
  },
  wire: {
    viewSchema: turnDeliverablesSchema,
    // `turns` keeps its reference across pending-call changes, so those publish nothing.
    view: state => state.turns,
  },
} satisfies ProjectionDefinition<'turnDeliverables', TurnDeliverablesState>
