/** @jsxImportSource @aeven-native/dom */
/** Development aid of an inspect build: draws a Markdown text over the app, to compare with the web's rendering of it. */

import { MarkdownText } from '@aeven/client-ui-primitives'
import Authenticate from '../../../packages/client/ui-auth-aeven/src/client/auth/views/Authenticate'
import { HistoryDialog } from '../../../packages/client/ui-sidebar-files/src/client/VersionsDialog'
import { en } from '../../../packages/client/ui-sidebar-files/src/client/locales'
import { ReasoningRow } from '../../../packages/client/ui-chat/src/client/chat/ReasoningRow'
import { CodeView } from '../native/CodeView'
import { bodyPortals } from './elements'
import { DIALOGS, SAMPLES } from './samples'

const ID = -1
const LABELS = { code: { copyLabel: 'Copy', copiedLabel: 'Copied' }, footnotes: 'Footnotes', imageUnavailable: 'Image unavailable' }

/**
 * Show a Markdown text over the whole app, or take it away.
 * @param text - the Markdown, or undefined for none.
 * @param top - how far down the page starts.
 * @param streaming - whether it is still arriving.
 */
export function specimen(text: string | undefined, top = 0, streaming = false): void {
  if (text === undefined) { bodyPortals.delete(ID); return }
  bodyPortals.set(ID, (
    <div data-specimen="" style={{ position: 'absolute', inset: 0, zIndex: 9999, background: 'var(--dsw-alias-bg-base)', overflow: 'hidden' }}>
      <div style={{ position: 'absolute', top: -top, left: 0, right: 0, padding: '52px 16px 0' }}>
        <MarkdownText text={text} labels={LABELS} streaming={streaming} />
      </div>
    </div>
  ))
}

/**
 * Show a thinking row over the whole app, or take it away.
 * @param text - the thoughts, or undefined for none.
 * @param running - whether they are still arriving.
 */
export function thinking(text: string | undefined, running = false): void {
  if (text === undefined) { bodyPortals.delete(ID); return }
  bodyPortals.set(ID, (
    <div data-specimen="" data-chat-flow="" style={{ position: 'absolute', inset: 0, zIndex: 9999, background: 'var(--dsw-alias-bg-base)', padding: '102px 16px 0' }}>
      <ReasoningRow text={text} running={running} t={((key: string) => key === 'message.think' ? 'Think' : key) as never} />
    </div>
  ))
}

/**
 * Show a sample over the whole app, or take it away.
 * @param name - its name in {@link SAMPLES} or {@link DIALOGS}, or undefined for none.
 */
export function sample(name: string | undefined): void {
  const dialog = name === undefined ? undefined : DIALOGS[name]
  if (dialog !== undefined) { bodyPortals.set(ID, dialog()); return }
  const draw = name === undefined ? undefined : SAMPLES[name]
  if (draw === undefined) { bodyPortals.delete(ID); return }
  bodyPortals.set(ID, <div data-specimen="" data-chat-flow="" style={{ position: 'absolute', inset: 0, zIndex: 9999, background: 'var(--dsw-alias-bg-base)', padding: '102px 16px 0' }}>{draw()}</div>)
}

/**
 * Show a sign-in screen over the whole app, or take it away.
 * @param path - the screen's path, such as `/sign-in/email`, or undefined for none.
 */
export function signIn(path: string | undefined): void {
  if (path === undefined) { bodyPortals.delete(ID); return }
  const authType = path.split('/')[2]
  bodyPortals.set(ID, (
    <div data-sign-in="" style={{ position: 'absolute', inset: 0, zIndex: 9999, paddingLeft: 'env(safe-area-inset-left, 0px)', paddingRight: 'env(safe-area-inset-right, 0px)' }}>
      <div id="app-root" style={{ height: '100%', width: '100%' }}>
        <div className="view-container"><Authenticate match={{ path, params: authType === undefined ? {} : { authType } }} /></div>
      </div>
    </div>
  ))
}

/**
 * Show the source view with a text of its own over the whole app, or take it away. What is typed there goes nowhere.
 * @param text - the text, or undefined for none.
 * @param name - the file name its grammar is chosen by.
 * @param look - whether lines wrap and carry numbers.
 */
export function code(text: string | undefined, name = 'specimen.ts', look: { readonly wrap?: boolean; readonly numbers?: boolean } = {}): void {
  if (text === undefined) { bodyPortals.delete(ID); return }
  bodyPortals.set(ID, (
    <div data-specimen="" style={{ position: 'absolute', inset: 0, zIndex: 9999, display: 'flex', flexDirection: 'column', paddingTop: '52px', background: 'var(--dsw-specific-sidebar-fill)', ['--files-fade-top' as string]: '20px', ['--files-fade-bottom' as string]: '40px' }}>
      <CodeView text={text} loads={0} name={name} visible label={name} editable markLabels={{ keep: 'Keep', revert: 'Revert' }} clipped={[]} showLineNumbers={look.numbers === true} wrapLines={look.wrap === true} />
    </div>
  ))
}

/**
 * Show the dialog of a file's earlier versions with texts of its own, or take it away. Its Restore does nothing.
 * @param before - the text of every earlier version, or undefined for no dialog.
 * @param now - the file's text now.
 * @param name - the file name its grammar is chosen by.
 */
export function versions(before: string | undefined, now = '', name = 'specimen.ts'): void {
  if (before === undefined) { bodyPortals.delete(ID); return }
  const entries = Array.from({ length: 5 }, (_, index) => ({ version: String(index), at: Date.now() - index * 9 * 3_600_000, by: index % 2 === 0 ? 'agent' : 'editor' }))
  const workspaceFiles = {
    fileHistory: () => Promise.resolve({ ok: true, value: { available: true, entries } }),
    historyVersion: () => Promise.resolve({ ok: true, value: { text: before } }),
  }
  const t = (key: keyof typeof en, values: Readonly<Record<string, string>> = {}): string => en[key].replace(/\{(\w+)\}/gu, (_, value: string) => values[value] ?? '')
  bodyPortals.set(ID, <HistoryDialog sessionId="" path="" name={name} current={now} prefer="latest" writable remote={{ workspaceFiles } as never} t={t as never} onClose={() => { bodyPortals.delete(ID) }} onRestore={() => {}} />)
}
