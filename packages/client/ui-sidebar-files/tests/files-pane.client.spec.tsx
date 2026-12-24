// @vitest-environment jsdom
/**
 * The Files pane with an HTML page open, over a stand-in workspace Remote: the bar's path pill and buttons, the tree
 * that docks on the file's left and opens on the file's folder, the tree hidden while the page shows, Open in new tab
 * in a row's menu, the tree of an app's own folder outside the workspace, the source view's right-click menu for line
 * numbers and wrapping, the earlier-versions dialog, the Publish button's label before and after the Host answers, the
 * publish dialog's wait for and refusal by another computer that holds the page, when a page's whole source loads, and
 * the open button's saved default application before the desktop lists the file's applications.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { ClientRemote } from '@aeven/api-remotes/client'
import { fileGlyph } from '@aeven/client-ui-primitives'
import { FilesPane, type FilesPaneProps } from '../src/client/FilesPane.tsx'
import { phoneDeviceAccess } from '../src/client/PhoneFrame.tsx'
import { en } from '../src/client/locales.ts'
import { setShareLinks } from '../src/client/ShareDialog.tsx'

// Every drawing of a file's row asks for the glyph of its kind.
vi.mock('@aeven/client-ui-primitives', async (original) => {
  const real = await original<typeof import('@aeven/client-ui-primitives')>()
  return { ...real, fileGlyph: vi.fn(real.fileGlyph) }
})

/** The workspace the stand-in Remote serves, by workspace-relative path. */
const FILES: Record<string, string> = {
  'site/index.html': '<!doctype html>\n<h1>Home</h1>\n<a href="about.html">About</a>\n',
  'site/about.html': '<!doctype html>\n<h1>About</h1>\n',
  // An app in the Aeven folder, outside the workspace `/w`.
  '/apps/vase/index.html': '<!doctype html>\n<canvas></canvas>\n',
}
const FOLDERS: Record<string, Array<{ name: string; type: 'file' | 'directory' }>> = {
  '': [{ name: 'site', type: 'directory' }],
  site: [{ name: 'about.html', type: 'file' }, { name: 'index.html', type: 'file' }],
  '/apps/vase': [{ name: 'index.html', type: 'file' }],
}
const VERSION = 'a'.repeat(64)

const ok = <T,>(value: T) => Promise.resolve({ ok: true as const, value })
const missing = (path: string) => Promise.resolve({ ok: false as const, error: { code: 'workspace-file/not-found', message: 'missing', details: { path } } })
const relative = (path: string) => path.replace(/^\/w\//, '')
const absolute = (path: string) => (path.startsWith('/') ? path : `/w/${path}`)

/** One kept version, the default history of the stand-in Remote. */
const AGENT_VERSION = [{ version: 'b'.repeat(64), at: Date.UTC(2026, 11, 1, 13, 30), by: 'agent' as const }]

function remoteDouble(history: readonly unknown[] = AGENT_VERSION, clipped: readonly number[] = []) {
  const reads: string[] = []
  const opens: string[] = []
  const remote = {
    workspaceFiles: {
      list: (_session: string, path: string) => ok({
        root: '/w',
        path,
        entries: (FOLDERS[path] ?? []).map(entry => ({ ...entry, size: null, ignored: false })),
        truncated: false,
      }),
      read: (_session: string, path: string) => {
        reads.push(relative(path))
        const text = FILES[relative(path)]
        return text === undefined ? missing(path) : ok({ absolutePath: absolute(relative(path)), bytes: text.length, text, eof: true })
      },
      open: (_session: string, path: string) => {
        opens.push(relative(path))
        const text = FILES[relative(path)]
        return text === undefined
          ? missing(path)
          : ok({ absolutePath: absolute(relative(path)), text, version: VERSION, writable: true, clipped, complete: true })
      },
      access: () => ok({ writable: true, reason: null, trash: true, watch: true }),
      // A change stream that stays open and quiet until the pane goes away.
      changes: async function* (_session: string, signal: AbortSignal) {
        await new Promise<void>((resolve) => { signal.addEventListener('abort', () => { resolve() }, { once: true }) })
        yield* []
      },
      search: () => ok({ hits: [], truncated: false }),
      fileHistory: () => ok({ available: true, entries: history }),
      historyVersion: () => ok({ text: '<!doctype html>\n<h1>Old home</h1>\n' }),
      write: () => ok({ version: 'c'.repeat(64) }),
    },
    session: {
      canOpenWorkspacePath: () => ok(false),
      workspacePathApplications: () => ok([]),
    },
  }
  return { remote: remote as unknown as ClientRemote, reads, opens }
}

/** The pane's dictionary, with `{name}` placeholders filled. */
const t = ((key: keyof typeof en, params?: Record<string, unknown>) =>
  en[key].replace(/\{(\w+)\}/g, (match, name: string) => (params !== undefined && name in params ? String(params[name]) : match))) as FilesPaneProps['t']

function mount(props: Partial<FilesPaneProps> = {}, history?: readonly unknown[]) {
  const { remote, reads } = remoteDouble(history)
  const setTab = vi.fn()
  const openInNewTab = vi.fn()
  const sessionId = `session-${String(Math.random())}`
  const requestedFile = { path: 'site/index.html' }
  const pane = (extra: Partial<FilesPaneProps> = {}) => (
    <FilesPane
      sessionId={sessionId}
      surfaceId="files:1"
      active
      visible
      setTab={setTab}
      closeSurface={() => {}}
      t={t}
      remote={remote}
      requestedFile={requestedFile}
      openInNewTab={openInNewTab}
      {...props}
      {...extra}
    />
  )
  const { rerender } = render(pane())
  /** Draw the pane again as its parent does when its own state changes: with new callbacks. */
  const redraw = (): void => { rerender(pane({ openInNewTab: vi.fn(), setTab: vi.fn() })) }
  /** Open or close the sidebar around the pane. */
  const show = (visible: boolean): void => { rerender(pane({ visible })) }
  return { setTab, openInNewTab, reads, redraw, show }
}

/** Switch a page, which opens running, to its source, where the tree docks beside it. */
async function showSource(): Promise<void> {
  fireEvent.click(await screen.findByRole('button', { name: 'Show the source' }))
}

/** The labels of the open file's bar, in order. */
function barLabels(): string[] {
  const bar = document.querySelector('[data-file-view] > div')
  return [...bar?.children ?? []].map(child => child.getAttribute('aria-label') ?? child.querySelector('[aria-label]')?.getAttribute('aria-label') ?? '')
}

beforeAll(() => {
  // jsdom lays nothing out: the pane measures room for the tree, and CodeMirror measures text.
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 900 })
  const rects = () => Object.assign([], { item: () => null }) as unknown as DOMRectList
  Range.prototype.getClientRects = rects
  Range.prototype.getBoundingClientRect = () => new DOMRect()
  HTMLElement.prototype.scrollIntoView = () => {}
  URL.createObjectURL = () => 'blob:preview'
  URL.revokeObjectURL = () => {}
})
beforeEach(() => { localStorage.setItem('avn.sidebarFiles.htmlView', 'source') })
afterEach(() => {
  cleanup()
  localStorage.clear()
  delete (window as { __AVN_TRANSPORT__?: unknown }).__AVN_TRANSPORT__
})

/** The conversation whose `site` folder the Host's registry lists as published when the page loads. */
const PUBLISHED_SESSION = 'session-published'
beforeAll(() => {
  // The index page carries the reader's published site folders; the pane reads them on its first lookup.
  Object.assign(globalThis, { __AVN_PUBLISHED_SITES__: { [PUBLISHED_SESSION]: ['site'] } })
  // And each extension's default application, as the Host saved it from its last listing.
  Object.assign(globalThis, { __AVN_DEFAULT_APPLICATIONS__: { html: { id: 'com.brave.Browser', name: 'Brave Browser.app', icon: 'data:image/png;base64,AA==' } } })
})

/**
 * Answer the pane's site requests through the page transport.
 * @param answer - the open route's JSON answer, or undefined for a Host that has not answered yet.
 */
function siteHost(answer?: Record<string, unknown>): void {
  const fetch = (_input: URL, init: RequestInit) => answer === undefined
    ? new Promise<Response>((_resolve, reject) => { init.signal?.addEventListener('abort', () => { reject(new Error('aborted')) }, { once: true }) })
    : Promise.resolve(new Response(JSON.stringify(answer), { headers: { 'Content-Type': 'application/json' } }))
  Object.assign(window, { __AVN_TRANSPORT__: { fetch } })
}

/** The open route's answer for the `site` folder, published or not. */
function sitePage(published: boolean): Record<string, unknown> {
  return {
    origin: 'https://calm-otter-sings.aeven.test', url: 'https://calm-otter-sings.aeven.test/index.html', grant: 'g',
    name: 'calm-otter-sings', hostSuffix: '.aeven.test', address: 'https://calm-otter-sings.aeven.test/',
    ...published ? { published: { url: 'https://calm-otter-sings.aeven.app/', at: Date.UTC(2026, 11, 3) } } : {},
  }
}

describe('changes the Host reports', () => {
  /** Mount the pane on `site/index.html` in its source view, over a change stream the test writes. */
  const followed = async () => {
    const { remote, opens } = remoteDouble()
    let send: (changes: readonly { path: string; kind: string }[]) => void = () => {}
    Object.assign((remote as unknown as { workspaceFiles: object }).workspaceFiles, {
      changes: async function* (_session: string, signal: AbortSignal) {
        yield { changes: [] }
        while (!signal.aborted) {
          yield { changes: await new Promise((resolve) => {
            send = resolve
            signal.addEventListener('abort', () => { resolve([]) }, { once: true })
          }) }
        }
      },
    })
    mount({ remote })
    await showSource()
    await waitFor(() => { expect(opens.length).toBeGreaterThan(0) })
    return { opens, send: (change: { path: string; kind: string }) => { send([change]) } }
  }

  it.each([
    ['the open file', { path: 'site/index.html', kind: 'changed' }],
    ['a folder around it that was moved', { path: 'site', kind: 'deleted' }],
  ])('read the open file again after a change to %s', async (_name, change) => {
    const { opens, send } = await followed()
    const before = opens.length
    send(change)
    await waitFor(() => { expect(opens.length).toBeGreaterThan(before) })
  })

  it('leave the open file alone after a change elsewhere', async () => {
    const { opens, send } = await followed()
    const before = opens.length
    send({ path: 'other', kind: 'deleted' })
    await new Promise((resolve) => { setTimeout(resolve, 400) })
    expect(opens.length).toBe(before)
  })
})

describe('the Publish button of an HTML file', () => {
  it('reads Published from its first render when the page carried the site as published, before the Host answers', async () => {
    siteHost()
    mount({ sessionId: PUBLISHED_SESSION })
    expect(await screen.findByRole('button', { name: 'Published' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Publish' })).toBeNull()
  })

  it('reads Publish for a site the page did not carry as published', async () => {
    siteHost()
    mount()
    expect(await screen.findByRole('button', { name: 'Publish' })).toBeTruthy()
  })

  it('follows the Host\'s answer, and opens the page with that answer next time', async () => {
    siteHost(sitePage(false))
    mount({ sessionId: PUBLISHED_SESSION })
    expect(await screen.findByRole('button', { name: 'Publish' })).toBeTruthy()
    cleanup()
    siteHost()
    mount({ sessionId: PUBLISHED_SESSION })
    expect(await screen.findByRole('button', { name: 'Publish' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Published' })).toBeNull()
  })
})

describe('the bar of a phone app', () => {
  type Answer = readonly [number, Record<string, unknown>]

  /** Answer the open route with a phone app, and each other route with its answers in turn, the last one for good. */
  function phoneHost(
    answers: Readonly<Record<string, readonly Answer[]>>,
  ): { readonly asked: (route: string) => Array<Record<string, unknown>> } {
    const requests: Array<{ readonly route: string; readonly body: Record<string, unknown> }> = []
    const fetch = (input: URL, init: RequestInit) => {
      const route = input.pathname.split('/').pop() as string
      const body = JSON.parse(init.body as string) as Record<string, unknown>
      // A read changes nothing, so the answers advance with what the reader does.
      const acted = requests.filter(request => request.route === route && Object.keys(request.body).some(name => !['sessionId', 'path', 'target'].includes(name))).length
      requests.push({ route, body })
      const acts = Object.keys(body).some(name => !['sessionId', 'path', 'target'].includes(name))
      const list = answers[route]
      const [status, value] = list === undefined
        ? [200, { ...sitePage(false), app: true, phone: { devices: false } }]
        : list[Math.min(acted + (acts ? 1 : 0), list.length - 1)] as Answer
      return Promise.resolve(new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } }))
    }
    Object.assign(window, { __AVN_TRANSPORT__: { fetch } })
    return { asked: route => requests.filter(request => request.route === route).map(request => request.body) }
  }

  /** Open the modal of the app's Install button. */
  async function openSheet(button: string): Promise<HTMLElement> {
    fireEvent.click(await screen.findByRole('button', { name: button }))
    return await screen.findByRole('dialog')
  }

  /** The options menu's rows, once it is open. */
  async function openOptions(): Promise<string[]> {
    fireEvent.click(await screen.findByRole('button', { name: en['file.options'] }))
    return (await screen.findAllByRole('menuitem')).map(item => item.textContent)
  }

  /** Open the Launch modal from the options menu, which has it once the Host has named the page a phone app's. */
  async function openLaunch(): Promise<HTMLElement> {
    await screen.findByRole('button', { name: en['install.install'] })
    await openOptions()
    fireEvent.click(await screen.findByRole('menuitem', { name: en['launch.button'] }))
    return await screen.findByRole('dialog')
  }

  /** Read the error dialog that stands over the modal, and close it. */
  async function readProblem(): Promise<string | null> {
    const dialog = await screen.findByRole('dialog', { name: en['publish.failedTitle'] })
    const text = dialog.querySelector('p')?.textContent ?? null
    fireEvent.click(within(dialog).getByRole('button', { name: en['publish.dismiss'] }))
    await waitFor(() => { expect(screen.queryByRole('dialog', { name: en['publish.failedTitle'] })).toBeNull() })
    return text
  }

  /** The heading of each step that stands open. */
  const openSteps = (sheet: HTMLElement): Array<string | null | undefined> =>
    [...sheet.querySelectorAll('[aria-current="step"]')].map(step => step.querySelector('h3')?.textContent)

  it('scrolls the phone controls in a narrow pane, fading each end that has more', async () => {
    phoneHost({})
    mount()
    const strip = (await screen.findByRole('button', { name: en['phone.rotate'] })).parentElement as HTMLElement
    expect(within(strip).getByRole('button', { name: en['view.reloadPage'] })).toBeTruthy()
    const faded = (): boolean[] => ['fadeLeft', 'fadeRight'].map(name => strip.className.includes(name))
    expect(faded()).toEqual([false, false])
    Object.defineProperties(strip, { clientWidth: { value: 88 }, scrollWidth: { value: 120 } })
    fireEvent.scroll(strip)
    expect(faded()).toEqual([false, true])
    strip.scrollLeft = 16
    fireEvent.scroll(strip)
    expect(faded()).toEqual([true, true])
    strip.scrollLeft = 32
    fireEvent.scroll(strip)
    expect(faded()).toEqual([true, false])
  })

  it('loads the picture both modals show when the bar appears, before either is opened', async () => {
    phoneHost({})
    const loaded: string[] = []
    const asked = vi.spyOn(window.Image.prototype as HTMLImageElement, 'src', 'set').mockImplementation((address) => { loaded.push(address) })
    try {
      mount()
      await screen.findByRole('button', { name: en['install.install'] })
      await waitFor(() => { expect(loaded.some(address => address.includes('api/artifact-preview'))).toBe(true) })
      expect(screen.queryByRole('dialog')).toBeNull()
    } finally {
      asked.mockRestore()
    }
  })

  it('installs on an iPhone or an Android phone, and offers no publish to the web', async () => {
    const host = phoneHost({
      'phone-build': [[200, { state: 'none' }], [200, { state: 'ready', url: 'https://site.example/app', qr: '<svg/>' }]],
      'phone-store': [[200, { step: 'testing', url: 'https://apps.apple.com/testflight', qr: '<svg id="ios"/>', app: '42' }]],
    })
    mount()
    const sheet = await openSheet(en['install.install'])
    expect(await within(sheet).findByRole('img', { name: en['appStore.code'] })).toBeTruthy()
    expect(openSteps(sheet)).toEqual([en['appStore.try']])
    expect(screen.queryByRole('button', { name: en['publish.publish'] })).toBeNull()
    fireEvent.click(within(sheet).getByRole('button', { name: en['install.android'] }))
    // It can be pressed before the Host has said whether a build runs.
    const start = within(sheet).getByRole('button', { name: en['install.start'] }) as HTMLButtonElement
    expect(start.disabled).toBe(false)
    fireEvent.click(start)
    const code = await within(sheet).findByRole('img', { name: en['install.code'] })
    expect(code.getAttribute('src')).toBe(`data:image/svg+xml,${encodeURIComponent('<svg/>')}`)
    expect(openSteps(sheet)).toEqual([en['install.scan']])
    expect(host.asked('phone-build').filter(body => body.start === true)).toHaveLength(1)
    fireEvent.click(within(sheet).getByRole('button', { name: en['publish.close'] }))
    fireEvent.click(screen.getByRole('button', { name: en['file.options'] }))
    await screen.findByText(en['file.downloadSource'])
    expect(screen.queryByText(en['publish.tooltip'])).toBeNull()
  })

  it('says in an error dialog what is missing on a computer without the Android tools, and where the app is on another Host', async () => {
    phoneHost({ 'phone-build': [[200, { state: 'none' }], [409, { error: 'no-android-tools' }]], 'phone-store': [[409, { error: 'unavailable' }]] })
    mount()
    const sheet = await openSheet(en['install.install'])
    expect(await within(sheet).findByText(en['install.elsewhere'])).toBeTruthy()
    fireEvent.click(within(sheet).getByRole('button', { name: en['install.android'] }))
    // It can be pressed before the Host has said whether a build runs.
    const start = within(sheet).getByRole('button', { name: en['install.start'] }) as HTMLButtonElement
    expect(start.disabled).toBe(false)
    fireEvent.click(start)
    expect(await readProblem()).toBe(en['install.noTools'])
    expect(screen.getAllByRole('dialog')).toEqual([sheet])
  })

  it('takes the App Store Connect key, then shows the bundle ID the person adds, then builds', async () => {
    const host = phoneHost({ 'phone-store': [[200, { step: 'key' }], [200, { step: 'record', identifier: 'app.aeven.bite' }], [200, { step: 'building' }]] })
    mount()
    const sheet = await openSheet(en['install.install'])
    fireEvent.change(await within(sheet).findByRole('textbox', { name: en['appStore.issuerId'] }), { target: { value: 'an issuer' } })
    fireEvent.change(within(sheet).getByRole('textbox', { name: en['appStore.keyId'] }), { target: { value: 'a key' } })
    const go = within(sheet).getByRole('button', { name: en['appStore.continue'] }) as HTMLButtonElement
    expect(go.disabled).toBe(true)
    const file = Object.assign(new File(['the key'], 'AuthKey.p8'), { text: () => Promise.resolve('the key') })
    fireEvent.change(document.querySelector('input[accept=".p8"]') as HTMLInputElement, { target: { files: [file] } })
    await waitFor(() => { expect(go.disabled).toBe(false) })
    fireEvent.click(go)
    expect(await within(sheet).findByText('app.aeven.bite')).toBeTruthy()
    expect(openSteps(sheet)).toEqual([en['appStore.add']])
    expect(host.asked('phone-store').at(-1)).toMatchObject({ issuerId: 'an issuer', keyId: 'a key', privateKey: 'the key' })
    fireEvent.click(within(sheet).getByRole('button', { name: en['appStore.continue'] }))
    expect((await within(sheet).findByRole('status')).textContent).toBe(en['install.building'])
    expect(openSteps(sheet)).toEqual([en['appStore.send']])
  })

  it('goes on to the build once the app is in App Store Connect, and says in an error dialog why a build failed', async () => {
    const host = phoneHost({ 'phone-store': [[200, { step: 'start', added: true }], [200, { step: 'failed', detail: 'No profiles were found.' }]] })
    mount()
    const sheet = await openSheet(en['install.install'])
    fireEvent.click(await within(sheet).findByRole('button', { name: en['appStore.start'] }))
    const error = await screen.findByRole('dialog', { name: en['publish.failedTitle'] })
    // Escape closes the dialog on top and leaves the modal below.
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => { expect(error.isConnected).toBe(false) })
    expect(openSteps(sheet)).toEqual([en['appStore.send']])
    // The failure was read, so the modal opens without it the next time.
    fireEvent.click(within(sheet).getByRole('button', { name: en['publish.close'] }))
    await waitFor(() => { expect(sheet.isConnected).toBe(false) })
    const reads = host.asked('phone-store').length
    const again = await openSheet(en['install.install'])
    expect(openSteps(again)).toEqual([en['appStore.send']])
    await waitFor(() => { expect(host.asked('phone-store').length).toBeGreaterThan(reads) })
    await act(async () => { await Promise.resolve() })
    expect(screen.getAllByRole('dialog')).toEqual([again])
  })

  it('launches the app from a modal of its own: its store page, the App Store and the file for Google Play', async () => {
    const listing = { name: 'BiteCount', description: 'Count bites.', screenshots: [], missing: ['icon', 'screenshots'] }
    const host = phoneHost({
      'phone-listing': [[200, listing], [200, { ...listing, name: 'Bites', missing: [] }]],
      'phone-store': [[200, { step: 'testing', url: 'https://apps.apple.com/testflight', qr: '<svg/>', app: '42', store: 'IN_REVIEW' }]],
      'phone-build': [[200, { state: 'none' }], [200, { state: 'building' }]],
    })
    mount()
    const sheet = await openLaunch()
    expect(await within(sheet).findByText(en['launch.state.inReview'])).toBeTruthy()
    expect(await within(sheet).findByText('Still needed: an icon, 2 screenshots')).toBeTruthy()
    expect(within(sheet).getByRole('heading', { name: 'Launch BiteCount' })).toBeTruthy()
    fireEvent.click(within(sheet).getByRole('button', { name: en['launch.playStore'] }))
    expect(openSteps(sheet)).toEqual([en['launch.file']])
    const name = within(sheet).getByRole('textbox', { name: en['launch.name'] })
    fireEvent.change(name, { target: { value: 'Bites' } })
    fireEvent.blur(name)
    await waitFor(() => { expect(within(sheet).queryByText(/^Still needed/)).toBeNull() })
    expect(host.asked('phone-listing').at(-1)).toMatchObject({ name: 'Bites', description: 'Count bites.' })
    fireEvent.click(within(sheet).getByRole('button', { name: en['launch.download'] }))
    await waitFor(() => { expect(host.asked('phone-build')).toContainEqual(expect.objectContaining({ target: 'play', start: true })) })
  })

  it('opens the window the model asked for on the phone or store it named, once', async () => {
    phoneHost({
      'phone-listing': [[200, { name: 'BiteCount', description: '', screenshots: [], missing: [] }]],
      'phone-store': [[200, { step: 'key' }]], 'phone-build': [[200, { state: 'building' }]],
    })
    const onPhoneWindow = vi.fn()
    mount({ phoneWindow: { path: 'site/index.html', sheet: 'launch', platform: 'android' }, onPhoneWindow })
    const sheet = await screen.findByRole('dialog', { name: 'Launch BiteCount' })
    expect(openSteps(sheet)).toEqual([en['launch.file']])
    expect((await within(sheet).findByRole('status')).textContent).toBe(en['install.building'])
    expect(onPhoneWindow).toHaveBeenCalled()
  })

  it('leaves a window asked for another app closed', async () => {
    phoneHost({ 'phone-store': [[200, { step: 'key' }]] })
    const onPhoneWindow = vi.fn()
    mount({ phoneWindow: { path: 'other/index.html', sheet: 'install', platform: 'ios' }, onPhoneWindow })
    await screen.findByRole('button', { name: en['install.install'] })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(onPhoneWindow).not.toHaveBeenCalled()
  })

  it('shows the chosen screenshot in the phone, and loads each from the app\'s folder by its stamp', async () => {
    const shot = (file: string) => ({ file, path: `/w/site/store/screenshots/${file}`, stamp: `stamp-${file}` })
    const listing = { name: 'BiteCount', description: 'Count bites.', screenshots: [shot('1.png'), shot('2.png')], missing: ['icon'] }
    const host = phoneHost({
      'phone-listing': [[200, listing], [200, { ...listing, screenshots: [shot('2.png')] }]], 'phone-store': [[200, { step: 'key' }]],
    })
    mount()
    const sheet = await openLaunch()
    const second = await within(sheet).findByRole('button', { name: 'Screenshot 2' })
    const sources = (): string[] => [...sheet.querySelectorAll('img')].map(image => new URL(image.src).searchParams.get('v') ?? '')
    expect(sources()).toEqual(['stamp-1.png', 'stamp-1.png', 'stamp-2.png'])
    fireEvent.click(second)
    expect(sources()[0]).toBe('stamp-2.png')
    fireEvent.click(within(sheet).getAllByRole('button', { name: en['launch.removeScreenshot'] })[0] as HTMLElement)
    await waitFor(() => { expect(sources()).toEqual(['stamp-2.png', 'stamp-2.png']) })
    expect(host.asked('phone-listing').at(-1)).toMatchObject({ removeScreenshot: '1.png' })
  })

  it('edits the store page on a Host that builds no phone apps, and says where each store goes on', async () => {
    const listing = { name: 'BiteCount', description: '', screenshots: [], missing: ['icon'] }
    const host = phoneHost({
      'phone-listing': [[200, listing], [200, { ...listing, name: 'Bites' }]],
      'phone-store': [[409, { error: 'unavailable' }]], 'phone-build': [[409, { error: 'unavailable' }]],
    })
    mount()
    const sheet = await openLaunch()
    const name = await within(sheet).findByRole('textbox', { name: en['launch.name'] })
    expect(await within(sheet).findByText(en['install.elsewhere'])).toBeTruthy()
    fireEvent.click(within(sheet).getByRole('button', { name: en['launch.playStore'] }))
    expect(await within(sheet).findByText(en['install.elsewhere'])).toBeTruthy()
    expect(within(sheet).queryByRole('button', { name: en['launch.download'] })).toBeNull()
    fireEvent.change(name, { target: { value: 'Bites' } })
    fireEvent.blur(name)
    await waitFor(() => { expect(host.asked('phone-listing').at(-1)).toMatchObject({ name: 'Bites' }) })
  })

  it('hands what the store page needs to the composer, for the person to send', async () => {
    phoneHost({
      'phone-listing': [[200, { name: 'BiteCount', description: 'Count bites.', screenshots: [], missing: ['icon'] }]], 'phone-store': [[200, { step: 'key' }]],
    })
    const draft = vi.fn(() => true)
    mount({ draft })
    const sheet = await openLaunch()
    fireEvent.click(await within(sheet).findByRole('button', { name: en['launch.ask'] }))
    expect(draft).toHaveBeenCalledExactlyOnceWith(t('launch.askDraft', { name: 'BiteCount', parts: en['launch.part.icon'] }))
    await waitFor(() => { expect(sheet.isConnected).toBe(false) })
  })

  it('keeps what was typed into the store page when the modal is closed at once', async () => {
    const host = phoneHost({
      'phone-listing': [[200, { name: 'BiteCount', description: '', screenshots: [], missing: [] }]], 'phone-store': [[200, { step: 'key' }]],
    })
    mount()
    const sheet = await openLaunch()
    const words = (): HTMLTextAreaElement => within(sheet).getByRole('textbox', { name: en['launch.description'] })
    await within(sheet).findByRole('textbox', { name: en['launch.description'] })
    fireEvent.change(words(), { target: { value: 'Count bites.' } })
    fireEvent.click(within(sheet).getByRole('button', { name: en['publish.close'] }))
    await waitFor(() => { expect(host.asked('phone-listing').at(-1)).toMatchObject({ name: 'BiteCount', description: 'Count bites.' }) })
  })

  it('says that the cloud builds an Android app there, and asks for no shared Wi-Fi', async () => {
    phoneHost({
      'phone-build': [[200, { state: 'none', cloud: true }], [200, { state: 'ready', url: 'https://site.example/app', qr: '<svg/>', cloud: true }]], 'phone-store': [[409, {}]],
    })
    mount()
    const sheet = await openSheet(en['install.install'])
    fireEvent.click(within(sheet).getByRole('button', { name: en['install.android'] }))
    expect(await within(sheet).findByText(en['install.cloudBuildHow'])).toBeTruthy()
    fireEvent.click(within(sheet).getByRole('button', { name: en['install.start'] }))
    expect(await within(sheet).findByText(en['install.cloudScanHow'])).toBeTruthy()
  })

  /** Run the page on a phone, as its browser names itself. */
  function onPhone(agent: string): void {
    const named = vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue(agent)
    onTestFinished(() => { named.mockRestore() })
  }

  /** The addresses the hidden download frame was given. */
  const downloads = (): string[] => [...document.querySelectorAll<HTMLIFrameElement>('body > iframe[hidden]')].map(frame => frame.src)

  it('downloads the app by itself onto the Android phone it is opened on, with no code to scan', async () => {
    onPhone('Mozilla/5.0 (Linux; Android 16) Chrome/140 Mobile')
    const url = 'https://site.example/__aeven/phone/built'
    phoneHost({ 'phone-build': [[200, { state: 'none', cloud: true }], [200, { state: 'ready', url, qr: '<svg/>', cloud: true }]], 'phone-store': [[409, {}]] })
    const opened = vi.spyOn(window, 'open').mockReturnValue(null)
    onTestFinished(() => { opened.mockRestore() })
    mount()
    const sheet = await openSheet(en['install.install'])
    expect(await within(sheet).findByText(en['install.cloudBuildHow'])).toBeTruthy()
    expect(downloads()).not.toContain(url)
    fireEvent.click(within(sheet).getByRole('button', { name: en['install.start'] }))
    await waitFor(() => { expect(openSteps(sheet)).toEqual([en['install.download']]) })
    await waitFor(() => { expect(downloads()).toEqual([url]) })
    expect(within(sheet).queryByRole('img', { name: en['install.code'] })).toBeNull()
    fireEvent.click(within(sheet).getByRole('button', { name: en['install.downloadNow'] }))
    expect(opened).toHaveBeenCalledExactlyOnceWith(url, '_blank', 'noopener,noreferrer')
  })

  it('waits for a press where the phone downloads from a computer on its own network', async () => {
    onPhone('Mozilla/5.0 (Linux; Android 16) Chrome/140 Mobile')
    const url = 'http://192.168.1.4:5000/near'
    phoneHost({ 'phone-build': [[200, { state: 'ready', url, qr: '<svg/>' }]], 'phone-store': [[409, {}]] })
    mount()
    const sheet = await openSheet(en['install.install'])
    expect(await within(sheet).findByText(en['install.downloadHow'])).toBeTruthy()
    expect(within(sheet).getByRole('button', { name: en['install.downloadNow'] })).toBeTruthy()
    expect(downloads()).not.toContain(url)
  })

  it('opens TestFlight on the iPhone it is opened on, and shows the code of the Android app for another phone', async () => {
    onPhone('Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) Safari/604.1')
    phoneHost({
      'phone-build': [[200, { state: 'ready', url: 'https://site.example/other', qr: '<svg/>', cloud: true }]],
      'phone-store': [[200, { step: 'testing', url: 'https://apps.apple.com/testflight', qr: '<svg/>', app: '42' }]],
    })
    mount()
    const sheet = await openSheet(en['install.install'])
    expect(await within(sheet).findByRole('button', { name: en['appStore.get'] })).toBeTruthy()
    expect(within(sheet).queryByRole('img', { name: en['appStore.code'] })).toBeNull()
    fireEvent.click(within(sheet).getByRole('button', { name: en['install.android'] }))
    expect(await within(sheet).findByRole('img', { name: en['install.code'] })).toBeTruthy()
    expect(downloads()).not.toContain('https://site.example/other')
  })

  it('tells that the last words were not kept, also after the modal closed', async () => {
    phoneHost({
      'phone-listing': [[200, { name: 'BiteCount', description: '', screenshots: [], missing: [] }], [500, {}]], 'phone-store': [[200, { step: 'key' }]],
    })
    mount()
    const sheet = await openLaunch()
    fireEvent.change(await within(sheet).findByRole('textbox', { name: en['launch.description'] }), { target: { value: 'Count bites.' } })
    fireEvent.click(within(sheet).getByRole('button', { name: en['publish.close'] }))
    expect(await readProblem()).toBe(en['publish.failed'])
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  /** Answer one route of the Host as given, and leave the others to the answers set before. */
  function answering(route: string, answer: (body: Record<string, unknown>, init: RequestInit) => Promise<Response>): void {
    type Transport = { fetch: (input: URL, init: RequestInit) => Promise<Response> }
    const transport = (window as unknown as { __AVN_TRANSPORT__: Transport }).__AVN_TRANSPORT__
    const others = transport.fetch
    transport.fetch = (input, init) => input.pathname.endsWith(`/${route}`)
      ? answer(JSON.parse(init.body as string) as Record<string, unknown>, init)
      : others(input, init)
  }
  const json = (value: unknown, status = 200): Response =>
    new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } })

  it('says once that the App Store cannot be asked, and shows the steps as soon as it can', async () => {
    const after = window.setTimeout.bind(window)
    const soon = (run: () => void, ms?: number): number => after(run, ms === 2000 ? 5 : ms)
    const timers = vi.spyOn(window, 'setTimeout').mockImplementation(soon as typeof window.setTimeout)
    onTestFinished(() => { timers.mockRestore() })
    phoneHost({})
    let reads = 0
    let reachable = false
    answering('phone-store', () => {
      reads += 1
      return Promise.resolve(reachable ? json({ step: 'key' }) : json({ error: 'unreachable' }, 502))
    })
    mount()
    const sheet = await openSheet(en['install.install'])
    expect(await readProblem()).toBe(en['publish.failed'])
    const told = reads
    await waitFor(() => { expect(reads).toBeGreaterThan(told + 1) })
    expect(screen.getAllByRole('dialog')).toEqual([sheet])
    reachable = true
    expect(await within(sheet).findByRole('textbox', { name: en['appStore.issuerId'] })).toBeTruthy()
  })

  it.each([['', en['publish.failed']], ['No signing key.', 'No signing key.']])('says why a build ended before it began: "%s"', async (detail, shown) => {
    phoneHost({ 'phone-build': [[200, { state: 'none' }], [200, { state: 'failed', detail }]], 'phone-store': [[200, { step: 'key' }]] })
    mount()
    const sheet = await openSheet(en['install.install'])
    fireEvent.click(within(sheet).getByRole('button', { name: en['install.android'] }))
    for (let press = 0; press < 2; press += 1) {
      fireEvent.click(within(sheet).getByRole('button', { name: en['install.start'] }))
      expect(await readProblem()).toBe(shown)
      expect(screen.getAllByRole('dialog')).toEqual([sheet])
    }
  })

  it('keeps a change of the store page over the read the window began with', async () => {
    const listing = { name: 'BiteCount', description: '', screenshots: [], missing: [] }
    phoneHost({ 'phone-listing': [[200, listing]], 'phone-store': [[200, { step: 'key' }]] })
    const sessionId = `session-${String(Math.random())}`
    mount({ sessionId })
    fireEvent.click(within(await openLaunch()).getByRole('button', { name: en['publish.close'] }))
    await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
    const first = Promise.withResolvers<Response>()
    answering('phone-listing', body => 'name' in body ? Promise.resolve(json({ ...listing, name: 'Bites' })) : first.promise)
    const sheet = await openLaunch()
    const name = await within(sheet).findByRole('textbox', { name: en['launch.name'] })
    fireEvent.change(name, { target: { value: 'Bites' } })
    fireEvent.blur(name)
    expect(await within(sheet).findByRole('heading', { name: 'Launch Bites' })).toBeTruthy()
    await act(async () => {
      first.resolve(json(listing))
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    expect(within(sheet).getByRole('heading', { name: 'Launch Bites' })).toBeTruthy()
  })

  it('says that the devices could not be read where the connection closed under the question, and can be asked again', async () => {
    phoneHost({})
    answering('app-preview', () => Promise.resolve(json({ ...sitePage(false), app: true, phone: { devices: true } })))
    const list = vi.fn<Parameters<typeof phoneDeviceAccess>[0]>(() => Promise.reject(new Error('the connection closed')))
    mount({ devices: phoneDeviceAccess(list, () => {}) })
    const button = await screen.findByRole('button', { name: en['phone.device'] }) as HTMLButtonElement
    await waitFor(() => { expect(list).toHaveBeenCalledOnce() })
    for (let press = 0; press < 2; press += 1) {
      fireEvent.click(button)
      expect(await readProblem()).toBe(en['publish.failed'])
      expect(button.disabled).toBe(false)
    }
    expect(list).toHaveBeenCalledTimes(3)
  })

  it('shows the code of an app that is the workspace itself, under the name of its folder', async () => {
    FILES['index.html'] = '<!doctype html>\n'
    FILES['src/app/index.tsx'] = 'export default 1\n'
    onTestFinished(() => { delete FILES['index.html']; delete FILES['src/app/index.tsx'] })
    phoneHost({})
    const { reads } = mount({ requestedFile: { path: 'index.html' } })
    fireEvent.click(await screen.findByRole('button', { name: en['file.source'] }))
    expect(await screen.findByRole('button', { name: en['file.preview'] })).toBeTruthy()
    expect(reads.filter(path => path.startsWith('index.htm/'))).toEqual([])
    const sheet = await openSheet(en['install.install'])
    expect(sheet.getAttribute('aria-label')).toBe(t('install.title', { name: 'W' }))
  })

  it('ends with the same controls in the same order beside the app and beside its code', async () => {
    FILES['site/package.json'] = '{}'
    FILES['site/src/app/index.tsx'] = 'export default 1\n'
    onTestFinished(() => { delete FILES['site/package.json']; delete FILES['site/src/app/index.tsx'] })
    setShareLinks({ FileShareDialog: () => null } as unknown as Parameters<typeof setShareLinks>[0])
    onTestFinished(() => { setShareLinks(undefined) })
    phoneHost({})
    mount()
    const last = [en['file.options'], '']
    await screen.findByRole('button', { name: en['install.install'] })
    await waitFor(() => { expect(barLabels()).toContain(en['file.source']) })
    expect(barLabels().slice(-2)).toEqual(last)
    expect((await openOptions()).slice(0, 2)).toEqual([en['share.tooltip'], en['launch.button']])
    expect(screen.queryByRole('menuitem', { name: en['file.close'] })).toBeNull()
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
    fireEvent.click(screen.getByRole('button', { name: en['file.source'] }))
    await screen.findByRole('button', { name: en['file.preview'] })
    await waitFor(() => { expect(barLabels().slice(-2)).toEqual(last) })
    expect((await openOptions()).slice(0, 2)).toEqual([en['share.tooltip'], en['launch.button']])
    expect(screen.queryByRole('menuitem', { name: en['file.close'] })).toBeNull()
    expect(screen.getByRole('button', { name: en['install.install'] })).toBeTruthy()
  })

  it('belongs to the app\'s own folder when its page stands in the folder it is built into', async () => {
    FILES['site/dist/index.html'] = '<!doctype html>\n'
    FILES['site/src/app/index.tsx'] = 'export default 1\n'
    onTestFinished(() => { delete FILES['site/dist/index.html']; delete FILES['site/src/app/index.tsx'] })
    phoneHost({})
    mount({ requestedFile: { path: 'site/dist/index.html' } })
    const sheet = await openSheet(en['install.install'])
    expect(sheet.getAttribute('aria-label')).toBe(t('install.title', { name: 'Site' }))
    fireEvent.click(within(sheet).getByRole('button', { name: en['publish.close'] }))
    // Its code is the project's, whose bar leads back to the running app.
    fireEvent.click(screen.getByRole('button', { name: en['file.source'] }))
    expect(await screen.findByRole('button', { name: en['file.preview'] })).toBeTruthy()
    expect(screen.getByRole('button', { name: en['install.install'] })).toBeTruthy()
  })

  /** A pane that shows the app's page as its source, as one asked for before the Host had said what the page is. */
  async function paneAsSource(): Promise<void> {
    phoneHost({})
    let control: Parameters<NonNullable<FilesPaneProps['registerControl']>>[0] | undefined
    mount({ registerControl: (given) => { control = given; return () => {} } })
    await screen.findByRole('button', { name: en['install.install'] })
    act(() => { control?.view({ html: 'source' }) })
  }

  it('shows the app\'s code, never the phone and its controls, where the source of its page was asked for', async () => {
    FILES['site/src/app/index.tsx'] = 'export default 1\n'
    onTestFinished(() => { delete FILES['site/src/app/index.tsx'] })
    await paneAsSource()
    expect(await screen.findByRole('button', { name: en['file.preview'] })).toBeTruthy()
    expect(screen.queryByRole('button', { name: en['view.reloadPage'] })).toBeNull()
    expect(document.querySelector('[data-file-view]')?.getAttribute('data-file-view')).toBe('text')
  })

  it('shows an app without code here as the app alone, with no file tree beside it', async () => {
    const page = FILES['site/index.html'] as string
    delete FILES['site/index.html']
    onTestFinished(() => { FILES['site/index.html'] = page })
    await paneAsSource()
    await waitFor(() => { expect(document.querySelector('[data-docked]')).toBeNull() })
    expect(document.querySelector('[data-file-view]')?.getAttribute('data-file-view')).toBe('page')
  })
})

describe('the publish dialog of a page another computer holds', () => {
  /**
   * Answer the pane's site requests by route: the open route with the published site, the stage route as a Host that
   * cannot compare, and the publish and progress routes as given.
   */
  function routedHost(publish: () => Response, progress: () => Record<string, unknown>): void {
    const fetch = (input: URL) => {
      const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } })
      switch (input.pathname) {
        case '/api/app-preview/publish': return Promise.resolve(publish())
        case '/api/app-preview/progress': return Promise.resolve(json(progress()))
        case '/api/app-preview/stage': return Promise.resolve(json({ error: 'not found' }, 404))
        default: return Promise.resolve(json(sitePage(true)))
      }
    }
    Object.assign(window, { __AVN_TRANSPORT__: { fetch } })
  }

  it('waits while that computer publishes, then shows the new time', async () => {
    let done = false
    routedHost(
      () => new Response(JSON.stringify({ forwarded: true, device: 'Studio Mac' }), { status: 202 }),
      () => done
        ? { progress: null, forwarded: { state: 'published', published: { url: 'https://calm-otter-sings.aeven.app/', at: Date.UTC(2026, 11, 9, 9) } } }
        : { progress: 0.5, forwarded: { state: 'running' } },
    )
    mount({ sessionId: PUBLISHED_SESSION })
    fireEvent.click(await screen.findByRole('button', { name: 'Published' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Update app' }))
    await new Promise((resolve) => { setTimeout(resolve, 600) })
    expect(screen.queryByRole('dialog', { name: en['publish.failedTitle'] })).toBeNull()
    done = true
    await waitFor(() => { expect(screen.getByText(/Dec 9, 2026/)).toBeTruthy() }, { timeout: 3000 })
    expect(screen.queryByRole('dialog', { name: en['publish.failedTitle'] })).toBeNull()
  })

  it('names the computer to open when it holds an app that is off', async () => {
    routedHost(
      () => new Response(JSON.stringify({ error: 'desktop-offline', device: 'Studio Mac' }), { status: 409 }),
      () => ({ progress: null }),
    )
    mount({ sessionId: PUBLISHED_SESSION })
    fireEvent.click(await screen.findByRole('button', { name: 'Published' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Update app' }))
    await waitFor(() => {
      expect(screen.getByRole('dialog', { name: en['publish.failedTitle'] }).textContent).toContain('Open Æven on Studio Mac to publish this app.')
    })
  })

  it('asks for the computer the app is on when the Host knows no name for it', async () => {
    routedHost(
      () => new Response(JSON.stringify({ error: 'desktop-offline' }), { status: 409 }),
      () => ({ progress: null }),
    )
    mount({ sessionId: PUBLISHED_SESSION })
    fireEvent.click(await screen.findByRole('button', { name: 'Published' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Update app' }))
    await waitFor(() => {
      expect(screen.getByRole('dialog', { name: en['publish.failedTitle'] }).textContent).toContain(en['publish.needsDesktopUnnamed'])
    })
  })

  it('explains when the app is too large or has too many files to publish', async () => {
    routedHost(
      () => new Response(JSON.stringify({ error: 'publish-too-large' }), { status: 413 }),
      () => ({ progress: null }),
    )
    mount({ sessionId: PUBLISHED_SESSION })
    fireEvent.click(await screen.findByRole('button', { name: 'Published' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Update app' }))
    await waitFor(() => {
      expect(screen.getByRole('dialog', { name: en['publish.failedTitle'] }).textContent).toContain(en['publish.tooLarge'])
    })
  })

  it('says that a secret key in the app stops it', async () => {
    routedHost(
      () => new Response(JSON.stringify({ error: 'holds-credential' }), { status: 422 }),
      () => ({ progress: null }),
    )
    mount({ sessionId: PUBLISHED_SESSION })
    fireEvent.click(await screen.findByRole('button', { name: 'Published' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Update app' }))
    await waitFor(() => {
      expect(screen.getByRole('dialog', { name: en['publish.failedTitle'] }).textContent).toContain(en['publish.holdsCredential'])
    })
  })
})

describe('a site another device of the account changed', () => {
  /** Answer the open route with the site as the Host holds it now, and the stage route as a Host that cannot compare. */
  function changingHost(): { set: (answer: Record<string, unknown>) => void; opens: () => number } {
    let current: Record<string, unknown> = sitePage(false)
    let opened = 0
    const fetch = (input: URL) => {
      const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } })
      if (input.pathname === '/api/app-preview/stage') return Promise.resolve(json({ error: 'not found' }, 404))
      opened += 1
      return Promise.resolve(json(current))
    }
    Object.assign(window, { __AVN_TRANSPORT__: { fetch } })
    return { set: (answer) => { current = answer }, opens: () => opened }
  }

  it('shows the site published by the other device once the window comes back', async () => {
    const host = changingHost()
    mount()
    expect(await screen.findByRole('button', { name: 'Publish' })).toBeTruthy()
    host.set(sitePage(true))
    fireEvent.focus(window)
    expect(await screen.findByRole('button', { name: 'Published' })).toBeTruthy()
  })

  it('shows the app once its files arrive, for a page the Host could not open at first', async () => {
    let arrived = false
    const answered = new Response(JSON.stringify(sitePage(false)), { headers: { 'Content-Type': 'application/json' } })
    const fetch = () => Promise.resolve(arrived ? answered.clone() : new Response('{"error":"not found"}', { status: 404, headers: { 'Content-Type': 'application/json' } }))
    Object.assign(window, { __AVN_TRANSPORT__: { fetch } })
    mount()
    await waitFor(() => { expect(screen.queryByRole('button', { name: 'Publish' })).toBeNull() })
    arrived = true
    fireEvent.focus(window)
    expect(await screen.findByRole('button', { name: 'Publish' })).toBeTruthy()
  })

  it('shows Publish by itself when the request for the app failed once, as on a phone\'s network', async () => {
    let asked = 0
    Object.assign(window, { __AVN_TRANSPORT__: { fetch: () => {
      asked += 1
      return asked === 1
        ? Promise.reject(new TypeError('Failed to fetch'))
        : Promise.resolve(new Response(JSON.stringify(sitePage(true)), { headers: { 'Content-Type': 'application/json' } }))
    } } })
    mount()
    expect(await screen.findByRole('button', { name: 'Published' }, { timeout: 3000 })).toBeTruthy()
  })

  it('shows the app by itself once the Host is back, for a page loaded while it was restarting', async () => {
    let up = false
    const down = () => Promise.reject(new TypeError('Failed to fetch'))
    Object.assign(window, { __AVN_TRANSPORT__: { fetch: () => up
      ? Promise.resolve(new Response(JSON.stringify(sitePage(false)), { headers: { 'Content-Type': 'application/json' } }))
      : down() } })
    const { remote } = remoteDouble()
    const files = (remote as unknown as { workspaceFiles: Record<string, (...args: never[]) => unknown> }).workspaceFiles
    for (const name of ['open', 'read', 'list', 'access']) {
      const served = files[name]!
      // What the client API answers for a request no Host took.
      files[name] = (...args: never[]) => up
        ? served(...args)
        : Promise.resolve({ ok: false, error: { code: 'gateway/carrier-failed', message: `client api: workspaceFiles/${name} failed: Failed to fetch` } })
    }
    files.changes = async function* (_session: string, signal: AbortSignal) {
      if (!up) throw new TypeError('Failed to fetch')
      yield { changes: [] }
      await new Promise<void>((resolve) => { signal.addEventListener('abort', () => { resolve() }, { once: true }) })
    }
    mount({ remote })
    const failure = await screen.findByRole('alert')
    expect(failure.textContent).toBe('Can’t reach ÆvenThis opens by itself as soon as Æven is back.Try again')
    expect(document.body.textContent).not.toContain('Failed to fetch')
    up = true
    expect(await screen.findByRole('button', { name: 'Publish' }, { timeout: 4000 })).toBeTruthy()
    await waitFor(() => { expect(screen.queryByRole('alert')).toBeNull() })
  })

  it('follows changes from when it is first seen, then reads again what it had read unseen', async () => {
    const { remote } = remoteDouble()
    const files = (remote as unknown as { workspaceFiles: Record<string, (...args: never[]) => unknown> }).workspaceFiles
    const list = vi.spyOn(files, 'list')
    let followed = 0
    files.changes = async function* (_session: string, signal: AbortSignal) {
      followed += 1
      yield { changes: [] }
      await new Promise<void>((resolve) => { signal.addEventListener('abort', () => { resolve() }, { once: true }) })
    }
    const { show } = mount({ remote, visible: false, requestedFile: undefined })
    await waitFor(() => { expect(list).toHaveBeenCalledTimes(1) })
    expect(followed).toBe(0)
    show(true)
    await waitFor(() => { expect(list).toHaveBeenCalledTimes(2) })
    show(false)
    show(true)
    expect(followed).toBe(1)
    expect(list).toHaveBeenCalledTimes(2)
  })

  it('reads nothing when the window comes back while it is hidden, and reads once as it shows', async () => {
    const { remote } = remoteDouble()
    const files = (remote as unknown as { workspaceFiles: Record<string, (...args: never[]) => unknown> }).workspaceFiles
    const list = vi.spyOn(files, 'list')
    const { show } = mount({ remote, visible: false, requestedFile: undefined })
    await waitFor(() => { expect(list).toHaveBeenCalledTimes(1) })
    fireEvent.focus(window)
    fireEvent(document, new Event('visibilitychange'))
    await Promise.resolve()
    expect(list).toHaveBeenCalledTimes(1)
    show(true)
    await waitFor(() => { expect(list.mock.calls.length).toBeGreaterThan(1) })
  })

  it('leaves its tree alone while it is hidden, and reads the changed folder once as it shows again', async () => {
    const { remote } = remoteDouble()
    const files = (remote as unknown as { workspaceFiles: Record<string, (...args: never[]) => unknown> }).workspaceFiles
    const list = vi.spyOn(files, 'list')
    let change = (): void => {}
    files.changes = async function* (_session: string, signal: AbortSignal) {
      while (!signal.aborted) {
        await new Promise<void>((resolve) => { change = resolve; signal.addEventListener('abort', () => { resolve() }, { once: true }) })
        yield { changes: [{ path: 'notes.md' }] }
      }
    }
    const { show } = mount({ remote, requestedFile: undefined })
    await waitFor(() => { expect(list).toHaveBeenCalledTimes(1) })
    change()
    await waitFor(() => { expect(list).toHaveBeenCalledTimes(2) })
    show(false)
    for (let round = 0; round < 3; round += 1) {
      change()
      await new Promise((resolve) => { setTimeout(resolve, 250) })
    }
    expect(list).toHaveBeenCalledTimes(2)
    show(true)
    await waitFor(() => { expect(list).toHaveBeenCalledTimes(3) })
  })

  it('says that a page is gone, with only its menu beside the path, and opens it on Try again once it is there', async () => {
    let there = false
    Object.assign(window, { __AVN_TRANSPORT__: { fetch: () => Promise.resolve(new Response('{"error":"not found"}', { status: 404, headers: { 'Content-Type': 'application/json' } })) } })
    const { remote } = remoteDouble()
    const files = (remote as unknown as { workspaceFiles: Record<string, (session: string, path: string) => unknown> }).workspaceFiles
    for (const name of ['open', 'read']) {
      const served = files[name]!
      files[name] = (session, path) => there ? served(session, path) : missing(path)
    }
    mount({ remote })
    const failure = await screen.findByRole('alert')
    expect(failure.textContent).toBe('Can’t open index.htmlNo longer existsTry again')
    expect(barLabels().filter(label => label !== '')).toEqual(['Reload page', 'More options'])
    there = true
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(() => { expect(screen.queryByRole('alert')).toBeNull() })
  })

  it('shows the site unpublished by the other device once the tab is shown again', async () => {
    const host = changingHost()
    host.set(sitePage(true))
    mount()
    expect(await screen.findByRole('button', { name: 'Published' })).toBeTruthy()
    host.set(sitePage(false))
    fireEvent(document, new Event('visibilitychange'))
    expect(await screen.findByRole('button', { name: 'Publish' })).toBeTruthy()
  })

  it('opens the Publish dialog with the update, address and name the other device made', async () => {
    const host = changingHost()
    host.set(sitePage(true))
    mount()
    expect(await screen.findByRole('button', { name: 'Published' })).toBeTruthy()
    const before = host.opens()
    host.set({
      ...sitePage(true), name: 'bright-heron-glides', origin: 'https://bright-heron-glides.aeven.test',
      url: 'https://bright-heron-glides.aeven.test/index.html', address: 'https://bright-heron-glides.aeven.test/',
      published: { url: 'https://bright-heron-glides.aeven.app/', at: Date.UTC(2026, 11, 9, 9) },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Published' }))
    await waitFor(() => { expect(screen.getByText(/Dec 9, 2026/)).toBeTruthy() })
    expect(screen.getByText('bright-heron-glides')).toBeTruthy()
    expect(host.opens()).toBe(before + 1)
  })
})

describe('the name of a site in the Publish dialog', () => {
  it('stays as it was entered while the Host saves it, whichever key is pressed', async () => {
    const saved = Promise.withResolvers<Response>()
    const renames: string[] = []
    const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } })
    const fetch = (input: URL, init: RequestInit) => {
      switch (input.pathname) {
        case '/api/app-preview/rename':
          renames.push((JSON.parse(init.body as string) as { name: string }).name)
          return saved.promise
        case '/api/app-preview/stage': return Promise.resolve(json({ error: 'not found' }, 404))
        default: return Promise.resolve(json(sitePage(true)))
      }
    }
    Object.assign(window, { __AVN_TRANSPORT__: { fetch } })
    mount()
    fireEvent.click(await screen.findByRole('button', { name: 'Published' }))
    fireEvent.click(await screen.findByRole('button', { name: en['publish.editName'] }))
    const field = await screen.findByRole('textbox', { name: en['publish.address'] }) as HTMLInputElement
    fireEvent.change(field, { target: { value: 'calm-sea' } })
    for (const key of ['Enter', 'Enter', 'Escape', 'Enter']) fireEvent.keyDown(field, { key })
    expect(renames).toEqual(['calm-sea'])
    expect(field.value).toBe('calm-sea')
    expect(screen.getByRole('dialog')).toBeTruthy()
    await act(async () => {
      saved.resolve(json({ ...sitePage(true), name: 'calm-sea', address: 'https://calm-sea.aeven.test/' }))
      await Promise.resolve()
    })
    await waitFor(() => { expect(screen.queryByRole('textbox', { name: en['publish.address'] })).toBeNull() })
  })
})

describe('the grant a preview site\'s frame asks for', () => {
  it('reaches the frame when the Host answers after the frame asked, as after a Host restart', async () => {
    // The page was framed before, so it is framed again before the Host answers.
    siteHost(sitePage(false))
    mount({ sessionId: PUBLISHED_SESSION })
    expect(await screen.findByRole('button', { name: 'Publish' })).toBeTruthy()
    cleanup()
    let answer: (response: Response) => void = () => {}
    Object.assign(window, { __AVN_TRANSPORT__: { fetch: () => new Promise<Response>((resolve) => { answer = resolve }) } })
    const { redraw } = mount({ sessionId: PUBLISHED_SESSION })
    const frame = await waitFor(() => {
      const found = document.querySelector<HTMLIFrameElement>('iframe[src="https://calm-otter-sings.aeven.test/index.html"]')
      if (found === null) throw new Error('no site frame yet')
      return found
    })
    const target = frame.contentWindow as Window
    const posted = vi.spyOn(target, 'postMessage').mockImplementation(() => {})
    // The frame's entry document asks, the pane is drawn again while the Host has yet to answer, and the answer arrives.
    window.dispatchEvent(new MessageEvent('message', { data: { avnAppPreview: 'grant' }, origin: 'https://calm-otter-sings.aeven.test', source: target }))
    redraw()
    answer(new Response(JSON.stringify({ ...sitePage(false), grant: 'fresh' }), { headers: { 'Content-Type': 'application/json' } }))
    await waitFor(() => {
      expect(posted).toHaveBeenCalledWith({ avnAppPreview: 'grant', grant: 'fresh' }, 'https://calm-otter-sings.aeven.test')
    })
  })
})

describe('the places of the file bar\'s controls', () => {
  /** The bar's children by what each is: its label, or `(empty)` for a place kept for a control the file does not have. */
  const places = (): string[] => barLabels().map((label, index) => {
    const child = document.querySelector('[data-file-view] > div')?.children[index]
    return child?.getAttribute('aria-hidden') === 'true' ? '(empty)' : label || (child?.querySelector('span > span:not([aria-hidden])')?.textContent ?? '')
  })
  /** Answer the site requests with a status once told to. */
  function heldAnswer(): (response: Response) => void {
    let answer: (response: Response) => void = () => {}
    Object.assign(window, { __AVN_TRANSPORT__: { fetch: () => new Promise<Response>((resolve) => { answer = resolve }) } })
    return (response) => { answer(response) }
  }
  const noSite = (): Response => new Response('{}', { status: 404, headers: { 'Content-Type': 'application/json' } })

  it('stay put when the Host answers that it serves no site for the page, and start without Publish next time', async () => {
    Object.assign(globalThis, { __AVN_OPENS_PATHS__: false })
    onTestFinished(() => { delete (globalThis as { __AVN_OPENS_PATHS__?: unknown }).__AVN_OPENS_PATHS__ })
    const answer = heldAnswer()
    const sessionId = 'session-no-site'
    mount({ sessionId })
    const options = await screen.findByRole('button', { name: 'More options' })
    expect(places()).toEqual(['Reload page', 'Show the source', 'Open in browser', 'More options', 'Publish'])
    answer(noSite())
    await waitFor(() => { expect(screen.queryByRole('button', { name: 'Publish' })).toBeNull() })
    expect(places()).toEqual(['Reload page', 'Show the source', 'Open in browser', 'More options', '(empty)'])
    // The very same button, so a press that began before the answer still lands.
    expect(screen.getByRole('button', { name: 'More options' })).toBe(options)
    await waitFor(() => { expect(document.querySelector('[data-file-view="page"]')).not.toBeNull() })
    cleanup()

    siteHost()
    mount({ sessionId })
    expect(await screen.findByRole('button', { name: 'More options' })).toBeTruthy()
    expect(places()).toEqual(['Reload page', 'Show the source', 'Open in browser', 'More options'])
  })

  it('stay put when the view switches between the page and its source', async () => {
    siteHost(sitePage(false))
    mount()
    await screen.findByRole('button', { name: 'Publish' })
    const before = places().length
    await showSource()
    expect(await screen.findByRole('button', { name: 'Show the rendered page' })).toBeTruthy()
    expect(places()).toHaveLength(before)
  })

  it('keep the width of the Publish button when the site is published, as both words lie in it', async () => {
    siteHost(sitePage(true))
    mount()
    const button = await screen.findByRole('button', { name: 'Published' })
    expect([...button.querySelectorAll('span > span')].map(word => word.textContent)).toEqual(['Publish', 'Published'])
  })
})

describe('an HTML file in the Files pane', () => {
  it('shows its path from the site folder in a pill, the homepage as /, with reload, the view toggle and the options beside it, and Share first in the options', async () => {
    // Share shows where the message share plugin offers public links.
    setShareLinks({
      FileShareDialog: () => null, fileLinks: async () => ({ ok: true, value: { links: [] } }),
      prepare: async () => {}, registerPictures: () => () => {},
    })
    onTestFinished(() => { setShareLinks(undefined) })
    mount()
    expect(await screen.findByLabelText('Page path')).toHaveProperty('value', '/')
    expect(barLabels().slice(0, 4)).toEqual(['Reload page', 'Show the source', 'Open in browser', 'More options'])
    fireEvent.click(screen.getByRole('button', { name: 'More options' }))
    expect((await screen.findAllByRole('menuitem')).map(item => item.textContent).slice(0, 2)).toEqual(['Share', 'Download file'])
    expect(screen.queryByRole('menuitem', { name: 'Close file' })).toBeNull()
  })

  it('offers Hide file tree, Download file and Earlier versions, in that order, under the options button of a source', async () => {
    mount()
    await showSource()
    fireEvent.click(await screen.findByRole('button', { name: 'More options' }))
    expect((await screen.findAllByRole('menuitem')).map(item => item.textContent))
      .toEqual(['Hide file tree', 'Download file', 'Earlier versions'])
    fireEvent.click(screen.getByRole('menuitem', { name: 'Hide file tree' }))
    await waitFor(() => { expect(document.querySelector('[data-docked]')).toBeNull() })
  })

  it('loads the whole file of a page with shortened lines once its source shows, not while the page runs', async () => {
    siteHost(sitePage(false))
    const { remote, opens } = remoteDouble(AGENT_VERSION, [2])
    const loaded: string[] = []
    const pageFetch = globalThis.fetch
    vi.stubGlobal('fetch', async (input: string) => {
      loaded.push(new URL(input).pathname)
      return new Response(FILES['site/index.html'])
    })
    onTestFinished(() => { vi.stubGlobal('fetch', pageFetch) })
    mount({ remote })
    await waitFor(() => { expect(document.querySelector('iframe')).not.toBeNull() })
    await waitFor(() => { expect(opens).toContain('site/index.html') })
    await act(async () => {})
    expect(loaded).toEqual([])
    await showSource()
    await waitFor(() => { expect(loaded).toEqual(['/api/workspace-file']) })
  })

  it('opens another page of the site from a typed path, and leaves the pane alone for a page that does not exist', async () => {
    const { setTab } = mount()
    const pill = await screen.findByLabelText('Page path')
    fireEvent.change(pill, { target: { value: '/nope.html' } })
    fireEvent.submit(pill.closest('form') as HTMLFormElement)
    await waitFor(() => { expect(pill).toHaveProperty('value', '/') })

    fireEvent.change(pill, { target: { value: '/about.html' } })
    fireEvent.submit(pill.closest('form') as HTMLFormElement)
    await waitFor(() => { expect(screen.getByLabelText('Page path')).toHaveProperty('value', '/about.html') })
    // The site stays the one running, so the tab keeps its name.
    expect(setTab).toHaveBeenLastCalledWith(expect.objectContaining({ title: 'Site' }))
  })

  it('docks the tree on the file\'s left, opened on the file\'s folder', async () => {
    mount()
    await showSource()
    const split = document.querySelector('[data-docked]') as HTMLElement
    await waitFor(() => { expect(split.querySelector('[data-path="site/index.html"]')).not.toBeNull() })
    // The tree comes first in the split, so it sits on the file's left.
    expect(split.firstElementChild?.querySelector('[data-path="site"]')).not.toBeNull()
    expect(split.lastElementChild?.hasAttribute('data-file-view')).toBe(true)
    // The file's options menu reloads it, so the docked tree shows no refresh button of its own.
    expect(within(split.firstElementChild as HTMLElement).queryByRole('button', { name: 'Refresh' })).toBeNull()
  })

  it('hides the tree and its toggle while the page shows, and brings them back with the source', async () => {
    mount()
    await showSource()
    expect(document.querySelector('[data-docked]')).not.toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Show the rendered page' }))
    await waitFor(() => { expect(document.querySelector('[data-docked]')).toBeNull() })
    fireEvent.click(screen.getByRole('button', { name: 'More options' }))
    expect(screen.queryByRole('menuitem', { name: 'Hide file tree' })).toBeNull()
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
    fireEvent.click(screen.getByRole('button', { name: 'Show the source' }))
    await waitFor(() => { expect(document.querySelector('[data-docked]')).not.toBeNull() })
  })

  it('offers Open in new tab below Open with for a file, and hands the file to a new tab', async () => {
    const { openInNewTab } = mount()
    await showSource()
    const row = await waitFor(() => {
      const found = document.querySelector('[data-path="site/about.html"]')
      expect(found).not.toBeNull()
      return found as HTMLElement
    })
    fireEvent.contextMenu(row, { clientX: 10, clientY: 10 })
    const item = await screen.findByRole('menuitem', { name: 'Open in new tab' })
    const labels = screen.getAllByRole('menuitem').map(entry => entry.textContent)
    expect(labels.indexOf('Open in new tab')).toBe(labels.indexOf('Open') + 1)
    fireEvent.click(item)
    expect(openInNewTab).toHaveBeenCalledWith('site/about.html')
  })

  it('docks a tree of the app\'s own folder for a page outside the workspace, with the page in it', async () => {
    mount({ requestedFile: { path: '/apps/vase/index.html' } })
    await showSource()
    const split = document.querySelector('[data-docked]') as HTMLElement
    await waitFor(() => { expect(split.querySelector('[data-path="/apps/vase/index.html"]')).not.toBeNull() })
    expect(split.querySelector('[data-path="site"]')).toBeNull()
  })

  it('shows the source without line numbers and unwrapped, and switches both from its right-click menu', async () => {
    mount()
    await screen.findByLabelText('Page path')
    const editor = await waitFor(() => {
      const found = document.querySelector('.cm-editor')
      expect(found).not.toBeNull()
      return found as HTMLElement
    })
    expect(editor.querySelector('.cm-lineNumbers')).toBeNull()
    expect(editor.hasAttribute('data-unwrapped')).toBe(true)

    fireEvent.contextMenu(editor, { clientX: 20, clientY: 20 })
    expect((await screen.findAllByRole('menuitem')).map(item => item.textContent)).toEqual(
      ['Undo', 'Redo', 'Cut', 'Copy', 'Paste', 'Select All', 'Wrap lines', 'Show line numbers'],
    )
    fireEvent.click(screen.getByRole('menuitem', { name: 'Show line numbers' }))
    await waitFor(() => { expect(editor.querySelector('.cm-lineNumbers')).not.toBeNull() })
    fireEvent.contextMenu(editor, { clientX: 20, clientY: 20 })
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Wrap lines' }))
    await waitFor(() => { expect(editor.hasAttribute('data-unwrapped')).toBe(false) })
    expect(JSON.parse(localStorage.getItem('avn.sidebarFiles.sourceLayout') ?? 'null')).toEqual({ showLineNumbers: true, wrapLines: true })
  })

  it('asks the desktop shell for a native menu with the edit actions it runs, and switches the option the reader chose', async () => {
    const shown: unknown[] = []
    vi.stubGlobal('avnDesktop', { contextMenu: { show: (rows: unknown) => { shown.push(rows); return Promise.resolve('line-numbers') } } })
    try {
      mount()
      await screen.findByLabelText('Page path')
      const editor = await waitFor(() => {
        const found = document.querySelector('.cm-editor')
        expect(found).not.toBeNull()
        return found as HTMLElement
      })
      fireEvent.contextMenu(editor, { clientX: 20, clientY: 20 })
      await waitFor(() => { expect(editor.querySelector('.cm-lineNumbers')).not.toBeNull() })
      expect(screen.queryByRole('menu')).toBeNull()
      expect(shown[0]).toEqual(expect.arrayContaining([
        { type: 'row', id: 'wrap-lines', label: 'Wrap lines', checked: false },
        expect.objectContaining({ id: 'paste', role: 'paste', enabled: true }),
      ]))
    } finally {
      vi.unstubAllGlobals()
      vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
    }
  })

  it('makes Close the primary button when no earlier version is kept', async () => {
    mount({}, [])
    fireEvent.click(await screen.findByRole('button', { name: 'More options' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Earlier versions' }))
    const dialog = await screen.findByRole('dialog')
    await within(dialog).findByText('No earlier versions yet')
    expect(within(dialog).queryByRole('button', { name: 'Restore this version' })).toBeNull()
    const close = within(dialog).getAllByRole('button', { name: 'Close' }).at(-1) as HTMLElement
    expect(close.className).toMatch(/primary/)
  })

  it('lists earlier versions in a dialog with Close and Restore this version', async () => {
    mount()
    fireEvent.click(await screen.findByRole('button', { name: 'More options' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Earlier versions' }))
    const dialog = await screen.findByRole('dialog', { name: 'Earlier versions of “index.html”' })
    expect(await within(dialog).findByRole('button', { name: /Before Æven’s edit/ })).toHaveProperty('ariaPressed', 'true')
    const restore = within(dialog).getByRole('button', { name: 'Restore this version' })
    await waitFor(() => { expect(restore).toHaveProperty('disabled', false) })
    // The dialog's ✕ and its footer button share the name; the footer button comes last.
    const closes = within(dialog).getAllByRole('button', { name: 'Close' })
    expect(closes).toHaveLength(2)
    await act(async () => { fireEvent.click(closes.at(-1) as HTMLElement) })
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

describe('the open button of a file on a desktop', () => {
  it('shows the default application the Host saved for the file\'s extension before the desktop lists the file\'s', async () => {
    const { remote } = remoteDouble()
    Object.assign(remote.session, {
      canOpenWorkspacePath: () => Promise.resolve({ ok: true, value: true }),
      // The desktop has not answered yet.
      workspacePathApplications: () => new Promise(() => {}),
    })
    mount({ remote })
    const open = await screen.findByRole('button', { name: 'Open in Brave Browser' })
    expect(open.querySelector('img')?.getAttribute('src')).toBe('data:image/png;base64,AA==')
  })
})

describe('the rows of the tree', () => {
  it('are drawn again only when they show something else', async () => {
    const { redraw } = mount({ requestedFile: undefined })
    fireEvent.click(await screen.findByRole('treeitem', { name: 'site' }))
    const row = await screen.findByRole('treeitem', { name: 'about.html' })
    const drawn = (): number => vi.mocked(fileGlyph).mock.calls.filter(([name]) => name === 'about.html').length
    const before = drawn()
    redraw()
    expect(drawn()).toBe(before)
    fireEvent.contextMenu(row)
    expect(row.getAttribute('data-focused')).toBe('true')
    expect(drawn()).toBe(before + 1)
  })
})
