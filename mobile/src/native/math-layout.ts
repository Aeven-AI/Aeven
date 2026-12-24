/**
 * Places what KaTeX lays out. KaTeX states every box's height, depth and shift in em and leaves only widths to the
 * page; this adds the widths up from its own glyph metrics, by the rules of `katex.css`.
 */

import metrics from '../../../packages/client/hypermarkdown/node_modules/katex/src/fontMetricsData'

/** A node of `katex.__renderToDomTree`. */
export interface KatexNode {
  readonly children?: readonly KatexNode[]
  readonly classes?: readonly string[]
  readonly style?: Readonly<Record<string, string | undefined>>
  readonly attributes?: Readonly<Record<string, string>>
  readonly text?: string
  readonly width?: number
  readonly italic?: number
  readonly height?: number
  readonly depth?: number
  /** Of a path: its data, or the name `toNode` reads it by. */
  readonly pathName?: string
  readonly alternate?: string
  toMarkup?(): string
}

/** Something to draw, in points, from the left end of the baseline; y grows downwards. */
export type Mark =
  | { readonly kind: 'text'; readonly x: number; readonly y: number; readonly text: string; readonly font: string; readonly size: number; readonly color: string | undefined }
  | { readonly kind: 'rect'; readonly x: number; readonly y: number; readonly width: number; readonly height: number; readonly color: string | undefined }
  | { readonly kind: 'line'; readonly x1: number; readonly y1: number; readonly x2: number; readonly y2: number; readonly stroke: number; readonly color: string | undefined }
  | {
    readonly kind: 'path'; readonly d: string; readonly color: string | undefined
    /** The window the path is seen through, and how its own units map onto the page. */
    readonly x: number; readonly y: number; readonly width: number; readonly height: number; readonly dx: number; readonly dy: number; readonly scaleX: number; readonly scaleY: number
  }

interface Box { readonly width: number; readonly marks: readonly Mark[] }
interface Context {
  readonly size: number
  readonly face: string
  readonly bold: boolean
  readonly italic: boolean
  readonly color: string | undefined
  readonly align: 'left' | 'center' | 'right'
  /** Width of the box a `width: 100%` fills; undefined while that width is being worked out. */
  readonly room: number | undefined
}

/** KaTeX's font sizes 1 to 11, as shares of the normal one. */
const SIZES = [0.5, 0.6, 0.7, 0.8, 0.9, 1, 1.2, 1.44, 1.728, 2.074, 2.488]
const FACES: Readonly<Record<string, string>> = {
  textrm: 'Main', textsf: 'SansSerif', texttt: 'Typewriter', mathnormal: 'Math', mathit: 'Main', mathbf: 'Main', boldsymbol: 'Math', amsrm: 'AMS', mathbb: 'AMS', textbb: 'AMS',
  mathcal: 'Caligraphic', mathfrak: 'Fraktur', textfrak: 'Fraktur', mathboldfrak: 'Fraktur', textboldfrak: 'Fraktur', mathtt: 'Typewriter', mathscr: 'Script', textscr: 'Script',
  mathsf: 'SansSerif', textsf2: 'SansSerif', mathboldsf: 'SansSerif', textboldsf: 'SansSerif', mathsfit: 'SansSerif', mathitsf: 'SansSerif', textitsf: 'SansSerif', mainrm: 'Main',
  'small-op': 'Size1', 'large-op': 'Size2', 'delim-size1': 'Size1', 'delim-size4': 'Size4',
}
const BOLD = new Set(['textbf', 'mathbf', 'boldsymbol', 'mathboldfrak', 'textboldfrak', 'mathboldsf', 'textboldsf'])
const ITALIC = new Set(['textit', 'mathnormal', 'mathit', 'boldsymbol', 'mathsfit', 'mathitsf', 'textitsf'])
const UPRIGHT = new Set(['mathrm', 'mainrm'])
/** Chinese, Japanese and Korean: KaTeX states a Latin letter's metrics for them, and its fonts lack them. */
const WIDE = /[\u1100-\u11ff\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uffef]/u
/** Padding on both sides, in em. */
const PADS: Readonly<Record<string, readonly [number, number]>> = {
  'x-arrow-pad': [0.5, 0.5], 'cd-arrow-pad': [0.27778, 0.55556], boxpad: [0.3, 0.3], 'cancel-pad': [0.2, 0.2], anglpad: [0.03889, 0.03889],
}
/** Parts that share the width of a stretched arrow or brace: where they start, how wide they are. */
const PARTS: Readonly<Record<string, readonly [number, number]>> = {
  'halfarrow-left': [0, 0.502], 'halfarrow-right': [0.498, 0.502], 'brace-left': [0, 0.251], 'brace-center': [0.25, 0.5], 'brace-right': [0.749, 0.251],
}
/** The cuts each face ships. */
const CUTS: Readonly<Record<string, readonly string[]>> = {
  AMS: ['Regular'], Caligraphic: ['Regular', 'Bold'], Fraktur: ['Regular', 'Bold'], Main: ['Regular', 'Bold', 'Italic', 'BoldItalic'], Math: ['Italic', 'BoldItalic'],
  SansSerif: ['Regular', 'Bold', 'Italic'], Script: ['Regular'], Size1: ['Regular'], Size2: ['Regular'], Size3: ['Regular'], Size4: ['Regular'], Typewriter: ['Regular'],
}

const shift = (marks: readonly Mark[], x: number, y: number): Mark[] => marks.map(mark => mark.kind === 'line'
  ? { ...mark, x1: mark.x1 + x, x2: mark.x2 + x, y1: mark.y1 + y, y2: mark.y2 + y }
  : { ...mark, x: mark.x + x, y: mark.y + y })

function fontOf({ face, bold, italic }: Context): string {
  const cuts = CUTS[face] ?? ['Regular']
  const wanted = `${bold ? 'Bold' : ''}${italic ? 'Italic' : ''}` || 'Regular'
  const cut = [wanted, bold ? 'Bold' : '', italic ? 'Italic' : '', 'Regular'].find(name => cuts.includes(name)) ?? cuts[0] as string
  return `KaTeX_${face}-${cut}`
}

/** A letter's advance in em: the fifth number KaTeX states of it. */
function widthOf(font: string, letter: string): number | undefined {
  return (metrics as Readonly<Record<string, Readonly<Record<string, readonly number[]>> | undefined>>)[font.replace('KaTeX_', '')]?.[letter === '\u00a0' ? 32 : letter.codePointAt(0) ?? 0]?.[4]
}

/** A CSS length in points: em of the box's own size, px, or a share of the room. */
function measure(value: string | undefined, { size, room }: Context): number {
  if (value === undefined) return 0
  const amount = Number.parseFloat(value)
  if (!Number.isFinite(amount)) return 0
  return value.endsWith('px') ? amount : value.endsWith('%') ? (room ?? 0) * amount / 100 : amount * size
}

function inside(node: KatexNode, around: Context): Context {
  let { size, face, bold, italic, align } = around
  const classes = node.classes ?? []
  let from = 0
  let to = 0
  for (const name of classes) {
    face = FACES[name] ?? face
    if (BOLD.has(name)) bold = true
    if (ITALIC.has(name)) italic = true
    else if (UPRIGHT.has(name)) italic = false
    const reset = /^reset-size(\d+)$/u.exec(name)
    const next = /^size(\d+)$/u.exec(name)
    if (reset !== null) from = Number(reset[1])
    if (next !== null) to = Number(next[1])
    if (name === 'msupsub' || name === 'svg-align' || name === 'col-align-l' || name === 'cd-label-left') align = 'left'
    else if (name === 'mfrac' || name === 'op-limits' || name === 'katex-accent' || name === 'x-arrow' || name === 'mover' || name === 'munder' || name === 'col-align-c') align = 'center'
    else if (name === 'col-align-r' || name === 'cd-label-right') align = 'right'
  }
  if (classes.includes('delimsizing') && to > 0) face = `Size${to}`
  else if (from > 0 && to > 0) size *= (SIZES[to - 1] ?? 1) / (SIZES[from - 1] ?? 1)
  return { ...around, size, face, bold, italic, align, color: node.style?.['color'] ?? around.color }
}

/** The shapes of one stretched `<svg>`, in a window `width` by `height` whose top left corner is given. */
function drawing(node: KatexNode, x: number, y: number, width: number, height: number, color: string | undefined): Mark[] {
  const attributes = node.attributes ?? {}
  const [, , boxWidth = 0, boxHeight = 0] = (attributes['viewBox'] ?? '').split(/\s+/u).map(Number)
  const fit = attributes['preserveAspectRatio'] ?? ''
  return (node.children ?? []).flatMap((child): Mark[] => {
    const own = child.attributes
    if (own !== undefined && 'x1' in own) {
      const at = (value: string | undefined, whole: number): number => Number.parseFloat(value ?? '0') * (value?.endsWith('%') === true ? whole / 100 : 1)
      const stroke = Number.parseFloat(own['stroke-width'] ?? '0.046') * 16
      return [{ kind: 'line', x1: x + at(own['x1'], width), x2: x + at(own['x2'], width), y1: y + at(own['y1'], height), y2: y + at(own['y2'], height), stroke, color }]
    }
    const d = child.alternate ?? / d="([^"]+)"/u.exec(child.toMarkup?.() ?? '')?.[1]
    if (d === undefined || boxWidth === 0 || boxHeight === 0) return []
    const across = width / boxWidth
    const down = height / boxHeight
    const even = fit.endsWith('slice') ? Math.max(across, down) : Math.min(across, down)
    const [scaleX, scaleY] = fit === 'none' ? [across, down] : [even, even]
    const spare = width - boxWidth * scaleX
    return [{ kind: 'path', d, color, x, y, width, height, dx: fit.startsWith('xMax') ? spare : fit.startsWith('xMid') ? spare / 2 : 0, dy: 0, scaleX, scaleY }]
  })
}

/** Boxes stacked on one baseline, each shifted by its `top`: KaTeX's fractions, scripts, limits, roots and tables. */
function stack(node: KatexNode, context: Context): Box {
  const list = node.children?.[0]?.children?.find(child => child.classes?.includes('vlist') === true)
  const items = (list?.children ?? []).filter(item => (item.children?.length ?? 0) > 0)
  const place = (room: number | undefined): { width: number; boxes: { box: Box; left: number; right: number; y: number; align: Context['align'] }[] } => {
    const boxes = items.map((item) => {
      const within = { ...inside(item, context), room }
      const strut = item.children?.find(child => child.classes?.includes('pstrut') === true)
      const box = row((item.children ?? []).filter(child => child !== strut), within)
      return { box, left: measure(item.style?.['marginLeft'], within), right: measure(item.style?.['marginRight'], within), y: measure(item.style?.['top'], within) + measure(strut?.style?.['height'], within), align: within.align }
    })
    return { width: Math.max(0, ...boxes.map(({ box, left, right }) => box.width + left + right)), boxes }
  }
  // What fills the stack's width can only be drawn once the rest has set it.
  const { width } = place(undefined)
  return {
    width,
    marks: place(width).boxes.flatMap(({ box, left, right, y, align }) => {
      const spare = width - box.width - left - right
      return shift(box.marks, left + (align === 'center' ? spare / 2 : align === 'right' ? spare : 0), y)
    }),
  }
}

/** Boxes beside each other on one baseline. */
function row(nodes: readonly KatexNode[], context: Context): Box {
  let width = 0
  const marks: Mark[] = []
  for (const node of nodes) {
    const box = place(node, context)
    marks.push(...shift(box.marks, width, 0))
    width += box.width
  }
  return { width, marks }
}

/** One node with its margins and padding. */
function place(node: KatexNode, around: Context): Box {
  const classes = node.classes ?? []
  const has = (name: string): boolean => classes.includes(name)
  if (has('katex-mathml') || has('katex-strut') || has('pstrut') || has('vlist-s')) return { width: 0, marks: [] }
  const context = inside(node, around)
  const { size, color, room } = context
  const style = node.style ?? {}
  const length = (name: string): number => measure(style[name], context)
  const outer = (box: Box, before = 0, after = 0): Box => {
    const left = before + length('marginLeft') + length('left')
    const width = box.width + before + after + length('marginLeft') + length('marginRight')
    return { width, marks: shift(box.marks, left, length('top') - length('bottom')) }
  }

  if (node.text !== undefined && node.children === undefined) {
    const text = node.text.replaceAll('​', '')
    // Characters outside KaTeX's fonts, such as Chinese in `\text{}`, come from the system's, one em wide.
    const known = node.width !== undefined && node.width > 0 && !WIDE.test(text)
    const font = known ? fontOf(context) : ''
    // KaTeX joins letters of one kind into a node that keeps the first one's width.
    const letters = [...text]
    const own = !known ? letters.length : letters.length === 1 ? node.width : letters.reduce((sum, letter) => sum + (widthOf(font, letter) ?? node.width ?? 0), 0)
    const width = (own + Math.max(0, node.italic ?? 0)) * size
    return outer({ width, marks: text === '' || text === ' ' ? [] : [{ kind: 'text', x: 0, y: 0, text, font, size, color }] })
  }
  if (has('vlist-t')) return outer(stack(node, context))
  if (has('nulldelimiter')) return { width: 0.12 * size, marks: [] }
  if (has('arraycolsep')) return { width: length('width'), marks: [] }

  const line = has('frac-line') || has('overline-line') || has('underline-line') || has('katex-hline') || has('katex-hdashline')
  if (line) {
    const height = length('borderBottomWidth')
    return outer({ width: room ?? 0, marks: [{ kind: 'rect', x: 0, y: -height, width: room ?? 0, height, color }] })
  }
  if (has('katex-rule')) {
    const width = length('borderRightWidth')
    const height = length('borderTopWidth')
    return outer({ width: width + length('width'), marks: width === 0 ? [] : [{ kind: 'rect', x: 0, y: -height, width, height, color }] })
  }
  if (has('vertical-separator')) {
    const width = length('borderRightWidth')
    const height = length('height')
    return { width: Math.max(1, width) - 0.04 * size, marks: [{ kind: 'rect', x: -0.02 * size, y: -height - length('verticalAlign'), width, height, color }] }
  }
  const lap = ['llap', 'rlap', 'clap'].find(has)
  if (lap !== undefined) {
    const box = row((node.children ?? []).filter(child => child.classes?.includes('katex-fix') !== true), context)
    return { width: 0, marks: shift(box.marks, lap === 'llap' ? -box.width : lap === 'clap' ? -box.width / 2 : 0, 0) }
  }
  const children = node.children ?? []
  const pictures = children.filter(child => child.attributes?.['viewBox'] !== undefined || (child.attributes?.['width'] === '100%' && child.children?.every(shape => 'x1' in (shape.attributes ?? {})) === true))
  if (pictures.length > 0) {
    const [start, share] = PARTS[classes.find(name => PARTS[name] !== undefined) ?? ''] ?? [0, 1]
    const height = style['height'] === undefined ? (node.height ?? 0) * size : length('height')
    const least = length('minWidth')
    const width = has('overlay') || has('accent-body') || room === undefined ? least : Math.max(least, room)
    return outer({ width: share === 1 ? width : 0, marks: pictures.flatMap(picture => drawing(picture, start * width, -height, width * share, height, color)) })
  }

  const pad = PADS[classes.find(name => PADS[name] !== undefined) ?? ''] ?? [0, 0]
  const before = pad[0] * size + length('paddingLeft')
  const inner = row(children, room === undefined ? context : { ...context, room: room - before - pad[1] * size })
  const back = style['backgroundColor']
  const framed = has('fbox') || has('fcolorbox')
  const under: Mark[] = []
  if (back !== undefined || framed) {
    const height = length('height')
    const wide = room ?? 0
    if (back !== undefined) under.push({ kind: 'rect', x: 0, y: -height, width: wide, height, color: back })
    if (framed) {
      const edge = style['borderWidth'] === undefined ? 0.04 * size : length('borderWidth')
      const ink = style['borderColor'] ?? color
      under.push({ kind: 'rect', x: 0, y: -height, width: wide, height: edge, color: ink }, { kind: 'rect', x: 0, y: -edge, width: wide, height: edge, color: ink },
        { kind: 'rect', x: 0, y: -height, width: edge, height, color: ink }, { kind: 'rect', x: wide - edge, y: -height, width: edge, height, color: ink })
    }
  }
  if (has('katex-sout')) under.push({ kind: 'rect', x: 0, y: (node.depth ?? 0) * size, width: inner.width, height: 0.08 * size, color })
  // An accent takes no room and stands with its left edge where the letter's middle is.
  const width = has('accent-body') && !has('accent-full') ? 0 : has('mspace') || style['width'] === undefined ? inner.width : length('width')
  const box = outer({ width, marks: [...under, ...inner.marks] }, before, pad[1] * size)
  if (has('katex-root')) return { width: box.width - 0.2777777778 * size, marks: shift(box.marks, 0.2777777778 * size, 0) }
  if (has('cancel-lap')) return { width: box.width - 0.4 * size, marks: shift(box.marks, -0.2 * size, 0) }
  return box
}

/** A part of a formula that is drawn as one: a line may break between two of them, and a tag stands at its end. */
export interface MathPart { readonly width: number; readonly height: number; readonly depth: number; readonly marks: readonly Mark[]; readonly role: 'part' | 'newline' | 'tag' }

/**
 * Lay a formula out.
 * @param tree - what `katex.__renderToDomTree` returns.
 * @param size - the formula's font size in points.
 * @returns its parts in reading order.
 */
export function layoutMath(tree: KatexNode, size: number): readonly MathPart[] {
  const find = (node: KatexNode): KatexNode | undefined => node.classes?.includes('katex-html') === true ? node : (node.children ?? []).map(find).find(found => found !== undefined)
  const context: Context = { size, face: 'Main', bold: false, italic: false, color: undefined, align: 'left', room: undefined }
  return (find(tree)?.children ?? []).map((part) => {
    if (part.classes?.includes('katex-newline') === true) return { width: 0, height: 0, depth: 0, marks: [], role: 'newline' }
    const { width, marks } = place(part, context)
    return { width, height: (part.height ?? 0) * size, depth: (part.depth ?? 0) * size, marks, role: part.classes?.includes('katex-tag') === true ? 'tag' : 'part' }
  })
}

/** Move a mark sideways. */
function moved(mark: Mark, by: number): Mark { return mark.kind === 'line' ? { ...mark, x1: mark.x1 + by, x2: mark.x2 + by } : { ...mark, x: mark.x + by } }

/**
 * Join the parts of each line: a formula on lines of its own never breaks by itself.
 * @param parts - the formula's parts.
 * @returns one part for each line, with the line breaks and tags between them.
 */
export function joinLines(parts: readonly MathPart[]): readonly MathPart[] {
  const out: MathPart[] = []
  for (const part of parts) {
    const last = out.at(-1)
    if (part.role !== 'part' || last?.role !== 'part') { out.push(part); continue }
    out[out.length - 1] = { role: 'part', width: last.width + part.width, height: Math.max(last.height, part.height), depth: Math.max(last.depth, part.depth), marks: [...last.marks, ...part.marks.map(mark => moved(mark, last.width))] }
  }
  return out
}
