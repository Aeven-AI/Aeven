/**
 * Metro setup for running the web client's packages natively.
 *
 * Workspace names resolve through the repository's own `tsconfig.base.json` paths to their TypeScript sources. React,
 * React DOM and the element layer come from this app, so every module shares one React.
 */

const fs = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { getDefaultConfig } = require('expo/metro-config')

const repository = path.resolve(__dirname, '..')
const dom = path.join(__dirname, 'src/dom')
const config = getDefaultConfig(__dirname)

const text = fs.readFileSync(path.join(repository, 'tsconfig.base.json'), 'utf8')
const aliases = new Map([...text.slice(text.indexOf('"paths"')).matchAll(/"([^"]+)":\s*\["\.\/([^"]+)"\]/gu)].map(([, name, target]) => [name, path.join(repository, target)]))

const NATIVE = {
  'react': path.join(dom, 'react.ts'),
  'react/jsx-runtime': path.join(dom, 'jsx-runtime.ts'),
  'react/jsx-dev-runtime': path.join(dom, 'jsx-dev-runtime.ts'),
  'react-dom': path.join(dom, 'react-dom.ts'),
  'react-dom/client': path.join(dom, 'react-dom.ts'),
  'rehype-katex': path.join(__dirname, 'src/native/math.tsx'),
  'mermaid': path.join(__dirname, 'src/native/mermaid.tsx'),
}
const isShared = file => file.startsWith(`${repository}/packages/`) || file.startsWith(`${repository}/vendor/`)
const isRepositoryModule = file => file.startsWith(`${repository}/node_modules/`)

/** A path-mapped target as a file: itself, or its index. */
function sourceFile(target) {
  if (fs.existsSync(target) && fs.statSync(target).isFile()) return target
  for (const suffix of ['.ts', '.tsx', '/index.ts', '/index.tsx']) if (fs.existsSync(target + suffix)) return target + suffix
  return undefined
}

/** Workspace packages by name, for subpaths `tsconfig.base.json` does not list. */
const workspaces = new Map()
for (const group of fs.readdirSync(path.join(repository, 'packages'))) {
  const directory = path.join(repository, 'packages', group)
  if (!fs.statSync(directory).isDirectory()) continue
  for (const name of fs.readdirSync(directory)) {
    const manifest = path.join(directory, name, 'package.json')
    if (fs.existsSync(manifest)) workspaces.set(JSON.parse(fs.readFileSync(manifest, 'utf8')).name, path.join(directory, name))
  }
}

/** Resolve `@scope/name/sub` to the package's source, or to its built file when only the build has it. */
function workspaceFile(request) {
  const [scope, name, ...rest] = request.split('/')
  const directory = workspaces.get(`${scope}/${name}`)
  if (directory === undefined) return undefined
  const sub = rest.join('/')
  // `/remote` is the generated client of a Host service; only the build has it.
  const source = sub === 'remote' ? undefined : sourceFile(sub.startsWith('src/') ? path.join(directory, sub) : path.join(directory, 'src', sub))
  if (source !== undefined) return source
  const entry = JSON.parse(fs.readFileSync(path.join(directory, 'package.json'), 'utf8')).exports?.[sub === '' ? '.' : `./${sub}`]
  const built = typeof entry === 'string' ? entry : entry?.default
  return built === undefined ? undefined : sourceFile(path.join(directory, built))
}

/** Web modules with a hand-written native version: what a browser's contenteditable, camera and microphone do. */
const REPLACED = new Map([
  ['packages/client/ui-conversation/src/client/input/editor/ComposerContentEditable.tsx', 'ComposerContentEditable.tsx'],
  ['packages/client/ui-conversation/src/client/input/camera/capture.ts', 'camera-capture.ts'],
  ['packages/client/ui-voice-input/src/client/capture.ts', 'voice-capture.ts'],
  ['packages/client/ui-sidebar-meeting/src/client/capture.ts', 'meeting-capture.ts'],
  ['packages/client/ui-chat/src/client/chat/runway.ts', 'runway.ts'],
  ['packages/client/ui-sidebar-browser/src/client/mobile-engine.ts', 'browser-engine.ts'],
  ['packages/client/ui-settings-general/src/client/sheetMotion.ts', 'sheetMotion.ts'],
  ['packages/client/hypermarkdown/src/engine/element-tag.ts', 'element-tag.ts'],
  ['packages/client/hypermarkdown/src/engine/mermaid/pan-zoom.tsx', 'PanZoom.tsx'],
  ['packages/client/ui-deliverables/src/client/FileRows.tsx', 'FileRows.tsx'],
  ['packages/client/ui-auth-aeven/src/client/auth/com/MarkBackdrop.tsx', 'MarkBackdrop.tsx'],
  ['packages/client/ui-sidebar-files/src/client/CodeView.tsx', 'CodeView.tsx'],
  ['packages/client/ui-artifacts/src/client/ground.ts', 'ground.ts'],
  ['packages/client/ui-sidebar-files/src/client/VersionDiff.tsx', 'VersionDiff.tsx'],
  ['packages/client/ui-sidebar-files/src/client/store-icon.ts', 'store-icon.ts'],
].map(([web, native]) => [path.join(repository, web), path.join(__dirname, 'src/native', native)]))

/** xterm.js draws in a browser's page; the native screen has the part of it the terminal pane uses. */
const TERMINAL = new Set(['@xterm/xterm', '@xterm/addon-fit'])

config.watchFolders = [path.join(repository, 'apps/web/src'), path.join(repository, 'packages'), path.join(repository, 'vendor'), path.join(repository, 'node_modules')]
config.transformerPath = require.resolve('./metro/transform-worker.js')
// Transformed files are cached by their own content; what else decides their output counts through this version.
config.cacheVersion = ['metro', 'src/native/styles'].flatMap(folder => fs.readdirSync(path.join(__dirname, folder)).sort().map(name => path.join(__dirname, folder, name)))
  .reduce((hash, file) => hash.update(file).update(fs.readFileSync(file)), createHash('sha1')).digest('hex')
config.resolver.sourceExts = [...new Set([...config.resolver.sourceExts, 'css'])]
config.resolver.unstable_enableSymlinks = true
// Mermaid runs in a page of its own (`mermaid.tsx`): its script goes along as a file, not as part of the bundle.
config.resolver.assetExts = [...config.resolver.assetExts, 'jslib']
fs.mkdirSync(path.join(__dirname, '.generated'), { recursive: true })
fs.copyFileSync(path.join(repository, 'packages/client/hypermarkdown/node_modules/mermaid/dist/mermaid.min.js'), path.join(__dirname, '.generated/mermaid.jslib'))
config.resolver.resolveRequest = (context, name, platform) => {
  const from = context.originModulePath
  if (isShared(from) && name.startsWith('.')) { const native = REPLACED.get(path.resolve(path.dirname(from), name)); if (native !== undefined) return { type: 'sourceFile', filePath: native } }
  if (name.startsWith('@aeven-native/dom')) return context.resolveRequest(context, path.join(dom, name.slice('@aeven-native/dom'.length)), platform)
  if (isShared(from) && TERMINAL.has(name)) return { type: 'sourceFile', filePath: path.join(__dirname, 'src/native/xterm.tsx') }
  if (isShared(from) && NATIVE[name] !== undefined) return { type: 'sourceFile', filePath: NATIVE[name] }
  // Libraries installed for the web client use this app's React.
  if (isRepositoryModule(from) && /^react(?:\/|$)/u.test(name)) return context.resolveRequest({ ...context, originModulePath: path.join(__dirname, 'index.ts') }, name, platform)
  // A font of such a library is registered with this app's React Native.
  if (isRepositoryModule(from) && name === 'react-native/asset-registry') return context.resolveRequest({ ...context, originModulePath: path.join(__dirname, 'index.ts') }, name, platform)
  if (isRepositoryModule(from) && /^react-dom(?:\/|$)/u.test(name)) return { type: 'sourceFile', filePath: NATIVE['react-dom'] }
  // Libraries the shared sources use, such as Lexical, come from the web client's own installation.
  if (!isShared(from) && /^(?:lexical|@lexical\/)/u.test(name) && !isRepositoryModule(from)) return context.resolveRequest({ ...context, originModulePath: path.join(repository, 'packages/client/ui-conversation/package.json') }, name, platform)
  if (!isShared(from) && name === 'katex') return context.resolveRequest({ ...context, originModulePath: path.join(repository, 'packages/client/hypermarkdown/package.json') }, name, platform)
  if (!isShared(from) && !isRepositoryModule(from) && /^@(?:codemirror|lezer)\//u.test(name)) return context.resolveRequest({ ...context, originModulePath: path.join(repository, 'packages/client/ui-sidebar-files/package.json') }, name, platform)
  const alias = aliases.get(name)
  if (alias !== undefined) { const filePath = sourceFile(alias); if (filePath !== undefined) return { type: 'sourceFile', filePath } }
  if (name.startsWith('@')) { const filePath = workspaceFile(name); if (filePath !== undefined) return { type: 'sourceFile', filePath } }
  if (name.includes('?')) return context.resolveRequest(context, name.replace(/\?.*$/u, ''), platform)
  return context.resolveRequest(context, name, platform)
}

module.exports = config
