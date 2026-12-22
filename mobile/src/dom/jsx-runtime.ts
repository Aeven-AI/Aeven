/** JSX runtime for the web client's sources: HTML tags become native element components, everything else is React's. */

import * as runtime from 'react/jsx-runtime'
import { nativeType } from './elements'

type Jsx = (type: unknown, props: unknown, key?: unknown) => unknown
export const Fragment = runtime.Fragment
export const jsx: Jsx = (type, props, key) => (runtime.jsx as Jsx)(nativeType(type, (props as { children?: unknown }).children), props, key)
export const jsxs: Jsx = (type, props, key) => (runtime.jsxs as Jsx)(nativeType(type, (props as { children?: unknown }).children), props, key)
export const jsxDEV: Jsx = jsx
