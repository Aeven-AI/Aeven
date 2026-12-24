/** JSX runtime for the web client's sources: HTML tags become native element components, everything else is React's. */

import * as runtime from 'react/jsx-runtime'
import { nativeType, unbroken } from './elements'

type Jsx = (type: unknown, props: unknown, key?: unknown) => unknown
export const Fragment = runtime.Fragment
const native = (make: Jsx): Jsx => (type, given, key) => {
  const props = unbroken(type, given as { children?: unknown })
  return make(nativeType(type, props.children), props, key)
}
export const jsx: Jsx = native(runtime.jsx as Jsx)
export const jsxs: Jsx = native(runtime.jsxs as Jsx)
export const jsxDEV: Jsx = jsx
