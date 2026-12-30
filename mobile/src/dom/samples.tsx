/** @jsxImportSource @aeven-native/dom */
/** Development aid of an inspect build: parts of the app with content of their own. A web page can draw the same file, to compare the two box by box. */

import { useEffect, useRef, useState, type ComponentType, type ReactNode } from 'react'
import { GoalBar } from '../../../packages/client/ui-goal/src/client/GoalBar'
import { PhoneSheet, Step, Steps } from '../../../packages/client/ui-sidebar-files/src/client/PhoneSheet'
import { RetryNodeView, UserMessageNodeView } from '../../../packages/client/ui-chat/src/client/chat/MessageItem'
import { en as chat } from '../../../packages/client/ui-chat/src/client/locale'
import { en as goal } from '../../../packages/client/ui-goal/src/client/locales'
import { Directory, File, Paths } from 'expo-file-system'
import { FilesPane } from '../../../packages/client/ui-sidebar-files/src/client/FilesPane'
import { en as files } from '../../../packages/client/ui-sidebar-files/src/client/locales'
import { phoneFiles } from '../native/phone-files'
import { $createLineBreakNode, $createParagraphNode, $createTextNode, $getRoot, createEditor } from 'lexical'
import { ScrollFade } from '@aeven/client-ui-primitives'
import { ComposerContentEditable } from '../native/ComposerContentEditable'
import bar from '../../../packages/client/ui-conversation/src/client/input/InputBar.module.css'
import { SendSample } from './send-sample'

const Goal = GoalBar as unknown as ComponentType<object>
const said = (words: object) => ((key: string) => (words as Record<string, string>)[key] ?? key) as never
const done = () => Promise.resolve({ ok: true } as never)
const goalIn = (phase: string, objective: string): ReactNode => (
  <div style={{ background: 'var(--dsw-alias-bg-layer-1)', borderRadius: 24, marginBottom: 12 }}>
    <Goal {...{ goal: { id: phase, phase, objective }, onEdit: done, onPause: done, onResume: done, onClear: done, t: said(goal) }} />
  </div>
)

/** A list in the middle of its scroll that gets a row of another height at its start again and again: what is in sight stands still. */
function Growing(): ReactNode {
  const [first, setFirst] = useState(0)
  const scroller = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const start = setTimeout(() => { if (scroller.current !== null) scroller.current.scrollTop = 900 }, 500)
    const more = setInterval(() => { setFirst(before => before > -30 ? before - 1 : before) }, 250)
    return () => { clearTimeout(start); clearInterval(more) }
  }, [])
  const rows = Array.from({ length: 60 - first }, (_, at) => first + at)
  return (
    <div ref={scroller} style={{ height: 560, overflowY: 'auto' }}>
      <div style={{ keepsRows: 'yes' } as object}>
        {rows.map(row => <div key={row} style={{ height: 40 + Math.abs(row * 37) % 90, borderTop: '1px solid gray' }}>{`Row ${row}`}</div>)}
      </div>
    </div>
  )
}

const nothing = (): void => {}
/** The modal an app is installed from, with a step that has a code. */
const setup = (): ReactNode => (
  <PhoneSheet title="Set up a device" stage={null} ways={[{ id: 'a', label: 'iPhone', mark: null }, { id: 'b', label: 'Android', mark: null }]} way="a" onWay={nothing} problem={null} onProblemRead={nothing} t={said({}) as never} onClose={nothing}>
    <Steps>
      <Step number={1} state="done" title="Done before" />
      <Step number={2} state="next" title="Scan the code" text="Open the camera on the other device and point it at the code. The rest goes by itself." code={{ svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 4 4"><path d="M0 0h2v2H0zM3 3h1v1H3z"/></svg>', label: 'Code' }} actions={<button type="button">Copy link</button>} />
      <Step number={3} state="later" title="Still to come" />
    </Steps>
  </PhoneSheet>
)

const Retry = RetryNodeView as unknown as ComponentType<object>
const filled = (words: object) => ((key: string, values: object = {}) => Object.entries(values).reduce((text, [name, value]) => text.replace(`{${name}}`, String(value)), (words as Record<string, string>)[key] ?? key)) as never
const retryIn = (retryState: string): ReactNode => (
  <Retry key={retryState} {...{ t: filled(chat), node: { data: { current: { seq: 1, retryState, delayMs: 9000, retry: 2, mode: 'normal', maxRetries: 5, failure: { message: 'connection reset' } } } } }} />
)

const UserMessage = UserMessageNodeView as unknown as ComponentType<object>
const PROMPT = 'Write a sampler: three levels of headings; a paragraph with bold, italic, strikethrough, inline code and a link; a task list; a blockquote of two lines; a 3-column table aligned left/center/right with 2 rows; a sentence with the inline formula $a^2+b^2=c^2$ and then a block formula for the quadratic roots; a sentence with a footnote; a horizontal rule; a js code block of 4 lines; a mermaid flowchart TD with 3 nodes and one labelled edge.'
/** A sent message that can be edited, with the start of an answer below it. */
const editable = (): ReactNode => (
  <>
    <UserMessage {...{ t: filled(chat), useSession: (pick: (state: object) => unknown) => pick({ pendingSubmissions: [] }), editMessage: done, extendedTranscript: false,
      node: { location: { kind: 'root' }, data: { seq: 1, content: [{ type: 'text', text: PROMPT }], source: undefined } } }} />
    <p>Took 11s</p>
    <h1>Sampler</h1>
    <h2>Level Two</h2>
  </>
)

const Files = FilesPane as unknown as ComponentType<object>
/** The Files pane over a folder of the app's own on the phone, made for the sample. */
const ownFiles = (): ReactNode => {
  const folder = new Directory(Paths.document, 'own-sample-files')
  if (!folder.exists) {
    folder.create()
    new File(folder, 'notes.md').writeSync('# Notes\n\nA file on the phone itself.\n\n- one\n- two\n')
    new File(folder, 'script.js').writeSync('const answer = 6 * 7\nconsole.log(answer)\n')
    const inner = new Directory(folder, 'inner')
    inner.create()
    new File(inner, 'deep.txt').writeSync('deep\n')
  }
  const many = new Directory(folder, 'many')
  if (!many.exists) {
    many.create()
    for (let at = 1; at <= 30; at++) new File(many, `row-${String(at).padStart(2, '0')}.txt`).writeSync(`${at}\n`)
  }
  return (
    <div style={{ height: '70%', display: 'flex' }}>
      <Files {...{ sessionId: 'own-sample-files', surfaceId: 'files:sample', active: true, visible: true, setTab: nothing, closeSurface: nothing, t: filled(files), remote: phoneFiles(folder), openInNewTab: nothing }} />
    </div>
  )
}

/** The composer's own field, scroller and fades around a draft; a press on the row below adds words at its end, as dictation does. */
function Draft(): ReactNode {
  const [editor] = useState(() => createEditor({ namespace: 'composer-sample', onError: (error) => { throw error } }))
  const add = (lines: number): void => {
    editor.update(() => {
      const root = $getRoot()
      const paragraph = root.getFirstChild() ?? root.append($createParagraphNode()).getFirstChildOrThrow()
      paragraph.selectEnd()
      for (let line = 1; line <= lines; line++) (paragraph as ReturnType<typeof $createParagraphNode>).append($createTextNode(`Added line ${line}`), $createLineBreakNode())
      root.selectEnd()
    }, { discrete: true })
  }
  return (
    <div className={bar.root} style={{ '--avn-composer-text-max-height': '336px' } as object}>
      <div className={bar.card}>
        <ScrollFade className={bar.scroll} data-input-scroll>
          <div className={bar.grow}><ComposerContentEditable editor={editor} editable className={bar.input} /></div>
        </ScrollFade>
        <div className={bar.row}><button type="button" data-add="" onClick={() => { add(8) }}>Add lines</button></div>
      </div>
    </div>
  )
}

/** What each sample shows. */
export const SAMPLES: Readonly<Record<string, () => ReactNode>> = {
  composer: () => <Draft />,
  edit: editable,
  goal: () => <>{goalIn('active', 'Ship the calorie counter with all its tests')}{goalIn('paused', 'Short one')}{goalIn('blocked', 'Waits for an answer about the colours of the icon')}</>,
  growing: () => <Growing />,
  retry: () => <>{(['scheduled', 'started', 'cancelled'] as const).map(retryIn)}</>,
  files: ownFiles,
}

/** Samples that are dialogs, which stand over the app by themselves. */
export const DIALOGS: typeof SAMPLES = { setup, 'send-a': () => <SendSample key="a" variant="a" />, 'send-b': () => <SendSample key="b" variant="b" />, 'send-a-slow': () => <SendSample key="as" variant="a" slow />, 'send-b-slow': () => <SendSample key="bs" variant="b" slow /> }
