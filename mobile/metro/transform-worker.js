/** Metro transformer: compiles stylesheets for the native style engine and hands every other file to Expo's. */

const fs = require('node:fs')
const path = require('node:path')
const expo = require('@expo/metro-config/build/transform-worker/transform-worker')
const { cssModuleSource } = require('./compile-css')

/** Rules a web stylesheet needs only when it is drawn natively, one file per web file of the same name. */
const ADDITIONS = path.resolve(__dirname, '../src/native/styles')

function additions(name) {
  const file = path.join(ADDITIONS, name)
  return fs.existsSync(file) ? `\n${fs.readFileSync(file, 'utf8')}` : ''
}

module.exports = {
  ...expo,
  transform(config, projectRoot, filename, data, options) {
    if (!filename.endsWith('.css')) return expo.transform(config, projectRoot, filename, data, options)
    const source = cssModuleSource(data.toString('utf8') + additions(path.basename(filename)), path.resolve(projectRoot, filename))
    return expo.transform(config, projectRoot, `${filename}.js`, Buffer.from(source), options)
  },
}
