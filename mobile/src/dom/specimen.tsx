/** @jsxImportSource @aeven-native/dom */
/** Development aid of an inspect build: draws a Markdown text over the app, to compare with the web's rendering of it. */

import { MarkdownText } from '@aeven/client-ui-primitives'
import Authenticate from '../../../packages/client/ui-auth-aeven/src/client/auth/views/Authenticate'
import { CodeView } from '../native/CodeView'
import { bodyPortals } from './elements'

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
 * Show a sign-in screen over the whole app, or take it away.
 * @param path - the screen's path, such as `/sign-in/email`, or undefined for none.
 */
export function signIn(path: string | undefined): void {
  if (path === undefined) { bodyPortals.delete(ID); return }
  const authType = path.split('/')[2]
  bodyPortals.set(ID, (
    <div style={{ position: 'absolute', inset: 0, zIndex: 9999 }}>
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
