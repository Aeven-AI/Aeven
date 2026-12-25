/**
 * A sent message comes into focus as it comes up. Its row is marked out of focus when the conversation gets it, and in
 * focus once it is on the screen; the rules for the mark are in `styles/MessageItem.module.css`. A blur can only be
 * animated between two states of a view, which a row that has just come does not have, so the web's keyframes carry
 * the rise and the fade, and this the focus.
 */

import bar from '../../../packages/client/ui-conversation/src/client/input/InputBar.module.css'
import message from '../../../packages/client/ui-chat/src/client/chat/MessageItem.module.css'
import { document, window, type DomElement, type DomEvent } from '../dom/document'
import { beforePaint } from '../dom/priority'
import { onSeen } from '../../modules/motion'

/** On a message's row: empty while it is out of focus, `in` while it comes into focus. */
const MARK = 'data-arriving'
/** How long after a press on send the conversation is watched for the message's row. */
const WATCH_MS = 600
/** The mark goes once the row is in focus: 240 ms in the stylesheet, and some frames to spare. */
const FOCUS_MS = 320

let watch: { disconnect(): void } | undefined
let timer: ReturnType<typeof setTimeout> | undefined
const taken = new WeakSet<DomElement>()

document.addEventListener('click', (event: DomEvent) => {
  const target = event.target as DomElement | null
  if (target?.closest(`.${bar.primary as string}`) == null) return
  stop()
  // The rows the conversation has by now are not the one this press sends.
  for (const row of rows()) taken.add(row)
  const observer = new (window as unknown as { MutationObserver: typeof MutationObserver }).MutationObserver(take)
  observer.observe(document.body as never, { childList: true, subtree: true })
  watch = observer
  timer = setTimeout(stop, WATCH_MS)
}, true)

function stop(): void {
  watch?.disconnect()
  watch = undefined
  clearTimeout(timer)
}

const rows = (): DomElement[] => [...document.querySelectorAll(`.${message.userRow as string}.${message.enter as string}`)] as DomElement[]

/** Mark the row that has just come. One row per press: the stored message that later takes its place is not new. */
function take(): void {
  const row = rows().findLast(one => !taken.has(one))
  if (row === undefined) return
  stop()
  taken.add(row)
  beforePaint(() => { row.setAttribute(MARK, '') })
  focus(row, 0)
}

/** Bring a row into focus once its bubble is on the screen out of focus. */
function focus(row: DomElement, tries: number): void {
  requestAnimationFrame(() => {
    const tag = (row.querySelector(`.${message.bubble as string}`)?.native as { readonly __nativeTag?: number } | undefined)?.__nativeTag
    if (tag === undefined && tries < 12) { focus(row, tries + 1); return }
    onSeen(tag, () => {
      row.setAttribute(MARK, 'in')
      setTimeout(() => { row.removeAttribute(MARK) }, FOCUS_MS)
    })
  })
}
