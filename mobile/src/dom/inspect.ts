/**
 * Development aid: answers questions about the mounted elements through the debugger, without any of their text.
 *
 * A release build runs without a debugger. One built with `EXPO_PUBLIC_AEVEN_INSPECT=1` evaluates the expression in an
 * `aeven://inspect` link and writes the answer to the system log; the variable is read at build time, so no other build
 * holds this code.
 */

import { Linking, Platform } from 'react-native'
import { File, Paths } from 'expo-file-system'
import { requireOptionalNativeModule } from 'expo'
import { compute } from './computed'
import { countMounted, dispatch, document, DomEvent, window, type DomElement } from './document'

function describe(element: DomElement): string {
  const rect = element.getBoundingClientRect()
  const style = element.node === undefined ? undefined : compute(element.node)
  const box = style === undefined ? '' : [style.display, ...Object.entries(style.box).filter(([, value]) => typeof value !== 'object').map(([name, value]) => `${name}:${String(value)}`)].join(' ')
  return `${element.localName}${element.className === '' ? '' : `.${element.className.split(' ').slice(0, 3).join('.')}`} [${[rect.x, rect.y, rect.width, rect.height].map(Math.round).join(',')}] ${box}`
}

/** Describe an element and its children down to a depth, one per line. */
function tree(element: DomElement, depth: number, indent = 0): string {
  return [`${'.'.repeat(indent)}${describe(element)}`, ...depth > 0 ? element.children.map(child => tree(child, depth - 1, indent + 1)) : []].join('\n')
}

/** Elements whose native box covers a point, innermost first. */
function at(x: number, y: number, count = 12): string { return document.elementsFromPoint(x, y).slice(0, count).map(describe).join('\n') }

if (__DEV__ || process.env.EXPO_PUBLIC_AEVEN_INSPECT === '1') (globalThis as Record<string, unknown>)['__dom'] = {
  document, window, tree: (selector: string, depth = 3) => { const found = document.querySelector(selector); return found === null ? 'none' : tree(found, depth) }, at, describe, compute, count: countMounted,
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- only an inspect build that asks for it loads it
  specimen: (text: string | undefined, top?: number, streaming?: boolean) => { (require('./specimen') as typeof import('./specimen')).specimen(text, top, streaming); return 'ok' },
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- only an inspect build that asks for it loads it
  sample: (name?: string) => { (require('./specimen') as typeof import('./specimen')).sample(name); return 'ok' },
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- only an inspect build that asks for it loads it
  thinking: (text?: string, running?: boolean) => { (require('./specimen') as typeof import('./specimen')).thinking(text, running); return 'ok' },
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- only an inspect build that asks for it loads it
  code: (text?: string, name?: string, look?: { wrap?: boolean; numbers?: boolean }) => { (require('./specimen') as typeof import('./specimen')).code(text, name, look); return 'ok' },
  versions: (before?: string, now?: string, name?: string) => { (require('./specimen') as typeof import('./specimen')).versions(before, now, name); return 'ok' },
  chat: (turns?: number, only?: number | string) => { (require('./specimen') as typeof import('./specimen')).chat(turns, only); return 'ok' },
  created: (count?: number) => { (require('./specimen') as typeof import('./specimen')).created(count); return 'ok' },
  panes: (rows?: number) => { (require('./specimen') as typeof import('./specimen')).panes(rows); return 'ok' },
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- only an inspect build that asks for it loads it
  sessions: (count?: number) => { (require('./specimen') as typeof import('./specimen')).sessions(count); return 'ok' },
  signIn: (path?: string) => { (require('./specimen') as typeof import('./specimen')).signIn(path); return 'ok' },
  click: (selector: string, index = 0) => { const found = document.querySelectorAll(selector)[index]; if (found === undefined) return 'none'; dispatch(found, new DomEvent('click', { bubbles: true, button: 0 })); return describe(found) },
}

if (process.env.EXPO_PUBLIC_AEVEN_INSPECT === '1') {
  console.log('AEVEN INSPECT BUILD')
  // A simulator asks before it opens a link, and nothing can tap its answer: there an expression is also taken from the
  // file `inspect-run.txt` in the app's documents, and its answer written to `inspect-ran.txt`.
  if (Platform.OS === 'ios') {
    setInterval(() => {
      const asked = new File(Paths.document, 'inspect-run.txt')
      if (!asked.exists) return
      const code = asked.textSync()
      asked.delete()
      void (async () => {
        let answer: string
        try {
          // eslint-disable-next-line no-eval -- the expression is what this aid evaluates
          const value = await ((0, eval)(code) as unknown)
          answer = typeof value === 'string' ? value : JSON.stringify(value) ?? 'undefined'
        } catch (error) { answer = `threw ${String(error)}` }
        const file = new File(Paths.document, 'inspect-ran.txt')
        file.create({ overwrite: true })
        file.write(answer)
      })()
    }, 200)
  }
  Linking.addEventListener('url', ({ url }) => {
    const [, id = '', code = ''] = /^aeven:\/\/inspect\/(\w+)\/([\w-]+)/u.exec(url) ?? []
    if (code === '') return
    void (async () => {
      let answer: string
      try {
        // eslint-disable-next-line no-eval -- the expression is what this aid evaluates
        const value = await ((0, eval)(atob(code.replaceAll('-', '+').replaceAll('_', '/'))) as unknown)
        answer = typeof value === 'string' ? value : JSON.stringify(value) ?? 'undefined'
      } catch (error) { answer = `threw ${String(error)}` }
      // An iOS release build writes none of JavaScript's log lines to the system log: the answer goes to a file in the app's documents.
      if (Platform.OS === 'ios') { const file = new File(Paths.document, `inspect-${id}.txt`); file.create({ overwrite: true }); file.write(answer); return }
      const text = encodeURIComponent(answer)
      const parts = Math.ceil(text.length / 3000)
      for (let part = 0; part < parts; part += 1) console.log(`[inspect ${id} ${part + 1}/${parts}] ${text.slice(part * 3000, (part + 1) * 3000)}`)
    })()
  })
}
