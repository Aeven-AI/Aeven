/** @jsxImportSource @aeven-native/dom */
/**
 * The sending of a message, drawn over the conversation: the draft's lines travel from the composer to the message's
 * place and go out of focus, and a picture of the message comes into focus there. The message's own row stays clear
 * until the picture stands on it. A draft with anything but plain text, and a message that is queued or steers a
 * running turn, keep the web's fade.
 */

import * as Haptics from 'expo-haptics'
import type { ReactNode } from 'react'
import bar from '../../../packages/client/ui-conversation/src/client/input/InputBar.module.css'
import message from '../../../packages/client/ui-chat/src/client/chat/MessageItem.module.css'
import { compute } from '../dom/computed'
import { document, window, type DomElement, type DomEvent } from '../dom/document'
import { bodyPortals } from '../dom/elements'
import { beforePaint } from '../dom/priority'
import { onSeen } from '../../modules/motion'
import own from './send-flight.module.css'

/** A draft as it stood in the composer when it was sent. */
export interface Draft {
  readonly text: string
  /** The composer's field. */
  readonly field: DomElement
  /** Where its lines stood in the window, and their type. */
  readonly left: number
  readonly top: number
  readonly width: number
  readonly lineHeight: number
  readonly type: Readonly<Record<string, unknown>>
}

interface Flight extends Draft {
  readonly id: number
  readonly stage: 'placing' | 'set' | 'going'
  /** The message's bubble in the window. */
  readonly to?: { readonly left: number; readonly top: number; readonly width: number; readonly height: number }
  /** From the draft's lines to the message's. */
  readonly dx: number
  readonly dy: number
  /** Whether the message breaks its lines elsewhere than the draft. */
  readonly reflows: boolean
}

const PORTAL = -2
/** How long a sent draft waits for its message's row before it gives up. */
const WAIT_MS = 400
const TRAVEL_MS = 500
/** The attribute that keeps a message's row clear (empty) or shows it (`landed`), whatever fade it would run. */
const MARK = 'data-send-flying'
/** On the send button while its arrow leaves and the next comes up. */
const BUTTON_MARK = 'data-send-flight'
const BUTTON_MS = 700

let flight: Flight | undefined
let row: DomElement | undefined
let watch: { disconnect(): void } | undefined
let frame = 0
let timers: ReturnType<typeof setTimeout>[] = []
let tappedAt = 0
let flights = 0
/** The picture's box, and the send button with the arrow it had when the draft left. */
let picture: DomElement | null = null
let button: { readonly element: DomElement; readonly arrow: unknown } | undefined

document.addEventListener('click', (event: DomEvent) => {
  const target = event.target as DomElement | null
  if (target?.closest(`.${bar.primary as string}`) != null) tappedAt = Date.now()
}, true)

/**
 * Whether the send button was pressed just now: a draft that empties then was sent.
 * @returns whether it was.
 */
// TODO: off outside inspect builds: with the keyboard up, a send puts the keyboard away and the layout moves under the
// flight, which then starts and lands at the wrong places (mobile/BUGS.md).
export function justSent(): boolean { return process.env.EXPO_PUBLIC_AEVEN_INSPECT === '1' && Date.now() - tappedAt < 600 }

const plain = (text: string): string => text.replace(/\s+/gu, ' ').trim()

function draw(): void {
  if (flight === undefined) { bodyPortals.delete(PORTAL); return }
  bodyPortals.set(PORTAL, <Flying flight={flight} />)
}

function Flying({ flight: now }: { readonly flight: Flight }): ReactNode {
  const going = now.stage === 'going'
  const up = (share: number, drawn: boolean): string => `translate(0px, ${String(now.dy * share)}px) scale(${drawn ? '0.95' : '1'})`
  const across = (share: number): string => `translate(${String(now.dx * share)}px, 0px)`
  return (
    <div className={own.page}>
      {/* There from the start, clear: a view that only comes with its first place would not travel from it. */}
      <div ref={(element) => { picture = element as DomElement | null }} className={`${own.landing as string} ${going ? own.across as string : ''}`} style={{ left: now.to?.left ?? 0, top: now.to?.top ?? 0, width: now.to?.width ?? now.width, transform: going ? across(0) : across(-1) }}>
        <div
          className={`${message.bubble as string} ${own.picture as string} ${(going ? now.reflows ? own.condenseDeep : own.condense : now.reflows ? own.hazeDeep : own.haze) as string}`}
          style={{ width: now.to?.width ?? now.width, minHeight: now.to?.height ?? 0, transform: going ? up(0, false) : up(-1, true) }}
        >{now.text}</div>
      </div>
      <div className={`${own.leaving as string} ${going ? own.across as string : ''}`} style={{ left: now.left, top: now.top, width: now.width, transform: going ? across(1) : across(0) }}>
        <div className={`${own.words as string} ${going ? (now.reflows ? own.dissolveDeep : own.dissolve) as string : ''}`} style={{ ...now.type, lineHeight: `${String(now.lineHeight)}px`, transform: going ? up(1, true) : up(0, false) }}>{now.text}</div>
      </div>
    </div>
  )
}

/** The row of the message being sent, if the conversation has it. */
function find(text: string): DomElement | undefined {
  const rows = [...document.querySelectorAll(`.${message.userRow as string}.${message.enter as string}`)] as DomElement[]
  return rows.reverse().find(one => !one.hasAttribute('data-queued') && !one.hasAttribute('data-pending-steering') && !one.hasAttribute('data-sender')
    && one.getAttribute(MARK) !== 'landed' && plain(one.querySelector(`.${message.bubble as string}`)?.textContent ?? '') === text)
}

/** Keep the message's row clear, also the one that takes the place of the first. */
function hold(): void {
  // The arrow leaves once: the stop button that takes its place stands still.
  if (button !== undefined && button.element.children[0] !== button.arrow) calm()
  if (flight === undefined) return
  const found = find(plain(flight.text))
  if (found === undefined || found === row) return
  row = found
  beforePaint(() => { found.setAttribute(MARK, '') })
  if (flight.stage === 'placing') { cancelAnimationFrame(frame); measure(0) }
}

function calm(): void {
  button?.element.removeAttribute(BUTTON_MARK)
  button = undefined
}

/** Once the row has its place, the draft sets off towards it. */
function measure(tries: number, last = Number.NaN): void {
  frame = requestAnimationFrame(() => {
    if (flight === undefined || row === undefined) return
    const bubble = row.querySelector(`.${message.bubble as string}`)
    const at = bubble?.getBoundingClientRect()
    if (bubble == null || at === undefined || at.width === 0 || bubble.node === undefined) { if (tries < 30) measure(tries + 1); else end(); return }
    // The conversation scrolls to its new end after the row has come: its place counts once it stands still.
    if (at.top !== last && tries < 30) { measure(tries + 1, at.top); return }
    const box = compute(bubble.node).box as Readonly<Record<string, unknown>>
    const inset = (side: string): number => typeof box[side] === 'number' ? box[side] : 0
    const lines = at.height - inset('paddingTop') - inset('paddingBottom')
    flight = {
      ...flight, stage: 'set', to: { left: at.left, top: at.top, width: at.width, height: at.height },
      dx: at.left + inset('paddingLeft') - flight.left, dy: at.top + inset('paddingTop') - flight.top,
      reflows: lines > flight.lineHeight * 1.5 && Math.abs(at.width - inset('paddingLeft') - inset('paddingRight') - flight.width) > 1,
    }
    draw()
    // The starting places must be on the screen before the way begins.
    const id = flight.id
    onSeen((picture?.native as { readonly __nativeTag?: number } | undefined)?.__nativeTag, () => {
      if (flight?.id !== id || flight.stage !== 'set') return
      flight = { ...flight, stage: 'going' }
      draw()
      timers.push(setTimeout(land, TRAVEL_MS + 20))
    })
  })
}

/** The picture stands on the message: the row shows under it, and the picture goes. */
function land(): void {
  const landed = row
  if (landed !== undefined) beforePaint(() => { landed.setAttribute(MARK, 'landed') })
  watch?.disconnect()
  watch = undefined
  frame = requestAnimationFrame(() => { frame = requestAnimationFrame(end) })
}

function end(): void {
  cancelAnimationFrame(frame)
  for (const timer of timers) clearTimeout(timer)
  timers = []
  watch?.disconnect()
  watch = undefined
  if (row?.getAttribute(MARK) === '') row.setAttribute(MARK, 'landed')
  row = undefined
  flight = undefined
  draw()
}

/**
 * Send a draft on its way. Its lines stay where they stood until the conversation has the message's row; without one
 * they go.
 * @param draft - the draft as it stood in the composer, which is empty by now.
 */
export function sendDraft(draft: Draft): void {
  end()
  flight = { ...draft, id: ++flights, stage: 'placing', dx: 0, dy: 0, reflows: false }
  beforePaint(draw)
  void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light)
  calm()
  const primary = draft.field.closest(`.${bar.card as string}`)?.querySelector(`.${bar.primary as string}`)
  if (primary != null) {
    const marked = button = { element: primary, arrow: primary.children[0] }
    primary.setAttribute(BUTTON_MARK, '')
    setTimeout(() => { if (button === marked) calm() }, BUTTON_MS)
  }
  const observer = new (window as unknown as { MutationObserver: typeof MutationObserver }).MutationObserver(hold)
  observer.observe(document.body as never, { childList: true, subtree: true })
  watch = observer
  hold()
  timers.push(setTimeout(() => { if (flight?.stage === 'placing' && row === undefined) end() }, WAIT_MS))
}
