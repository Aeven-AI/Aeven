/** The `react` module the web client's sources import: React itself, with `createElement` mapping HTML tags to native elements. */

import * as React from 'react'
import { useEffect, useLayoutEffect } from './effects'
import { nativeType } from './elements'

// @ts-expect-error -- React's typings use `export =`; at run time the module's named exports pass through.
export * from 'react'
export const createElement = ((type: unknown, ...rest: unknown[]) =>
  (React.createElement as (...args: unknown[]) => unknown)(nativeType(type, rest.slice(1)), ...rest)) as typeof React.createElement
export { useEffect, useLayoutEffect }
export default { ...React, createElement, useEffect, useLayoutEffect }
