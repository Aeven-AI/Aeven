/**
 * Corrections drawn together with what they correct. React Native renders an update made outside an event in a later
 * task, so a layout and its correction would each get a frame. An update marked discrete renders in the same task, and
 * the frame is only drawn after it. Imported before the renderer, which reads the priority function once.
 */

// @ts-expect-error -- React Native ships no types for this module
import { getFabricUIManager } from 'react-native/Libraries/ReactNative/FabricUIManager'

let urgent = 0
/**
 * Make updates that render before the next frame is drawn.
 * @param work - makes the updates.
 * @returns what `work` returns.
 */
export function beforePaint<T>(work: () => T): T {
  urgent++
  try { return work() } finally { urgent-- }
}

const manager = (getFabricUIManager as () => unknown)() as { unstable_DiscreteEventPriority: number; unstable_getCurrentEventPriority: () => number }
const current = manager.unstable_getCurrentEventPriority
const discrete = manager.unstable_DiscreteEventPriority
Object.defineProperty(manager, 'unstable_getCurrentEventPriority', { configurable: true, value: () => urgent > 0 ? discrete : current() })
