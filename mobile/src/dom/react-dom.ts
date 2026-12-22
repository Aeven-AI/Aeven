/** The parts of `react-dom` the web client's sources call. */

import { createElement, type ReactNode } from 'react'
import type { DomElement } from './document'
import { Portal } from './elements'

/** Render children into another element, or over the application when it is the body. */
export function createPortal(children: ReactNode, container: DomElement, key?: string | null): ReactNode {
  return createElement(Portal, { container, children, ...key === undefined || key === null ? {} : { key } })
}
/** Run an update; native commits are already synchronous with the frame that follows. */
export function flushSync<T>(update: () => T): T { return update() }
export function unstable_batchedUpdates<T>(update: () => T): T { return update() }
/** Resource hints have no native counterpart. */
export function preload(): void {}
export function preconnect(): void {}

/** What the app's root view draws; `ui-renderer` mounts the application through it. */
export const mounted: { content: ReactNode; listeners: Set<() => void> } = { content: null, listeners: new Set() }
function publish(content: ReactNode): void { mounted.content = content; for (const listener of [...mounted.listeners]) listener() }
export function createRoot(_container: DomElement): { render(content: ReactNode): void; unmount(): void } {
  return { render: publish, unmount: () => { publish(null) } }
}
export function hydrateRoot(container: DomElement, content: ReactNode): ReturnType<typeof createRoot> {
  const root = createRoot(container)
  root.render(content)
  return root
}
export default { createPortal, flushSync, createRoot }
