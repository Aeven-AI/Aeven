/**
 * Native text field bound to the composer's Lexical document; replaces the web's contenteditable of the same name.
 *
 * The document stays the owner of text, reference chips, history and commands. A keystroke becomes the smallest edit of
 * that document, and every document change is drawn back into the field, with chips as styled runs.
 */

import {
  $createPoint, $createRangeSelection, $getRoot, $isDecoratorNode, $isElementNode, $isLineBreakNode, $isTextNode, $setSelection, KEY_SPACE_COMMAND,
  type ElementNode, type LexicalEditor, type NodeKey,
} from 'lexical'
import { use, useCallback, useEffect, useLayoutEffect, useReducer, useRef, useState, type ComponentRef, type ReactNode } from 'react'
import { Platform, Text, TextInput } from 'react-native'
import { compute } from '../dom/computed'
import { DomEvent, dispatch, document, DomElement, trackMounted } from '../dom/document'
import { bodySurroundings, owners, SurroundingsContext } from '../dom/elements'
import { FOCUS, relevantAttributes, type StyleNode } from '../dom/sheet'
import { followCaret } from '../../modules/motion'
import './message-arrival'

interface Props { readonly editor: LexicalEditor | null; readonly editable: boolean; readonly className?: string; readonly placeholder?: string; readonly [name: string]: unknown }

/** One run of the flattened document, with where it lives in it. */
interface Run { readonly text: string; readonly kind: 'text' | 'chip' | 'break'; readonly key: NodeKey; readonly parent: NodeKey; readonly index: number; readonly className: string }
interface Snapshot { readonly runs: readonly Run[]; readonly text: string; readonly start: number; readonly end: number }
const EMPTY: Snapshot = { runs: [], text: '', start: 0, end: 0 }

/** Flatten the document into runs; paragraphs and line breaks both read as one newline. */
function $snapshot(): Snapshot {
  const runs: Run[] = []
  const visit = (element: ElementNode): void => {
    element.getChildren().forEach((node, index) => {
      const at = { key: node.getKey(), parent: element.getKey(), index, className: '' }
      if ($isTextNode(node)) runs.push({ ...at, text: node.getTextContent(), kind: 'text', className: (node as { getClassName?: () => string }).getClassName?.() ?? '' })
      else if ($isLineBreakNode(node)) runs.push({ ...at, text: '\n', kind: 'break' })
      else if ($isDecoratorNode(node)) runs.push({ ...at, text: chipLabel(node), kind: 'chip' })
      else if ($isElementNode(node)) {
        if (index > 0) runs.push({ ...at, text: '\n', kind: 'break', key: `${node.getKey()}:start` })
        visit(node)
      }
    })
  }
  visit($getRoot())
  return { runs, text: runs.map(run => run.text).join(''), start: 0, end: 0 }
}

function chipLabel(node: { getTextContent(): string }): string {
  const label = (node as { __label?: string }).__label
  return label ?? node.getTextContent()
}

/** Put the document's selection at two offsets of the flattened text. */
function $select(runs: readonly Run[], start: number, end: number): ReturnType<typeof $createRangeSelection> {
  const point = (offset: number): ReturnType<typeof $createPoint> => {
    let at = 0
    let last: Run | undefined
    for (const run of runs) {
      const next = at + run.text.length
      if (run.kind === 'text' && offset <= next) return $createPoint(run.key, offset - at, 'text')
      if (run.kind === 'chip' && offset <= next) return $createPoint(run.parent, offset <= at ? run.index : run.index + 1, 'element')
      if (run.kind === 'break' && offset < next) return $createPoint(run.parent, run.index, 'element')
      at = next
      last = run
    }
    if (last?.kind === 'break' && last.key.endsWith(':start')) return $createPoint(last.key.slice(0, -':start'.length), 0, 'element')
    const paragraph = $getRoot().getLastChild()
    return last === undefined ? $createPoint(paragraph?.getKey() ?? 'root', 0, 'element') : $createPoint(last.parent, last.index + 1, 'element')
  }
  const selection = $createRangeSelection()
  const from = point(start)
  const to = point(end)
  selection.anchor.set(from.key, from.offset, from.type)
  selection.focus.set(to.key, to.offset, to.type)
  $setSelection(selection)
  return selection
}

/** Render the composer's editable surface as a native field. */
export function ComposerContentEditable({ editor, editable, ...props }: Props): ReactNode {
  const around = use(SurroundingsContext) ?? bodySurroundings()
  const [snapshot, setSnapshot] = useState<Snapshot>(EMPTY)
  const [focused, setFocused] = useState(false)
  const [caret, setCaret] = useState<{ start: number; end: number }>()
  const latest = useRef(snapshot)
  const field = useRef<ComponentRef<typeof TextInput>>(null)
  const selection = useRef({ start: 0, end: 0 })
  const [, rerender] = useReducer((count: number) => count + 1, 0)
  const [element] = useState(() => { const created = new DomElement('div'); created.update = rerender; return created })
  element.props = { ...props, 'data-composer-input': true, 'contenteditable': editable, 'role': 'textbox' }
  element.parentElement = around.element

  const read = useCallback((): Snapshot => {
    if (editor === null) return EMPTY
    return editor.getEditorState().read($snapshot)
  }, [editor])

  useLayoutEffect(() => { editor?.setEditable(editable) }, [editor, editable])
  useLayoutEffect(() => {
    const parent = around.element
    parent.childElements.add(element)
    const untrack = trackMounted(element)
    return () => { parent.childElements.delete(element); untrack() }
  }, [element, around.element])
  useEffect(() => {
    if (editor === null) return
    const draw = (): void => {
      const next = read()
      const before = latest.current
      const same = next.text === before.text && next.runs.length === before.runs.length && next.runs.every((run, index) => run.kind === before.runs[index]?.kind && run.className === before.runs[index]?.className)
      latest.current = next
      if (!same) setSnapshot(next)
    }
    draw()
    return editor.registerUpdateListener(draw)
  }, [editor, read])
  // iOS measures a field with the text it had before the one it is given; only what is typed into it is known in time.
  // Text from the document gets a second measurement, which any change of the field's layout style brings about.
  const typed = useRef<string>(undefined)
  const [measured, measureAgain] = useReducer((count: number) => 1 - count, 0)
  useLayoutEffect(() => {
    const own = typed.current === snapshot.text
    typed.current = undefined
    if (Platform.OS === 'ios' && !own) measureAgain()
  }, [snapshot])
  // A browser keeps the caret inside its scroller's `scroll-padding`; here the native side does.
  useLayoutEffect(() => {
    const tag = (field.current as unknown as { readonly __nativeTag?: number } | null)?.__nativeTag
    let scroller = around.element
    while (scroller.scrollPart === undefined && scroller.parentElement !== null) scroller = scroller.parentElement
    if (tag === undefined) return
    followCaret(tag, Number.parseFloat(scroller.computedCss?.()['scroll-padding-bottom'] ?? '') || 0)
    return () => { followCaret(tag, null) }
  }, [around.element])
  // A caret is set once and then the field's own again. iOS reports no selection that was set from here.
  useEffect(() => { if (caret !== undefined) setCaret(undefined) }, [caret])
  // `editor.focus()` reaches a browser's root element; here it reaches the field.
  useEffect(() => {
    if (editor === null) return
    const own = editor.focus.bind(editor)
    editor.focus = (after, options) => { field.current?.focus(); own(after, options) }
    return () => { editor.focus = own }
  }, [editor])

  const change = (next: string): void => {
    if (editor === null) return
    const { runs, text } = latest.current
    if (next === text) return
    typed.current = next
    let start = 0
    while (start < next.length && start < text.length && next[start] === text[start]) start++
    let tail = 0
    while (tail < next.length - start && tail < text.length - start && next[next.length - 1 - tail] === text[text.length - 1 - tail]) tail++
    let end = text.length - tail
    const inserted = next.slice(start, next.length - tail)
    // A chip is one unit: an edit inside it removes all of it.
    let at = 0
    for (const run of runs) {
      const to = at + run.text.length
      if (run.kind === 'chip' && start < to && end > at) { start = Math.min(start, at); end = Math.max(end, to) }
      at = to
    }
    const landed = start + inserted.length
    selection.current = { start: landed, end: landed }
    if (inserted === ' ' && start === end) {
      editor.update(() => { $select(runs, start, start) }, { discrete: true })
      if (editor.dispatchCommand(KEY_SPACE_COMMAND, keyEvent(' ') as never)) { redraw(text.length - end); return }
    }
    editor.update(() => {
      const range = $select(runs, start, end)
      if (inserted === '') range.removeText()
      else if (inserted.includes('\n')) range.insertRawText(inserted)
      else range.insertText(inserted)
    }, { discrete: true })
    if (latest.current.text !== next) redraw(text.length - end)
  }
  /** Draw a document that differs from what was typed, with the caret at the end of the change: before the `after` characters that follow it. */
  const redraw = (after: number): void => {
    const next = read()
    latest.current = next
    setSnapshot({ ...next })
    const at = Math.max(0, next.text.length - after)
    selection.current = { start: at, end: at }
    setCaret({ start: at, end: at })
  }

  const attributes = { ...relevantAttributes(element.props), contenteditable: String(editable) }
  const nodeUnder = (parent: StyleNode): StyleNode => parent.child('div', typeof props.className === 'string' ? props.className : '', attributes, focused ? FOCUS : 0, undefined, undefined)
  const node = nodeUnder(around.element.node as StyleNode)
  const style = compute(node)
  element.nodeUnder = nodeUnder
  element.node = node
  element.drawn = [style]
  const { minHeight, maxHeight, ...box } = style.box
  return (
    <TextInput
      ref={(native) => { field.current = native; element.native = native as never; if (native !== null) owners.set(native, element) }}
      multiline
      disableFullscreenUI
      editable={editable && editor !== null}
      style={[style.text, { textAlignVertical: 'top' }, box, { minHeight: minHeight ?? style.text.lineHeight, maxHeight, maxWidth: measured === 0 ? undefined : '100%' }] as never}
      underlineColorAndroid="transparent"
      accessibilityLabel={typeof props['aria-label'] === 'string' ? props['aria-label'] : undefined}
      selection={caret}
      onChangeText={change}
      onSelectionChange={(event) => {
        const next = event.nativeEvent.selection
        if (editor === null || (selection.current.start === next.start && selection.current.end === next.end)) return
        selection.current = { ...next }
        const { runs, text } = latest.current
        if (next.end <= text.length) editor.update(() => { $select(runs, next.start, next.end) }, { discrete: true })
      }}
      onFocus={() => { document.activeElement = element; setFocused(true); dispatch(element, new DomEvent('focus', { bubbles: true })) }}
      onBlur={() => { if (document.activeElement === element) document.activeElement = document.body; setFocused(false); dispatch(element, new DomEvent('blur', { bubbles: true })) }}
    >
      {snapshot.runs.map((run, index) => run.kind === 'chip'
        ? <Text key={`${run.key}-${index}`} style={CHIP}>{run.text}</Text>
        : run.className === '' ? run.text : <Text key={`${run.key}-${index}`} style={compute(node.child('span', run.className, {}, 0, undefined, undefined)).text as never}>{run.text}</Text>)}
    </TextInput>
  )
}

const CHIP = { fontFamily: 'GoogleSansFlex-Medium' } as const

function keyEvent(key: string): DomEvent {
  return new DomEvent('keydown', { key, code: key, keyCode: 0, shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, isComposing: false })
}
