/**
 * Where the open file's bar keeps its controls while the Host answers for the file. Which controls a file has depends
 * on answers that arrive one by one: whether the file is on this device, whether a site serves the page, whether the
 * page is a film. A control drawn before an answer withdraws it would move every control beside it, so a withdrawn
 * control leaves its place empty for as long as the file stays open, and the next opening of the file starts with the
 * controls it ended with.
 * @module
 */
import { useEffect, useRef } from 'react'

/** The controls whose presence waits for an answer: page or code, Open with, Open in browser, Share and Publish. */
export type BarControl = 'view' | 'openWith' | 'browser' | 'share' | 'publish'

/** Which of the controls a file has. */
export type BarControls = Readonly<Record<BarControl, boolean>>

/** How the bar draws one control: the control, its empty place, or nothing. */
export type BarPlace = 'shown' | 'held' | 'none'

/** Files whose controls are kept at most; the ones settled longest ago are dropped first. */
const KEPT = 200

/** The controls each file ended with, per conversation and path, for this visit. */
const settledControls = new Map<string, BarControls>()

/**
 * The places of the open file's controls.
 * @param file - the conversation and path, as one key; the calling view is keyed by the path.
 * @param controls - the controls the file has by what is known now.
 * @param settled - whether every answer they depend on has arrived.
 * @returns each control's place, which no later answer takes away while the file stays open.
 */
export function useBarPlaces(file: string, controls: BarControls, settled: boolean): Readonly<Record<BarControl, BarPlace>> {
  const drawn = useRef(new Set<BarControl>())
  // An answer that is asked for again, as after a reload, changes controls from the settled ones, not from a guess.
  const everSettled = useRef(false)
  if (settled) everSettled.current = true
  const current = everSettled.current ? controls : settledControls.get(file) ?? controls
  const { view, openWith, browser, share, publish } = controls
  useEffect(() => {
    if (!settled) return
    settledControls.delete(file)
    settledControls.set(file, { view, openWith, browser, share, publish })
    for (const oldest of settledControls.keys()) {
      if (settledControls.size <= KEPT) break
      settledControls.delete(oldest)
    }
  }, [browser, file, openWith, publish, settled, share, view])
  const placeOf = (control: BarControl): BarPlace => {
    if (current[control]) drawn.current.add(control)
    return current[control] ? 'shown' : drawn.current.has(control) ? 'held' : 'none'
  }
  return {
    view: placeOf('view'), openWith: placeOf('openWith'), browser: placeOf('browser'),
    share: placeOf('share'), publish: placeOf('publish'),
  }
}
