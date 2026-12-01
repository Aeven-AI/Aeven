/**
 * The source view's grammar for a file, chosen by its extension. The grammars are bundled rather than loaded on
 * demand: the client's module loader serves one file per plugin, so a split-off chunk would never arrive. HTML and XML
 * leave tags unclosed as typed: an inserted closing tag doubles the one a reader types out of habit.
 * @module
 */
import type { Extension } from '@codemirror/state'
import { StreamLanguage } from '@codemirror/language'
import { css as cssLanguage } from '@codemirror/lang-css'
import { html } from '@codemirror/lang-html'
import { javascript } from '@codemirror/lang-javascript'
import { json } from '@codemirror/lang-json'
import { markdown } from '@codemirror/lang-markdown'
import { python } from '@codemirror/lang-python'
import { xml } from '@codemirror/lang-xml'
import { yaml } from '@codemirror/lang-yaml'
import { shell } from '@codemirror/legacy-modes/mode/shell'

/**
 * The grammar for a file name's extension.
 * @param name - the file's name.
 * @returns the language support, or an empty extension for a file without a bundled grammar.
 */
export function grammarFor(name: string): Extension {
  const extension = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1).toLowerCase() : ''
  switch (extension) {
    case 'html': case 'htm': case 'svelte': case 'vue': return html({ autoCloseTags: false })
    case 'css': case 'scss': case 'less': return cssLanguage()
    case 'js': case 'mjs': case 'cjs': return javascript()
    case 'jsx': return javascript({ jsx: true })
    case 'ts': case 'mts': case 'cts': return javascript({ typescript: true })
    case 'tsx': return javascript({ jsx: true, typescript: true })
    case 'json': case 'jsonc': case 'webmanifest': return json()
    case 'md': case 'markdown': case 'mdx': return markdown()
    case 'py': case 'pyw': return python()
    case 'xml': case 'svg': case 'plist': return xml({ autoCloseTags: false })
    case 'yml': case 'yaml': return yaml()
    case 'sh': case 'bash': case 'zsh': return StreamLanguage.define(shell)
    default: return []
  }
}
