/**
 * Durable Tool event vocabulary shared with type-only consumers.
 *
 * @module @aeven/tools/types
 */

import type { ToolCallId } from '@aeven/llm/brand'
import type { ContentBlock, FileBlock } from '@aeven/llm/types'

/** Payload recorded when one nested PTC mode Tool dispatch starts. */
export interface PtcDispatchStartEventData {
  rootCallId: ToolCallId
  parentCallId: ToolCallId
  subCallId: ToolCallId
  name: string
  arguments: unknown
}

/** Payload recorded when one nested PTC mode Tool dispatch settles. */
export interface PtcDispatchEventData extends PtcDispatchStartEventData {
  isError: boolean
  content: ContentBlock[]
}

/** A stored file added to a settled tool call after its result. */
export interface ToolResultFileEventData {
  /** The Turn of the call's result. */
  turn: number
  /** The settled call the file belongs to; absent for a copy of a file that no single call recorded. */
  callId?: ToolCallId
  /** The stored file's reference. */
  file: FileBlock['attachment']
  /**
   * The file on the writing device that `file` is a copy of, as the conversation names it. Set for a copy stored so
   * the account's other devices can open a file that no folder sync carries.
   */
  path?: string
  /** The version of the file at `path` the copy was taken from, as the writing device's filesystem reports it. */
  version?: string
  /**
   * The attachment id of the previous copy of the file at `path`, which this copy replaces. Every device's attachment
   * store then removes that object once no log names it outside copies of the same path that a later copy follows.
   */
  replaces?: string
}

declare module '@aeven/session/types' {
  interface SessionEventMap {
    /**
     * A stored file added to a settled tool call after its result was logged, such as the video rendered for a
     * motion film whose `show_motion` call stored a page, or the copy of a file the conversation made that no tool
     * result stored. The result event stays as logged; a surface that shows the call reads this file with it.
     * Appended at the end of the log, so the Turn it names, not its position, owns it. Log-only: `deriveMessages()`
     * ignores it, so it never enters model context.
     */
    'tool/result-file': ToolResultFileEventData
    /**
     * One sub-dispatch STARTING inside a `run_code` program: the parent
     * `run_code` call id, the deterministic sub-call id (`<parent>:code:<n>`,
     * numbered in submission order), and the tool `name` with its
     * JSON-normalized `arguments` — the exact value dispatched, normalized
     * BEFORE dispatch, so this append can never fail on payload shape.
     * Appended when the scheduler actually starts the call (not at
     * submission), so a start means the tool body pipeline was entered; a
     * call abandoned in the queue logs nothing. Log-only: `deriveMessages()`
     * ignores it; UIs use it for live per-sub-call running state and pair it
     * with `tool/code-dispatch` by `subCallId` (timing = the two events'
     * `time` fields).
     */
    'tool/code-dispatch-start': PtcDispatchStartEventData
    /**
     * One bridged sub-dispatch SETTLING: the pairing ids (matching the
     * `tool/code-dispatch-start` with the same `subCallId`), the tool `name`
     * with the same JSON-normalized `arguments`, and the sub-call's complete
     * model-facing outcome in `tool/result`'s own vocabulary
     * (`content` + `isError`), so UIs render a sub-call through the exact
     * code path that renders a native call. Every started sub-call settles
     * with exactly one of these (abort included: the aborted pipeline result
     * is an `isError` outcome).
     * Log-only: `deriveMessages()` ignores it, so sub-calls never re-enter
     * model context; persistence and UIs get every call. Appended inside the
     * parent `run_code`'s execution (the bridge drains in-flight dispatches
     * before returning), so its execution-enclosure relation holds by
     * construction.
     */
    'tool/code-dispatch': PtcDispatchEventData
  }
}
