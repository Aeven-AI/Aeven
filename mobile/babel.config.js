/** Babel setup: the app's own sources use Expo's preset; the web client's sources render through the native element layer. */

const path = require('node:path')

const repository = path.resolve(__dirname, '..')
const shared = new RegExp(`^${repository.replaceAll(/[.*+?^${}()|[\]\\]/gu, '\\$&')}/(?:packages|vendor)/`, 'u')

module.exports = (api) => {
  api.cache(true)
  return {
    overrides: [
      { test: file => file === undefined || !shared.test(file), presets: ['babel-preset-expo'] },
      // TypeScript is stripped here rather than by the preset, which rejects the `declare` fields these sources use.
      ...['.ts', '.tsx'].map(extension => ({
        test: file => file !== undefined && shared.test(file) && file.endsWith(extension),
        presets: [['babel-preset-expo', { jsxImportSource: '@aeven-native/dom' }]],
        plugins: [
          ['@babel/plugin-transform-typescript', { allowDeclareFields: true, isTSX: extension === '.tsx' }],
          require.resolve('./metro/bind-globals.js'),
        ],
      })),
      { test: file => file !== undefined && shared.test(file) && /\.(?:js|mjs|cjs|jsx|css)$/u.test(file), presets: ['babel-preset-expo'] },
    ],
  }
}
