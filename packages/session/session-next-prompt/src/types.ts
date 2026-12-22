/**
 * Events, projection and settings of the suggested next message.
 * @module @aeven/session-next-prompt/types
 */

import type { Message, ReasoningEffortId } from '@aeven/llm'
import type {} from '@aeven/session/types'

/** Exact suggestion request, recorded before dispatch. */
export interface NextPromptRequestEventData {
  /** The completed turn the suggestion follows. */
  readonly turn: number
  /** Provider and model the call uses. */
  readonly route: { readonly provider: string; readonly model: string }
  /** Exact system prompt. */
  readonly system: string
  /** Exact messages. */
  readonly messages: Message[]
  /** Output-token cap. */
  readonly maxTokens: number
  /** Reasoning effort the call requests, absent when the route offers none of the configured ones. */
  readonly reasoningEffort?: ReasoningEffortId
}

/** The message suggested after a turn. */
export interface NextPromptEventData {
  /** The completed turn the suggestion follows. */
  readonly turn: number
  /** One line of text, written as the user would type it. */
  readonly text: string
}

/** One account's choice, stored under the `next-prompt` settings namespace. */
export interface NextPromptSettings {
  /** Whether a suggestion is generated after each turn. */
  enabled: boolean
}

/** Settings namespace of {@link NextPromptSettings}. */
export type NextPromptSettingsNamespace = 'next-prompt'

declare module '@aeven/session/types' {
  interface SessionEventMap {
    /** Log-only pre-dispatch record of one next-message suggestion request; appended as ignorable. */
    'session/next-prompt-request': NextPromptRequestEventData
    /** Log-only suggestion of the user's next message; appended as ignorable. */
    'session/next-prompt': NextPromptEventData
  }
}

declare module '@aeven/session-projection/types' {
  interface SessionProjectionStateMap {
    /** The message suggested after the last turn, or null. */
    nextPrompt: string | null
  }
  interface SessionProjectionMap {
    /** The message suggested after the last turn; null once a later turn starts or the history is rewound. */
    nextPrompt: string | null
  }
}
