/**
 * `aeven-build` in an image laid out as `install-app-template.sh` leaves it: a stand-in Vite in each template version
 * prints the version it ran from, so each case shows which installed packages the app was built with.
 */
import { execFile } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, readlink, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'

const SCRIPT = fileURLToPath(new URL('../host/aeven-build.sh', import.meta.url))

const OLD = { dependencies: { react: '19.3.1' }, devDependencies: { vite: '8.4.1' } }
const NEW = { dependencies: { '@supabase/supabase-js': '2.120.0', react: '19.3.1' }, devDependencies: { vite: '8.4.1' } }

const roots: string[] = []
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))) })

/** An image with template versions 1.0.0 (OLD) and 1.1.0 (NEW, `current`), and an empty app folder. */
async function image(): Promise<{ build: string; templates: string; app: string }> {
  const root = await mkdtemp(join(tmpdir(), 'aeven-build-'))
  roots.push(root)
  const templates = join(root, 'image', 'app-template')
  for (const [version, packages] of [['1.0.0', OLD], ['1.1.0', NEW]] as const) {
    await mkdir(join(templates, version, 'project'), { recursive: true })
    await writeFile(join(templates, version, 'project', 'package.json'), JSON.stringify({ name: 'app', ...packages }))
    await mkdir(join(templates, version, 'node_modules', 'vite', 'bin'), { recursive: true })
    await writeFile(join(templates, version, 'node_modules', 'vite', 'bin', 'vite.js'), `console.log('vite ${version}')`)
  }
  await symlink('1.1.0', join(templates, 'current'))
  await mkdir(join(root, 'image', 'bin'))
  const build = join(root, 'image', 'bin', 'aeven-build')
  await copyFile(SCRIPT, build)
  const app = join(root, 'app')
  await mkdir(app)
  return { build, templates, app }
}

/** Run the script in a folder; a failed run answers its exit code and error output instead of throwing. */
async function run(build: string, cwd: string, ...args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  try {
    const { stdout, stderr } = await promisify(execFile)('sh', [build, ...args], { cwd })
    return { code: 0, stdout, stderr }
  } catch (error) {
    const failed = error as { code: number; stdout: string; stderr: string }
    return { code: failed.code, stdout: failed.stdout, stderr: failed.stderr }
  }
}

describe('aeven-build', () => {
  it('links an app that arrived without node_modules to the version that declares exactly its packages, then builds', async () => {
    const { build, templates, app } = await image()
    await writeFile(join(app, 'package.json'), JSON.stringify({ name: 'shop', devDependencies: OLD.devDependencies, dependencies: OLD.dependencies }))
    const result = await run(build, app)
    expect(result).toMatchObject({ code: 0, stdout: 'vite 1.0.0\naeven-build: built dist/. Check it in the preview. There is no deploy pipeline: nothing publishes it on its own, and the published site keeps its previous version until the person publishes it, so never wait for or check the live site.\n' })
    expect(await readlink(join(app, 'node_modules'))).toBe(join(templates, '1.0.0', 'node_modules'))
  })

  it('refuses an app whose packages no installed version declares, and links nothing', async () => {
    const { build, app } = await image()
    await writeFile(join(app, 'package.json'), JSON.stringify({ name: 'shop', ...NEW, dependencies: { ...NEW.dependencies, lodash: '4.17.21' } }))
    const result = await run(build, app)
    expect(result.code).toBe(3)
    expect(result.stderr).toContain('differ from those Æven installed for every app')
    await expect(readlink(join(app, 'node_modules'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('keeps an app\'s own link, and refuses a folder without package.json as before', async () => {
    const { build, templates, app } = await image()
    await writeFile(join(app, 'package.json'), JSON.stringify({ name: 'shop', ...OLD }))
    await symlink(join(templates, '1.1.0', 'node_modules'), join(app, 'node_modules'))
    expect(await run(build, app)).toMatchObject({ code: 0, stdout: 'vite 1.1.0\naeven-build: built dist/. Check it in the preview. There is no deploy pipeline: nothing publishes it on its own, and the published site keeps its previous version until the person publishes it, so never wait for or check the live site.\n' })

    const empty = join(app, 'src')
    await mkdir(empty)
    expect(await run(build, empty)).toMatchObject({ code: 1, stderr: 'aeven-build: no app here; run it in a folder made by aeven-new-app\n' })
  })

  it('makes an Android file with what stands beside the packages the app links, and says when nothing does', async () => {
    const { build, templates, app } = await image()
    await writeFile(join(app, 'package.json'), JSON.stringify({ name: 'bites', ...OLD }))
    await writeFile(join(app, 'app.json'), '{}')
    const android = join(templates, '1.0.0', 'android')
    expect(await run(build, app, '--android', 'out.apk')).toMatchObject({ code: 3, stdout: '' })
    await mkdir(android)
    await writeFile(join(android, 'base.apk'), '')
    await writeFile(join(android, 'make-android-app.mjs'), 'console.log("made", process.argv[2])')
    expect(await run(build, app, '--android', 'out.apk')).toEqual({ code: 0, stdout: 'made out.apk\n', stderr: '' })
    expect(await run(build, app, '--android')).toMatchObject({ code: 2 })
  })
})
