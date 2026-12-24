/**
 * Babel plugin for the web client's sources: a free `document`, `window`, `navigator`, … reads the native document layer.
 * Binding them per file keeps React Native's own libraries from mistaking the app for a browser.
 */

const NAMES = new Set(['document', 'window', 'globalThis', 'self', 'navigator', 'location', 'history', 'localStorage', 'sessionStorage', 'matchMedia',
  'getComputedStyle', 'getSelection', 'requestIdleCallback', 'cancelIdleCallback', 'ResizeObserver', 'IntersectionObserver', 'MutationObserver', 'DOMRect', 'Element', 'HTMLElement', 'customElements', 'Node', 'HTMLInputElement',
  'HTMLTextAreaElement', 'HTMLButtonElement', 'HTMLSelectElement', 'HTMLMetaElement', 'HTMLImageElement', 'HTMLMediaElement', 'HTMLIFrameElement', 'HTMLFrameElement', 'HTMLAnchorElement',
  'HTMLVideoElement', 'HTMLAudioElement', 'HTMLCanvasElement', 'HTMLFormElement', 'HTMLDialogElement', 'SVGElement', 'Event', 'CustomEvent', 'KeyboardEvent', 'MouseEvent', 'PointerEvent', 'InputEvent',
  'PopStateEvent', 'WheelEvent', 'FocusEvent', 'DragEvent', 'ClipboardEvent', 'TouchEvent', 'screen', 'innerWidth', 'innerHeight', 'Image', 'Audio', 'Notification', 'addEventListener', 'removeEventListener', 'DOMParser',
  'fetch', 'open', 'Blob', 'File', 'FileReader', 'FormData', 'MediaRecorder', 'AudioContext', 'AudioWorkletNode', 'MediaStream', 'devicePixelRatio'])

module.exports = function bindGlobals({ types: t }) {
  return {
    name: 'aeven-bind-globals',
    visitor: {
      Program: {
        exit(program) {
          let local
          const bound = () => {
            if (local === undefined) {
              local = program.scope.generateUidIdentifier('native')
              program.unshiftContainer('body', t.importDeclaration([t.importNamespaceSpecifier(local)], t.stringLiteral('@aeven-native/dom/globals')))
            }
            return t.cloneNode(local)
          }
          program.traverse({
            // Metro bundles every module, so an address only known at run time cannot be imported.
            CallExpression(path) {
              if (path.node.callee.type !== 'Import' || t.isStringLiteral(path.node.arguments[0]) || t.isTemplateLiteral(path.node.arguments[0], { expressions: [] })) return
              path.replaceWith(t.callExpression(t.memberExpression(t.identifier('Promise'), t.identifier('reject')), [t.newExpression(t.identifier('Error'), [t.stringLiteral('This module is only available in the browser')])]))
            },
            ReferencedIdentifier(path) {
              const { name } = path.node
              if (path.node.type !== 'Identifier' || !NAMES.has(name) || path.scope.hasBinding(name, true)) return
              if (path.parentPath.isTSType?.() || path.findParent(parent => parent.isTSType?.() || parent.isTSInterfaceDeclaration?.() || parent.isTSTypeAliasDeclaration?.())) return
              const value = name === 'document' ? t.memberExpression(bound(), t.identifier('document'))
                : name === 'window' || name === 'globalThis' || name === 'self' ? t.memberExpression(bound(), t.identifier('window'))
                  : t.memberExpression(t.memberExpression(bound(), t.identifier('window')), t.identifier(name))
              if (path.parentPath.isUnaryExpression({ operator: 'typeof' }) || !path.parentPath.isObjectProperty({ shorthand: true })) path.replaceWith(value)
              else { path.parentPath.node.shorthand = false; path.replaceWith(value) }
              path.skip()
            },
          })
        },
      },
    },
  }
}
