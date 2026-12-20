/** The files a command's own text writes, and which of a Turn's files are the code of the apps it worked on. */
import { describe, expect, it } from 'vitest'
import { shellWrites } from '@aeven/session-turn-outline/src/produced.ts'
import { appCode } from '@aeven/session-turn-outline/src/preview-page.ts'
import type { ProducedPath } from '@aeven/session-turn-outline/src/produced.ts'

describe('the files a command\'s text writes', () => {
  it('reads copies, moves and edits in place beside redirections', () => {
    expect(shellWrites('cp "$S/draft.ts" shop/src/cart.ts && mv old.css "shop/src/new look.css"; sed -i \'\' "s/a/b/" shop/src/app.tsx')).toEqual([
      'shop/src/cart.ts', 'shop/src/new look.css', 'shop/src/app.tsx',
    ])
    expect(shellWrites('cd shop && sed -i.bak -e "s/a > b/c/" src/a.ts 2>/dev/null && echo ok > log.txt', '/work')).toEqual([
      '/work/shop/src/a.ts', '/work/shop/log.txt',
    ])
  })

  it('names no file where a copy\'s target is a folder, a pattern or a variable', () => {
    expect(shellWrites('cp a.ts b.ts shop/src; cp a.ts shop/src/; mv a.ts "$DIR/b.ts"; cp *.ts shop/*.ts; cp a.ts b.ts src/..')).toEqual([])
    expect(shellWrites('sed "s/a/b/" shop/src/app.tsx; echo "cp a.ts b.ts"')).toEqual([])
  })

  it('leaves out hidden files, packages and temporary ones a copy or a script writes', () => {
    expect(shellWrites('cp .env.example shop/.env.local; cp a.js shop/node_modules/a/index.js; cp a.png .cache/a.png; cp a.ts /tmp/a.ts')).toEqual([])
    expect(shellWrites("python3 - <<'PY'\nopen('shop/.env.local', 'w').write('KEY=1')\nopen('/tmp/out.json', 'w')\nPY")).toEqual([])
  })

  it('reads the Python and Node scripts a command carries, each from the folder it runs in', () => {
    expect(shellWrites([
      "cd shop && python3 - <<'PY'",
      'from pathlib import Path',
      "p = Path('src/cart.ts')",
      "q = Path('src/only-read.ts')",
      's = p.read_text() + q.read_text()',
      'p.write_text(s)',
      "Path('src/new.ts').write_text('x')",
      "with open('src/list.json', 'w') as f: f.write('[]')",
      "print(open('src/read.json').read())",
      'PY',
      "node - <<'JS'",
      "fs.writeFileSync('src/theme.css', css)",
      'await writeFile(`src/${name}.css`, css)',
      'JS',
      'echo done > build.log',
    ].join('\n'))).toEqual(['shop/src/cart.ts', 'shop/src/new.ts', 'shop/src/list.json', 'shop/src/theme.css', 'shop/build.log'])
  })

  it('reads no file from a here-document that is not run', () => {
    expect(shellWrites("cat > notes.md <<'EOF'\nopen('src/a.ts', 'w')\ncp a.ts b.ts\nEOF")).toEqual(['notes.md'])
  })
})

describe('the code of the apps a Turn worked on', () => {
  const file = (path: string, more: Partial<ProducedPath> = {}): ProducedPath => ({ path, created: false, seq: 0, ...more })

  it('is every file of the app whose page is previewed', () => {
    const page = file('shop/index.html', { declared: true, appEntry: true })
    const isCode = appCode([page, file('shop/icon.png', { declared: true })], page)
    expect(['shop/src/cart.ts', 'shop/data.json', 'shopping/a.ts', 'a.ts'].map(isCode)).toEqual([true, true, false, false])
  })

  it('is the web code beside an index page the Turn changed, and not its other files', () => {
    const isCode = appCode([file('site/index.html')], undefined)
    expect(['site/src/app.css', 'site/cv.json', 'other/app.css'].map(isCode)).toEqual([true, false, false])
  })

  it('is none beside the page of a document or a page that was only looked at', () => {
    const document = appCode([file('letter/index.html'), file('letter/index.pdf', { declared: true })], undefined)
    expect(document('letter/style.css')).toBe(false)
    expect(appCode([file('ref/index.html', { appEntry: false })], undefined)('ref/style.css')).toBe(false)
  })
})
