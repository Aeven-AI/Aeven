/**
 * The lines of a source file as native views. Only those near the reader are mounted; the one the reader types in is a
 * field, the others are plain text. The margin stays at the left edge while long lines scroll under it, moved by the
 * system's own scroll and not by JavaScript.
 */

import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentRef, type ReactNode, type RefObject } from 'react'
import { Animated, findNodeHandle, PanResponder, Platform, PlatformColor, StyleSheet, Text, TextInput, View, VirtualizedList, type GestureResponderEvent, type NativeScrollEvent, type NativeSyntheticEvent, type ViewStyle } from 'react-native'
import type { HeldMark } from '@aeven/client-ui-sidebar-files/src/client/change-marks.ts'
import { compute, type Computed } from '../dom/computed'
import type { DomElement } from '../dom/document'
import { codeField } from '../../modules/motion'
import { natives, SurroundingsContext, useStyleVersion } from '../dom/elements'
import type { StyleNode } from '../dom/sheet'
import { TAB, TONES, untabbed, type CodeSource, type Run } from './code-source'

/** What the pane hands the view, as properties of its element. */
export interface CodeLinesProps {
  readonly source: CodeSource
  readonly numberOf: ((line: number) => string) | undefined
  readonly numbered: boolean
  readonly wrapped: boolean
  readonly clipped: ReadonlySet<number>
  readonly review: (mark: HeldMark) => ReactNode
  /** Told whether text lies past the left and the right edge, and how wide the margin is. */
  readonly onEdges: (left: boolean, right: boolean, gutter: number) => void
}

/** A letter's width as a share of the type size; the code face has one width for all. Measured once. */
let letterShare: number | undefined
const RULER = 'm'.repeat(100)

interface Look {
  readonly line: Computed
  readonly gutter: Computed
  readonly number: Computed
  readonly tail: object
  readonly tones: readonly object[]
  readonly selection: object
  readonly bars: Readonly<Record<HeldMark['kind'], object>>
  readonly tints: Readonly<Record<HeldMark['kind'], object>>
  readonly top: number
  readonly bottom: number
}
const KINDS = ['added', 'changed', 'removed'] as const
const looks = new WeakMap<StyleNode, Look>()
/** The CSS of the editor's parts, read once for each theme. */
function lookOf(element: DomElement): Look {
  const node = element.node as StyleNode
  const known = looks.get(node)
  if (known !== undefined) return known
  const part = (tag: string, name: string, attributes = {}, inline?: Readonly<Record<string, string>>): Computed => compute(node.child(tag, name, attributes, 0, undefined, inline))
  const each = (name: string): Record<HeldMark['kind'], object> => Object.fromEntries(KINDS.map(kind => [kind, part('span', name, { 'data-kind': kind }).box])) as Record<HeldMark['kind'], object>
  const content = part('div', 'cm-content').box
  const look: Look = {
    line: part('div', 'cm-line'), gutter: part('div', 'cm-gutters'), number: part('div', 'cm-gutterElement'), tail: { color: part('span', 'cm-clipped').text.color },
    tones: TONES.map((style) => {
      const { color, fontFamily, fontStyle } = part('span', '', {}, style).text
      return { color, fontFamily, fontStyle }
    }),
    selection: { backgroundColor: part('span', 'cm-selectionBackground').box.backgroundColor },
    bars: each('cm-changeBar'), tints: each('cm-changedLine'), top: Number(content.paddingTop ?? 0), bottom: Number(content.paddingBottom ?? 0),
  }
  looks.set(node, look)
  return look
}

/** Text whose long press is taken does not count its release as a tap. */
const noop = (): void => {}
const FILL = { flex: 1 } as const
const BESIDE = { position: 'absolute', left: 0, top: 0, bottom: 0, flexDirection: 'row' } as const
const MARGIN = { width: 10 } as const

const painted = (runs: readonly Run[], look: Look): ReactNode[] => runs.map((run, index) => run.tone === undefined && !run.selected
  ? run.text
  : <Text key={String(index)} style={[run.tone === undefined ? undefined : look.tones[run.tone], run.selected ? look.selection : undefined] as never}>{run.text}</Text>)

interface LineProps {
  readonly source: CodeSource
  readonly id: number
  /** What the line looks like now; equal means nothing to draw again. */
  readonly state: string
  readonly look: Look
  readonly label: string | undefined
  readonly mark: HeldMark | undefined
  readonly typing: boolean
  readonly tailed: boolean
  readonly wrapped: boolean
  readonly letter: number
  readonly gutter: number
  readonly slide: Animated.Value
  readonly review: ReactNode
  readonly onFocused: (id: number, focused: boolean) => void
}
const Line = memo(function Line({ source, id, look, label, mark, typing, tailed, wrapped, letter, gutter, slide, review, onFocused }: LineProps): ReactNode {
  const rows = useRef<readonly string[]>([])
  const height = Number(look.line.text.lineHeight)
  const place = ({ nativeEvent: { locationX, locationY } }: GestureResponderEvent): number => {
    const row = wrapped ? Math.min(Math.max(Math.floor(locationY / height), 0), Math.max(rows.current.length - 1, 0)) : 0
    const before = rows.current.slice(0, row).reduce((sum, text) => sum + text.length, 0)
    return source.place(source.lineOf(id), before + Math.max(0, Math.round((locationX - gutter) / letter)))
  }
  const text = [look.line.text, FILL, { paddingLeft: gutter, paddingRight: look.line.box.paddingRight }] as never
  return (
    <>
      <View style={[{ flexDirection: 'row' }, wrapped ? undefined : { height }, source.review?.mark === mark && mark !== undefined && mark.kind !== 'removed' ? look.tints[mark.kind] : undefined] as never}>
        {typing
          ? <Field source={source} id={id} look={look} style={text} onFocused={onFocused} />
          : (
              <Text style={text} suppressHighlighting numberOfLines={wrapped ? 0 : 1} ellipsizeMode="clip"
                onTextLayout={wrapped ? ({ nativeEvent: { lines } }) => { rows.current = lines.map(entry => entry.text) } : undefined}
                onPressIn={(event) => { source.touched = place(event) }} onPress={(event) => { source.edit(place(event)) }} onLongPress={noop}>
                {painted(source.runs(source.lineOf(id)), look)}
                {tailed ? <Text style={look.tail as never}>…</Text> : null}
              </Text>
            )}
        <Animated.View style={[BESIDE, { width: gutter, backgroundColor: look.gutter.box.backgroundColor, paddingLeft: look.gutter.box.paddingLeft, transform: [{ translateX: slide }] }] as never} pointerEvents={mark === undefined ? 'none' : 'auto'}>
          {label === undefined ? null : <Text style={[look.line.text, look.number.text, { flex: 1 }] as never}>{label}</Text>}
          <View style={MARGIN} onTouchEnd={mark === undefined ? undefined : () => { source.toggle(mark) }}>{mark === undefined ? null : <View style={look.bars[mark.kind] as never} />}</View>
        </Animated.View>
      </View>
      {review}
    </>
  )
}, (a, b) => a.state === b.state && a.look === b.look && a.letter === b.letter && a.gutter === b.gutter && a.wrapped === b.wrapped && a.review === b.review)

/** The line under the caret. */
function Field({ source, id, look, style, onFocused }: Pick<LineProps, 'source' | 'id' | 'look' | 'onFocused'> & { readonly style: never }): ReactNode {
  const input = useRef<ComponentRef<typeof TextInput>>(null)
  const at = useRef({ start: 0, end: 0 })
  useEffect(() => () => { onFocused(id, false) }, [onFocused, id])
  useEffect(() => {
    const tag = findNodeHandle(input.current)
    if (typeof tag === 'number') codeField(tag, TAB)
  }, [])
  // Commands overtake the views and the text drawn with them, and Android refuses the keyboard to a field without a
  // size, so both wait for the next frame.
  useEffect(() => {
    if (source.active?.line !== source.lineOf(id)) return
    const { caret } = source.active
    const frame = requestAnimationFrame(() => { input.current?.setSelection(caret, caret); input.current?.focus() })
    return () => { cancelAnimationFrame(frame) }
  }, [source.moves]) // eslint-disable-line react-hooks/exhaustive-deps -- each time the caret is put somewhere
  return (
    <TextInput
      ref={input} multiline scrollEnabled={false} autoCorrect={false} autoCapitalize="none" spellCheck={false} disableFullscreenUI underlineColorAndroid="transparent"
      style={[{ padding: 0, margin: 0, textAlignVertical: 'top', includeFontPadding: false }, style] as never}
      cursorColor={look.line.text.color} selectionHandleColor={look.line.text.color}
      onChangeText={(next) => { source.typed(id, next) }}
      onKeyPress={({ nativeEvent: { key } }) => { if (key === 'Backspace' && at.current.start === 0 && at.current.end === 0) source.join(id) }}
      onSelectionChange={({ nativeEvent: { selection } }) => {
        at.current = selection
        const line = source.lineOf(id)
        if (source.active?.line !== line) return
        const { from, to } = source.state.doc.line(line)
        const [anchor, head] = [Math.min(from + selection.start, to), Math.min(from + selection.end, to)]
        const { main } = source.state.selection
        // Said again after each letter, it would make every letter an undo step of its own.
        if (anchor !== main.anchor || head !== main.head) source.state = source.state.update({ selection: { anchor, head } }).state
      }}
      onFocus={() => { onFocused(id, true) }}
      onBlur={() => { onFocused(id, false); source.leave(id) }}
    >
      {painted(source.runs(source.lineOf(id), true), look)}
    </TextInput>
  )
}

/** The list of lines, whose scrolling the system reports to the views that follow it. */
const Rows = Animated.createAnimatedComponent(VirtualizedList as never) as unknown as typeof VirtualizedList
/** What the lines show of the text: how far they are scrolled and how large the window is. */
interface Window { top: number; left: number; height: number; width: number }
/** How near an edge a dragged handle scrolls the text, in points. */
const EDGE = 36
/** A handle's side: the system's own handle is 22 points on Android; on iOS a dot of 10 on a line 2 wide. */
const ANDROID = Platform.OS === 'android'
const GRIP = 22
const DOT = 10
const REACH = 44

interface HandlesProps {
  readonly source: CodeSource
  readonly look: Look
  readonly letter: number
  readonly gutter: number
  readonly slide: Animated.Value
  readonly lift: Animated.Value
  readonly view: RefObject<Window>
  /** Scroll the lines by this much, as far as they go. */
  readonly scroll: (down: number, right: number) => void
}
/**
 * The two ends of a selection that spans lines, each with a handle to drag. The system draws handles only inside one
 * field, and only the line being typed is one. They follow both scroll directions without JavaScript.
 */
function Handles({ source, look, letter, gutter, slide, lift, view, scroll }: HandlesProps): ReactNode {
  const box = useRef<ComponentRef<typeof View>>(null)
  const height = Number(look.line.text.lineHeight)
  const { doc, selection: { main } } = source.state
  const spot = (at: number): { readonly x: number; readonly y: number } => {
    const line = doc.lineAt(at)
    return { x: gutter + untabbed(line.text.slice(0, at - line.from)).length * letter, y: look.top + line.number * height }
  }
  const live = useRef({ spot, height, letter, gutter, top: look.top, scroll })
  live.current = { spot, height, letter, gutter, top: look.top, scroll }
  /** The drag: the end that stays, the finger, the window's place on the screen and how far the finger is off the text. */
  const drag = useRef<{ fixed: number; x: number; y: number; left: number; top: number; dx: number; dy: number; frame: number }>(undefined)
  const grips = useMemo(() => {
    const put = (): void => {
      const held = drag.current
      if (held === undefined) return
      const now = live.current
      const line = Math.min(Math.max(Math.floor((held.y - held.top + held.dy + view.current.top - now.top) / now.height) + 1, 1), source.state.doc.lines)
      const head = source.place(line, Math.max(0, Math.round((held.x - held.left + held.dx + view.current.left - now.gutter) / now.letter)))
      if (head !== held.fixed && head !== source.state.selection.main.head) source.stretch(held.fixed, head)
    }
    const step = (): void => {
      const held = drag.current
      if (held === undefined) return
      const now = live.current
      const [x, y] = [held.x - held.left, held.y - held.top]
      const down = y < EDGE ? -1 : y > view.current.height - EDGE ? 1 : 0
      const right = x < now.gutter + EDGE ? -1 : x > view.current.width - EDGE ? 1 : 0
      if (down !== 0 || right !== 0) { now.scroll(down * now.height / 2, right * now.letter); put() }
      held.frame = requestAnimationFrame(step)
    }
    const end = (): void => {
      if (drag.current !== undefined) cancelAnimationFrame(drag.current.frame)
      drag.current = undefined
    }
    const grip = (which: 'from' | 'to'): ReturnType<typeof PanResponder.create> => PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: ({ nativeEvent: { pageX, pageY } }) => {
        const { from, to } = source.state.selection.main
        const own = live.current.spot(which === 'from' ? from : to)
        box.current?.measureInWindow((left: number, top: number) => {
          // The finger holds the handle, which hangs under the text; the place meant is the middle of the line above.
          const [dx, dy] = [own.x - view.current.left - (pageX - left), own.y - live.current.height / 2 - view.current.top - (pageY - top)]
          drag.current = { fixed: which === 'from' ? to : from, x: pageX, y: pageY, left, top, dx, dy, frame: requestAnimationFrame(step) }
        })
      },
      onPanResponderMove: ({ nativeEvent: { pageX, pageY } }) => {
        if (drag.current === undefined) return
        drag.current.x = pageX
        drag.current.y = pageY
        put()
      },
      onPanResponderRelease: end,
      onPanResponderTerminate: end,
    })
    return { from: grip('from'), to: grip('to') }
  }, [source, view])
  useEffect(() => () => { if (drag.current !== undefined) cancelAnimationFrame(drag.current.frame) }, [])
  const color = ANDROID ? look.line.text.color : PlatformColor('systemBlue')
  return (
    <View ref={box} style={[StyleSheet.absoluteFill, { overflow: 'hidden' }]} pointerEvents="box-none" collapsable={false}>
      {(['from', 'to'] as const).map((which) => {
        const { x, y } = spot(main[which])
        const first = which === 'from'
        // The view a finger takes is wider than what is drawn, as the system's own handles are.
        const reach = ANDROID
          ? { left: first ? -(GRIP + REACH) / 2 : -(REACH - GRIP) / 2, top: -(REACH - GRIP) / 2, width: REACH, height: REACH }
          : { left: -REACH / 2, top: -height - (REACH - height) / 2 - (first ? DOT / 2 : -DOT / 2), width: REACH, height: REACH }
        return (
          <Animated.View key={which} {...grips[which].panHandlers} style={[{ position: 'absolute', alignItems: 'center', justifyContent: 'center' }, reach, { transform: [{ translateX: Animated.subtract(x, slide) }, { translateY: Animated.subtract(y, lift) }] }] as never}>
            {ANDROID
              ? <View style={[{ width: GRIP, height: GRIP, borderRadius: GRIP / 2, backgroundColor: color }, first ? { borderTopRightRadius: 0 } : { borderTopLeftRadius: 0 }] as never} />
              : (
                  <View style={{ alignItems: 'center', flexDirection: first ? 'column' : 'column-reverse' }}>
                    <View style={{ width: DOT, height: DOT, borderRadius: DOT / 2, backgroundColor: color } as never} />
                    <View style={{ width: 2, height, backgroundColor: color } as never} />
                  </View>
                )}
          </Animated.View>
        )
      })}
    </View>
  )
}

function Lines({ element }: { readonly element: DomElement }): ReactNode {
  const { source, numberOf, numbered, wrapped, clipped, review, onEdges } = element.props as unknown as CodeLinesProps
  useStyleVersion()
  useSyncExternalStore(source.subscribe, () => source.version)
  const look = lookOf(element)
  const [share, setShare] = useState(letterShare)
  const [slide] = useState(() => new Animated.Value(0))
  const [lift] = useState(() => new Animated.Value(0))
  const scrolled = useRef<(event: NativeSyntheticEvent<NativeScrollEvent>) => void>(() => {})
  const lifted = useMemo(() => Animated.event([{ nativeEvent: { contentOffset: { y: lift } } }], { useNativeDriver: true, listener: (event: NativeSyntheticEvent<NativeScrollEvent>) => { scrolled.current(event) } }), [lift])
  const slid = useRef<(event: NativeSyntheticEvent<NativeScrollEvent>) => void>(() => {})
  const sideslip = useMemo(() => Animated.event([{ nativeEvent: { contentOffset: { x: slide } } }], { useNativeDriver: true, listener: (event: NativeSyntheticEvent<NativeScrollEvent>) => { slid.current(event) } }), [slide])
  const list = useRef<InstanceType<typeof VirtualizedList>>(null)
  const sideways = useRef<ComponentRef<typeof Animated.ScrollView>>(null)
  const view = useRef<Window>({ top: 0, left: 0, height: 0, width: 0 })
  // A field the caret leaves stays until the next one has the keyboard, which would otherwise close and open again.
  const [focused, setFocused] = useState<number>()
  const onFocused = useCallback((id: number, on: boolean): void => { setFocused(now => on ? id : now === id ? undefined : now) }, [])
  const { doc } = source.state
  const letter = Number(look.line.text.fontSize) * (share ?? 0.6)
  const height = Number(look.line.text.lineHeight)
  const labels = numberOf ?? String
  const inset = Number(look.gutter.box.paddingLeft ?? 0)
  const gutter = inset + 10 + (numbered ? Math.max(2, labels(doc.lines).length) * letter + 6 : 0)
  const longest = useLongest(source, wrapped)
  const { active, review: open } = source

  // The keyboard takes room from the list; the line it is for stays in sight.
  const reveal = (): void => {
    if (source.active === undefined || view.current.height === 0) return
    const top = look.top + (source.active.line - 1) * height
    if (!wrapped && top >= view.current.top && top + height * 2 <= view.current.top + view.current.height) return
    list.current?.scrollToIndex({ index: source.active.line - 1, viewPosition: 0.5, animated: false })
  }
  useEffect(reveal, [active?.line]) // eslint-disable-line react-hooks/exhaustive-deps -- when the caret changes lines
  useLayoutEffect(() => { source.colour(80) }, [source])

  if (share === undefined) {
    return <Text style={[look.line.text, { position: 'absolute', opacity: 0, width: 10_000 }] as never} onTextLayout={({ nativeEvent: { lines } }) => { letterShare = (lines[0]?.width ?? 60) / RULER.length / Number(look.line.text.fontSize); setShare(letterShare) }}>{RULER}</Text>
  }
  scrolled.current = ({ nativeEvent: { contentOffset, layoutMeasurement } }) => { view.current.top = contentOffset.y; source.colour(Math.ceil((contentOffset.y + layoutMeasurement.height * 2) / height)) }
  // A selection over lines that are all as high and as wide as the letters say; wrapped lines and an open change are not.
  const picking = active === undefined && !source.state.selection.main.empty && !wrapped && open === undefined
  const rows = (
    <Rows
      ref={list}
      data={doc} extraData={`${String(source.version)} ${String(focused)}`}
      getItemCount={() => doc.lines} getItem={(_, index) => index + 1} keyExtractor={line => String(source.ids[line - 1])}
      {...wrapped || open !== undefined ? {} : { getItemLayout: (_: unknown, index: number) => ({ length: height, offset: look.top + index * height, index }) }}
      renderItem={({ item: line }: { readonly item: number }) => {
        const mark = source.markOn(line)
        const id = source.ids[line - 1]!
        const typing = active !== undefined && (active.line === line || focused === id)
        const label = numbered ? labels(line) : undefined
        const { main } = source.state.selection
        const { from, to, text } = doc.line(line)
        const picked = active === undefined && !main.empty && main.to > from && main.from <= to ? `${String(main.from - from)}-${String(main.to - from)}` : ''
        return (
          <Line source={source} id={id} look={look} label={label} mark={mark} typing={typing} tailed={clipped.has(line)} wrapped={wrapped} letter={letter} gutter={gutter} slide={slide}
            onFocused={onFocused} state={`${typing ? `T${String(source.moves)}` : ''}${label ?? ''}|${picked}|${mark === undefined ? '' : `${String(mark.id)}${mark.kind}${open?.mark.id === mark.id ? 'o' : ''}`}|${String(source.colours)}|${text}`}
            review={open?.line === line ? <SurroundingsContext value={{ element, inText: false }}>{review(open.mark)}</SurroundingsContext> : null} />
        )
      }}
      ListHeaderComponent={<View style={{ height: look.top }} />}
      ListFooterComponent={<View style={{ height: look.bottom }} />}
      initialNumToRender={45} maxToRenderPerBatch={40} updateCellsBatchingPeriod={16} windowSize={7} removeClippedSubviews={false}
      keyboardShouldPersistTaps="always" showsVerticalScrollIndicator={false} overScrollMode="never" nestedScrollEnabled scrollEventThrottle={picking ? 16 : 64}
      onScroll={lifted}
      onLayout={({ nativeEvent: { layout } }) => { const shrunk = layout.height < view.current.height; view.current.height = layout.height; if (shrunk) reveal() }}
      onScrollToIndexFailed={() => {}}
      style={FILL}
    />
  )
  if (wrapped) return rows
  const across = gutter + longest * letter + Number(look.line.box.paddingRight ?? 0)
  slid.current = ({ nativeEvent: { contentOffset: { x }, layoutMeasurement } }) => { view.current.left = x; onEdges(x > 0, x + layoutMeasurement.width < across - 1, gutter) }
  const width: ViewStyle = { minWidth: '100%', width: across }
  const scroll = (down: number, right: number): void => {
    const top = Math.min(Math.max(view.current.top + down, 0), Math.max(0, look.top + doc.lines * height + look.bottom - view.current.height))
    const left = Math.min(Math.max(view.current.left + right, 0), Math.max(0, across - view.current.width))
    if (top !== view.current.top) { view.current.top = top; list.current?.scrollToOffset({ offset: top, animated: false }) }
    if (left !== view.current.left) { view.current.left = left; sideways.current?.scrollTo({ x: left, animated: false }) }
  }
  return (
    <View style={FILL}>
    <Animated.ScrollView ref={sideways} horizontal showsHorizontalScrollIndicator={false} overScrollMode="never" keyboardShouldPersistTaps="always" style={FILL} contentContainerStyle={width} nestedScrollEnabled
      scrollEventThrottle={16} onScroll={sideslip}
      onLayout={({ nativeEvent: { layout } }) => { view.current.width = layout.width; onEdges(false, layout.width < across - 1, gutter) }}>
      {rows}
    </Animated.ScrollView>
    {picking ? <Handles source={source} look={look} letter={letter} gutter={gutter} slide={slide} lift={lift} view={view} scroll={scroll} /> : null}
    </View>
  )
}

/** The longest line, in characters, which is how far the text scrolls sideways. */
function useLongest(source: CodeSource, wrapped: boolean): number {
  const known = useRef<{ readonly doc: unknown; readonly longest: number }>(undefined)
  if (wrapped) return 0
  const { doc } = source.state
  if (known.current !== undefined && known.current.doc === doc) return known.current.longest
  let longest = 0
  for (const line of doc.iterLines()) if (line.length > longest || line.includes('\t')) longest = Math.max(longest, untabbed(line).length)
  known.current = { doc, longest }
  return longest
}

natives.set('avn-code', Lines)
