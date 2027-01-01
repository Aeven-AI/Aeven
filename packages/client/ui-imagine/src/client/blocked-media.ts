/** What a generation the content check stopped says, in the app's language. */
import { clientApp } from '@aeven/client-store'
import type { ToolCallViewProps } from '@aeven/client-ui-tool/client'
import type { PropsLocale } from '@aeven/client-ui-slots'
import type { ImagineKey } from './locales.ts'

/** The copy for each code `@aeven/media` stops a generation with. */
const BLOCKED_KEYS = {
  MEDIA_BLOCKED: 'error.blocked',
  MEDIA_CHECK_UNAVAILABLE: 'error.checkUnavailable',
  MEDIA_ACCOUNT_PAUSED: 'error.paused',
  MEDIA_ACCOUNT_SUSPENDED: 'error.suspended',
} as const satisfies Record<string, ImagineKey>

/**
 * The message of a failed generation: the app's own sentence for one the content check stopped, which only happens to
 * what the iPhone and iPad app asked for and only that app rewords, and the call's error text for every other failure.
 * @param block - the call.
 * @param t - the Imagine translator.
 * @returns the message; empty when the call reported none.
 */
export function failureMessage(block: ToolCallViewProps['block'], t: PropsLocale<'imagine'>['t']): string {
  if (!('kind' in block) || !block.isError) return ''
  const code = block.error?.code
  if (clientApp() === 'ios' && code !== undefined && code in BLOCKED_KEYS) return t(BLOCKED_KEYS[code as keyof typeof BLOCKED_KEYS])
  const error = block.content.find(content => content.type === 'text')
  return error?.type === 'text' ? error.text : ''
}
