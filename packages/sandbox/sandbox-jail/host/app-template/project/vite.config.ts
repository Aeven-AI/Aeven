import { readFileSync } from 'node:fs'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig, type Plugin } from 'vite'

/**
 * Where Æven installed this app's packages once for every app, it also prebuilt them: a build leaves those packages
 * out and the page loads them through the import map beside them. Elsewhere, such as after `npm install`, this adds
 * nothing and the build bundles every package.
 */
function sharedPackages(): Plugin | undefined {
  let map: { imports: Record<string, string> }
  try {
    map = JSON.parse(readFileSync(new URL('./node_modules/.aeven/importmap.json', import.meta.url), 'utf8'))
  } catch {
    return undefined
  }
  const shared = new Set(Object.keys(map.imports))
  return {
    name: 'aeven-shared-packages',
    apply: 'build',
    config: () => ({ build: { rolldownOptions: { external: (id: string) => shared.has(id) } } }),
    transformIndexHtml: () => [{ tag: 'script', attrs: { type: 'importmap' }, children: JSON.stringify(map), injectTo: 'head-prepend' }],
  }
}

export default defineConfig({
  // The shared packages are read-only, so Vite keeps its cache in the app's own folder.
  cacheDir: '.vite',
  plugins: [tailwindcss(), sharedPackages()],
  resolve: { alias: { '@': new URL('./src', import.meta.url).pathname } },
  build: {
    reportCompressedSize: false,
    // Re-exports a module does not use, such as the icons of lucide-react it does not import, are never compiled.
    rolldownOptions: { experimental: { lazyBarrel: true } },
  },
})
