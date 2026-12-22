/** @jsxImportSource @aeven-native/dom */
/** Development aid of an inspect build: draws a Markdown text over the app, to compare with the web's rendering of it. */

import { MarkdownText } from '@aeven/client-ui-primitives'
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
