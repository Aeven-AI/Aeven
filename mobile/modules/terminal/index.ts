/** The terminal screen both systems draw natively: Ghostty's engine behind a view that takes output and gives input. */

import { requireNativeView } from 'expo'
import type { ComponentType, Ref } from 'react'
import { Platform, type NativeSyntheticEvent, type ViewProps } from 'react-native'

/** Commands of a mounted screen. */
export interface TerminalHandle {
  /**
   * Feed output to the screen; output from before it has a size waits for one.
   * @param data - what the shell sent.
   * @param reset - whether it replaces everything shown so far.
   */
  writeOutput(data: string, reset: boolean): Promise<void>
}

export interface TerminalViewProps extends ViewProps {
  readonly ref?: Ref<TerminalHandle>
  readonly terminalKey: string
  readonly fontSize: number
  /** A React Native family; `monospace` is the system's own. */
  readonly fontFamily: string
  readonly backgroundColor: string
  readonly foregroundColor: string
  /** `cursor-color = #rrggbb` and `palette = index=#rrggbb` lines. */
  readonly themeConfig: string
  readonly readOnly: boolean
  /** Raises the keyboard each time it goes up. */
  readonly focusRequest: number
  /** `[columns, rows]` of the shell, or empty to draw as many as fit. */
  readonly sharedGrid: readonly number[]
  readonly onInput: (event: NativeSyntheticEvent<{ readonly data: string }>) => void
  /** Told the grid that fits the view. */
  readonly onResize: (event: NativeSyntheticEvent<{ readonly cols: number; readonly rows: number }>) => void
  readonly onFocused: (event: NativeSyntheticEvent<{ readonly focused: boolean }>) => void
}

/** The screen; undefined where this binary has none. */
export const TerminalView: ComponentType<TerminalViewProps> | undefined = Platform.OS === 'android' ? requireNativeView<TerminalViewProps>('T3TerminalSurface') : undefined
