/**
 * The source view's right-click menu: the platform's edit actions, then Wrap lines and Show line numbers. Inside the
 * desktop shell the shell draws it as a native menu and runs the edit actions itself, as its own right-click menu
 * does; in a browser the pane draws it and runs them on the editor.
 * @module
 */
import type { TranslateNS } from '@aeven/client-ui-slots'
import type { SourceLayout } from './memory.ts'

/** An edit action of the menu, named as the desktop shell's menu roles name it. */
export type SourceEdit = 'undo' | 'redo' | 'cut' | 'copy' | 'paste' | 'selectAll'

/** What the editor can do at the moment the menu opens. */
export interface SourceEditState {
  readonly editable: boolean
  readonly undo: boolean
  readonly redo: boolean
  readonly selection: boolean
}

/**
 * One row of a menu the desktop shell pops, which is the shell's own `DesktopMenuItem`. Restated rather than imported,
 * as `@aeven/client-ui-deliverables` restates it: a feature plugin does not take the shell's values.
 */
export type SourceMenuRow =
  | { readonly type: 'separator' }
  | {
    readonly type: 'row'
    /** Value the pane receives back when the row is chosen. */
    readonly id: string
    readonly label: string
    /** Whether the row can be chosen; a row that omits it can. */
    readonly enabled?: boolean
    /** A check mark beside an option that is on. */
    readonly checked?: boolean
    /** The edit action the shell runs for the row. */
    readonly role?: SourceEdit
  }

/** Ids of the menu's two options; an edit row's id is its action. */
export const SOURCE_MENU_OPTIONS = { wrapLines: 'wrap-lines', lineNumbers: 'line-numbers' } as const

/** The desktop shell's menu bridge, present only where a desktop draws native menus. */
export interface SourceMenuCarrier {
  /**
   * Pop one native menu for the app page.
   * @param items - the rows to show, in display order.
   * @returns the chosen row's id, or null when the reader dismissed the menu or chose an edit action.
   */
  readonly show: (items: readonly SourceMenuRow[]) => Promise<string | null>
}

/**
 * The desktop shell's menu bridge.
 * @returns the bridge, or undefined when the client is served to a browser.
 */
export function desktopSourceMenu(): SourceMenuCarrier | undefined {
  if (typeof window === 'undefined') return undefined
  return (window as { avnDesktop?: { contextMenu?: SourceMenuCarrier } }).avnDesktop?.contextMenu
}

/**
 * The menu's rows, enabled as the platform's own right-click menu enables them: Undo and Redo only in an editable file,
 * Cut and Copy with a selection, Paste where typing is allowed.
 * @param layout - the source layout, which checks the options.
 * @param state - what the editor can do now.
 * @param t - the pane's dictionary.
 * @returns the rows in display order.
 */
export function sourceMenuRows(layout: SourceLayout, state: SourceEditState, t: TranslateNS<'sidebarFiles'>): SourceMenuRow[] {
  const edit = (role: SourceEdit, enabled: boolean): SourceMenuRow => ({ type: 'row', id: role, label: t(`source.${role}`), enabled, role })
  return [
    ...state.editable ? [edit('undo', state.undo), edit('redo', state.redo), { type: 'separator' as const }] : [],
    edit('cut', state.editable && state.selection),
    edit('copy', state.selection),
    edit('paste', state.editable),
    edit('selectAll', true),
    { type: 'separator' },
    { type: 'row', id: SOURCE_MENU_OPTIONS.wrapLines, label: t('source.wrapLines'), checked: layout.wrapLines },
    { type: 'row', id: SOURCE_MENU_OPTIONS.lineNumbers, label: t('source.lineNumbers'), checked: layout.showLineNumbers },
  ]
}

/**
 * The layout after choosing one of the menu's options.
 * @param layout - the layout before.
 * @param id - the chosen row's id.
 * @returns the layout with the chosen option switched; unchanged for any other row.
 */
export function switchedLayout(layout: SourceLayout, id: string): SourceLayout {
  if (id === SOURCE_MENU_OPTIONS.wrapLines) return { ...layout, wrapLines: !layout.wrapLines }
  if (id === SOURCE_MENU_OPTIONS.lineNumbers) return { ...layout, showLineNumbers: !layout.showLineNumbers }
  return layout
}
