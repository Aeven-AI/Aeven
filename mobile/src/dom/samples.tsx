/** @jsxImportSource @aeven-native/dom */
/** Development aid of an inspect build: parts of the app with content of their own. A web page can draw the same file, to compare the two box by box. */

import type { ComponentType, ReactNode } from 'react'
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

/** What each sample shows. */
export const SAMPLES: Readonly<Record<string, () => ReactNode>> = {
  goal: () => <>{goalIn('active', 'Ship the calorie counter with all its tests')}{goalIn('paused', 'Short one')}{goalIn('blocked', 'Waits for an answer about the colours of the icon')}</>,
}
