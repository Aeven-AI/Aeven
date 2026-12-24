/**
 * Formulas (`rehype-katex`). KaTeX lays a formula out as nested boxes that only a browser can place. This gives each
 * unbreakable part of it a box of the size KaTeX states, which text wraps around, and draws the part in there.
 */

import { loadAsync } from 'expo-font'
import katex from 'katex'
import { useSyncExternalStore, type ReactNode } from 'react'
import { ClipPath, Defs, G, Line, Path, Rect, Svg, Text } from 'react-native-svg'
import { compute } from '../dom/computed'
import type { DomElement } from '../dom/document'
import { natives } from '../dom/elements'
import type { StyleNode } from '../dom/sheet'
import { joinLines, layoutMath, type KatexNode, type Mark, type MathPart } from './math-layout'

interface HastNode { type: string; tagName?: string; value?: string; properties?: Record<string, unknown>; children?: HastNode[] }

/** KaTeX's faces; one is loaded when the first formula needs it. */
const FACES: Readonly<Record<string, number>> = {
  'KaTeX_AMS-Regular': require('../../../packages/client/hypermarkdown/node_modules/katex/dist/fonts/KaTeX_AMS-Regular.ttf') as number,
  'KaTeX_Caligraphic-Bold': require('../../../packages/client/hypermarkdown/node_modules/katex/dist/fonts/KaTeX_Caligraphic-Bold.ttf') as number,
  'KaTeX_Caligraphic-Regular': require('../../../packages/client/hypermarkdown/node_modules/katex/dist/fonts/KaTeX_Caligraphic-Regular.ttf') as number,
  'KaTeX_Fraktur-Bold': require('../../../packages/client/hypermarkdown/node_modules/katex/dist/fonts/KaTeX_Fraktur-Bold.ttf') as number,
  'KaTeX_Fraktur-Regular': require('../../../packages/client/hypermarkdown/node_modules/katex/dist/fonts/KaTeX_Fraktur-Regular.ttf') as number,
  'KaTeX_Main-Bold': require('../../../packages/client/hypermarkdown/node_modules/katex/dist/fonts/KaTeX_Main-Bold.ttf') as number,
  'KaTeX_Main-BoldItalic': require('../../../packages/client/hypermarkdown/node_modules/katex/dist/fonts/KaTeX_Main-BoldItalic.ttf') as number,
  'KaTeX_Main-Italic': require('../../../packages/client/hypermarkdown/node_modules/katex/dist/fonts/KaTeX_Main-Italic.ttf') as number,
  'KaTeX_Main-Regular': require('../../../packages/client/hypermarkdown/node_modules/katex/dist/fonts/KaTeX_Main-Regular.ttf') as number,
  'KaTeX_Math-BoldItalic': require('../../../packages/client/hypermarkdown/node_modules/katex/dist/fonts/KaTeX_Math-BoldItalic.ttf') as number,
  'KaTeX_Math-Italic': require('../../../packages/client/hypermarkdown/node_modules/katex/dist/fonts/KaTeX_Math-Italic.ttf') as number,
  'KaTeX_SansSerif-Bold': require('../../../packages/client/hypermarkdown/node_modules/katex/dist/fonts/KaTeX_SansSerif-Bold.ttf') as number,
  'KaTeX_SansSerif-Italic': require('../../../packages/client/hypermarkdown/node_modules/katex/dist/fonts/KaTeX_SansSerif-Italic.ttf') as number,
  'KaTeX_SansSerif-Regular': require('../../../packages/client/hypermarkdown/node_modules/katex/dist/fonts/KaTeX_SansSerif-Regular.ttf') as number,
  'KaTeX_Script-Regular': require('../../../packages/client/hypermarkdown/node_modules/katex/dist/fonts/KaTeX_Script-Regular.ttf') as number,
  'KaTeX_Size1-Regular': require('../../../packages/client/hypermarkdown/node_modules/katex/dist/fonts/KaTeX_Size1-Regular.ttf') as number,
  'KaTeX_Size2-Regular': require('../../../packages/client/hypermarkdown/node_modules/katex/dist/fonts/KaTeX_Size2-Regular.ttf') as number,
  'KaTeX_Size3-Regular': require('../../../packages/client/hypermarkdown/node_modules/katex/dist/fonts/KaTeX_Size3-Regular.ttf') as number,
  'KaTeX_Size4-Regular': require('../../../packages/client/hypermarkdown/node_modules/katex/dist/fonts/KaTeX_Size4-Regular.ttf') as number,
  'KaTeX_Typewriter-Regular': require('../../../packages/client/hypermarkdown/node_modules/katex/dist/fonts/KaTeX_Typewriter-Regular.ttf') as number,
}
const loaded = new Set<string>()
const loading = new Set<string>()
const waiting = new Set<() => void>()
const subscribe = (listener: () => void): (() => void) => { waiting.add(listener); return () => { waiting.delete(listener) } }

/** Whether the faces are there; asks for those that are not. */
function ready(faces: readonly string[]): boolean {
  const missing = faces.filter(face => !loaded.has(face))
  const wanted = missing.filter(face => !loading.has(face))
  if (wanted.length > 0) {
    for (const face of wanted) loading.add(face)
    const settle = (): void => { for (const face of wanted) loaded.add(face); for (const listener of [...waiting]) listener() }
    // A face that fails to load leaves the system's: the formula still reads.
    loadAsync(Object.fromEntries(wanted.map(face => [face, FACES[face] as number]))).then(settle, settle)
  }
  return missing.length === 0
}

interface Formula { readonly lay: (size: number) => readonly MathPart[]; readonly parts: readonly MathPart[]; readonly sizes: Map<number, readonly MathPart[]> }
const formulas = new Map<string, Formula>()
/** Formulas kept laid out: a reply is parsed again with every piece that arrives. */
const KEPT = 400
/** The size parts are measured at; their boxes state it in em. */
const EM = 100

function layoutOf(formula: Formula, size: number): readonly MathPart[] {
  let parts = formula.sizes.get(size)
  if (parts === undefined) formula.sizes.set(size, parts = formula.lay(size))
  return parts
}

/** Parse a formula, or give back the one parsed before. Throws KaTeX's error. */
function parse(key: string, tex: string, options: Record<string, unknown> & { readonly displayMode?: boolean }): Formula {
  let formula = formulas.get(key)
  if (formula === undefined) {
    const tree = (katex as unknown as { __renderToDomTree(tex: string, options: object): KatexNode }).__renderToDomTree(tex, options)
    const lay = (size: number): readonly MathPart[] => options.displayMode === true ? joinLines(layoutMath(tree, size)) : layoutMath(tree, size)
    formula = { lay, parts: lay(EM), sizes: new Map() }
    if (formulas.size >= KEPT) formulas.delete(formulas.keys().next().value as string)
    formulas.set(key, formula)
  }
  return formula
}

const em = (points: number): string => `${(points / EM).toFixed(4)}em`
const span = (className: string, children: HastNode[], properties: Record<string, unknown> = {}): HastNode => ({ type: 'element', tagName: 'span', properties: { className: className.split(' '), ...properties }, children })

/** The boxes of a formula in the flow of its text. */
function boxes(key: string, tex: string, display: boolean, options: Record<string, unknown> & { readonly displayMode?: boolean }): HastNode[] {
  let formula: Formula
  try { formula = parse(key, tex, options) } catch (error) {
    return [span('katex-error', [{ type: 'text', value: tex }], { style: `color:${(options as { errorColor?: string }).errorColor ?? '#cc0000'}`, title: String(error) })]
  }
  const drawn = formula.parts.map((part, index): HastNode => part.role === 'newline'
    ? { type: 'element', tagName: 'br', properties: {}, children: [] }
    : {
      type: 'element', tagName: 'avn-math', children: [],
      properties: {
        'data-formula': key, 'data-part': String(index), ...index === 0 ? { ariaLabel: tex } : { ariaHidden: 'true' },
        style: `display:inline-block;width:${em(part.width)};height:${em(part.height + part.depth)};vertical-align:${em(-part.depth)}${part.role === 'tag' ? ';position:absolute;right:0;bottom:0' : ''}`,
      },
    })
  const line = span('katex', drawn)
  return [display ? span('katex-display', [line]) : line]
}

const textOf = (node: HastNode): string => node.value ?? (node.children ?? []).map(textOf).join('')

/**
 * Replace the formulas `remark-math` marks with boxes the app draws.
 * @param settings - KaTeX's options.
 * @returns the tree transform.
 */
export default function rehypeKatex(settings: object = {}): (tree: HastNode) => void {
  const visit = (parent: HastNode): void => {
    parent.children = (parent.children ?? []).flatMap((node) => {
      const own = classesOf(node)
      const code = node.tagName === 'pre' ? node.children?.find(child => child.tagName === 'code' && classesOf(child).includes('language-math')) : undefined
      const display = code !== undefined || own.includes('math-display')
      if (!display && !own.includes('math-inline') && !own.includes('language-math')) { visit(node); return [node] }
      const tex = textOf(node)
      return boxes(`${display ? 'D' : 'I'}${tex}`, tex, display, { ...settings, displayMode: display, throwOnError: true, strict: 'ignore' })
    })
  }
  return visit
}
function classesOf(node: HastNode): readonly string[] {
  const value = node.properties?.['className']
  return Array.isArray(value) ? value as string[] : typeof value === 'string' ? value.split(' ') : []
}

function draw(mark: Mark, index: number, ink: string): ReactNode {
  const color = mark.color ?? ink
  switch (mark.kind) {
    case 'text': return <Text key={index} x={mark.x} y={mark.y} fontSize={mark.size} fill={color} {...mark.font === '' ? {} : { fontFamily: mark.font }}>{mark.text}</Text>
    case 'rect': return <Rect key={index} x={mark.x} y={mark.y} width={mark.width} height={mark.height} fill={color} />
    case 'line': return <Line key={index} x1={mark.x1} y1={mark.y1} x2={mark.x2} y2={mark.y2} stroke={color} strokeWidth={mark.stroke} />
    case 'path': return (
      <G key={index} clipPath={`url(#m${index})`}>
        <Defs><ClipPath id={`m${index}`}><Rect x={mark.x} y={mark.y} width={mark.width} height={mark.height} /></ClipPath></Defs>
        <Path d={mark.d} fill={color} transform={[mark.scaleX, 0, 0, mark.scaleY, mark.x + mark.dx, mark.y + mark.dy]} />
      </G>
    )
  }
}

/** One part of a formula. Letters lean out of the box their metrics state, so the picture reaches past it. */
function Part({ element }: { element: DomElement }): ReactNode {
  const formula = formulas.get(element.getAttribute('data-formula') ?? '')
  const style = compute(element.node as StyleNode)
  const part = formula === undefined ? undefined : layoutOf(formula, style.fontSize)[Number(element.getAttribute('data-part'))]
  const faces = part === undefined ? [] : [...new Set(part.marks.flatMap(mark => mark.kind === 'text' && mark.font !== '' ? [mark.font] : []))]
  const shown = useSyncExternalStore(subscribe, () => ready(faces))
  if (part === undefined || !shown) return null
  const reach = style.fontSize * 0.4
  const width = part.width + reach * 2
  const height = part.height + part.depth + reach * 2
  const ink = String(style.text.color ?? '#000')
  return (
    <Svg style={{ position: 'absolute', left: -reach, top: -reach }} width={width} height={height} viewBox={`${-reach} ${-part.height - reach} ${width} ${height}`}>
      {part.marks.map((mark, index) => draw(mark, index, ink))}
    </Svg>
  )
}
natives.set('avn-math', Part)
