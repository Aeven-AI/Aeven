/** The parts of `react-dom` the web client's sources call. */

import { createElement, type ReactNode } from 'react'
import type { DomElement } from './document'
import { Portal } from './elements'
import { beforePaint } from './priority'

/** Render children into another element, or over the application when it is the body. */
export function createPortal(children: ReactNode, container: DomElement, key?: string | null): ReactNode {
  return createElement(Portal, { container, children, ...key === undefined || key === null ? {} : { key } })
}
/** Run an update; it renders right after the current task, before the next frame. */
export function flushSync<T>(update: () => T): T { return beforePaint(update) }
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
