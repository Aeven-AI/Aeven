/** @jsxImportSource @aeven-native/dom */
/** Development aid of an inspect build: draws a Markdown text over the app, to compare with the web's rendering of it. */

import { MarkdownText } from '@aeven/client-ui-primitives'
import Authenticate from '../../../packages/client/ui-auth-aeven/src/client/auth/views/Authenticate'
import { HistoryDialog } from '../../../packages/client/ui-sidebar-files/src/client/VersionsDialog'
import { en } from '../../../packages/client/ui-sidebar-files/src/client/locales'
import { ReasoningRow } from '../../../packages/client/ui-chat/src/client/chat/ReasoningRow'
import { ArtifactsPage } from '../../../packages/client/ui-artifacts/src/client/ArtifactsPage'
import { en as createdWords } from '../../../packages/client/ui-artifacts/src/client/locales'
import { useState } from 'react'
import { SessionNodeItem } from '../../../packages/client/ui-workspace/src/client/rows/Rows'
import settingsCss from '../../../packages/client/ui-settings-general/src/client/SettingsRoot.module.css'
import chatCss from '../../../packages/client/ui-chat/src/client/chat/ChatView.module.css'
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

/** The Created page with its kind held in state, as the plugin holds it in the start address. */
function CreatedSpecimen({ count }: { count: number }): React.ReactNode {
  const [kind, setKind] = useState('all')
  const [items] = useState(() => Array.from({ length: count }, (_, at) => ({
    id: `file-${String(at)}`, sessionId: `session-${String(at % 9)}`, path: `/work/file-${String(at)}.jpg`, name: `file-${String(at)}.jpg`,
    title: at % 4 === 0 ? `Alan picture ${String(at)}` : `Picture ${String(at)}`, kind: 'image', createdAt: Date.now() - at * 36e5 * 7,
  })))
  const Page = ArtifactsPage as unknown as (props: Record<string, unknown>) => React.ReactNode
  const words = createdWords as unknown as Record<string, string>
  return (
    <Page
      t={(key: string, values?: Record<string, string>) => (words[key] ?? key).replace(/\{(\w+)\}/gu, (_, name: string) => values?.[name] ?? '')}
      kind={kind} showKind={setKind}
      list={async () => { await new Promise((done) => { setTimeout(done, 300) }); return { items, nextCursor: null, scanned: 9, total: 9 } }}
      search={async (query: string) => {
        await new Promise((done) => { setTimeout(done, 400) })
        return { ids: items.filter(item => item.title.toLowerCase().includes(query.trim().toLowerCase())).map(item => item.id), complete: true }
      }}
      open={() => {}} hrefOf={(item: { path: string }) => `/c/x#file=${item.path}`}
      previewUrls={(item: { id: string }) => [`https://picsum.photos/seed/${item.id}/600/800`]}
      prepareFilm={() => {}} pictures={{ read: () => undefined, keep: () => {} }}
      lastList={{ read: () => undefined, keep: () => {}, watch: () => () => {} }}
      shareLinks={() => undefined} originalUrl={() => undefined} openFile={() => undefined} readText={async () => ''}
      lightboxLabels={() => ({})} markdownLabels={() => ({})}
    />
  )
}

/**
 * Show the Created page with stand-in pictures over the whole app, or take it away.
 * @param count - how many files it lists, or undefined for none.
 */
export function created(count: number | undefined): void {
  if (count === undefined) { bodyPortals.delete(ID); return }
  bodyPortals.set(ID, (
    <div data-specimen="" style={{ position: 'absolute', inset: 0, zIndex: 9999, background: 'var(--dsw-alias-bg-base)', overflowY: 'auto', padding: '52px 16px 0', ['--avn-artifacts-pills-top' as string]: '0px' }}>
      <CreatedSpecimen count={count} />
    </div>
  ))
}

const LONG = ['# A heading', 'Some **bold** words and a [link](https://example.com) in a paragraph that runs over a few lines on a phone, so that it has a height worth measuring.', '- one\n- two\n- three', '```ts\nconst answer = 6 * 7\nconsole.log(answer)\n```', '| a | b | c |\n|---|---|---|\n| 1 | 2 | 3 |\n| 4 | 5 | 6 |', 'A closing paragraph. '.repeat(12)].join('\n\n')
const ANSWERS = ['ok', 'Basil hates cold and damp, so bring it to the brightest spot you have and water it sparingly. '.repeat(3), LONG, `${LONG}\n\n${LONG}\n\n${LONG}`]

/**
 * Show a long stand-in conversation in the chat's own column over the whole app, or take it away: turns of a message,
 * a header, an answer of one of four lengths and a row of actions.
 * @param turns - how many turns, or undefined for none.
 * @param only - the answer every turn has, where they should not differ: one of the four by its place, or a text.
 */
export function chat(turns: number | undefined, only?: number | string): void {
  if (turns === undefined) { bodyPortals.delete(ID); return }
  const answer = (turn: number): string => typeof only === 'string' ? only : ANSWERS[only ?? turn % 4] as string
  bodyPortals.set(ID, (
    <div data-specimen="" style={{ position: 'absolute', inset: 0, zIndex: 9999, background: 'var(--dsw-alias-bg-base)', overflowY: 'auto', padding: '52px 16px 0' }}>
      <div className={chatCss.column}>
        {Array.from({ length: turns }, (_, turn) => [
          <div key={`m${String(turn)}`} className={chatCss.flowItem} data-chat-flow-kind="steering" data-chat-flow-key={`m${String(turn)}`}>
            <div style={{ alignSelf: 'flex-end', padding: '12px 16px', borderRadius: 24, background: 'var(--dsw-alias-bg-layer-1)' }}>{`Message ${String(turn)}: reply with something`}</div>
          </div>,
          <div key={`p${String(turn)}`} className={chatCss.flowItem} data-chat-flow-kind="turn-process" data-chat-flow-key={`p${String(turn)}`}>
            <div style={{ height: 44, borderBottom: '1px solid gray' }}>{`Took ${String(turn % 9 + 1)}s`}</div>
          </div>,
          <div key={`a${String(turn)}`} className={chatCss.flowItem} data-chat-flow-kind="assistant-step" data-chat-flow-key={`a${String(turn)}`} data-chat-flow-chars={answer(turn).length}>
            <MarkdownText text={answer(turn)} labels={LABELS} />
          </div>,
          <div key={`t${String(turn)}`} className={chatCss.flowItem} data-chat-flow-kind="turn-tail" data-chat-flow-key={`t${String(turn)}`}>
            <div style={{ display: 'flex', gap: 12, height: 30 }}>{['copy', 'good', 'bad', 'read', 'share', 'branch'].map(name => <button key={name} type="button" aria-label={name} style={{ width: 28, height: 28 }} />)}</div>
          </div>,
        ])}
      </div>
    </div>
  ))
}

function SessionsSpecimen({ count }: { count: number }): React.ReactNode {
  const [current, setCurrent] = useState('s0')
  return Array.from({ length: count }, (_, index) => (
    <SessionNodeItem key={index} currentId={current} onOpen={(id) => { setCurrent(id) }} t={((key: string) => key) as never}
      node={{ id: `s${index}`, title: `Session ${index} with a title that is long enough to be cut`, blank: false, untitled: false, running: false, runningSubagentCount: 0, runningJobCount: 0, completed: index === 6, hasActiveSchedule: false } as never} />
  ))
}

/**
 * Show a column of the left sidebar's session rows over the whole app, or take it away; a tap selects a row.
 * @param count - how many rows, or undefined for none.
 */
export function sessions(count: number | undefined): void {
  if (count === undefined) { bodyPortals.delete(ID); return }
  bodyPortals.set(ID, (
    <div data-specimen="" role="tree" style={{ position: 'absolute', inset: 0, zIndex: 9999, background: 'var(--dsw-specific-sidebar-fill)', overflowY: 'auto', padding: '52px 8px 0' }}>
      <SessionsSpecimen count={count} />
    </div>
  ))
}

function PanesSpecimen({ rows }: { rows: number }): React.ReactNode {
  const [active, setActive] = useState(0)
  const [opened, setOpened] = useState<readonly number[]>([0])
  return (
    <>
      <div style={{ display: 'flex', gap: 8, padding: '52px 8px 8px' }}>
        {[0, 1, 2].map(index => <button key={index} type="button" data-pane={index} style={{ flex: 1, height: 44 }} onClick={() => { setActive(index); setOpened(before => before.includes(index) ? before : [...before, index]) }}>{`Pane ${String(index)}`}</button>)}
      </div>
      {opened.map(index => (
        <div key={index} className={index === active ? settingsCss.paneActive : settingsCss.pane}>
          {Array.from({ length: rows }, (_, row) => <div key={row} style={{ height: 44, padding: '0 16px', display: 'flex', alignItems: 'center', gap: 8 }}><span>{`Pane ${String(index)} row ${String(row)}`}</span><span style={{ opacity: 0.6 }}>a value</span></div>)}
        </div>
      ))}
    </>
  )
}

/**
 * Show three sections that switch as the sections of Settings do, or take them away.
 * @param rows - how many rows a section holds, or undefined for none.
 */
export function panes(rows: number | undefined): void {
  if (rows === undefined) { bodyPortals.delete(ID); return }
  bodyPortals.set(ID, (
    <div data-specimen="" style={{ position: 'absolute', inset: 0, zIndex: 9999, background: 'var(--dsw-alias-bg-base)', overflow: 'hidden' }}>
      <PanesSpecimen rows={rows} />
    </div>
  ))
}
