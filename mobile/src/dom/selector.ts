/** Parses the short selectors client code passes to `closest`, `matches` and `querySelector`. */

import type { matches } from './sheet'

type Selector = Parameters<typeof matches>[1]
type Compound = Selector['m']
const cache = new Map<string, readonly Selector[]>()

const PART = /^(?:([a-zA-Z][\w-]*|\*)|\.([\w-]+)|#([\w-]+)|\[\s*([\w-]+)\s*(?:([~|^$*]?=)\s*(?:"([^"]*)"|'([^']*)'|([^\]\s]+))\s*)?\]|:([a-z-]+)(?:\(((?:[^()]|\([^()]*\))*)\))?)/u

/** Compile a selector list, once per text. */
export function selectorOf(text: string): readonly Selector[] {
  let compiled = cache.get(text)
  if (compiled === undefined) cache.set(text, compiled = list(text).map(complex))
  return compiled
}

function list(text: string): string[] {
  const out: string[] = []
  let depth = 0
  let current = ''
  for (const ch of text) {
    if (ch === '(' || ch === '[') depth++
    else if (ch === ')' || ch === ']') depth--
    if (ch === ',' && depth === 0) { out.push(current.trim()); current = '' } else current += ch
  }
  return [...out, current.trim()].filter(Boolean)
}

function complex(text: string): Selector {
  const chain: { compound: { t?: string; c: string[]; a: [string, string?, string?][]; p: [string, (string | readonly Selector[])?][] }; combinator: string }[] = []
  let rest = text.trim()
  let combinator = ''
  while (rest !== '') {
    const compound: typeof chain[number]['compound'] = { c: [], a: [], p: [] }
    for (;;) {
      const match = PART.exec(rest)
      if (match === null) break
      rest = rest.slice(match[0].length)
      const [, tag, className, id, attribute, operator, a, b, c, pseudo, argument] = match
      if (tag !== undefined) { if (tag !== '*') compound.t = tag.toLowerCase() }
      else if (className !== undefined) compound.c.push(className)
      else if (id !== undefined) compound.a.push(['id', '=', id])
      else if (attribute !== undefined) compound.a.push(operator === undefined ? [attribute] : [attribute, operator, a ?? b ?? c ?? ''])
      else if (pseudo !== undefined) compound.p.push(argument === undefined ? [pseudo] : [pseudo, /^(?:not|is|where)$/u.test(pseudo) ? selectorOf(argument) : argument])
    }
    chain.push({ compound, combinator })
    const link = /^\s*([>+~])\s*|^\s+/u.exec(rest)
    if (link === null) { if (rest !== '') throw new Error(`Unsupported selector: ${text}`); break }
    combinator = link[1] ?? ' '
    rest = rest.slice(link[0].length)
  }
  const last = chain.at(-1)
  const up: [string, Compound][] = []
  for (let index = chain.length - 1; index > 0; index--) up.push([chain[index]?.combinator ?? ' ', chain[index - 1]?.compound as unknown as Compound])
  return { m: (last?.compound ?? { c: [], a: [], p: [] }) as unknown as Compound, s: 0, ...up.length > 0 ? { u: up } : {} }
}
