/**
 * The source view picks a file's grammar by its extension, ignoring case, and leaves a file without a bundled
 * grammar unhighlighted.
 */
import { describe, expect, it } from 'vitest'
import { Language, LanguageSupport } from '@codemirror/language'
import { grammarFor } from '../src/client/grammar.ts'

/** The grammar's language name, or null for no grammar. */
function languageOf(name: string): string | null {
  const grammar = grammarFor(name)
  if (grammar instanceof LanguageSupport) return grammar.language.name
  if (grammar instanceof Language) return grammar.name
  return null
}

describe('grammarFor', () => {
  it.each([
    ['index.html', 'html'],
    ['INDEX.HTM', 'html'],
    ['site.css', 'css'],
    ['app.js', 'javascript'],
    ['App.tsx', 'typescript'],
    ['main.ts', 'typescript'],
    ['data.json', 'json'],
    ['README.md', 'markdown'],
    ['build_offline.py', 'python'],
    ['logo.svg', 'xml'],
    ['config.yaml', 'yaml'],
    ['run.sh', 'shell'],
  ])('reads %s as %s', (name, language) => {
    expect(languageOf(name)).toBe(language)
  })

  it('leaves a file without a bundled grammar unhighlighted', () => {
    expect(languageOf('notes.txt')).toBeNull()
    expect(languageOf('Makefile')).toBeNull()
  })
})
