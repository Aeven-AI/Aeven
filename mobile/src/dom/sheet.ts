/**
 * The cascade: matches compiled web rules against a tree of nodes and returns each node's declarations.
 *
 * Two trees are interned. A match node is what selectors can see: tag, classes, tested attributes, state and place. A
 * style node adds inline declarations and the parent's computed values. Changing a value high up makes new style nodes
 * below it, but every match below it stands.
 */

import { getEnv, invalidateMatches, matchVersion, ruleApplies } from './env'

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
export interface Position {
  /** Place from the start: exact when a rule counts children, else only 0 or 1. */
  readonly index: number
  readonly last: boolean
  /** The sibling before, for `+`. */
  readonly previous: MatchNode | undefined
  /** What stands anywhere before it, for `~`: one bit for each such compound its rules ask for ({@link earlier}). */
  readonly behind: number
  /** Bottom margin of the block before, or undefined when none is; it collapses with this box's top margin. */
  readonly above: number | undefined
}

interface Entry extends Matched { readonly selector: Selector; readonly media: readonly string[] | undefined; readonly need: number; readonly need2: number; readonly structural: boolean; readonly counted: boolean; readonly behind: number }

const byClass = new Map<string, Entry[]>()
const byTag = new Map<string, Entry[]>()
const byAttribute = new Map<string, Entry[]>()
const universal: Entry[] = []
const attributeNames = new Set<string>(['disabled', 'type', 'id'])
const keyframes = new Map<string, Keyframes>()
let order = 0

/** Compounds written before a `~`, each with its bit in {@link Position.behind}. */
const behinds: Compound[] = []
const behindBits = new Map<Compound, number>()
function behindBit(compound: Compound): number {
  let bit = behindBits.get(compound)
  if (bit === undefined) {
    const at = behinds.push(compound) - 1
    if (at > 30) throw new Error('More than 31 selectors stand before a `~`')
    behindBits.set(compound, bit = 1 << at)
  }
  return bit
}
/** @returns those of the wanted bits whose compound fits one of the siblings before a place, the nearest looked at first. */
export function earlier(wanted: number, at: number, sibling: (index: number) => MatchNode | undefined): number {
  let found = 0
  for (let index = at - 1; index >= 0 && found !== wanted; index--) {
    const node = sibling(index)
    if (node === undefined) continue
    for (let bit = 0; bit < behinds.length; bit++) if (((wanted & ~found) >> bit & 1) === 1 && matchesCompound(node, behinds[bit] as Compound)) found |= 1 << bit
  }
  return found
}

function note(compound: Compound): void {
  for (const [name] of compound.a) attributeNames.add(name)
  for (const [, argument] of compound.p) if (Array.isArray(argument)) (argument as Selector[]).forEach(noteSelector)
}
function noteSelector(selector: Selector): void {
  note(selector.m)
  selector.u?.forEach(([, compound]) => { note(compound) })
}
function push<T>(map: Map<string, T[]>, key: string, entry: T): void {
  const list = map.get(key)
  if (list === undefined) map.set(key, [entry])
  else list.push(entry)
}

/** Two-word filter of class names: a name absent from an ancestor filter is on no ancestor. */
const bits = new Map<string, number>()
function bit(name: string): number {
  let found = bits.get(name)
  if (found === undefined) {
    let hash = 5381
    for (let at = 0; at < name.length; at++) hash = (hash * 33) ^ name.charCodeAt(at)
    bits.set(name, found = (hash >>> 0) % 64)
  }
  return found
}
function filterOf(names: readonly string[], from = 0, from2 = 0): readonly [number, number] {
  let low = from
  let high = from2
  for (const name of names) { const at = bit(name); if (at < 32) low |= 1 << at; else high |= 1 << (at - 32) }
  return [low, high]
}
/** A class attribute's names and their filter; elements state few distinct ones. */
interface Names { readonly list: readonly string[]; readonly low: number; readonly high: number }
const names = new Map<string, Names>()
function namesOf(className: string): Names {
  let known = names.get(className)
  if (known === undefined) {
    const list = [...new Set(className.split(/\s+/u))].filter(Boolean)
    const [low, high] = filterOf(list)
    names.set(className, known = { list, low, high })
  }
  return known
}

/** The names in a class attribute. */
export function classesOf(className: string): readonly string[] { return namesOf(className).list }

/** Every compound some selector tests on an ancestor: all that an element's descendants can tell about it. */
interface Above { readonly id: number; readonly compound: Compound; readonly positional: boolean; readonly beside: boolean; readonly need: number; readonly need2: number; readonly subjects: Subjects }
const aboveKnown = new Map<string, Above>()
/** What the elements a selector styles have: one of its names is on each of them, unless it names nothing. */
/**
 * `under` holds, for subjects a selector does not name, the class of the element nearest above them that it does name:
 * they stand in such an element. `any` is left for a selector that names nothing between.
 */
interface Subjects { readonly classes: Set<string>; readonly tags: Set<string>; readonly attributes: Set<string>; readonly under: Set<string>; any: boolean }
function noteSubject(subjects: Subjects, { c: [name], a: [attribute], t, p }: Compound, under?: string): void {
  const either = p.find(([kind, argument]) => (kind === 'is' || kind === 'where') && Array.isArray(argument))?.[1] as readonly Selector[] | undefined
  if (name !== undefined) subjects.classes.add(name)
  else if (attribute !== undefined) subjects.attributes.add(attribute[0])
  else if (t !== undefined) subjects.tags.add(t)
  else if (either !== undefined) for (const { m } of either) noteSubject(subjects, m, under)
  else if (under !== undefined) subjects.under.add(under)
  else subjects.any = true
}
const aboveByClass = new Map<string, Above[]>()
const aboveByTag = new Map<string, Above[]>()
const aboveRest: Above[] = []
let sheetEpoch = 0
/** @returns the filter of the classes the selector needs somewhere above its subject; siblings share theirs. */
function noteAbove(selector: Selector, subject = selector.m): readonly [number, number] {
  let need = 0
  let need2 = 0
  let beside = false
  const steps = selector.u ?? []
  // From the top down: the steps above a compound say where it matters, and whether the element before it does.
  for (let at = steps.length - 1; at >= 0; at--) {
    const [combinator, compound] = steps[at] as (typeof steps)[number]
    const key = `${compound.t ?? ''}.${compound.c.join('.')}${compound.a.length + compound.p.length === 0 ? '' : JSON.stringify([compound.a, compound.p])} ${need}/${need2}/${beside}`
    noteInner(compound, subject)
    let entry = aboveKnown.get(key)
    if (entry === undefined) {
      aboveKnown.set(key, entry = { id: aboveKnown.size + 1, compound, positional: beside || usesPosition(compound), beside, need, need2, subjects: { classes: new Set(), tags: new Set(), attributes: new Set(), under: new Set(), any: false } })
      const [name] = compound.c
      if (name !== undefined) push(aboveByClass, name, entry)
      else if (compound.t !== undefined) push(aboveByTag, compound.t, entry)
      else aboveRest.push(entry)
    }
    // The named element nearest above the subject, among the steps below this one.
    noteSubject(entry.subjects, subject, steps.slice(0, at).find(([, below]) => below.c.length > 0)?.[1].c[0])
    beside = combinator === '+' || combinator === '~'
    if (!beside && compound.c.length > 0) [need, need2] = filterOf(compound.c, need, need2)
  }
  noteInner(selector.m, subject)
  return [need, need2]
}
function noteInner(compound: Compound, subject: Compound): void {
  for (const [, argument] of compound.p) if (Array.isArray(argument)) for (const inner of argument as Selector[]) noteAbove(inner, subject)
}

/** One distinct chain of ancestors as selectors see it; elements under equal chains share their match nodes. */
interface Lineage { readonly id: number; readonly empty: boolean; readonly children: Map<string, MatchNode> }
const lineages = new Map<string, Lineage>()

let pending = false

/** Add one compiled sheet to the cascade; sheets registered later win ties, as in the document. */
export function registerSheet(sheet: CompiledSheet): Readonly<Record<string, string>> {
  for (const [name, frames] of Object.entries(sheet.keyframes)) {
    for (const list of Object.values(frames.frames)) noteReads(frameReads, list)
    keyframes.set(frames.name, frames)
    if (!keyframes.has(name)) keyframes.set(name, frames)
  }
  for (const rule of sheet.rules) {
    const at = order++
    for (const selector of rule.s) {
      noteSelector(selector)
      const [need, need2] = noteAbove(selector)
      const entry = { selector, declarations: rule.d, specificity: selector.s, media: rule.q, order: at, scope: sheet, need, need2, structural: usesPosition(selector.m) || selector.u?.[0]?.[0] === '+' || selector.u?.[0]?.[0] === '~', counted: usesPosition(selector.m, COUNTED), behind: selector.u?.[0]?.[0] === '~' ? behindBit(selector.u[0][1]) : 0 }
      const [firstClass] = selector.m.c
      const [firstAttribute] = selector.m.a
      if (firstClass !== undefined) push(byClass, firstClass, entry)
      else if (firstAttribute !== undefined) push(byAttribute, firstAttribute[0], entry)
      else if (selector.m.t !== undefined) push(byTag, selector.m.t, entry)
      else universal.push(entry)
    }
  }
  sheetEpoch++
  if (!pending) {
    pending = true
    queueMicrotask(() => { pending = false; invalidateMatches() })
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
  if (mediaVersion !== matchVersion()) { mediaCache.clear(); mediaVersion = matchVersion() }
  let result = mediaCache.get(query)
  if (result === undefined) mediaCache.set(query, result = ruleApplies(query))
  return result
}

const READ = /var\(\s*(--[\w-]+)/gu
function noteReads(reads: Set<string>, list: readonly Declaration[]): void { for (const [, value] of list) if (value.includes('var(')) for (const [, name] of value.matchAll(READ)) reads.add(name as string) }
/** Custom properties some keyframe reads. */
const frameReads = new Set<string>()

/** One distinct list of matched rules in ascending priority; every node the same rules reach shares it. */
export interface RuleSet {
  readonly id: number
  /** Whether a rule takes a property from the parent that does not inherit on its own, as `border-radius: inherit` does. */
  readonly borrows: boolean
  /** The declarations in the order they apply, important ones last: custom properties, and the others. */
  readonly variables: readonly Declaration[]
  readonly properties: readonly Declaration[]
  /** The sheet whose keyframes an animation here names. */
  readonly animates: CompiledSheet | undefined
  /** The custom properties the declarations read. */
  readonly reads: ReadonlySet<string>
}
const ruleSets = new Map<string, RuleSet>()
function ruleSet(rules: Matched[]): RuleSet {
  rules.sort(bySpecificity)
  const key = rules.map(rule => rule.order).join()
  let set = ruleSets.get(key)
  if (set === undefined) {
    const stated = rules.flatMap(rule => rule.declarations)
    const ordered = stated.some(entry => entry[2] === 1) ? [...stated.filter(entry => entry[2] !== 1), ...stated.filter(entry => entry[2] === 1)] : stated
    const reads = new Set<string>()
    noteReads(reads, stated)
    ruleSets.set(key, set = {
      reads,
      id: ruleSets.size, borrows: stated.some(([property, value]) => borrows(property, value)),
      variables: ordered.filter(([property]) => property.startsWith('--')), properties: ordered.filter(([property]) => !property.startsWith('--')),
      animates: rules.findLast(rule => rule.declarations.some(([property]) => property === 'animation' || property === 'animation-name'))?.scope,
    })
  }
  return set
}
const PASSED_ON = /^(?:font|color|line-height|letter-spacing|text-align|white-space|cursor|--)/u
/** Whether a declaration reads a parent's value that inheritance would not carry. */
export function borrows(property: string, value: string): boolean { return value === 'inherit' && !PASSED_ON.test(property) }
const NO_RULES = ruleSet([])

type Matches = { readonly version: number; readonly own: RuleSet; readonly structural: boolean; readonly counted: boolean; readonly behind: number; readonly pseudo: ReadonlyMap<string, RuleSet> }

/** What a selector asks of an element. */
export interface Matchable {
  readonly tag: string
  readonly classes: readonly string[]
  readonly state: number
  readonly position: Position | undefined
  readonly parent: Matchable | undefined
  attribute(name: string): string | undefined
}

const NOTHING_TOLD: ReadonlyMap<string, Above> = new Map()
/** What selectors see of an element, and the rules that reach it. */
export class MatchNode implements Matchable {
  readonly classes: readonly string[]
  /** Class filter of every ancestor, for ruling a selector out without climbing. */
  readonly above: number
  readonly above2: number
  readonly names: Names
  private text: string | undefined
  private line: Lineage | undefined
  /** The compounds of {@link Above} it fits, each as text that also tells the sibling before it where that counts. */
  private told: ReadonlyMap<string, Above> = NOTHING_TOLD
  private lineEpoch = -1
  private placed = false
  private matched: Matches | undefined

  constructor(
    readonly parent: MatchNode | undefined, readonly tag: string, className: string,
    readonly attributes: Readonly<Record<string, string>>, readonly state: number, readonly position: Position | undefined,
  ) {
    this.names = namesOf(className)
    this.classes = this.names.list
    this.above = parent === undefined ? 0 : parent.above | parent.names.low
    this.above2 = parent === undefined ? 0 : parent.above2 | parent.names.high
  }

  attribute(name: string): string | undefined { return this.attributes[name] }

  /** Its tag, classes and tested attributes as text: what a sibling's rules read. */
  get signature(): string { return (this.text ??= `${this.tag}.${this.classes.join(' ')}${JSON.stringify(this.attributes)}`) }

  child(tag: string, className: string, attributes: Readonly<Record<string, string>>, state: number, position: Position | undefined): MatchNode {
    let key = `${tag}|${className}|${state}`
    for (const name in attributes) key += `|${name}=${attributes[name]}`
    if (position !== undefined) key += `#${position.index}/${position.last}/${position.previous === undefined ? '' : `${position.previous.signature}`}/${position.behind}`
    const { children } = this.lineage()
    let node = children.get(key)
    if (node === undefined) {
      if (children.size > 4000) children.clear()
      children.set(key, node = new MatchNode(this, tag, className, attributes, state, position))
    }
    return node
  }

  /** What this element and those above it look like to the selectors of its descendants. */
  lineage(): Lineage {
    if (this.line !== undefined && this.lineEpoch === sheetEpoch) return this.line
    this.lineEpoch = sheetEpoch
    this.placed = false
    let ids = ''
    const told = new Map<string, Above>()
    const consider = (list: readonly Above[] | undefined): void => {
      if (list === undefined) return
      for (const entry of list) {
        if ((this.above & entry.need) !== entry.need || (this.above2 & entry.need2) !== entry.need2) continue
        if (entry.positional && this.position === undefined && entry.compound.c.every(name => this.classes.includes(name)) && (entry.compound.t === undefined || entry.compound.t === this.tag)) this.placed = true
        if (!matchesCompound(this, entry.compound)) continue
        const id = entry.beside ? `${entry.id}^${this.position?.previous?.signature ?? ''}` : String(entry.id)
        ids += `${id},`
        told.set(id, entry)
      }
    }
    for (const name of this.classes) consider(aboveByClass.get(name))
    consider(aboveByTag.get(this.tag))
    consider(aboveRest)
    this.told = told.size === 0 ? NOTHING_TOLD : told
    const above = this.parent?.lineage()
    // One element no selector asks about keeps `>` from reaching past it; more of them in a row change nothing.
    if (ids === '' && above?.empty === true) return (this.line = above)
    const key = `${sheetEpoch}:${above?.id ?? ''}|${ids}`
    let line = lineages.get(key)
    if (line === undefined) lineages.set(key, line = { id: lineages.size + 1, empty: ids === '', children: new Map() })
    return (this.line = line)
  }
  /** The compounds only one of the two fits: what a change from the one to the other tells descendants. */
  toldApart(other: MatchNode): ReadonlyMap<string, Above> {
    this.lineage()
    other.lineage()
    if (this.told === other.told) return NOTHING_TOLD
    const apart = new Map<string, Above>()
    for (const [id, entry] of this.told) if (!other.told.has(id)) apart.set(id, entry)
    for (const [id, entry] of other.told) if (!this.told.has(id)) apart.set(id, entry)
    return apart
  }
  /** Whether a selector tests this element's place on behalf of a descendant. */
  placedForOthers(): boolean { this.lineage(); return this.placed }

  rules(): Matches {
    const version = matchVersion()
    if (this.matched?.version === version) return this.matched
    const own: Matched[] = []
    const pseudo = new Map<string, Matched[]>()
    let structural = false
    let counted = false
    let behind = 0
    const consider = (list: readonly Entry[] | undefined): void => {
      if (list === undefined) return
      for (const entry of list) {
        if ((this.above & entry.need) !== entry.need || (this.above2 & entry.need2) !== entry.need2) continue
        if (entry.media !== undefined && !entry.media.every(media)) continue
        const { selector } = entry
        if (entry.structural && this.position === undefined && (selector.m.t === undefined || selector.m.t === this.tag) && selector.m.c.every(name => this.classes.includes(name))) structural = true
        if (entry.counted && selector.m.c.every(name => this.classes.includes(name))) counted = true
        if (entry.behind !== 0 && (selector.m.t === undefined || selector.m.t === this.tag) && selector.m.c.every(name => this.classes.includes(name))) behind |= entry.behind
        if (!matches(this, selector)) continue
        if (selector.e === undefined) own.push(entry)
        else push(pseudo, selector.e, entry)
      }
    }
    for (const name of this.classes) consider(byClass.get(name))
    for (const name in this.attributes) consider(byAttribute.get(name))
    consider(byTag.get(this.tag))
    consider(universal)
    return (this.matched = { version, own: ruleSet(own), structural, counted, behind, pseudo: new Map([...pseudo].map(([name, list]) => [name, ruleSet(list)])) })
  }
}

const inlineKeys = new WeakMap<object, string>()
let matchIds = 0
const matchKeys = new WeakMap<MatchNode, number>()
function matchKey(node: MatchNode): number {
  let key = matchKeys.get(node)
  if (key === undefined) matchKeys.set(node, key = ++matchIds)
  return key
}

/** One interned element style: its match, inline declarations, and lazily computed values. */
export class StyleNode {
  private readonly children = new Map<string | number, StyleNode>()
  /** Computed style slot owned by `computed.ts`. */
  computed: unknown

  constructor(
    readonly parent: StyleNode | undefined,
    readonly match: MatchNode,
    readonly inline: Readonly<Record<string, string>> | undefined,
    readonly position?: Position,
    readonly pseudoOf?: { readonly host: StyleNode; readonly name: string },
  ) {}

  get tag(): string { return this.match.tag }
  get classes(): readonly string[] { return this.match.classes }
  get attributes(): Readonly<Record<string, string>> { return this.match.attributes }
  get state(): number { return this.match.state }

  /** Intern the child node for an element of this node. */
  child(tag: string, className: string, attributes: Readonly<Record<string, string>>, state: number, position: Position | undefined, inline: Readonly<Record<string, string>> | undefined): StyleNode {
    const match = this.match.child(tag, className, attributes, state, position)
    let key: string | number = matchKey(match)
    if (position?.above !== undefined) key = `${key}^${position.above}`
    if (inline !== undefined) {
      let text = inlineKeys.get(inline)
      if (text === undefined) inlineKeys.set(inline, text = JSON.stringify(inline))
      key = `${key}${text}`
    }
    let node = this.children.get(key)
    if (node === undefined) {
      if (this.children.size > 600) this.children.clear()
      this.children.set(key, node = new StyleNode(this, match, inline, position))
    }
    return node
  }

  /** Matched rules in ascending priority. */
  rules(): RuleSet {
    return this.pseudoOf !== undefined ? this.pseudoOf.host.match.rules().pseudo.get(this.pseudoOf.name) ?? NO_RULES : this.match.rules().own
  }

  /** Inline declarations as text, for telling two nodes apart. */
  inlineKey(): string { return this.inline === undefined ? '' : inlineKeys.get(this.inline) ?? JSON.stringify(this.inline) }

  /** Whether a rule about sibling position could apply, so the element must learn its position. */
  needsPosition(): boolean { return this.match.rules().structural || this.match.placedForOthers() }
  /** Whether a rule counts children, so the exact place matters. */
  needsCount(): boolean { return this.match.rules().counted }

  /** The compounds before a `~` its rules ask for, as bits. */
  behind(): number { return this.match.rules().behind }

  /** The node of a pseudo-element some rule styles, or undefined. */
  pseudo(name: string): StyleNode | undefined {
    if (!this.match.rules().pseudo.has(name)) return undefined
    const key = `::${name}`
    let node = this.children.get(key)
    if (node === undefined) this.children.set(key, node = new StyleNode(this, new MatchNode(this.match, key, '', {}, 0, undefined), undefined, undefined, { host: this, name }))
    return node
  }
}

/**
 * Which elements inside a changed one can look different: those with a class, tag or attribute of a selector that asks
 * about the change, and those whose rules read a custom property that changed. All others keep their style.
 */
export class Reach {
  private readonly named = new Map<Names, boolean>()
  private readonly reading = new WeakMap<Matches, boolean>()
  private readonly subjects: readonly Subjects[]
  private readonly attributes = new Set<string>()
  private readonly under = new Set<string>()
  private readonly holding = new Map<Names, boolean>()
  /** Whether a selector that names nothing asks about the change, so that every element may differ. */
  readonly everything: boolean
  private readonly movesFrames: boolean

  /** One for each distinct change: what is opened and closed again asks the same twice, and most answers are known. */
  static of(told: ReadonlyMap<string, Above>, vars: ReadonlySet<string>): Reach {
    const key = `${matchVersion()}|${[...told.keys()].join()}|${[...vars].join()}`
    let reach = reaches.get(key)
    if (reach === undefined) {
      if (reaches.size > 200) reaches.clear()
      reaches.set(key, reach = new Reach(told, vars))
    }
    return reach
  }

  private constructor(private readonly told: ReadonlyMap<string, Above>, private readonly vars: ReadonlySet<string>) {
    this.subjects = [...told.values()].map(entry => entry.subjects)
    this.everything = this.subjects.some(({ any }) => any)
    for (const { attributes } of this.subjects) for (const name of attributes) this.attributes.add(name)
    for (const { under } of this.subjects) for (const name of under) this.under.add(name)
    this.movesFrames = this.reads(frameReads)
  }

  /** Whether this change says nothing the other does not. */
  within(other: Reach): boolean { return this === other || [...this.told.keys()].every(id => other.told.has(id)) && [...this.vars].every(name => other.vars.has(name)) }

  /** Whether the change may give every element in this one another style: a subject no selector names stands in it. */
  holds(node: StyleNode): boolean {
    if (this.under.size === 0) return false
    const { match } = node
    let holding = this.holding.get(match.names)
    if (holding === undefined) this.holding.set(match.names, holding = match.classes.some(name => this.under.has(name)))
    return holding
  }

  /** Whether the change may give an element another style. */
  meets(node: StyleNode, readsVars: boolean): boolean {
    const { match } = node
    let named = this.named.get(match.names)
    if (named === undefined) this.named.set(match.names, named = this.subjects.some(({ classes }) => match.classes.some(name => classes.has(name))))
    if (named || this.subjects.some(({ tags }) => tags.has(match.tag))) return true
    if (this.attributes.size > 0) for (const name in match.attributes) if (this.attributes.has(name)) return true
    if (this.vars.size === 0) return false
    if (readsVars) return true
    const rules = match.rules()
    let reading = this.reading.get(rules)
    if (reading === undefined) this.reading.set(rules, reading = [rules.own, ...rules.pseudo.values()].some(set => (this.movesFrames && set.animates !== undefined) || this.reads(set.reads)))
    if (reading || node.inline === undefined) return reading
    const reads = new Set<string>()
    noteReads(reads, Object.entries(node.inline))
    return this.reads(reads)
  }
  private reads(names: ReadonlySet<string>): boolean {
    if (this.vars.size < names.size) { for (const name of this.vars) if (names.has(name)) return true } else for (const name of names) if (this.vars.has(name)) return true
    return false
  }
}
const reaches = new Map<string, Reach>()

export interface Matched { readonly declarations: readonly Declaration[]; readonly specificity: number; readonly order: number; readonly scope: CompiledSheet }
function bySpecificity(a: Matched, b: Matched): number { return a.specificity - b.specificity || a.order - b.order }

const POSITION = new Set(['first-child', 'last-child', 'only-child', 'nth-child', 'nth-of-type', 'first-of-type', 'last-of-type', 'nth-last-child'])
const COUNTED = new Set(['nth-child', 'nth-of-type', 'nth-last-child'])
function usesPosition(compound: Compound, names = POSITION): boolean {
  return compound.p.some(([name, argument]) => names.has(name) || (Array.isArray(argument) && (argument as Selector[]).some(inner => usesPosition(inner.m, names))))
}

/** Test a full selector, ancestors included. */
export function matches(node: Matchable, selector: Selector): boolean {
  if (!matchesCompound(node, selector.m)) return false
  return selector.u === undefined || climb(node, selector.u, 0)
}

function climb(node: Matchable, up: NonNullable<Selector['u']>, at: number): boolean {
  const step = up[at]
  if (step === undefined) return true
  const [combinator, compound] = step
  if (combinator === '+' || combinator === '~') {
    // Siblings share what stands above them.
    if (combinator === '~' && ((node.position?.behind ?? 0) & (behindBits.get(compound) ?? 0)) !== 0) return climb(node, up, at + 1)
    for (let previous = node.position?.previous; previous !== undefined; previous = previous.position?.previous) {
      if (matchesCompound(previous, compound) && climb(previous, up, at + 1)) return true
      if (combinator === '+') return false
    }
    return false
  }
  for (let ancestor: Matchable | undefined = node.parent; ancestor !== undefined; ancestor = ancestor.parent) {
    if (matchesCompound(ancestor, compound) && climb(ancestor, up, at + 1)) return true
    if (combinator === '>') return false
  }
  return false
}

function matchesCompound(node: Matchable, compound: Compound): boolean {
  if (compound.t !== undefined && compound.t !== node.tag) return false
  for (const name of compound.c) if (!node.classes.includes(name)) return false
  for (const test of compound.a) if (!matchesAttribute(node, test)) return false
  for (const pseudo of compound.p) if (!matchesPseudo(node, pseudo)) return false
  return true
}

function matchesAttribute(node: Matchable, [name, operator, value]: AttributeTest): boolean {
  const actual = name === 'class' ? node.classes.join(' ') : node.attribute(name)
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

function matchesPseudo(node: Matchable, [name, argument]: Pseudo): boolean {
  switch (name) {
    case 'root': return node.parent === undefined
    case 'not': return !(argument as readonly Selector[]).some(inner => matches(node, inner))
    case 'is': case 'where': return (argument as readonly Selector[]).some(inner => matches(node, inner))
    case 'disabled': return node.attribute('disabled') !== undefined
    case 'enabled': return node.attribute('disabled') === undefined
    case 'checked': return node.attribute('checked') !== undefined
    // A finger on an element hovers it, as in a phone's browser.
    case 'hover': return (node.state & ACTIVE) !== 0
    case 'active': return (node.state & ACTIVE) !== 0
    case 'focus': return (node.state & FOCUS) !== 0
    // The ring answers a keyboard; a focused text field also matches it in browsers.
    case 'focus-visible': return (node.state & FOCUS) !== 0 && (node.tag === 'input' || node.tag === 'textarea')
    case 'focus-within': return (node.state & (FOCUS | FOCUS_WITHIN)) !== 0
    case 'empty': return (node.state & EMPTY) !== 0
    case 'first-child': return node.position?.index === 0
    case 'last-child': return node.position?.last === true
    case 'only-child': return node.position?.index === 0 && node.position.last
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
