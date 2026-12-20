/**
 * Require every store of account data to say how it reaches the account's other devices and its open pages.
 *
 * A plugin that keeps something for a person works on the Host it was written on long before anyone opens the same
 * account elsewhere, so a missing path to the other devices, or to a page that is already open, shows only as stale
 * data on somebody's second screen. This gate finds each such store in source and looks it up in
 * {@link ACCOUNT_STORES}; a store nobody described fails, as does a description whose document, event, or listening
 * page is gone. Each synced document also needs its case in the test that runs several devices
 * (`apps/cli/tests/devices/store-cases.ts`), which this gate finds without starting a device.
 *
 * It also refuses a Consumer that answers one of the shared sync questions with its own copy of the rule, see
 * {@link findCopiedRules}.
 *
 * A store is one of: a storage domain, an `accountData` source, a synced document a plugin opens, a folder it shares
 * through file sync, or files it names by account.
 */
import { existsSync, globSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import ts from 'typescript'
import { API_REMOTE_FORWARDED_EVENTS } from '../packages/api/remotes/src/remote-events.ts'
import { STORE_CASES, type StoreCase } from '../apps/cli/tests/devices/store-cases.ts'
import { ACCOUNT_STORES, type AccountStore } from './account-stores.ts'

const root = resolve(import.meta.dirname, '..')

/** Packages that provide synchronization or account storage to others and keep nothing of their own in it. */
const PROVIDERS = [
  'packages/sync/sync/', 'packages/sync/sync-yjs/', 'packages/sync/file-sync', 'packages/util/', 'packages/experimental/',
  'packages/host/account-data/', 'packages/extensions/tool-cordis/',
]

/** Where the test that runs several devices states its case for each synced document. */
const DEVICE_CASES = 'apps/cli/tests/devices/store-cases.ts'

/** Functions naming a file or directory after an account. */
const ACCOUNT_PATHS = new Set(['accountHomePath', 'accountDirectoryName'])

/** One place a source file keeps account data. */
export interface FoundStore {
  /** The package directory, and what the store is, as {@link ACCOUNT_STORES} keys it. */
  readonly id: string
  readonly file: string
  readonly line: number
}

/** The string a property of an object literal holds, when it is written as one. */
function textProperty(node: ts.Node | undefined, name: string): string | undefined {
  if (node === undefined || !ts.isObjectLiteralExpression(node)) return undefined
  for (const member of node.properties) {
    if (!ts.isPropertyAssignment(member) || !ts.isIdentifier(member.name) || member.name.text !== name) continue
    if (ts.isStringLiteral(member.initializer)) return member.initializer.text
  }
  return undefined
}

/**
 * Find every store of account data in one source file.
 * @param file - repository-relative path with `/` separators.
 * @param text - the file's contents.
 * @returns the stores in source order.
 */
export function findAccountStores(file: string, text: string): FoundStore[] {
  if (PROVIDERS.some(prefix => file.startsWith(prefix))) return []
  const owner = file.split('/').slice(0, 3).join('/')
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  const found: FoundStore[] = []
  const constants = new Map<string, string>()
  const add = (node: ts.Node, what: string): void => {
    found.push({ id: `${owner}: ${what}`, file, line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1 })
  }
  const collect = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && ts.isStringLiteral(node.initializer)) {
      constants.set(node.name.text, node.initializer.text)
    }
    ts.forEachChild(node, collect)
  }
  collect(source)
  const visit = (node: ts.Node): void => {
    if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'AccountRecords') {
      add(node, `document ${textProperty(node.arguments?.[1], 'document') ?? '?'}`)
    }
    if (ts.isCallExpression(node)) {
      const callee = node.expression
      const name = ts.isPropertyAccessExpression(callee) ? callee.name.text : ts.isIdentifier(callee) ? callee.text : ''
      const on = ts.isPropertyAccessExpression(callee) ? callee.expression.getText(source) : ''
      if (name === 'defineDomain') add(node, `domain ${textProperty(node.arguments[0], 'name') ?? '?'}`)
      else if (name === 'register' && /\baccountData$/u.test(on)) add(node, `account data ${textProperty(node.arguments[0], 'name') ?? '?'}`)
      else if (name === 'openDocument' && /\bsync$/u.test(on)) {
        const document = node.arguments[1]
        add(node, `document ${document === undefined
          ? '?'
          : ts.isStringLiteral(document) ? document.text : constants.get(document.getText(source)) ?? document.getText(source)}`)
      } else if (name === 'share' && /\bfileSync$/u.test(on)) add(node, 'shared folder')
      else if (ACCOUNT_PATHS.has(name) || (name === 'encodeURIComponent' && node.arguments[0]?.getText(source) === 'owner')) {
        add(node, 'files by account')
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return found
}

/** Sources that hand a sync status on to pages instead of deciding by it. */
const STATUS_FORWARDERS = ['packages/api/sync-controller/']

/**
 * Find where a source decides by itself whether an account's history arrived, a folder is complete, or a device is
 * present. Two copies of such a rule that differ make two devices, or two features, act on different answers.
 * @param file - repository-relative path with `/` separators.
 * @param text - the file's contents.
 * @returns one message per copy, naming the function to call.
 */
export function findCopiedRules(file: string, text: string): string[] {
  if ([...PROVIDERS, ...STATUS_FORWARDERS].some(prefix => file.startsWith(prefix))) return []
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  const problems: string[] = []
  const add = (node: ts.Node, what: string): void => {
    problems.push(`${file}:${String(source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1)} ${what}`)
  }
  const visit = (node: ts.Node): void => {
    const reads = (ts.isPropertyAccessExpression(node) && node.name.text === 'catchingUp')
      || (ts.isBindingElement(node) && (node.propertyName ?? node.name).getText(source) === 'catchingUp')
    if (reads) add(node, 'decides whether the account\'s history arrived; call caughtUp from @aeven/sync')
    if (ts.isBinaryExpression(node)) {
      const sides = [node.left, node.right].map(side => side.getText(source))
      const names = (name: string): boolean => sides.some(side => new RegExp(`\\.${name}$`, 'u').test(side))
      if (names('needFiles') && names('failedFiles')) {
        add(node, 'decides whether a folder is complete; call folderSettled or missingFiles from @aeven/file-sync')
      }
      if (node.operatorToken.kind === ts.SyntaxKind.MinusToken && /\.seenAt$/u.test(sides[1] ?? '')) {
        add(node, 'decides whether a device is present; call devicePresent or deviceGone from @aeven/sync')
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return problems
}

/** The sources a description is checked against. */
export interface SyncSources {
  /** Every Host source, by repository-relative path. */
  readonly host: ReadonlyMap<string, string>
  /** Every browser source, by repository-relative path. */
  readonly client: ReadonlyMap<string, string>
  /** Events the Host sends to open pages. */
  readonly forwarded: ReadonlySet<string>
}

/**
 * Check the found stores against their descriptions.
 * @param found - every store in source.
 * @param stores - the description of each, by id.
 * @param sources - what the descriptions are checked against.
 * @returns one message per problem; empty when every store is described and every description holds.
 */
export function checkAccountStores(
  found: readonly FoundStore[], stores: Readonly<Record<string, AccountStore>>, sources: SyncSources,
): string[] {
  const problems: string[] = []
  const ids = new Set(found.map(store => store.id))
  const told = new Set<string>()
  for (const store of found) {
    if (Object.hasOwn(stores, store.id) || told.has(store.id)) continue
    told.add(store.id)
    problems.push(`${store.file}:${String(store.line)} keeps account data that scripts/account-stores.ts does not describe: "${store.id}"`)
  }
  const host = [...sources.host.values()]
  const client = [...sources.client.values()]
  for (const [id, { devices, pages }] of Object.entries(stores)) {
    if (!ids.has(id)) problems.push(`"${id}" is described in scripts/account-stores.ts and no longer in source`)
    if ('document' in devices && !host.some(text => text.includes(`'${devices.document}'`))) {
      problems.push(`"${id}" names the synced document "${devices.document}", which no source opens`)
    }
    if (!('event' in pages)) continue
    if (!sources.forwarded.has(pages.event)) problems.push(`"${id}" names the event "${pages.event}", which packages/api/remotes/src/remote-events.ts does not forward`)
    const named = (text: string): boolean => text.includes(`'${pages.event}'`) && (pages.kind === undefined || text.includes(`'${pages.kind}'`))
    if (!client.some(named)) problems.push(`"${id}" names the event "${pages.event}"${pages.kind === undefined ? '' : ` of kind "${pages.kind}"`}, which no page listens to`)
  }
  return problems
}

/**
 * Check that the device test has a case for every synced document, and that each case it refers to is there.
 * @param stores - the description of each store, by id.
 * @param cases - the case of each document, by name.
 * @param read - the text of a repository file, or undefined when there is none.
 * @returns one message per problem; empty when every document has its case.
 */
export function checkDeviceCases(
  stores: Readonly<Record<string, AccountStore>>, cases: Readonly<Record<string, StoreCase>>, read: (file: string) => string | undefined,
): string[] {
  const problems: string[] = []
  const documents = new Set(Object.values(stores).flatMap(({ devices }) => 'document' in devices ? [devices.document] : []))
  for (const document of documents) {
    if (!Object.hasOwn(cases, document)) problems.push(`the synced document "${document}" has no case in ${DEVICE_CASES}`)
  }
  for (const [document, covered] of Object.entries(cases)) {
    if (!documents.has(document)) problems.push(`${DEVICE_CASES} has a case for "${document}", which no store names`)
    if ('spec' in covered && read(covered.spec) === undefined) problems.push(`the case of "${document}" names ${covered.spec}, which does not exist`)
    if ('scenario' in covered && read(`apps/cli/tests/devices/${covered.file}`)?.includes(`'${covered.scenario}'`) !== true) {
      problems.push(`the case of "${document}" names the scenario "${covered.scenario}", which ${covered.file} does not have`)
    }
  }
  return problems
}

/**
 * Read the repository's sources.
 * @returns the Host and browser sources and the forwarded events.
 * @throws when a glob matches nothing, which would make the gate pass by reading nothing.
 */
export function readSources(): SyncSources {
  const read = (pattern: string): string[] => globSync(pattern, { cwd: root }).map(file => file.replaceAll('\\', '/'))
  const all = [...read('packages/*/*/src/**/*.ts'), ...read('packages/*/*/src/**/*.tsx')]
  const texts = (files: readonly string[]): Map<string, string> =>
    new Map(files.map(file => [file, readFileSync(resolve(root, file), 'utf8')]))
  const host = texts(all.filter(file => !file.includes('/src/client/')))
  const client = texts(all.filter(file => file.includes('/src/client/')))
  if (host.size === 0 || client.size === 0) throw new Error('verify-account-sync: read no sources; the globs no longer match.')
  return { host, client, forwarded: new Set(API_REMOTE_FORWARDED_EVENTS.map(({ event }) => event)) }
}

/**
 * Check this repository.
 * @returns one message per problem.
 */
export function scanRepository(): string[] {
  const sources = readSources()
  const read = (file: string): string | undefined => existsSync(resolve(root, file)) ? readFileSync(resolve(root, file), 'utf8') : undefined
  return [
    ...checkAccountStores([...sources.host].flatMap(([file, text]) => findAccountStores(file, text)), ACCOUNT_STORES, sources),
    ...checkDeviceCases(ACCOUNT_STORES, STORE_CASES, read),
    ...[...sources.host].flatMap(([file, text]) => findCopiedRules(file, text)),
  ]
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === import.meta.filename) {
  const problems = scanRepository()
  if (problems.length === 0) console.log(`verify-account-sync: ${String(Object.keys(ACCOUNT_STORES).length)} account stores say how they reach other devices and open pages.`)
  else {
    console.error('verify-account-sync: account data must say how it reaches the account\'s other devices and open pages (packages/AGENTS.md).\n')
    for (const problem of problems) console.error(`  ${problem}`)
    process.exitCode = 1
  }
}
