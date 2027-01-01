/**
 * A sent message comes up from below, fades in and comes into focus. Its row is marked when the conversation gets it
 * and stays clear until the arrival can be seen whole: the bubble is on the screen, and the keyboard that a send puts
 * away has gone, since the conversation moves with it. The rules for the marks are in
 * `styles/MessageItem.module.css`. The arrival counts from then, not from the press on send: a phone can take longer
 * from the one to the other than the arrival lasts.
 */

import { Keyboard } from 'react-native'
import bar from '../../../packages/client/ui-conversation/src/client/input/InputBar.module.css'
import chat from '../../../packages/client/ui-conversation/src/client/skeleton/ConversationRoot.module.css'
import message from '../../../packages/client/ui-chat/src/client/chat/MessageItem.module.css'
import { document, window, type DomElement, type DomEvent } from '../dom/document'
import { beforePaint } from '../dom/priority'
import { onSeen } from '../../modules/motion'

/** On a message's row while it arrives: `wait` while it is clear, `go` while it comes up. */
const MARK = 'data-arriving'
/** On the row with `go`: the blur comes off. A second mark, so that the first one's animation is not started again. */
const SHARP = 'data-arriving-sharp'
/** On the conversation from the press on send until the row has its own mark: a row that comes is clear from its first frame. */
const SENDING = 'data-sending'
/** On the rows the conversation had at the press, which that rule must leave alone. */
const ARRIVED = 'data-arrived'
/** How long after a press on send the conversation is watched for the message's row, and the row for its place on the screen. */
const WATCH_MS = 3000
/** The longest a row waits for the keyboard to have gone, counted from the press on send. */
const KEYBOARD_MS = 250
/** The marks go once the row has arrived: 380 ms in the stylesheet, and time to spare for late frames. */
const ARRIVAL_MS = 900

let watch: { disconnect(): void } | undefined
let area: DomElement | undefined
let timer: ReturnType<typeof setTimeout> | undefined
/** Settles when the keyboard that was up at the last press on send has gone. */
let still: Promise<void> = Promise.resolve()
const taken = new WeakSet<DomElement>()
const rows = (): DomElement[] => [...document.querySelectorAll(`.${message.userRow as string}.${message.enter as string}`)] as DomElement[]

document.addEventListener('click', (event: DomEvent) => {
  const target = event.target as DomElement | null
  if (target?.closest(`.${bar.primary as string}`) == null) return
  stop()
  // The rows the conversation has by now are not the one this press sends.
  for (const row of rows()) { taken.add(row); row.setAttribute(ARRIVED, '') }
  const body = target.closest(`.${chat.scrollBody as string}`)
  area = body?.querySelector(`.${chat.viewArea as string}`) ?? body ?? undefined
  area?.setAttribute(SENDING, '')
  still = Keyboard.isVisible() ? new Promise((done) => {
    const hidden = Keyboard.addListener('keyboardDidHide', () => { end() })
    const late = setTimeout(() => { end() }, KEYBOARD_MS)
    const end = (): void => { hidden.remove(); clearTimeout(late); done() }
  }) : Promise.resolve()
  const observer = new (window as unknown as { MutationObserver: typeof MutationObserver }).MutationObserver(take)
  observer.observe(document.body as never, { childList: true, subtree: true })
  watch = observer
  timer = setTimeout(stop, WATCH_MS)
}, true)

function stop(): void {
  watch?.disconnect()
  watch = undefined
  clearTimeout(timer)
  area?.removeAttribute(SENDING)
  area = undefined
}

/** Mark the row that has just come. One row per press: the stored message that later takes its place is not new. */
function take(): void {
  const row = rows().findLast(one => !taken.has(one))
  if (row === undefined) return
  taken.add(row)
  beforePaint(() => { row.setAttribute(MARK, 'wait'); stop() })
  const quiet = still
  void seen(row, 0).then(() => quiet).then(() => {
    row.setAttribute(MARK, 'go')
    row.setAttribute(SHARP, '')
    setTimeout(() => { row.removeAttribute(MARK); row.removeAttribute(SHARP) }, ARRIVAL_MS)
  })
}

/** Settles once the row's bubble is on the screen, clear and out of focus, or has had {@link WATCH_MS} for it: a row can leave before. */
function seen(row: DomElement, tries: number): Promise<void> {
  return new Promise((done) => {
    requestAnimationFrame(() => {
      const tag = (row.querySelector(`.${message.bubble as string}`)?.native as { readonly __nativeTag?: number } | undefined)?.__nativeTag
      if (tag === undefined && tries < 12) { void seen(row, tries + 1).then(done); return }
      const forget = onSeen(tag, () => { end() })
      const late = setTimeout(() => { end() }, WATCH_MS)
      const end = (): void => { forget(); clearTimeout(late); done() }
    })
  })
}
