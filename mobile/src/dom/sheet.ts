/**
 * The cascade: matches compiled web rules against a tree of style nodes and returns each node's declarations.
 *
 * Nodes are interned: elements with the same tag, classes, matched attributes and state under the same parent node share
 * one node, so its style is computed once however many elements use it.
 */

import { getEnv, invalidateStyles, matchesMedia, styleVersion } from './env'

type AttributeTest = readonly [name: string, operator?: string, value?: string]
type Pseudo = readonly [name: string, argument?: string | readonly Selector[]]
interface Compound { readonly t?: string; readonly c: readonly string[]; readonly a: readonly AttributeTest[]; readonly p: readonly Pseudo[] }
interface Selector { readonly m: Compound; readonly s: number; readonly u?: readonly (readonly [combinator: string, compound: Compound])[]; readonly e?: string }
export type Declaration = readonly [property: string, value: string, important?: 1]
interface Rule { readonly s: readonly Selector[]; readonly d: readonly Declaration[]; readonly q?: readonly string[] }
export interface Keyframes { readonly name: string; readonly frames: Readonly<Record<string, readonly Declaration[]>> }
export interface CompiledSheet {
  readonly rules: readonly Rule[]
  readonly keyframes: Readonly<Record<string, Keyframes>>
  readonly classes: Readonly<Record<string, string>>
}

/** Element state a rule can test. */
export const ACTIVE = 1
export const FOCUS = 2
export const FOCUS_WITHIN = 4
export const EMPTY = 8

/** Place among element siblings, known only for elements a structural rule can reach. */
export interface Position { readonly index: number; readonly count: number; readonly previous?: StyleNode | undefined }

interface Entry { readonly selector: Selector; readonly rule: Rule; readonly order: number; readonly scope: CompiledSheet }

const byClass = new Map<string, Entry[]>()
const byTag = new Map<string, Entry[]>()
const byAttribute = new Map<string, Entry[]>()
const universal: Entry[] = []
const attributeNames = new Set<string>(['disabled', 'type', 'id'])
const keyframes = new Map<string, Keyframes>()
let order = 0

function note(compound: Compound): void {
  for (const [name] of compound.a) attributeNames.add(name)
  for (const [, argument] of compound.p) if (Array.isArray(argument)) (argument as Selector[]).forEach(noteSelector)
}
function noteSelector(selector: Selector): void {
  note(selector.m)
  selector.u?.forEach(([, compound]) => { note(compound) })
}
function push(map: Map<string, Entry[]>, key: string, entry: Entry): void {
  const list = map.get(key)
  if (list === undefined) map.set(key, [entry])
  else list.push(entry)
}

let pending = false

/** Add one compiled sheet to the cascade; sheets registered later win ties, as in the document. */
export function registerSheet(sheet: CompiledSheet): Readonly<Record<string, string>> {
  for (const [name, frames] of Object.entries(sheet.keyframes)) {
    keyframes.set(frames.name, frames)
    if (!keyframes.has(name)) keyframes.set(name, frames)
  }
  for (const rule of sheet.rules) {
    const at = order++
    for (const selector of rule.s) {
      noteSelector(selector)
      const entry = { selector, rule, order: at, scope: sheet }
      const [firstClass] = selector.m.c
      const [firstAttribute] = selector.m.a
      if (firstClass !== undefined) push(byClass, firstClass, entry)
      else if (firstAttribute !== undefined) push(byAttribute, firstAttribute[0], entry)
      else if (selector.m.t !== undefined) push(byTag, selector.m.t, entry)
      else universal.push(entry)
    }
  }
  if (!pending) {
    pending = true
    queueMicrotask(() => { pending = false; invalidateStyles() })
  }
  return sheet.classes
}

export function findKeyframes(sheet: CompiledSheet | undefined, name: string): Keyframes | undefined {
  return sheet?.keyframes[name] ?? keyframes.get(name)
}

const mediaCache = new Map<string, boolean>()
let mediaVersion = -1
/** Match a media query, once per window state. */
export function media(query: string): boolean {
  if (mediaVersion !== styleVersion()) { mediaCache.clear(); mediaVersion = styleVersion() }
  let result = mediaCache.get(query)
  if (result === undefined) mediaCache.set(query, result = matchesMedia(query))
  return result
}

/** One interned element style: identity, ancestry, and lazily computed declarations. */
export class StyleNode {
  readonly classes: readonly string[]
  private readonly children = new Map<string, StyleNode>()
  private matched: { readonly own: Matched[]; readonly structural: boolean; readonly pseudo: Map<string, Matched[]> } | undefined
  /** Computed style slot owned by `computed.ts`. */
  computed: unknown

  constructor(
    readonly parent: StyleNode | undefined,
    readonly tag: string,
    className: string,
    readonly attributes: Readonly<Record<string, string>>,
    readonly state: number,
    readonly position: Position | undefined,
    readonly inline: Readonly<Record<string, string>> | undefined,
    readonly pseudoOf?: { readonly host: StyleNode; readonly name: string },
  ) {
    this.classes = className === '' ? [] : className.split(/\s+/u).filter(Boolean)
  }

  /** Intern the child node for an element of this node. */
  child(tag: string, className: string, attributes: Readonly<Record<string, string>>, state: number, position: Position | undefined, inline: Readonly<Record<string, string>> | undefined): StyleNode {
    let key = `${tag}|${className}|${state}`
    for (const name in attributes) key += `|${name}=${attributes[name]}`
    if (position !== undefined) key += `#${position.index}/${position.count}/${position.previous === undefined ? '' : `${position.previous.tag}.${position.previous.classes.join('.')}`}`
    if (inline !== undefined) key += JSON.stringify(inline)
    let node = this.children.get(key)
    if (node === undefined) {
      if (this.children.size > 600) this.children.clear()
      this.children.set(key, node = new StyleNode(this, tag, className, attributes, state, position, inline))
    }
    return node
  }

  private match(): NonNullable<StyleNode['matched']> {
    if (this.matched !== undefined) return this.matched
    const own: Matched[] = []
    const pseudo = new Map<string, Matched[]>()
    let structural = false
    const consider = (entry: Entry): void => {
      if (entry.rule.q !== undefined && !entry.rule.q.every(media)) return
      const { selector } = entry
      if (this.position === undefined && usesPosition(selector.m) && (selector.m.t === undefined || selector.m.t === this.tag) && selector.m.c.every(name => this.classes.includes(name))) structural = true
      if (selector.u?.[0] !== undefined && (selector.u[0][0] === '+' || selector.u[0][0] === '~') && this.position === undefined) structural = true
      if (!matches(this, selector)) return
      const found = { declarations: entry.rule.d, specificity: selector.s, order: entry.order, scope: entry.scope }
      if (selector.e === undefined) own.push(found)
      else {
        const list = pseudo.get(selector.e)
        if (list === undefined) pseudo.set(selector.e, [found])
        else list.push(found)
      }
    }
    for (const name of this.classes) byClass.get(name)?.forEach(consider)
    for (const name in this.attributes) byAttribute.get(name)?.forEach(consider)
    byTag.get(this.tag)?.forEach(consider)
    universal.forEach(consider)
    own.sort(bySpecificity)
    for (const list of pseudo.values()) list.sort(bySpecificity)
    return (this.matched = { own, structural, pseudo })
  }

  /** Matched rules in ascending priority. */
  rules(): readonly Matched[] {
    if (this.pseudoOf !== undefined) return this.pseudoOf.host.match().pseudo.get(this.pseudoOf.name) ?? []
    return this.match().own
  }

  /** Whether a rule about sibling position could apply, so the element must learn its position. */
  needsPosition(): boolean { return this.match().structural }

  /** The node of a pseudo-element some rule styles, or undefined. */
  pseudo(name: string): StyleNode | undefined {
    if (!this.match().pseudo.has(name)) return undefined
    const key = `::${name}`
    let node = this.children.get(key)
    if (node === undefined) this.children.set(key, node = new StyleNode(this, key, '', {}, 0, undefined, undefined, { host: this, name }))
    return node
  }
}

export interface Matched { readonly declarations: readonly Declaration[]; readonly specificity: number; readonly order: number; readonly scope: CompiledSheet }
function bySpecificity(a: Matched, b: Matched): number { return a.specificity - b.specificity || a.order - b.order }

const POSITION = new Set(['first-child', 'last-child', 'only-child', 'nth-child', 'nth-of-type', 'first-of-type', 'last-of-type', 'nth-last-child'])
function usesPosition(compound: Compound): boolean {
  return compound.p.some(([name, argument]) => POSITION.has(name) || (Array.isArray(argument) && (argument as Selector[]).some(inner => usesPosition(inner.m))))
}

/** Test a full selector, ancestors included. */
export function matches(node: StyleNode, selector: Selector): boolean {
  if (!matchesCompound(node, selector.m)) return false
  return selector.u === undefined || climb(node, selector.u, 0)
}

function climb(node: StyleNode, up: NonNullable<Selector['u']>, at: number): boolean {
  const step = up[at]
  if (step === undefined) return true
  const [combinator, compound] = step
  if (combinator === '+' || combinator === '~') {
    const previous = node.position?.previous
    return previous !== undefined && matchesCompound(previous, compound) && climb(previous, up, at + 1)
  }
  for (let ancestor = node.parent; ancestor !== undefined; ancestor = ancestor.parent) {
    if (matchesCompound(ancestor, compound) && climb(ancestor, up, at + 1)) return true
    if (combinator === '>') return false
  }
  return false
}

function matchesCompound(node: StyleNode, compound: Compound): boolean {
  if (compound.t !== undefined && compound.t !== node.tag) return false
  for (const name of compound.c) if (!node.classes.includes(name)) return false
  for (const test of compound.a) if (!matchesAttribute(node, test)) return false
  for (const pseudo of compound.p) if (!matchesPseudo(node, pseudo)) return false
  return true
}

function matchesAttribute(node: StyleNode, [name, operator, value]: AttributeTest): boolean {
  const actual = name === 'class' ? node.classes.join(' ') : node.attributes[name]
  if (actual === undefined) return false
  if (operator === undefined || value === undefined) return true
  switch (operator) {
    case '=': return actual === value
    case '~=': return actual.split(/\s+/u).includes(value)
    case '^=': return actual.startsWith(value)
    case '$=': return actual.endsWith(value)
    case '*=': return actual.includes(value)
    case '|=': return actual === value || actual.startsWith(`${value}-`)
    default: return false
  }
}

function matchesPseudo(node: StyleNode, [name, argument]: Pseudo): boolean {
  switch (name) {
    case 'root': return node.parent === undefined
    case 'not': return !(argument as readonly Selector[]).some(inner => matches(node, inner))
    case 'is': case 'where': return (argument as readonly Selector[]).some(inner => matches(node, inner))
    case 'disabled': return node.attributes['disabled'] !== undefined
    case 'enabled': return node.attributes['disabled'] === undefined
    case 'checked': return node.attributes['checked'] !== undefined
    case 'active': return (node.state & ACTIVE) !== 0
    case 'focus': return (node.state & FOCUS) !== 0
    // The ring answers a keyboard; a focused text field also matches it in browsers.
    case 'focus-visible': return (node.state & FOCUS) !== 0 && (node.tag === 'input' || node.tag === 'textarea')
    case 'focus-within': return (node.state & (FOCUS | FOCUS_WITHIN)) !== 0
    case 'empty': return (node.state & EMPTY) !== 0
    case 'first-child': return node.position?.index === 0
    case 'last-child': return node.position !== undefined && node.position.index === node.position.count - 1
    case 'only-child': return node.position?.count === 1
    case 'nth-child': case 'nth-of-type': return node.position !== undefined && nth(argument as string, node.position.index + 1)
    default: return false
  }
}

function nth(formula: string, at: number): boolean {
  if (formula === 'odd') return at % 2 === 1
  if (formula === 'even') return at % 2 === 0
  const match = /^([+-]?\d*)n\s*([+-]\s*\d+)?$/u.exec(formula)
  if (match === null) return Number(formula) === at
  const step = match[1] === '' || match[1] === '+' ? 1 : match[1] === '-' ? -1 : Number(match[1])
  const offset = Number((match[2] ?? '0').replaceAll(/\s/gu, ''))
  return step === 0 ? at === offset : (at - offset) / step >= 0 && (at - offset) % step === 0
}

/** Keep the attributes some rule tests, as the interning key. */
export function relevantAttributes(props: Readonly<Record<string, unknown>>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const name in props) {
    if (!attributeNames.has(name)) continue
    const value = props[name]
    if (value === undefined || value === null) continue
    if (typeof value === 'boolean') {
      if (name.startsWith('data-') || name.startsWith('aria-')) out[name] = String(value)
      else if (value) out[name] = ''
    } else if (typeof value === 'string' || typeof value === 'number') out[name] = String(value)
  }
  return out
}

export { getEnv }
