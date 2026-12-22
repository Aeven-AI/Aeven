/** Metro transformer: compiles stylesheets for the native style engine and hands every other file to Expo's. */

const path = require('node:path')
const expo = require('@expo/metro-config/build/transform-worker/transform-worker')
const { cssModuleSource } = require('./compile-css')

module.exports = {
  ...expo,
  transform(config, projectRoot, filename, data, options) {
    if (!filename.endsWith('.css')) return expo.transform(config, projectRoot, filename, data, options)
    const source = cssModuleSource(data.toString('utf8'), path.resolve(projectRoot, filename))
    return expo.transform(config, projectRoot, `${filename}.js`, Buffer.from(source), options)
  },
}
