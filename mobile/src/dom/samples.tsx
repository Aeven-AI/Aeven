/** @jsxImportSource @aeven-native/dom */
/** Development aid of an inspect build: parts of the app with content of their own. A web page can draw the same file, to compare the two box by box. */

import { useEffect, useRef, useState, type ComponentType, type ReactNode } from 'react'
import { GoalBar } from '../../../packages/client/ui-goal/src/client/GoalBar'
import { en as goal } from '../../../packages/client/ui-goal/src/client/locales'

const Goal = GoalBar as unknown as ComponentType<object>
const said = (words: object) => ((key: string) => (words as Record<string, string>)[key] ?? key) as never
const done = () => Promise.resolve({ ok: true } as never)
const goalIn = (phase: string, objective: string): ReactNode => (
  <div style={{ background: 'var(--dsw-alias-bg-layer-1)', borderRadius: 24, marginBottom: 12 }}>
    <Goal {...{ goal: { id: phase, phase, objective }, onEdit: done, onPause: done, onResume: done, onClear: done, t: said(goal) }} />
  </div>
)

/** A list in the middle of its scroll that gets a row of another height at its start again and again: what is in sight stands still. */
function Growing(): ReactNode {
  const [first, setFirst] = useState(0)
  const scroller = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const start = setTimeout(() => { if (scroller.current !== null) scroller.current.scrollTop = 900 }, 500)
    const more = setInterval(() => { setFirst(before => before > -30 ? before - 1 : before) }, 250)
    return () => { clearTimeout(start); clearInterval(more) }
  }, [])
  const rows = Array.from({ length: 60 - first }, (_, at) => first + at)
  return (
    <div ref={scroller} style={{ height: 560, overflowY: 'auto' }}>
      <div style={{ keepsRows: 'yes' } as object}>
        {rows.map(row => <div key={row} style={{ height: 40 + Math.abs(row * 37) % 90, borderTop: '1px solid gray' }}>{`Row ${row}`}</div>)}
      </div>
    </div>
  )
}

/** What each sample shows. */
export const SAMPLES: Readonly<Record<string, () => ReactNode>> = {
  goal: () => <>{goalIn('active', 'Ship the calorie counter with all its tests')}{goalIn('paused', 'Short one')}{goalIn('blocked', 'Waits for an answer about the colours of the icon')}</>,
  growing: () => <Growing />,
}
