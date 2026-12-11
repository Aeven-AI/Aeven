/**
 * The apps inside a copied project: an `.env` names the app's database by its reference, a copy's `.env` loses every
 * database line, and the copy files sit in `.aeven/copy/` of the app's folder.
 */
import { describe, expect, it } from 'vitest'
import { APP_FILE, COPY_FOLDER, STRUCTURE_FILE, copyFiles, databaseReference, namesDatabase, transferFiles, withoutDatabase } from '../src/app-copy.ts'

const ENV = [
  'VITE_AEVEN_DB_URL=https://db.aeven.app/abcdefghij012345',
  'VITE_AEVEN_DB_KEY=abcdefghij012345',
  'VITE_AEVEN_SIGN_IN_URL=https://chat.aeven.io/apps/authorize',
  'VITE_MAP_STYLE=light',
  '',
].join('\n')

describe('databaseReference', () => {
  it('reads the reference from the key line, quoted or not, with export', () => {
    expect(databaseReference(ENV)).toBe('abcdefghij012345')
    expect(databaseReference('export VITE_AEVEN_DB_KEY="abcdefghij012345"\n')).toBe('abcdefghij012345')
    expect(databaseReference("VITE_AEVEN_DB_KEY='abc'\r\n")).toBe('abc')
  })

  it('finds none in an env without the key line', () => {
    expect(databaseReference('VITE_MAP_STYLE=light\n')).toBeUndefined()
    expect(databaseReference('VITE_AEVEN_DB_URL=https://db.aeven.app/x\n')).toBeUndefined()
  })
})

describe('namesDatabase', () => {
  it('is true for any Æven database line and false otherwise', () => {
    expect(namesDatabase(ENV)).toBe(true)
    expect(namesDatabase('VITE_AEVEN_SIGN_IN_URL=https://x\n')).toBe(true)
    expect(namesDatabase('VITE_MAP_STYLE=light\nAEVEN=1\n')).toBe(false)
  })
})

describe('withoutDatabase', () => {
  it('keeps every other line as written, line endings included', () => {
    expect(withoutDatabase(ENV)).toBe('VITE_MAP_STYLE=light\n')
    expect(withoutDatabase('A=1\r\nVITE_AEVEN_DB_KEY=x\r\nB=2')).toBe('A=1\r\nB=2')
    expect(withoutDatabase('export VITE_AEVEN_DB_URL=x\n')).toBe('')
  })
})

describe('copyFiles', () => {
  const source = { sql: 'create table t (id int);\n', functions: ['book-slot'], secrets: ['STRIPE_SECRET_KEY'] }

  it('places the structure and the function and secret names in the app folder\'s copy folder', () => {
    expect([...copyFiles('apps/bakery', source)]).toEqual([
      [`apps/bakery/${COPY_FOLDER}/${STRUCTURE_FILE}`, 'create table t (id int);\n'],
      [`apps/bakery/${COPY_FOLDER}/${APP_FILE}`, '{\n  "functions": [\n    "book-slot"\n  ],\n  "secrets": [\n    "STRIPE_SECRET_KEY"\n  ]\n}\n'],
    ])
  })

  it('uses the project\'s own copy folder for an app at the project root', () => {
    expect([...copyFiles('', source).keys()]).toEqual(['.aeven/copy/structure.sql', '.aeven/copy/app.json'])
  })
})

describe('transferFiles', () => {
  it('names the site and the secrets whose values the transfer clears, in the app folder\'s transfer folder', () => {
    const files = transferFiles('shop/bakery', { siteId: 'site-1', name: 'bakery', secrets: ['STRIPE_SECRET_KEY'] })
    expect([...files.keys()]).toEqual(['shop/bakery/.aeven/transfer/app.json'])
    expect(JSON.parse(files.get('shop/bakery/.aeven/transfer/app.json')!)).toEqual({ name: 'bakery', secrets: ['STRIPE_SECRET_KEY'] })
  })

  it('uses the project\'s own transfer folder for an app at the project root', () => {
    expect([...transferFiles('', { siteId: 'site-1', name: 'bakery', secrets: [] }).keys()]).toEqual(['.aeven/transfer/app.json'])
  })
})
