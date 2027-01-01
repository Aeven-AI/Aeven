/** The Report action of a reply and of another member's message. */
import { IconLucideFlag, Tooltip, type ReportTarget } from '@aeven/client-ui-primitives'
import type { InjectFace, PropsLocale, PropsRuntime } from '@aeven/client-ui-slots'
import type {} from '@aeven/client-ui-chat/client'
import type {} from '@aeven/client-ui-session/client'
import type { NS } from './locales.ts'
import css from './Safety.module.css'

/** Registration-side face of both actions. */
export interface ReportActionInjected {
  /** Open the report dialog. */
  report: (target: ReportTarget) => void
}

/** Full props of the reply's action. */
export type ReportReplyProps =
  PropsRuntime<'conversation.chat.assistant-actions'> & PropsLocale<typeof NS> & InjectFace<ReportActionInjected>

/** Full props of the message's action. */
export type ReportMessageProps =
  PropsRuntime<'conversation.chat.user-actions'> & PropsLocale<typeof NS> & InjectFace<ReportActionInjected>

/** The flag button of a message's action row. */
function ReportButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <Tooltip label={label} side="bottom">
      <button type="button" className={css.action} aria-label={label} aria-haspopup="dialog" onClick={onClick}>
        <IconLucideFlag />
      </button>
    </Tooltip>
  )
}

/**
 * Report one of Æven's replies.
 * @param props - the reply, its chat, and the copy.
 * @returns the action.
 */
export function ReportReply({ messageId, text, sessionId, report, t }: ReportReplyProps) {
  return (
    <ReportButton
      label={t('report')}
      onClick={() => { report({ kind: 'reply', subject: { sessionId: String(sessionId), messageId: String(messageId) }, excerpt: text }) }}
    />
  )
}

/**
 * Report a message another member wrote in a shared chat.
 * @param props - the message, its sender and chat, and the copy.
 * @returns the action, or null on the reader's own message.
 */
export function ReportMessage({ seq, text, sender, sessionId, report, t }: ReportMessageProps) {
  if (sender === undefined) return null
  return (
    <ReportButton
      label={t('report')}
      onClick={() => {
        report({
          kind: 'message', subject: { sessionId: String(sessionId), messageId: String(seq), userId: sender.account }, excerpt: text,
        })
      }}
    />
  )
}
