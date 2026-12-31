/** Date groups of the Artifacts grid: fixed recent groups by local calendar day, then one group per month. */
import { describe, expect, it } from 'vitest'
import type { Artifact, ArtifactId } from '@aeven/host-artifacts/types'
import { groupByDate, keepingSame } from '../src/client/groups.ts'

const NOW = new Date(2026, 10, 26, 15, 0, 0).getTime()
const DAY = 86_400_000

function artifact(name: string, createdAt: number): Artifact {
  return { id: name as ArtifactId, sessionId: 's' as Artifact['sessionId'], path: name, name, title: name, kind: 'document', createdAt }
}

describe('groupByDate', () => {
  it('groups by today, yesterday, the previous 7 and 30 days, then by month, newest first', () => {
    const groups = groupByDate([
      artifact('month-old', NOW - 20 * DAY),
      artifact('today', NOW - 60_000),
      artifact('september', new Date(2026, 8, 3).getTime()),
      artifact('week', NOW - 3 * DAY),
      artifact('yesterday', NOW - DAY),
      artifact('today-early', new Date(2026, 10, 26, 0, 5).getTime()),
    ], NOW)

    expect(groups.map(group => [group.key, group.items.map(item => item.name)])).toEqual([
      ['today', ['today', 'today-early']],
      ['yesterday', ['yesterday']],
      ['week', ['week']],
      ['month', ['month-old']],
      ['2026-09', ['september']],
    ])
    expect(groups.at(-1)?.fixed).toBeUndefined()
    expect(groups.at(-1)?.monthOf).toBe(new Date(2026, 8, 3).getTime())
  })

  it('dates an app the Session edited after making it by that edit', () => {
    const edited = { ...artifact('edited-app', NOW - 40 * DAY), kind: 'page' as const, edited: NOW - 60_000 }
    const groups = groupByDate([artifact('yesterday', NOW - DAY), edited, artifact('untouched', NOW - 40 * DAY)], NOW)

    expect(groups.map(group => [group.key, group.items.map(item => item.name)])).toEqual([
      ['today', ['edited-app']],
      ['yesterday', ['yesterday']],
      ['2026-10', ['untouched']],
    ])
  })

  it('returns no groups for no artifacts', () => {
    expect(groupByDate([], NOW)).toEqual([])
  })
})

describe('keepingSame', () => {
  const shown = [artifact('a', NOW), artifact('b', NOW - DAY)]

  it('returns the list on screen when the read holds the same artifacts in the same order', () => {
    expect(keepingSame(shown, shown.map(item => ({ ...item })))).toBe(shown)
  })

  it('keeps the unchanged artifacts of a list that changed, and takes the changed and the new ones', () => {
    const renamed = { ...artifact('b', NOW - DAY), title: 'renamed' }
    const added = artifact('c', NOW - 2 * DAY)
    const next = keepingSame(shown, [{ ...artifact('a', NOW) }, renamed, added])

    expect(next[0]).toBe(shown[0])
    expect(next[1]).toBe(renamed)
    expect(next[2]).toBe(added)
  })

  it('takes a read that dropped or reordered artifacts', () => {
    expect(keepingSame(shown, [{ ...artifact('a', NOW) }])).toEqual([shown[0]])
    expect(keepingSame(shown, [...shown].reverse())).toEqual([shown[1], shown[0]])
  })
})
