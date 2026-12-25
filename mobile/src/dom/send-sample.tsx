/** @jsxImportSource @aeven-native/dom */
/**
 * Development aid of an inspect build: the sending of a message, with a composer and a conversation of its own, in the
 * two movements being compared. `a`: the draft keeps its lines, lifts and sweeps on an arc to the message's
 * place, going out of focus on the way; the message goes with it, word on word, takes over while both are out of
 * focus, and is sharp at rest. The send button's arrow leaves with the words and the next comes up from below. `b`: the bubble forms around
 * the words in the composer and rises whole.
 */

import { useEffect, useRef, useState, type ReactNode } from 'react'
import * as Haptics from 'expo-haptics'
import { IconArrowUpOutline20, IconPlusOutline20 } from '@aeven/client-ui-primitives'
import bar from '../../../packages/client/ui-conversation/src/client/input/InputBar.module.css'
import message from '../../../packages/client/ui-chat/src/client/chat/MessageItem.module.css'
import own from './send-sample.module.css'

const DRAFTS = [
  'Plan a week in Lisbon for two',
  'Keep it relaxed: one museum a day at most, long lunches, and a day trip to Sintra if the weather holds.',
  'What should we book first?',
]


/** Where a message being sent is: waiting for its place, set off from the composer, or on its way. */
type Stage = 'placing' | 'set' | 'going'

interface Sent {
  readonly id: number
  readonly text: string
}

interface Flight {
  readonly id: number
  readonly stage: Stage
  /** The draft's lines within the page. */
  readonly left: number
  readonly top: number
  readonly width: number
  readonly lineHeight: number
  /** From the draft's place to the message's. */
  readonly dx: number
  readonly dy: number
  /** How far the new message pushes what stood there before it. */
  readonly shift: number
  /** Whether the message breaks its lines elsewhere than the draft, so the two cannot stand word on word. */
  readonly reflows: boolean
}

/**
 * The send button's arrow, which leaves upwards with each message and comes up again from below. One animation per
 * message, started by a new element: nothing may be rendered again while a message is on its way.
 * @param props - `sent`: how many messages have left.
 * @returns the arrow.
 */
function Arrow({ sent }: { readonly sent: number }): ReactNode {
  return <div key={sent} className={`${own.arrow as string} ${sent === 0 ? '' : own.next as string}`}><IconArrowUpOutline20 /></div>
}

/**
 * The sample.
 * @param props - `variant`: which movement plays; `slow`: ten times slower.
 * @returns the page.
 */
export function SendSample({ variant, slow = false }: { readonly variant: 'a' | 'b'; readonly slow?: boolean }): ReactNode {
  const [sent, setSent] = useState<readonly Sent[]>([])
  const [flight, setFlight] = useState<Flight | null>(null)
  const [pressed, setPressed] = useState(false)
  const page = useRef<HTMLDivElement>(null)
  const draft = useRef<HTMLDivElement>(null)
  const landing = useRef<HTMLDivElement>(null)
  const row = useRef<HTMLDivElement>(null)
  const from = useRef({ left: 0, top: 0, width: 0, height: 0, lines: 1 })
  const text = DRAFTS[sent.length % DRAFTS.length] as string
  const sending = sent.find(one => one.id === flight?.id)

  const send = (): void => {
    if (flight !== null || draft.current === null) return
    const at = draft.current.getBoundingClientRect()
    from.current = { left: at.left, top: at.top, width: at.width, height: at.height, lines: Math.max(1, Math.round(at.height / 26)) }
    const id = sent.length + 1
    setSent([...sent, { id, text }])
    setFlight({ id, stage: 'placing', left: 0, top: 0, width: 0, lineHeight: 0, dx: 0, dy: 0, shift: 0, reflows: false })
    setPressed(true)
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light)
    setTimeout(() => { setPressed(false) }, 90)
  }

  // The new message is laid out unseen; once its place is known the draft sets off towards it.
  useEffect(() => {
    if (flight?.stage !== 'placing') return undefined
    let frame = 0
    let tries = 0
    const look = (): void => {
      const within = page.current?.getBoundingClientRect()
      const to = landing.current?.getBoundingClientRect()
      const height = row.current?.getBoundingClientRect().height
      if (within === undefined || to === undefined || height === undefined || to.width === 0) {
        if (tries++ < 30) frame = requestAnimationFrame(look)
        return
      }
      const here = from.current
      setFlight({
        id: flight.id, stage: 'set', left: here.left - within.left, top: here.top - within.top, width: here.width, lineHeight: here.height / here.lines,
        dx: to.left - here.left, dy: to.top - here.top, shift: height + 20, reflows: here.lines > 1 && Math.abs(to.width - here.width) > 1,
      })
    }
    frame = requestAnimationFrame(look)
    return () => { cancelAnimationFrame(frame) }
  }, [flight])
  useEffect(() => {
    if (flight?.stage !== 'set') return undefined
    // Two frames: the starting places must be on the screen before the way begins.
    let frame = requestAnimationFrame(() => { frame = requestAnimationFrame(() => { setFlight({ ...flight, stage: 'going' }) }) })
    return () => { cancelAnimationFrame(frame) }
  }, [flight])
  useEffect(() => {
    if (flight?.stage !== 'going') return undefined
    const timer = setTimeout(() => { setFlight(null) }, slow ? 6000 : 600)
    return () => { clearTimeout(timer) }
  }, [flight, slow])

  const going = flight?.stage === 'going'
  // Up or down by a share of the way, drawn together a little while out of focus.
  const up = (share: number, drawn = false): string => flight === null ? 'none' : `translate(0px, ${String(flight.dy * share)}px) scale(${drawn ? '0.95' : '1'})`
  const across = (share: number): string => flight === null ? 'none' : `translate(${String(flight.dx * share)}px, 0px)`
  const by = (share: number): string => flight === null ? 'none' : `translate(${String(flight.dx * share)}px, ${String(flight.dy * share)}px)`
  const bubbleOf = (): { readonly className: string; readonly style?: object } => {
    if (flight === null) return { className: message.bubble as string }
    if (flight.stage === 'placing') return { className: `${message.bubble as string} ${own.unseen as string}` }
    if (variant === 'a') {
      return going
        ? { className: `${message.bubble as string} ${(flight.reflows ? own.condenseDeep : own.condense) as string}`, style: { transform: up(0) } }
        : { className: `${message.bubble as string} ${(flight.reflows ? own.hazeDeep : own.haze) as string}`, style: { transform: up(-1, true) } }
    }
    return going
      ? { className: `${message.bubble as string} ${own.carry as string}`, style: { transform: 'translate(0px, 0px)' } }
      : { className: `${message.bubble as string} ${own.formed as string}`, style: { transform: by(-1) } }
  }
  const bubble = bubbleOf()
  const older = sent.filter(one => one.id !== flight?.id)
  const yielded = flight === null || going ? 'translate(0px, 0px)' : `translate(0px, ${String(flight.shift)}px)`
  const arcs = variant === 'a' && flight !== null && flight.stage !== 'placing'

  return (
    <div ref={page} data-specimen="" data-chat-flow="" className={`${own.page as string} ${slow ? own.slow as string : ''}`}>
      <div className={own.talk}>
        <div className={own.before}>
          {[<div key="reply" className={own.reply}>Lisbon is a good choice for a slow week. Tell me what matters most to you and I will shape the days around it.</div>, ...older.map(one => (
            <div key={one.id} className={message.userRow}>
              <div className={message.userStack}><div className={message.bubble}><div>{one.text}</div></div></div>
            </div>
          ))].map((one, index) => (
            // What stands nearest the new message yields first; what stands further follows a moment later.
            <div key={one.key} className={`${own.older as string} ${going ? own[`rise${String(Math.min(3, older.length - index + 1))}`] as string : ''}`} style={{ transform: yielded }}>{one}</div>
          ))}
        </div>
        {sending !== undefined && (
          <div key={sending.id} ref={row} className={flight?.stage === 'placing' ? `${message.userRow as string} ${own.apart as string}` : message.userRow}>
            <div className={message.userStack}>
              <div className={arcs ? `${own.held as string} ${going ? own.across as string : own.side as string}` : own.held} style={arcs ? { transform: going ? 'translate(0px, 0px)' : across(-1) } : undefined}>
                <div className={bubble.className} style={bubble.style}><div ref={landing}>{sending.text}</div></div>
              </div>
            </div>
          </div>
        )}
      </div>
      {variant === 'a' && flight !== null && flight.stage !== 'placing' && sending !== undefined && (
        <div className={`${own.leaving as string} ${going ? own.across as string : ''}`} style={{ left: flight.left, top: flight.top, width: flight.width, transform: going ? across(1) : 'translate(0px, 0px)' }}>
          <div className={`${own.words as string} ${going ? (flight.reflows ? own.dissolveDeep : own.dissolve) as string : ''}`} style={{ lineHeight: `${String(flight.lineHeight)}px`, transform: going ? up(1, true) : up(0) }}>{sending.text}</div>
        </div>
      )}
      <div className={bar.root}>
        <div className={`${bar.card as string} ${own.steady as string}`}>
          <div className={bar.scroll}>
            <div className={bar.grow}>
              <div className={bar.input}>
                <div ref={draft} className={flight === null || flight.stage === 'placing' ? own.here : own.away}>{flight === null ? text : flight.stage === 'placing' ? sending?.text : ''}</div>
              </div>
            </div>
          </div>
          <div className={bar.row}>
            <div className={bar.tools}>
              <button type="button" className={bar.add}><IconPlusOutline20 /></button>
            </div>
            <div className={bar.trailing}>
              <button type="button" data-send="" className={`${bar.primary as string} ${own.button as string} ${pressed ? own.pressed as string : ''}`} onClick={send}><Arrow sent={sent.length} /></button>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
