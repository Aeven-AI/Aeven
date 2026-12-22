/**
 * Effects that see portaled content, as they do in a browser. A portal's content renders in a commit of its own here, right
 * after the one that opened it and before anything is drawn. Effects of the opening commit wait for that second commit,
 * so a popup measured or focused as it opens is there.
 */

import * as React from 'react'

/** Portal hosts whose newest content is not on screen yet. */
const arriving = new Set<object>()
let layouts: (() => void)[] = []
let passives: (() => void)[] = []

function run(): void {
  const first = layouts
  const later = passives
  layouts = []
  passives = []
  for (const effect of first) effect()
  if (later.length > 0) queueMicrotask(() => { for (const effect of later) effect() })
}

/** A portal host received content it has yet to render. */
export function expectPortal(host: object): void {
  if (arriving.size === 0) queueMicrotask(() => {
    // A host that is not mounted renders nothing; its effects run all the same.
    arriving.clear()
    run()
  })
  arriving.add(host)
}

/** A portal host has its newest content mounted. Called from its layout effect, after its content's own effects. */
export function landPortal(host: object): void {
  if (arriving.delete(host) && arriving.size === 0) run()
}

function held(effect: React.EffectCallback, queue: () => (() => void)[]): React.EffectCallback {
  return () => {
    if (arriving.size === 0) return effect()
    let live = true
    let stop: ReturnType<React.EffectCallback>
    queue().push(() => { if (live) stop = effect() })
    return () => { live = false; if (typeof stop === 'function') stop() }
  }
}

// eslint-disable-next-line react-hooks/exhaustive-deps -- the caller's own dependency list
export function useLayoutEffect(effect: React.EffectCallback, deps?: React.DependencyList): void { React.useLayoutEffect(held(effect, () => layouts), deps) }
// eslint-disable-next-line react-hooks/exhaustive-deps -- the caller's own dependency list
export function useEffect(effect: React.EffectCallback, deps?: React.DependencyList): void { React.useEffect(held(effect, () => passives), deps) }
