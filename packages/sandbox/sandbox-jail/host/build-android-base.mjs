/**
 * Build the Android app every phone app of the cloud is put into by `make-android-app.mjs`: the phone template's own
 * packages compiled once, with placeholders for what an app changes. It needs the Android SDK, a Java runtime and
 * OpenSSL, so it runs on a developer's computer and not on the hosted machine, whose processor Google's build tools do
 * not support. Run it again whenever the template in the web-apps skill changes, and install the result with
 * `install-phone-template.sh`.
 *
 *   node build-android-base.mjs <work folder> <output folder>
 *
 * ANDROID_HOME and JAVA_HOME name the SDK and the runtime. The work folder keeps what makes a later build fast.
 * @module
 */
import { execFileSync } from 'node:child_process'
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const TEMPLATE = join(HERE, '../../../preset/agent-presets/presets/aeven/skills/web-apps/templates/expo')
/** What an app replaces. Each text occurs nowhere else, so it is found without knowing where it stands. */
const PLACEHOLDERS = {
  package: 'app.aeven.base', name: 'Aeven Base App', scheme: 'aevenbase', version: '0.0.0-aevenbase', style: 'aevenbase-style',
  // `nosensor`, which no Expo setting gives.
  orientation: 5,
}
const KEY = { store: 'debug.keystore', alias: 'androiddebugkey', password: 'android' }

const [work, output] = process.argv.slice(2).map(folder => resolve(folder))
const { ANDROID_HOME: sdk, JAVA_HOME: java } = process.env
if (work === undefined || output === undefined || sdk === undefined || java === undefined) {
  process.stderr.write('usage: ANDROID_HOME=… JAVA_HOME=… node build-android-base.mjs <work folder> <output folder>\n')
  process.exit(2)
}
const project = join(work, 'project')
const android = join(project, 'android')
const run = (program, args, cwd = project) => {
  execFileSync(program, args, { cwd, stdio: 'inherit', env: { ...process.env, CI: '1', EXPO_NO_TELEMETRY: '1' } })
}
/** Change a file, which must hold what is replaced. */
const change = (file, ...changes) => {
  let text = readFileSync(file, 'utf8')
  for (const [from, to] of changes) {
    if (!text.includes(from)) throw new Error(`${file} holds no ${JSON.stringify(from)}; the Expo template changed.`)
    text = text.replace(from, () => to)
  }
  writeFileSync(file, text)
}

mkdirSync(project, { recursive: true })
const lock = name => existsSync(join(project, name)) ? readFileSync(join(project, name), 'utf8') : undefined
const fits = lock('package-lock.json') === readFileSync(join(TEMPLATE, 'package-lock.json'), 'utf8') && existsSync(join(project, 'node_modules', '.package-lock.json'))
for (const entry of readdirSync(project)) if (entry !== 'node_modules') rmSync(join(project, entry), { recursive: true, force: true })
cpSync(TEMPLATE, project, { recursive: true, filter: path => !path.endsWith('node_modules') })
if (!fits) run('npm', ['ci', '--no-audit', '--no-fund'])

// Both layers of the icon newer phones cut to their own outline, so an app's can take their places. They differ, as the
// build keeps one copy of equal pictures. What they show is the icon of an app without one.
const Jimp = createRequire(createRequire(join(project, 'package.json')).resolve('@expo/image-utils/package.json'))('jimp-compact')
await new Jimp(1024, 1024, 0xe8e8eaff).writeAsync(join(project, 'background.png'))
await new Jimp(1024, 1024, 0).composite(new Jimp(300, 300, 0xa8a8b0ff).circle(), 362, 362).writeAsync(join(project, 'foreground.png'))
change(join(project, 'app.json'), ['"name": "app"', `"name": ${JSON.stringify(PLACEHOLDERS.name)}`],
  ['"scheme": "app"', `"scheme": "${PLACEHOLDERS.scheme}", "android": { "package": "${PLACEHOLDERS.package}", "adaptiveIcon": { "foregroundImage": "./foreground.png", "backgroundImage": "./background.png" } }`],
  ['"version": "1.0.0"', `"version": "${PLACEHOLDERS.version}"`])
run('node', ['node_modules/expo/bin/cli', 'prebuild', '--platform', 'android', '--no-install'])
change(join(android, 'app/src/main/AndroidManifest.xml'), ['android:screenOrientation="portrait"', 'android:screenOrientation="nosensor"'])
change(join(android, 'app/src/main/res/values/strings.xml'), ['>automatic<', `>${PLACEHOLDERS.style}<`])
// An app's pictures are no compiled resources here, so its code and pictures are read as files, side by side.
const application = join(android, 'app/src/main/java', ...PLACEHOLDERS.package.split('.'), 'MainApplication.kt')
change(application, ['import android.content.res.Configuration\n', 'import android.content.res.Configuration\nimport java.io.File\n'],
  ['        }\n    )\n', '        },\n      jsBundleFilePath = unpackedApp().absolutePath\n    )\n'],
  ['  override fun onCreate() {', `  /** The app's code and pictures, put on the phone once for each installed version. */
  private fun unpackedApp(): File {
    val home = File(filesDir, "aeven-app")
    val version = File(home, packageManager.getPackageInfo(packageName, 0).lastUpdateTime.toString())
    if (!version.exists()) {
      home.deleteRecursively()
      val staging = File(home, "staging")
      assets.open("aeven-app/files.txt").bufferedReader().readLines().filter { it.isNotEmpty() }.forEach { place ->
        val file = File(staging, place)
        file.parentFile?.mkdirs()
        assets.open("aeven-app/$place").use { from -> file.outputStream().use { from.copyTo(it) } }
      }
      check(staging.renameTo(version))
    }
    return File(version, "index.android.bundle")
  }

  override fun onCreate() {`])
run(join(java, 'bin', 'java'), [
  '-classpath', join(android, 'gradle/wrapper/gradle-wrapper.jar'), 'org.gradle.wrapper.GradleWrapperMain', '--project-dir', android,
  ':app:assembleRelease', '--no-daemon', '--console=plain', '-Pkotlin.compiler.execution.strategy=in-process', '-PreactNativeArchitectures=arm64-v8a',
])

const { readZip, signedPackage } = await import('./android-package.mjs')
rmSync(output, { recursive: true, force: true })
mkdirSync(output, { recursive: true })
const keystore = join(android, 'app', KEY.store)
const store = join(work, 'key.p12')
rmSync(store, { force: true })
run(join(java, 'bin', 'keytool'), ['-importkeystore', '-noprompt', '-srckeystore', keystore, '-srcstorepass', KEY.password, '-srcalias', KEY.alias,
  '-destkeystore', store, '-deststoretype', 'PKCS12', '-deststorepass', KEY.password])
const pem = kind => execFileSync('openssl', ['pkcs12', '-in', store, '-passin', `pass:${KEY.password}`, '-nodes', ...kind], { encoding: 'utf8' })
const block = (text, name) => new RegExp(`-----BEGIN ${name}-----[^-]+-----END ${name}-----`).exec(text)?.[0]
writeFileSync(join(output, 'key.pem'), `${block(pem(['-nocerts']), 'PRIVATE KEY')}\n`)
writeFileSync(join(output, 'certificate.der'), Buffer.from(block(pem(['-nokeys']), 'CERTIFICATE').split('\n').slice(1, -1).join(''), 'base64'))

const built = join(android, 'app/build/outputs/apk/release/app-release.apk')
const tools = join(sdk, 'build-tools')
const aapt = join(tools, readdirSync(tools).sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).at(-1), 'aapt2')
const resources = execFileSync(aapt, ['dump', 'resources', built], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 })
const SIZES = { mdpi: 48, hdpi: 72, xhdpi: 96, xxhdpi: 144, xxxhdpi: 192 }
// A layer is drawn on 108 units where the whole icon has 48.
const LAYER = 108 / 48
const icons = ['ic_launcher', 'ic_launcher_round', 'ic_launcher_foreground', 'ic_launcher_background'].flatMap((icon) => {
  const layer = /_(foreground|background)$/.exec(icon)?.[1]
  const lines = new RegExp(`mipmap/${icon}\\n((?: +\\(\\w+\\) \\(file\\).*\\n)+)`).exec(resources)?.[1] ?? ''
  return [...lines.matchAll(/\((\w+)\) \(file\) (\S+)/g)].filter(([, density]) => density in SIZES)
    .map(([, density, place]) => layer === undefined
      ? { place, size: SIZES[density], round: icon.endsWith('_round') }
      : { place, size: SIZES[density] * LAYER, layer })
})
if (icons.length !== 20 || new Set(icons.map(({ place }) => place)).size !== 20) throw new Error('The built app names no launcher icon for every size; the Expo template changed.')
writeFileSync(join(output, 'base.json'), `${JSON.stringify({ ...PLACEHOLDERS, icons }, null, 2)}\n`)
// The template's own code is not in what an app is put into.
const left = new Set(['assets/index.android.bundle', 'assets/app.config'])
const entries = readZip(readFileSync(built)).filter(entry => !left.has(entry.name))
writeFileSync(join(output, 'base.apk'), signedPackage(entries, readFileSync(join(output, 'key.pem'), 'utf8'), readFileSync(join(output, 'certificate.der'))))
// What the packages were, so it is put beside no others.
copyFileSync(join(project, 'package-lock.json'), join(output, 'package-lock.json'))
process.stdout.write(`build-android-base: ${output}\n`)
