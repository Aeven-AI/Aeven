/**
 * The list of a Workspace's chats a dialog lets the reader tick one by one, under a heading whose own box ticks or
 * clears them all: Send a copy and Transfer pick the transcripts a copy carries with it, and Work together picks the
 * chats that sharing the Workspace shares as well. The list scrolls past a fixed height, so a Workspace with hundreds
 * of chats keeps the dialog on screen.
 * @module
 */
import type { SessionId } from '@aeven/session/types'
import css from './WorkspaceBrowser.module.css'

/** One chat the list offers. */
export interface ChecklistChat {
  readonly id: SessionId
  readonly title: string
}

/**
 * The chat checklist.
 * @param props.heading - the heading's text.
 * @param props.chats - the chats, in the order the list shows them.
 * @param props.picked - the ticked chats.
 * @param props.disabled - whether the boxes take no input, as while the dialog's action runs.
 * @param props.onPick - ticks (`true`) or clears (`false`) the chats named.
 * @returns the list, or nothing for a Workspace without chats.
 */
export function ChatChecklist({ heading, chats, picked, disabled, onPick }: {
  heading: string
  chats: readonly ChecklistChat[]
  picked: ReadonlySet<SessionId>
  disabled: boolean
  onPick: (ids: readonly SessionId[], picked: boolean) => void
}) {
  if (chats.length === 0) return null
  const all = chats.every(chat => picked.has(chat.id))
  return (
    <section className={css.offerChats}>
      <label className={css.offerChatsHead}>
        <input
          type="checkbox"
          className={css.offerCheck}
          checked={all}
          ref={(input) => {
            if (input !== null) input.indeterminate = chats.some(chat => picked.has(chat.id)) && !all
          }}
          disabled={disabled}
          onChange={(event) => { onPick(chats.map(chat => chat.id), event.currentTarget.checked) }}
        />
        <span className={css.offerChatsHeading}>{heading}</span>
      </label>
      <ul className={css.offerChatsList}>
        {chats.map(chat => (
          <li key={chat.id}>
            <label className={css.offerChat}>
              <input
                type="checkbox"
                className={css.offerCheck}
                checked={picked.has(chat.id)}
                disabled={disabled}
                onChange={(event) => { onPick([chat.id], event.currentTarget.checked) }}
              />
              <span className={css.offerChatName}>{chat.title}</span>
            </label>
          </li>
        ))}
      </ul>
    </section>
  )
}

/**
 * The picked set after ticking or clearing some chats.
 * @param current - the chats ticked before.
 * @param ids - the chats ticked or cleared.
 * @param picked - whether they are ticked.
 * @returns the new set.
 */
export function pickChats(current: ReadonlySet<SessionId>, ids: readonly SessionId[], picked: boolean): ReadonlySet<SessionId> {
  const next = new Set(current)
  for (const id of ids) {
    if (picked) next.add(id)
    else next.delete(id)
  }
  return next
}
