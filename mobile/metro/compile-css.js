/**
 * Compiles one web stylesheet into a JavaScript module that registers its rules with the native style engine
 * (`src/dom/sheet.ts`). Values stay as CSS text: the engine resolves `var()`, `calc()` and units per element, because
 * they depend on the theme, the font-size setting and the window.
 *
 * Class and keyframe names of a `.module.css` file are scoped to the file; every other sheet is global.
 */

const crypto = require('node:crypto')
const csstree = require('css-tree')
const postcss = require('postcss')

/** Marks a class written inside `:global(...)`, which keeps its own name. */
const GLOBAL_MARK = '__global__'

/** Comments and strings, which are passed over whole, then what {@link markGlobals} looks for. */
const TOKEN = /\/\*[^]*?\*\/|"(?:[^"\\]|\\[^])*"|'(?:[^'\\]|\\[^])*'|:global\(|[()]|\.(-?[A-Za-z_][\w-]*)/gu

/** Unwrap `:global(...)`, marking the class names inside it. */
function markGlobals(css) {
  /** Brackets open inside the `:global(` being read, itself included; 0 outside one. */
  let depth = 0
  return css.replaceAll(TOKEN, (text, name) => {
    if (depth === 0) { if (text === ':global(') depth = 1; return depth === 1 ? '' : text }
    if (text.endsWith('(')) depth++
    else if (text === ')' && --depth === 0) return ''
    return name === undefined ? text : `.${GLOBAL_MARK}${name}`
  })
}

/** Write nested rules out with their parents' selectors; a sheet without any stays as it is. */
function unnest(css, filename) {
  const root = postcss.parse(css, { from: filename })
  let found = false
  root.walkRules((rule) => { if (/^(?:rule|atrule)$/u.test(rule.parent.type) && rule.parent.selectors !== undefined) found = true })
  root.walkAtRules('media', (rule) => { if (rule.parent.type === 'rule') found = true })
  if (!found) return css
  const out = postcss.root()
  /** `outer`: the selectors around these nodes; `into`: where their rules go, the sheet or a media block. */
  const write = (nodes, outer, into) => {
    let own
    for (const node of nodes) {
      if (node.type === 'decl') {
        if (own === undefined) into.append(own = postcss.rule({ selectors: outer }))
        own.append(node.clone())
      } else if (node.type === 'rule') {
        own = undefined
        write(node.nodes, outer === undefined ? node.selectors : outer.flatMap(parent => node.selectors.map(entry => entry.includes('&') ? entry.replaceAll('&', parent) : `${parent} ${entry}`)), into)
      } else if (node.type === 'atrule' && node.name === 'media') {
        own = undefined
        const block = postcss.atRule({ name: 'media', params: node.params })
        into.append(block)
        write(node.nodes, outer, block)
      } else if (node.type === 'atrule') into.append(node.clone())
    }
  }
  write(root.nodes, undefined, out)
  return out.toString()
}

/** @returns a compiler for one stylesheet's selectors, which also records the class names it meets. */
function selectorCompiler(scopeClass) {
  function compound() { return { c: [], a: [], p: [] } }
  function complex(node) {
    // Stored right to left: the element's own compound first, then [combinator, compound] pairs up the tree.
    const parts = [compound()]
    const combinators = []
    let pseudoElement
    let ids = 0
    for (const part of node.children) {
      const current = parts[parts.length - 1]
      switch (part.type) {
        case 'Combinator':
          combinators.push(part.name)
          parts.push(compound())
          break
        case 'TypeSelector':
          if (part.name !== '*') current.t = part.name.toLowerCase()
          break
        case 'ClassSelector':
          current.c.push(scopeClass(part.name))
          break
        case 'IdSelector':
          current.a.push(['id', '=', part.name])
          ids++
          break
        case 'AttributeSelector': {
          const value = part.value === null ? undefined : part.value.type === 'String' ? part.value.value : part.value.name
          current.a.push(value === undefined ? [part.name.name] : [part.name.name, part.matcher, value])
          break
        }
        case 'PseudoElementSelector':
          pseudoElement = part.name
          break
        case 'PseudoClassSelector': {
          if (part.name === 'before' || part.name === 'after') {
            pseudoElement = part.name
            break
          }
          const argument = part.children?.first
          if (argument?.type === 'SelectorList') current.p.push([part.name, argument.children.toArray().map(complex)])
          else if (argument !== undefined && argument !== null) current.p.push([part.name, csstree.generate(argument)])
          else current.p.push([part.name])
          break
        }
        default:
          throw new Error(`compile-css: unknown selector part ${part.type}`)
      }
    }
    const chain = parts.reverse()
    const links = combinators.reverse()
    const compiled = { m: chain[0], s: specificity(chain, ids) }
    if (chain.length > 1) compiled.u = chain.slice(1).map((entry, index) => [links[index], entry])
    if (pseudoElement !== undefined) compiled.e = pseudoElement
    return compiled
  }
  return complex
}

/** The weight of a selector: 10000 for an id, 100 for a class, an attribute or a pseudo-class, 1 for a tag. */
function specificity(chain, ids) {
  // An id stands in its compound as an attribute, which counts one class of its weight.
  let classes = ids * 99
  let types = 0
  for (const entry of chain) {
    if (entry.t !== undefined) types++
    classes += entry.c.length + entry.a.length
    for (const [name, argument] of entry.p) {
      if (name === 'where') continue
      if (Array.isArray(argument)) classes += Math.max(0, ...argument.map(inner => inner.s / 100))
      else classes++
    }
  }
  return Math.round(classes * 100) + types
}

/**
 * Compile one stylesheet.
 * @param {string} source - CSS text.
 * @param {string} filename - absolute path, which decides whether names are scoped.
 * @returns {{ rules: object[], keyframes: object, classes: Record<string, string> }}
 */
function compileCss(source, filename) {
  const scoped = filename.endsWith('.module.css')
  const scope = crypto.createHash('sha1').update(filename.replace(/^.*\/(?:packages|vendor)\//u, '')).digest('hex').slice(0, 6)
  const classes = {}
  const keyframes = {}
  const rules = []
  const scopeName = name => scoped ? `${name}_${scope}` : name
  const scopeClass = (raw) => {
    if (raw.startsWith(GLOBAL_MARK)) return raw.slice(GLOBAL_MARK.length)
    return (classes[raw] ??= scopeName(raw))
  }
  const compileSelector = selectorCompiler(scopeClass)
  const ast = csstree.parse(markGlobals(unnest(source, filename)), { parseValue: false, parseCustomProperty: false })

  function declarations(block) {
    const out = []
    for (const node of block.children) {
      if (node.type !== 'Declaration') continue
      const value = csstree.generate(node.value).trim()
      out.push(node.important ? [node.property, value, 1] : [node.property, value])
    }
    return out
  }
  function walk(children, media) {
    for (const node of children) {
      if (node.type === 'Rule') {
        if (node.prelude.type !== 'SelectorList') throw new Error(`compile-css: unreadable selector in ${filename}`)
        const d = declarations(node.block)
        const selectors = node.prelude.children.toArray().map(compileSelector)
        if (d.length === 0) continue
        rules.push(media.length === 0 ? { s: selectors, d } : { s: selectors, d, q: media })
      } else if (node.type === 'Atrule') {
        const prelude = node.prelude === null ? '' : csstree.generate(node.prelude)
        if (node.name === 'media') walk(node.block.children, [...media, prelude])
        else if (/^(?:-webkit-)?keyframes$/u.test(node.name)) {
          const frames = {}
          for (const frame of node.block.children) {
            for (const key of csstree.generate(frame.prelude).split(',')) {
              frames[key.trim()] = [...(frames[key.trim()] ?? []), ...declarations(frame.block)]
            }
          }
          keyframes[prelude] = { name: scopeName(prelude), frames }
        }
        // `@supports`, `@font-face`, `@charset`, vendor and starting-style blocks state browser specifics the engine has
        // no equivalent for; fonts are bundled with the app.
      }
    }
  }
  walk(ast.children, [])
  return { rules, keyframes, classes }
}

/** @returns JavaScript source registering the compiled sheet and exporting its class names. */
function cssModuleSource(source, filename) {
  const sheet = compileCss(source, filename)
  return [
    `const { registerSheet } = require('@aeven-native/dom/sheet');`,
    `const classes = registerSheet(${JSON.stringify(sheet)});`,
    `Object.defineProperty(exports, '__esModule', { value: true });`,
    `exports.default = classes;`,
  ].join('\n')
}

module.exports = { compileCss, cssModuleSource }
