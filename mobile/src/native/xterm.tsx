/**
 * The part of xterm.js the terminal pane uses, over a native screen. The pane stays the web's own: it feeds output here,
 * asks which grid fits and gets the keys back, while Ghostty's engine parses, scrolls, selects and draws.
 */

import { useLayoutEffect, useReducer, useRef, type ReactNode } from 'react'
import { StyleSheet } from 'react-native'
import { TerminalView, type TerminalHandle } from '../../modules/terminal'
import { dispatch, document, DomElement, DomEvent } from '../dom/document'
import { natives } from '../dom/elements'

interface Disposable { dispose(): void }
interface Theme { readonly [name: string]: string | readonly string[] | undefined }
interface Options { fontSize: number; minimumContrastRatio: number; disableStdin: boolean; theme: Theme; [name: string]: unknown }
interface Addon { activate(terminal: Terminal): void; dispose(): void }

class Signal<Value> {
  private readonly listeners = new Set<(value: Value) => void>()
  readonly event = (listener: (value: Value) => void): Disposable => {
    this.listeners.add(listener)
    return { dispose: () => { this.listeners.delete(listener) } }
  }
  fire(value: Value): void { for (const listener of [...this.listeners]) listener(value) }
}

/** xterm's own sixteen colours, which its themes fall back to. */
const ANSI = ['#2e3436', '#cc0000', '#4e9a06', '#c4a000', '#3465a4', '#75507b', '#06989a', '#d3d7cf', '#555753', '#ef2929', '#8ae234', '#fce94f', '#729fcf', '#ad7fa8', '#34e2e2', '#eeeeec']
const ANSI_NAMES = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white', 'brightBlack', 'brightRed', 'brightGreen', 'brightYellow', 'brightBlue', 'brightMagenta', 'brightCyan', 'brightWhite']

type Channels = readonly [number, number, number]
function channels(color: string): Channels {
  const hex = /^#([\da-f]{2})([\da-f]{2})([\da-f]{2})/iu.exec(color.replace(/^#([\da-f])([\da-f])([\da-f])[\da-f]?$/iu, '#$1$1$2$2$3$3'))
  if (hex !== null) return [Number.parseInt(hex[1] ?? '0', 16), Number.parseInt(hex[2] ?? '0', 16), Number.parseInt(hex[3] ?? '0', 16)]
  const [red = 0, green = 0, blue = 0] = (color.match(/[\d.]+/gu) ?? []).map(Number)
  return [red, green, blue]
}
const hex = (color: Channels): string => `#${color.map(value => Math.round(value).toString(16).padStart(2, '0')).join('')}`
function luminance(color: Channels): number {
  const [red, green, blue] = color.map((channel) => {
    const value = channel / 255
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
  }) as unknown as Channels
  return red * 0.2126 + green * 0.7152 + blue * 0.0722
}
function contrast(a: Channels, b: Channels): number {
  const [one, two] = [luminance(a), luminance(b)]
  return (Math.max(one, two) + 0.05) / (Math.min(one, two) + 0.05)
}
/** xterm's `minimumContrastRatio`: move a text colour away from the background in steps of a tenth. */
function readable(background: Channels, color: Channels, ratio: number): Channels {
  const step = (darker: boolean): Channels => {
    let shown = color
    while (contrast(background, shown) < ratio && shown.some(value => darker ? value > 0 : value < 255)) {
      shown = shown.map(value => darker ? value - Math.max(0, Math.ceil(value * 0.1)) : Math.min(255, value + Math.ceil((255 - value) * 0.1))) as unknown as Channels
    }
    return shown
  }
  if (contrast(background, color) >= ratio) return color
  const darker = luminance(color) < luminance(background)
  const first = step(darker)
  if (contrast(background, first) >= ratio) return first
  const second = step(!darker)
  return contrast(background, first) > contrast(background, second) ? first : second
}

/** The emulator the pane drives. */
export class Terminal {
  cols = 80
  rows = 24
  /** The grid this pane drew its screen at; empty until it fitted one. */
  grid: readonly number[] = []
  /** The grid the native view has room for. */
  room: { readonly cols: number; readonly rows: number } | undefined
  readonly modes = { applicationCursorKeysMode: false, bracketedPasteMode: false }
  /** Stands for the field xterm takes the keyboard's input in: it hears focus. */
  readonly textarea = new DomElement('textarea')
  readonly options: Options
  /** Redraws the native view's properties. */
  changed: (() => void) | undefined
  private host: DomElement | undefined
  private handle: TerminalHandle | null = null
  private pending: { readonly data: string; readonly reset: boolean; readonly done: (() => void) | undefined }[] = []
  private clears = true
  private readonly data = new Signal<string>()
  private readonly render = new Signal<undefined>()
  readonly onData = this.data.event
  readonly onRender = this.render.event
  // Ghostty applies a program's colours itself and keeps them apart from the page's.
  readonly parser = { registerOscHandler: (): Disposable => ({ dispose() {} }) }

  constructor(options: Partial<Options>) {
    this.options = new Proxy({ fontSize: 13, minimumContrastRatio: 1, disableStdin: false, theme: {}, ...options } as Options, {
      set: (target, name, value) => {
        if (target[name as string] === value) return true
        target[name as string] = value
        this.changed?.()
        return true
      },
    })
  }

  loadAddon(addon: Addon): void { addon.activate(this) }

  open(parent: DomElement): void {
    const host = document.createElement('avn-terminal')
    host.setAttribute('class', 'xterm')
    host['terminal'] = this
    this.host = host
    parent.append(host)
  }

  /** The mounted view takes over what was written before it. */
  attach(handle: TerminalHandle | null): void {
    this.handle = handle
    if (handle === null) return
    const waiting = this.pending
    this.pending = []
    for (const { data, reset, done } of waiting) this.send(handle, data, reset, done)
  }

  reset(): void {
    this.clears = true
    this.modes.applicationCursorKeysMode = false
    this.modes.bracketedPasteMode = false
  }

  write(data: string, done?: () => void): void {
    for (const [, modes = '', set] of data.matchAll(/\u001B\[\?([\d;]+)([hl])/gu)) {
      const named = modes.split(';')
      if (named.includes('1')) this.modes.applicationCursorKeysMode = set === 'h'
      if (named.includes('2004')) this.modes.bracketedPasteMode = set === 'h'
    }
    const reset = this.clears
    this.clears = false
    if (this.handle === null) { this.pending.push({ data, reset, done }); return }
    this.send(this.handle, data, reset, done)
  }

  private send(handle: TerminalHandle, data: string, reset: boolean, done: (() => void) | undefined): void {
    void handle.writeOutput(data, reset).then(() => { done?.(); this.render.fire(undefined) }, (error: unknown) => {
      console.warn('[terminal] output was not drawn', error)
      // The shell's next output waits for this one to be reported done.
      done?.()
    })
  }

  resize(cols: number, rows: number): void {
    this.cols = cols
    this.rows = rows
    this.grid = [cols, rows]
    this.changed?.()
  }

  /** The native view found out how much fits. */
  fits(cols: number, rows: number): void {
    this.room = { cols, rows }
    this.render.fire(undefined)
  }

  typed(data: string): void { if (!this.options.disableStdin) this.data.fire(data) }

  /** Text from the clipboard, sent as xterm does: lines end as Enter does, and a program that asks for it learns where the paste starts and ends. */
  pasted(text: string): void {
    const lines = text.replace(/\r?\n/gu, '\r')
    this.typed(this.modes.bracketedPasteMode ? `\u001B[200~${lines.replaceAll('\u001B', '\u241B')}\u001B[201~` : lines)
  }

  /** Take the keys without raising the keyboard, as a browser does for a focus no touch asked for. */
  focus(): void { this.focused(true) }
  focused(on: boolean): void { dispatch(this.textarea, new DomEvent(on ? 'focus' : 'blur')) }

  dispose(): void {
    this.changed = undefined
    this.handle = null
    this.pending = []
    this.host?.remove()
  }
}

/** Reads the grid the native view measured. */
export class FitAddon implements Addon {
  private terminal: Terminal | undefined
  activate(terminal: Terminal): void { this.terminal = terminal }
  proposeDimensions(): { cols: number; rows: number } | undefined { return this.terminal?.room }
  dispose(): void { this.terminal = undefined }
}

const themes = new WeakMap<Theme, { readonly background: string; readonly foreground: string; readonly config: string }>()
function themeOf({ theme, minimumContrastRatio }: Options): { readonly background: string; readonly foreground: string; readonly config: string } {
  let known = themes.get(theme)
  if (known === undefined) {
    const color = (name: string, other: string): Channels => channels(typeof theme[name] === 'string' ? theme[name] : other)
    const background = color('background', '#000000')
    const palette = ANSI_NAMES.map((name, index) => {
      const own = color(name, ANSI[index] ?? '#ffffff')
      // Black is mostly a background, which stays what the program chose.
      return `palette = ${String(index)}=${hex(index === 0 ? own : readable(background, own, minimumContrastRatio))}`
    })
    known = { background: hex(background), foreground: hex(color('foreground', '#ffffff')), config: [`cursor-color = ${hex(color('cursor', '#ffffff'))}`, ...palette].join('\n') }
    themes.set(theme, known)
  }
  return known
}

function Screen({ element }: { readonly element: DomElement }): ReactNode {
  const terminal = element['terminal'] as Terminal
  const [, redraw] = useReducer((count: number) => count + 1, 0)
  const view = useRef<TerminalHandle>(null)
  useLayoutEffect(() => {
    terminal.changed = redraw
    terminal.attach(view.current)
    return () => { terminal.changed = undefined; terminal.attach(null) }
  }, [terminal])
  const { background, foreground, config } = themeOf(terminal.options)
  return (
    <TerminalView ref={view} style={StyleSheet.absoluteFill} terminalKey="screen" fontSize={terminal.options.fontSize} fontFamily="monospace" backgroundColor={background} foregroundColor={foreground}
      themeConfig={config} readOnly={terminal.options.disableStdin} focusRequest={0} sharedGrid={terminal.grid}
      onInput={(event) => { terminal.typed(event.nativeEvent.data) }}
      onPaste={(event) => { terminal.pasted(event.nativeEvent.text) }}
      onResize={(event) => { terminal.fits(event.nativeEvent.cols, event.nativeEvent.rows) }}
      onFocused={(event) => { terminal.focused(event.nativeEvent.focused) }}
    />
  )
}
natives.set('avn-terminal', Screen)
