/** JSX runtime for the web client's sources: HTML tags become native element components, everything else is React's. */

import * as runtime from 'react/jsx-dev-runtime'
import { nativeType, unbroken } from './elements'

type JsxDev = (type: unknown, props: unknown, key?: unknown, isStatic?: boolean, source?: unknown, self?: unknown) => unknown
export const Fragment = runtime.Fragment
export const jsxDEV: JsxDev = (type, given, key, ...origin) => {
  const props = unbroken(type, given as { children?: unknown })
  return (runtime.jsxDEV as JsxDev)(nativeType(type, props.children), props, key, ...origin)
}
