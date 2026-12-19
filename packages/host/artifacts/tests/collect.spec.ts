/**
 * Reading a Session log into artifacts: created files of an artifact kind are listed once, newest first, with
 * their stored copy; source files, changes to files the Session did not create, and failed calls are not.
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { createMessage, createToolResultMessage, ToolCallId } from '@aeven/llm'
import SessionStore, { SessionId, SessionLogOffset } from '@aeven/session'
import type { Session, SessionEvent } from '@aeven/session'
import type {} from '@aeven/tools/types'
import { artifactKind, artifactName, collectArtifacts, htmlTitle, readableName } from '@aeven/host-artifacts'
import { withoutSourcePages } from '../src/collect.ts'

async function session(id: string): Promise<Session> {
  const ctx = new Context()
  await ctx.plugin(SessionStore)
  return ctx.sessions.create(SessionId(id))
}

let calls = 0

/** Append one tool call and its result in `turn`. */
function runTool(
  target: Session,
  turn: number,
  name: string,
  args: unknown,
  result: { text?: string; isError?: boolean; meta?: NonNullable<SessionEvent<'tool/result'>['data']['meta']> } = {},
): void {
  const callId = ToolCallId(`call-${String(++calls)}`)
  target.append('tool/call', { turn, step: 1, callId, name, arguments: JSON.stringify(args) })
  target.append('tool/result', {
    turn,
    step: 1,
    message: createToolResultMessage({
      callId,
      content: [{ type: 'text', text: result.text ?? 'ok' }],
      isError: result.isError ?? false,
    }),
    ...result.meta === undefined ? {} : { meta: result.meta },
  }, { surfaceOp: 'append' })
}

function collect(target: Session, inherited = 0) {
  return collectArtifacts(target.header, SessionLogOffset(inherited), target.snapshotEvents())
}

describe('artifact kinds', () => {
  it('classifies by extension, ignoring case and either path separator', () => {
    expect(artifactKind('/work/Deck.PPTX')).toBe('slides')
    expect(artifactKind('C:\\out\\report.pdf')).toBe('pdf')
    expect(artifactKind('site/index.html')).toBe('page')
    expect(artifactKind('notes.md')).toBe('document')
    expect(artifactKind('cat.webp')).toBe('image')
    expect(artifactKind('clip.mp4')).toBe('video')
    expect(artifactName('C:\\out\\report.pdf')).toBe('report.pdf')
  })

  it('leaves source, configuration and extensionless files out', () => {
    expect(artifactKind('src/index.ts')).toBeUndefined()
    expect(artifactKind('package.json')).toBeUndefined()
    expect(artifactKind('.gitignore')).toBeUndefined()
    expect(artifactKind('Makefile')).toBeUndefined()
  })
})

describe('collectArtifacts', () => {
  it('lists created files of an artifact kind with the Session that made them', async () => {
    const target = await session('made')
    target.append('turn/start', { turn: 1 })
    runTool(target, 1, 'write', { file_path: 'notes.md', content: 'x' }, { text: 'Created file notes.md' })
    runTool(target, 1, 'write', { file_path: 'src/a.ts', content: 'x' }, { text: 'Created file src/a.ts' })
    runTool(target, 1, 'bash', { command: 'render' }, {
      meta: { producedFiles: [{ path: '/work/cat.png', created: true, attachmentId: 'att-1' }] },
    })

    const artifacts = collect(target)
    expect(artifacts.map(item => item.path).sort()).toEqual(['/work/cat.png', 'notes.md'])
    expect(artifacts.find(item => item.path === '/work/cat.png')).toMatchObject({
      sessionId: 'made', name: 'cat.png', kind: 'image', attachmentId: 'att-1',
    })
    expect(artifacts.every(item => item.createdAt > 0)).toBe(true)
  })

  it('skips failed calls and changes to files the Session did not create', async () => {
    const target = await session('edits')
    target.append('turn/start', { turn: 1 })
    runTool(target, 1, 'write', { file_path: 'broken.md', content: 'x' }, { isError: true })
    runTool(target, 1, 'edit', { file_path: 'README.md', old_string: 'a', new_string: 'b' }, {
      meta: { diffs: [{ path: 'README.md', oldText: 'a', newText: 'b' }] },
    })

    expect(collect(target)).toEqual([])
  })

  it('lists a path created in two Turns once', async () => {
    const target = await session('twice')
    target.append('turn/start', { turn: 1 })
    runTool(target, 1, 'write', { file_path: 'page.html', content: '<p>' }, { text: 'Created file page.html' })
    target.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    target.append('turn/start', { turn: 2 })
    runTool(target, 2, 'bash', { command: 'build' }, { meta: { producedFiles: [{ path: 'page.html', created: true }] } })

    expect(collect(target).map(item => item.id)).toEqual(['twice:page.html'])
  })

  it('leaves the events a fork inherited to the parent Session', async () => {
    const target = await session('fork')
    target.append('turn/start', { turn: 1 })
    runTool(target, 1, 'write', { file_path: 'old.md', content: 'x' }, { text: 'Created file old.md' })
    const inherited = target.snapshotEvents().length
    target.append('turn/start', { turn: 2 })
    runTool(target, 2, 'write', { file_path: 'new.md', content: 'x' }, { text: 'Created file new.md' })

    expect(collect(target, inherited).map(item => item.path)).toEqual(['new.md'])
  })

  it('lists a Motion film whose call stored a page once, as a video still to render, and leaves its scene pages out', async () => {
    const target = await session('film')
    target.append('turn/start', { turn: 1 })
    runTool(target, 1, 'write', { file_path: '/work/launch/index.html', content: '<p>' }, { text: 'Created file /work/launch/index.html' })
    runTool(target, 1, 'write', { file_path: '/work/launch/compositions/intro.html', content: '<p>' }, { text: 'Created file intro.html' })
    runTool(target, 1, 'write', { file_path: '/work/other.html', content: '<p>' }, { text: 'Created file /work/other.html' })
    runTool(target, 1, 'show_motion', { composition: 'launch' }, { meta: { compositionDir: '/work/launch', durationSeconds: 3 } })
    runTool(target, 1, 'show_motion', { composition: 'launch' }, {
      meta: { compositionDir: '/work/launch', durationSeconds: 5, film: { attachmentId: 'film-2', name: 'launch.html' } },
    })

    const artifacts = collect(target)
    expect(artifacts.map(item => [item.kind, item.name]).sort()).toEqual([['page', 'other.html'], ['video', 'launch.mp4']])
    const film = artifacts.find(item => item.kind === 'video')
    expect(film).toMatchObject({
      id: 'film:/work/launch', path: '/work/launch/renders/launch.mp4', callId: `call-${String(calls)}`, pending: true,
    })
    // The stored page is not the artifact's copy.
    expect(film?.attachmentId).toBeUndefined()
  })

  it('lists no film for a composition folder no call showed', async () => {
    const target = await session('unshown')
    target.append('turn/start', { turn: 1 })
    runTool(target, 1, 'write', { file_path: '/work/launch/index.html', content: '<div data-composition-id="main">' }, { text: 'Created file /work/launch/index.html' })
    runTool(target, 1, 'review_motion', { composition: 'launch' }, { meta: { compositionDir: '/work/launch' } })

    expect(collect(target).filter(item => item.kind === 'video')).toEqual([])
  })

  it('lists a Motion film stored as a video as that video, once, at its latest call', async () => {
    const target = await session('video-film')
    target.append('turn/start', { turn: 1 })
    runTool(target, 1, 'write', { file_path: '/work/launch/index.html', content: '<p>' }, { text: 'Created file /work/launch/index.html' })
    runTool(target, 1, 'write', { file_path: '/work/launch/compositions/intro.html', content: '<p>' }, { text: 'Created file intro.html' })
    for (const attachmentId of ['video-1', 'video-2']) {
      runTool(target, 1, 'show_motion', { composition: 'launch' }, {
        meta: {
          compositionDir: '/work/launch',
          durationSeconds: 5,
          film: { attachmentId, mediaType: 'video/mp4', name: 'launch.mp4' },
          producedFiles: [{ path: '/work/launch/renders/launch.mp4', created: true, attachmentId }],
        },
      })
    }

    const artifacts = collect(target)
    expect(artifacts.map(item => [item.kind, item.name])).toEqual([['video', 'launch.mp4']])
    expect(artifacts[0]).toMatchObject({
      id: 'video-film:/work/launch', path: '/work/launch/renders/launch.mp4', attachmentId: 'video-2', callId: `call-${String(calls)}`,
    })
  })

  it('lists a film whose video was added after its call as that stored video', async () => {
    const target = await session('later-video')
    target.append('turn/start', { turn: 1 })
    runTool(target, 1, 'show_motion', { composition: 'launch' }, {
      meta: { compositionDir: '/work/launch', durationSeconds: 5, film: { attachmentId: 'page-1', name: 'launch.html' } },
    })
    target.append('tool/result-file', {
      turn: 1,
      callId: ToolCallId(`call-${String(calls)}`),
      file: { attachmentId: 'video-9', mediaType: 'video/mp4', bytes: 9, name: 'launch.mp4' } as never,
    })

    expect(collect(target)).toMatchObject([{
      id: 'later-video:/work/launch', kind: 'video', path: 'launch.mp4', name: 'launch.mp4', attachmentId: 'video-9', stored: true,
    }])
  })

  it('makes a home-relative file a reply names absolute against the home of the device that wrote the chat', async () => {
    const target = await session('home')
    target.append('turn/start', { turn: 1 })
    runTool(target, 1, 'bash', { command: 'cd ~/Decks && make' })
    target.append('assistant/message', {
      turn: 1,
      step: 2,
      message: createMessage({
        role: 'assistant',
        content: [{ type: 'text', text: 'Files in `~/Decks/`: `Pitch.key`, `.pdf`' }],
        source: { kind: 'model', provider: 'mock', model: 'mock' },
      }),
    }, { surfaceOp: 'append', sourceEventSeqs: [] })
    const mac = collectArtifacts({ ...target.header, cwd: '/Users/me/project' }, SessionLogOffset(0), target.snapshotEvents())
    expect(mac.map(item => item.path).sort()).toEqual(['/Users/me/Decks/Pitch.key', '/Users/me/Decks/Pitch.pdf'])
    const linux = collectArtifacts({ ...target.header, cwd: '/home/me/work' }, SessionLogOffset(0), target.snapshotEvents())
    expect(linux.map(item => item.path).sort()).toEqual(['/home/me/Decks/Pitch.key', '/home/me/Decks/Pitch.pdf'])
  })

  it('lists a page beside an export of the same name', async () => {
    const target = await session('deck')
    target.append('turn/start', { turn: 1 })
    runTool(target, 1, 'write', { file_path: 'presentations/a/deck.html', content: '<p>' }, { text: 'Created file deck.html' })
    runTool(target, 1, 'write', { file_path: 'presentations/a/notes.html', content: '<p>' }, { text: 'Created file notes.html' })
    runTool(target, 1, 'bash', { command: 'export' }, {
      meta: { producedFiles: [{ path: 'presentations/a/deck.pdf', created: true }, { path: 'presentations/a/deck.pptx', created: true }] },
    })

    expect(collect(target).map(item => item.name).sort()).toEqual(['deck.html', 'deck.pdf', 'deck.pptx', 'notes.html'])
  })

  it('names a page by its own title, else a generic file by its folder, else by the conversation', async () => {
    const target = await session('names')
    // The title event belongs to the session-title plugin, whose event map this package does not merge.
    const appendUntyped = target.append.bind(target) as unknown as (type: string, data: unknown) => unknown
    appendUntyped('session/title', { title: 'Porcelain vase reassembly' })
    target.append('turn/start', { turn: 1 })
    runTool(target, 1, 'write', {
      file_path: '/home/Aeven/vase-reassembly/index.html',
      content: '<html><head><title>Reassembly &mdash; the vase</title></head></html>',
    }, { text: 'Created file index.html' })
    runTool(target, 1, 'write', { file_path: '/home/Aeven/garden-plan/index.html', content: '<p>no title</p>' }, { text: 'Created file' })
    runTool(target, 1, 'write', { file_path: '/home/Aeven/dist/index.html', content: '<p>no title</p>' }, { text: 'Created file' })
    runTool(target, 1, 'write', { file_path: '/home/Aeven/report.md', content: '# x' }, { text: 'Created file' })

    const titles = Object.fromEntries(collect(target).map(item => [item.path, item.title]))
    expect(titles).toEqual({
      '/home/Aeven/vase-reassembly/index.html': 'Reassembly \u2014 the vase',
      '/home/Aeven/garden-plan/index.html': 'Garden plan',
      '/home/Aeven/dist/index.html': 'Porcelain vase reassembly',
      '/home/Aeven/report.md': 'report.md',
    })
  })
})

describe('an app with a build', () => {
  afterEach(() => { vi.useRealTimers() })

  it("lists an app by its build page alone, dated by the latest edit of the app's sources", async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(1_000)
    const target = await session('built-app')
    target.append('turn/start', { turn: 1 })
    runTool(target, 1, 'write', { file_path: '/work/zen/index.html', content: '<p>' }, { text: 'Created file /work/zen/index.html' })
    runTool(target, 1, 'write', { file_path: '/work/zen/dist/index.html', content: '<p>' }, { text: 'Created file /work/zen/dist/index.html' })
    runTool(target, 1, 'write', { file_path: '/work/shop/index.html', content: '<p>' }, { text: 'Created file /work/shop/index.html' })
    vi.setSystemTime(9_000)
    target.append('turn/start', { turn: 2 })
    runTool(target, 2, 'write', { file_path: '/work/zen/src/main.ts', content: 'x' }, { text: 'Created file /work/zen/src/main.ts' })

    const pages = collect(target).filter(item => item.kind === 'page')
    expect(pages.map(item => item.path).sort()).toEqual(['/work/shop/index.html', '/work/zen/dist/index.html'])
    expect(pages.find(item => item.path === '/work/zen/dist/index.html')?.edited).toBe(9_000)
  })
})

describe('artifact titles', () => {
  it('reads a page title with entities decoded and whitespace collapsed', () => {
    expect(htmlTitle('<title>\n  A &amp; B &#8212; &#x263A;  </title>')).toBe('A & B \u2014 \u263a')
    expect(htmlTitle('<TITLE lang="en">Shout</TITLE>')).toBe('Shout')
    expect(htmlTitle('<title> </title>')).toBeUndefined()
    expect(htmlTitle('<p>none</p>')).toBeUndefined()
  })

  it('turns a folder name into words', () => {
    expect(readableName('vase-reassembly')).toBe('Vase reassembly')
    expect(readableName('q3_sales.report')).toBe('Q3 sales report')
  })
})

describe('apps a Session scaffolded', () => {
  /** The candidate app pages a log names, as absolute paths. */
  const candidates = (target: Session, cwd: string | undefined) => collectArtifacts(
    cwd === undefined ? target.header : { ...target.header, cwd }, SessionLogOffset(0), target.snapshotEvents(),
  )
    .filter(item => item.project === true)
    .map(item => item.path)
    .sort()

  it('names the index.html of each folder from a changed file up to the working directory once a command started a project', async () => {
    const target = await session('scaffolded')
    target.append('turn/start', { turn: 1 })
    runTool(target, 1, 'bash', { command: 'CI=1 npm create vite@latest shop -- --template react-ts', run_in_background: true })
    runTool(target, 1, 'write', { file_path: 'shop/src/App.tsx', content: 'x' }, { text: 'Created file shop/src/App.tsx' })
    runTool(target, 1, 'edit', { file_path: 'shop/node_modules/vite/index.js', old_string: 'a', new_string: 'b' })
    runTool(target, 1, 'write', { file_path: '/elsewhere/tool/main.ts', content: 'x' }, { text: 'Created file /elsewhere/tool/main.ts' })

    expect(candidates(target, '/work')).toEqual([
      '/elsewhere/tool/index.html', '/work/index.html', '/work/shop/index.html', '/work/shop/src/index.html',
    ])
    const page = collectArtifacts({ ...target.header, cwd: '/work' }, SessionLogOffset(0), target.snapshotEvents())
      .find(item => item.path === '/work/shop/index.html')
    expect(page).toMatchObject({ kind: 'page', name: 'index.html', title: 'Shop' })
  })

  it("counts a package's create command run directly as starting a project", async () => {
    const target = await session('start')
    target.append('turn/start', { turn: 1 })
    runTool(target, 1, 'bash', { command: 'npx -y @tanstack/cli@latest create shop' })
    runTool(target, 1, 'edit', { file_path: 'shop/src/routes/index.tsx', old_string: 'a', new_string: 'b' })

    expect(candidates(target, '/work')).toContain('/work/shop/index.html')
  })

  it('names the folders above a file changed outside the working directory, below the top one, as Claude Code logs its tools', async () => {
    const target = await session('claude-code')
    target.append('turn/start', { turn: 1 })
    runTool(target, 1, 'Bash', { command: 'cd /home/me/Aeven && npm create vite@latest counter -- --template react-ts' })
    runTool(target, 1, 'Write', { file_path: '/home/me/Aeven/counter/src/App.tsx', content: 'x' }, {
      text: 'The file /home/me/Aeven/counter/src/App.tsx has been updated successfully.',
    })
    runTool(target, 1, 'Edit', { file_path: '/home/me/Aeven/counter/node_modules/vite/index.js', old_string: 'a', new_string: 'b' })

    expect(candidates(target, '/work/repo')).toEqual([
      '/home/me/Aeven/counter/index.html', '/home/me/Aeven/counter/src/index.html', '/home/me/Aeven/index.html', '/home/me/index.html',
    ])
  })

  it('names at most the four nearest folders of a file changed outside the working directory', async () => {
    const target = await session('deep')
    target.append('turn/start', { turn: 1 })
    runTool(target, 1, 'bash', { command: 'npm create vite@latest /a/b/c/d/e/f' })
    runTool(target, 1, 'write', { file_path: '/a/b/c/d/e/f/src/x.ts', content: 'x' }, { text: 'Created file /a/b/c/d/e/f/src/x.ts' })

    expect(candidates(target, '/work')).toEqual([
      '/a/b/c/d/e/f/index.html', '/a/b/c/d/e/f/src/index.html', '/a/b/c/d/e/index.html', '/a/b/c/d/index.html',
    ])
  })

  it('names the index.html the Session showed beside the conversation when only commands wrote the app', async () => {
    const target = await session('shell-only')
    target.append('turn/start', { turn: 1 })
    runTool(target, 1, 'bash', { command: 'npm create vite@latest tiny-counter -- --template react-ts' })
    runTool(target, 1, 'bash', { command: "printf 'x' > src/App.tsx && npm run build", workdir: 'tiny-counter' })
    runTool(target, 1, 'sidebar_files', { action: 'open', path: 'tiny-counter/index.html' })
    runTool(target, 1, 'sidebar_files', { action: 'open', path: 'tiny-counter/README.md' })
    runTool(target, 1, 'sidebar_files', { action: 'close', path: 'other/index.html' })

    expect(candidates(target, '/work')).toEqual(['/work/tiny-counter/index.html'])
  })

  it('names the app\'s own page when the Session showed the page its build wrote', async () => {
    const target = await session('shown-build')
    target.append('turn/start', { turn: 1 })
    runTool(target, 1, 'bash', { command: 'aeven-new-app --phone water-tap' })
    runTool(target, 1, 'sidebar_files', { action: 'open', path: 'water-tap/dist/index.html' })

    expect(candidates(target, '/work')).toEqual(['/work/water-tap/index.html'])
  })

  it('lists the page a build reported in a Session without a working directory, also when the built page was shown', async () => {
    const target = await session('web-phone-app')
    target.append('turn/start', { turn: 1 })
    runTool(target, 1, 'bash', { command: 'aeven-new-app --phone water-tap' })
    runTool(target, 1, 'bash', { command: 'cd water-tap && aeven-build' }, { meta: { producedFiles: [{ path: 'water-tap/index.html', created: false }] } })
    runTool(target, 1, 'sidebar_files', { action: 'open', path: 'water-tap/dist/index.html' })

    expect(collect(target).map(item => item.path)).toEqual(['water-tap/index.html'])
  })

  it('names no shown index.html when no command started a project', async () => {
    const target = await session('shown-only')
    target.append('turn/start', { turn: 1 })
    runTool(target, 1, 'sidebar_files', { action: 'open', path: 'apps/web/index.html' })

    expect(candidates(target, '/work')).toEqual([])
  })

  it('names no app page for changed sources when no command started a project', async () => {
    const target = await session('edited-only')
    target.append('turn/start', { turn: 1 })
    runTool(target, 1, 'bash', { command: 'npm run dev' })
    runTool(target, 1, 'write', { file_path: 'apps/web/src/New.tsx', content: 'x' }, { text: 'Created file apps/web/src/New.tsx' })

    expect(candidates(target, '/work')).toEqual([])
  })

  it('names the index.html beside a package.json a file tool created', async () => {
    const target = await session('hand-made')
    target.append('turn/start', { turn: 1 })
    runTool(target, 1, 'write', { file_path: '/work/site/package.json', content: '{}' }, { text: 'Created file /work/site/package.json' })

    expect(candidates(target, undefined)).toEqual(['/work/site/index.html'])
  })

  it('resolves a relative path against the working directory the Session had moved into', async () => {
    const target = await session('moved')
    target.append('turn/start', { turn: 1 })
    runTool(target, 1, 'bash', { command: 'aeven-new-app shop && mv shop /apps/shop' })
    ;(target.append as (type: string, data: unknown) => void)('session/cwd', { cwd: '/apps/shop' })
    runTool(target, 1, 'edit', { file_path: 'src/App.tsx', old_string: 'a', new_string: 'b' })

    expect(candidates(target, '/work')).toEqual(['/apps/shop/index.html', '/apps/shop/src/index.html'])
  })

  it('leaves a page a file tool created listed as that file', async () => {
    const target = await session('own-page')
    target.append('turn/start', { turn: 1 })
    runTool(target, 1, 'bash', { command: 'npm init -y' })
    runTool(target, 1, 'write', { file_path: '/work/index.html', content: '<title>Mine</title>' }, { text: 'Created file /work/index.html' })

    expect(candidates(target, '/work')).toEqual([])
    expect(collect(target).map(item => item.path)).toEqual(['/work/index.html'])
  })
})

describe('a received copy', () => {
  it('lists the copy\'s documents and app pages under the chat it opened on, in the chat\'s folder', async () => {
    const target = await session('s-received')
    ;(target.append as (type: string, data: unknown) => void)('project-offer/received', {
      from: 'Olivier', title: 'Plan', files: ['docs/menu.pdf', 'bakery/index.html', 'notes'],
    })
    const header = { ...target.header, cwd: '/work/Plan/' }
    const listed = collectArtifacts(header, SessionLogOffset(0), target.snapshotEvents())
    expect(listed.map(item => [item.path, item.kind]).sort()).toEqual([
      ['/work/Plan/bakery/index.html', 'page'],
      ['/work/Plan/docs/menu.pdf', 'pdf'],
    ])
  })
})

describe('deduplicating reply-linked paths against tool-produced files', () => {
  it('does not list an absolute reply link twice when a tool already produced the same relative file under cwd', async () => {
    const target = await session('s-dedupe-cwd')
    const cwd = '/datadrive/apps/aeven-hosted/home/sandbox/accounts/.projects/p1'
    target.append('turn/start', { turn: 1 })
    const callId = ToolCallId('call-shot')
    target.append('tool/call', { turn: 1, step: 1, callId, name: 'bash', arguments: '{"command":"shot"}' })
    target.append('tool/result', {
      turn: 1,
      step: 1,
      message: createToolResultMessage({ callId, content: [{ type: 'text', text: 'OK' }], isError: false }),
      meta: { producedFiles: [{ path: 'shots/clients-loading.png', created: true, attachmentId: 'sha256:aaa' }] },
    }, { surfaceOp: 'append' })
    target.append('assistant/message', {
      turn: 1,
      step: 2,
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: `![Client book](${cwd}/shots/clients-loading.png)` }],
      },
    } as never, { surfaceOp: 'append' })

    const listed = collectArtifacts({ ...target.header, cwd }, SessionLogOffset(0), target.snapshotEvents())
    expect(listed).toHaveLength(1)
    expect(listed[0]).toMatchObject({ path: 'shots/clients-loading.png', attachmentId: 'sha256:aaa' })
  })

  it('does not list an absolute reply link from an earlier folder twice when a tool produced the same relative path', async () => {
    const target = await session('s-dedupe-moved')
    const cwd = '/datadrive/apps/aeven-hosted/home/sandbox/accounts/.projects/p1'
    const oldFolder = '/datadrive/apps/aeven-hosted/home/sandbox/accounts/owner-1/chats'
    target.append('turn/start', { turn: 1 })
    const callId = ToolCallId('call-book')
    target.append('tool/call', { turn: 1, step: 1, callId, name: 'bash', arguments: '{"command":"shot"}' })
    target.append('tool/result', {
      turn: 1,
      step: 1,
      message: createToolResultMessage({ callId, content: [{ type: 'text', text: 'OK' }], isError: false }),
      meta: { producedFiles: [{ path: 'shots/clients-book.png', created: true, attachmentId: 'sha256:bbb' }] },
    }, { surfaceOp: 'append' })
    target.append('assistant/message', {
      turn: 1,
      step: 2,
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: `![Client book tab](${oldFolder}/shots/clients-book.png)` }],
      },
    } as never, { surfaceOp: 'append' })

    const listed = collectArtifacts({ ...target.header, cwd }, SessionLogOffset(0), target.snapshotEvents())
    expect(listed).toHaveLength(1)
    expect(listed[0]).toMatchObject({ path: 'shots/clients-book.png', attachmentId: 'sha256:bbb' })
  })

  it('lists a page once when one device wrote it by absolute path and another declared it relative', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      const target = await session('s-two-devices')
      const folder = '/Users/me/Documents/Aeven/chats/site'
      target.append('turn/start', { turn: 1 })
      vi.setSystemTime(1_000)
      runTool(target, 1, 'write', {
        file_path: `${folder}/index.html`,
        content: '<!DOCTYPE html><html><head><title>Arboresens</title></head><body></body></html>',
      }, { text: `Created file ${folder}/index.html` })
      target.append('turn/start', { turn: 2 })
      vi.setSystemTime(3_000)
      runTool(target, 2, 'bash', { command: 'register' }, {
        meta: { producedFiles: [{ path: 'site/index.html', created: false, appEntry: true, attachmentId: 'sha256:site' }] },
      })
      target.append('turn/start', { turn: 3 })
      vi.setSystemTime(5_000)
      runTool(target, 3, 'write', { file_path: `${folder}/style.css`, content: 'a{}' }, { text: `Created file ${folder}/style.css` })

      expect(collect(target)).toEqual([expect.objectContaining({
        path: 'site/index.html', attachmentId: 'sha256:site', title: 'Arboresens', createdAt: 1_000, edited: 5_000,
      })])
    } finally {
      vi.useRealTimers()
    }
  })

  it('lists only the delivered previews even when a reference is an index', async () => {
    const target = await session('s-app-entry')
    target.append('turn/start', { turn: 1 })
    runTool(target, 1, 'bash', { command: 'build' }, {
      meta: { producedFiles: [
        { path: '/work/ref/index.html', created: true, appEntry: false },
        { path: '/work/dashboard.html', created: true, appEntry: true },
      ] },
    })
    runTool(target, 1, 'write', { file_path: '/work/second.htm', content: 'app', app_entry: true }, { text: 'Updated file' })
    const listed = collectArtifacts({ ...target.header, cwd: '/work' }, SessionLogOffset(0), target.snapshotEvents())
    expect(listed.map(item => item.path).sort()).toEqual(['/work/dashboard.html', '/work/second.htm'])
  })

  it('lists an app by the page the chat showed, not by the copy its build wrote beside it', async () => {
    const target = await session('s-named-page')
    target.append('turn/start', { turn: 1 })
    runTool(target, 1, 'bash', { command: 'python3 build.py' }, {
      meta: { producedFiles: [
        { path: '/work/salmon-run/dist/index.html', created: true },
        { path: '/work/salmon-run/salmon-run.html', created: true },
        { path: '/work/other/dist/index.html', created: true },
      ] },
    })
    runTool(target, 1, 'sidebar_files', { action: 'open', path: 'salmon-run/salmon-run.html' }, { text: 'Showing' })
    const paths = collectArtifacts({ ...target.header, cwd: '/work' }, SessionLogOffset(0), target.snapshotEvents()).map(item => item.path)
    expect(paths.sort()).toEqual(['/work/other/dist/index.html', '/work/salmon-run/salmon-run.html'])
  })

  it('lists the page a build wrote unnamed and the chat showed by a relative path in a Session without a working directory', async () => {
    const target = await session('s-built-page')
    const folder = '/home/dev/Aeven/chats/salmon-run'
    target.append('turn/start', { turn: 1 })
    runTool(target, 1, 'write', { file_path: 'salmon-run/src/index.html', content: '<title>Template</title>' }, { text: 'Created file' })
    runTool(target, 1, 'sidebar_files', { action: 'open', path: 'salmon-run/salmon-run.html' }, { text: 'Showing' })
    target.append('turn/start', { turn: 2 })
    runTool(target, 2, 'bash', { command: 'python3 build.py' }, {
      meta: { producedFiles: [
        { path: `${folder}/salmon-run.html`, created: false, built: true },
        { path: `${folder}/dist/index.html`, created: false, built: true },
      ] },
    })
    const { cwd: _cwd, ...header } = target.header
    const listed = collectArtifacts(header, SessionLogOffset(0), target.snapshotEvents())
    expect(listed.map(item => ({ path: item.path, app: item.app }))).toEqual([{ path: `${folder}/salmon-run.html`, app: true }])
  })

  it('lists the page of the chat app card when a build wrote it and nothing showed it', async () => {
    const target = await session('s-card-page')
    target.append('turn/start', { turn: 1 })
    runTool(target, 1, 'write', { file_path: '/work/game/main.js', content: 'play()' }, { text: 'Created file' })
    runTool(target, 1, 'bash', { command: 'python3 build.py' }, {
      meta: { producedFiles: [
        { path: '/work/game/dist/index.html', created: true, built: true },
        { path: '/work/game/game.html', created: true, built: true },
        { path: '/work/elsewhere/report.html', created: true, built: true },
      ] },
    })
    const paths = collectArtifacts({ ...target.header, cwd: '/work' }, SessionLogOffset(0), target.snapshotEvents()).map(item => item.path)
    expect(paths).toEqual(['/work/game/game.html'])
  })

  it('leaves out a page the chat only showed, and drops the build copy another device recorded for a shown app', async () => {
    const target = await session('s-only-shown')
    target.append('turn/start', { turn: 1 })
    runTool(target, 1, 'sidebar_files', { action: 'open', path: '/work/mine/report.html' }, { text: 'Showing' })
    expect(collectArtifacts(target.header, SessionLogOffset(0), target.snapshotEvents())).toEqual([])
    const page = (path: string, app?: true) => ({ kind: 'page' as const, path, ...app === undefined ? {} : { app } })
    expect(withoutSourcePages([
      page('/a/game/game.html', true), page('/a/game/dist/index.html'), page('/a/other/dist/index.html'),
    ], undefined).map(item => item.path)).toEqual(['/a/game/game.html', '/a/other/dist/index.html'])
  })

  it('leaves command-saved reference pages out of artifacts even when a reply names them, while keeping index and exported pages', async () => {
    const target = await session('s-ref-page')
    const cwd = '/work/arboresens-rip'
    target.append('turn/start', { turn: 1 })
    runTool(target, 1, 'bash', { command: `curl https://example.com -o ${cwd}/ref/home.html` }, {
      meta: { producedFiles: [{ path: `${cwd}/ref/home.html`, created: true, attachmentId: 'sha256:ref1' }] },
    })
    runTool(target, 1, 'write', { file_path: `${cwd}/index.html`, content: '<title>Arboresens</title>' }, {
      text: `Created file ${cwd}/index.html`,
    })
    runTool(target, 1, 'bash', { command: 'build-dist' }, {
      meta: { producedFiles: [{ path: '/work/other/dist/index.html', created: true }] },
    })
    runTool(target, 1, 'bash', { command: 'export-cv' }, {
      meta: { producedFiles: [{ path: '/work/cv/resume.pdf', created: true }, { path: '/work/cv/resume.html', created: true }] },
    })
    target.append('assistant/message', {
      turn: 1,
      step: 5,
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: `Saved the scraped reference at \`${cwd}/ref/home.html\` and built \`${cwd}/index.html\`.` }],
      },
    } as never, { surfaceOp: 'append' })

    const listed = collectArtifacts({ ...target.header, cwd }, SessionLogOffset(0), target.snapshotEvents())
    const paths = listed.map(item => item.path)
    expect(paths).not.toContain(`${cwd}/ref/home.html`)
    expect(paths).toContain(`${cwd}/index.html`)
    expect(paths).toContain('/work/other/dist/index.html')
    expect(paths).toContain('/work/cv/resume.html')
    expect(paths).toContain('/work/cv/resume.pdf')
  })
})
