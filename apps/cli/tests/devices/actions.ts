/** What a person does on one of their devices, and what they then see, in the calls a page of that device makes. */
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { dirname, join } from 'node:path'
import { expect } from 'vitest'
import { ARRIVES_MS, until, type Device } from './devices.ts'
import { plan, type ToolCall } from './stand-ins.ts'

/** A page of a chat, as the Files pane and the Created page name it. */
export interface App {
  readonly sessionId: string
  readonly path: string
}

/** One event of a chat's log, with the fields the scenarios read. */
export interface ChatEvent {
  readonly type: string
  readonly data: { readonly source?: { readonly kind: string }; readonly reason?: { readonly kind: string } } & Record<string, unknown>
}

/** One chat in the list of chats. */
export interface ChatRow {
  readonly sessionId: string
  readonly projections?: { readonly values?: { readonly title?: string } & Record<string, unknown> }
}

/** One workspace in the sidebar. */
export interface WorkspaceRow {
  readonly workspaceId: string
  readonly title: string
  readonly path?: string
  readonly files?: unknown
  readonly trashedAt?: string | null
  readonly sessionIds: readonly string[]
}

/** What the sidebar shows. */
export interface Sidebar {
  readonly items: readonly WorkspaceRow[]
  readonly archivedSessionIds: readonly string[]
  readonly trashedSessions: readonly { readonly sessionId: string }[]
}

/** One card on the Created page. */
export interface Card {
  readonly sessionId: string
  readonly path: string
  readonly pending?: boolean
  readonly missing?: boolean
  readonly published?: boolean
}

/** The answer to opening a page. */
interface OpenedApp {
  readonly url: string
  readonly origin: string
  readonly grant: string
  readonly name: string
  readonly published?: { readonly url: string }
}

// ── chats ───────────────────────────────────────────────────────────────────

/**
 * Start a chat.
 * @param device - where.
 * @param workspaceId - the workspace it belongs to; a plain chat without one.
 * @returns the chat's id.
 */
export async function chat(device: Device, workspaceId?: string): Promise<string> {
  return (await device.call<{ sessionId: string }>('session/create', { request: workspaceId === undefined ? {} : { workspaceId } })).sessionId
}

/**
 * Send a message without waiting for the answer.
 * @param device - where.
 * @param sessionId - the chat.
 * @param text - the message.
 * @param calls - what Æven does in answer.
 */
export async function send(device: Device, sessionId: string, text: string, calls: readonly ToolCall[] = []): Promise<void> {
  await device.call('session/prompt', {
    request: { requestId: randomUUID(), sessionId, mode: 'queue', content: [{ type: 'text', text: `${text} ${plan(calls)}` }] },
  })
}

/**
 * Every event of a chat, as this device holds it.
 * @param device - where.
 * @param sessionId - the chat.
 * @returns the events in order.
 */
export async function events(device: Device, sessionId: string): Promise<ChatEvent[]> {
  const frame = await device.first<{ records: { event: ChatEvent }[] }>('session/follow', {
    request: { address: { kind: 'session', sessionId }, maxMessages: 500 },
  })
  return frame.records.map(record => record.event)
}

/** The text a person typed, without the plan for the model. */
export function typed(event: ChatEvent): string {
  return /"text":"([^"]*?) RUN:/u.exec(JSON.stringify(event.data))?.[1] ?? ''
}

/**
 * The messages a person sees as their own in a chat.
 * @param device - where.
 * @param sessionId - the chat.
 * @returns the messages in order.
 */
export async function messages(device: Device, sessionId: string): Promise<string[]> {
  return (await events(device, sessionId)).filter(event => event.type === 'user/message' && event.data.source?.kind === 'user').map(typed)
}

/**
 * Send a message and wait until the answer to it ended on this device.
 * @param device - where.
 * @param sessionId - the chat.
 * @param text - the message, different from every other message of the chat.
 * @param calls - what Æven does in answer.
 */
export async function say(device: Device, sessionId: string, text: string, calls: readonly ToolCall[] = []): Promise<void> {
  await send(device, sessionId, text, calls)
  await answered(device, sessionId, text)
}

/**
 * Wait until a message has its answer, and fail when a step of the answer failed.
 * @param device - where.
 * @param sessionId - the chat.
 * @param text - the message.
 */
export async function answered(device: Device, sessionId: string, text: string): Promise<void> {
  const after = await until(`${device.name} ends the answer to "${text}"`, async () => {
    const all = await events(device, sessionId)
    const at = all.findLastIndex(event => event.type === 'user/message' && typed(event) === text)
    const end = at < 0 ? -1 : all.findIndex((event, index) => index > at && event.type === 'turn/end')
    if (end < 0) throw new Error(`the last event is ${String(all.at(-1)?.type)}`)
    return all.slice(at, end + 1)
  })
  expect(after.at(-1)!.data.reason?.kind, `${device.name}: the answer to "${text}" ended`).not.toBe('error')
  const failed = after.filter(event => event.type === 'tool/result' && (event.data.isError === true || event.data.error !== undefined))
  expect(failed.map(event => JSON.stringify(event.data).slice(0, 400)), `${device.name}: steps that failed for "${text}"`).toEqual([])
}

/**
 * Every device shows the same messages of a chat, each once, and no answer is left open.
 * @param devices - where.
 * @param sessionId - the chat.
 * @param wanted - the messages.
 * @param order - whether they must also be in this order; messages sent while apart may be in either.
 */
export async function holds(devices: readonly Device[], sessionId: string, wanted: readonly string[], order: 'in order' | 'in any order' = 'in order'): Promise<void> {
  const sorted = (texts: readonly string[]): readonly string[] => order === 'in order' ? texts : [...texts].sort()
  await Promise.all(devices.map(device => until(`${device.name} shows ${wanted.join(', ')}`, async () => {
    expect(sorted(await messages(device, sessionId))).toEqual(sorted(wanted))
    const all = await events(device, sessionId)
    const count = (type: string): number => all.filter(event => event.type === type).length
    expect(count('turn/end'), 'answers that ended').toBe(count('turn/start'))
    return true
  })))
}

/**
 * A chat in the list of chats.
 * @param device - where.
 * @param sessionId - the chat.
 * @returns its row, or undefined while the device does not list it.
 */
export async function row(device: Device, sessionId: string): Promise<ChatRow | undefined> {
  const { items } = await device.call<{ items: ChatRow[] }>('session/list', { _request: {} })
  return items.find(item => item.sessionId === sessionId)
}

/**
 * Rename a chat.
 * @param device - where.
 * @param sessionId - the chat.
 * @param title - the new title.
 */
export async function rename(device: Device, sessionId: string, title: string): Promise<void> {
  await device.call('session/rename', { request: { sessionId, title } })
}

/**
 * Every device lists a chat under a title.
 * @param devices - where.
 * @param sessionId - the chat.
 * @param title - the title.
 */
export async function titled(devices: readonly Device[], sessionId: string, title: string): Promise<void> {
  await Promise.all(devices.map(device => until(`${device.name} titles the chat "${title}"`, async () => {
    expect((await row(device, sessionId))?.projections?.values?.title).toBe(title)
    return true
  })))
}

/**
 * What the sidebar shows.
 * @param device - where.
 * @returns the workspaces, the archived chats, and the Trash.
 */
export async function sidebar(device: Device): Promise<Sidebar> {
  return (await device.first<{ value: Sidebar }>('workspace/follow')).value
}

/**
 * The chat is in the Trash of every device, or of none.
 * @param devices - where.
 * @param sessionId - the chat.
 * @param wanted - whether it is in the Trash.
 */
export async function trashed(devices: readonly Device[], sessionId: string, wanted: boolean): Promise<void> {
  await Promise.all(devices.map(device => until(`${device.name} has the chat ${wanted ? 'in' : 'out of'} the Trash`, async () =>
    (await sidebar(device)).trashedSessions.some(entry => entry.sessionId === sessionId) === wanted)))
}

// ── apps ────────────────────────────────────────────────────────────────────

/**
 * The text of a one-page app.
 * @param heading - what the page shows.
 * @returns the page.
 */
export const page = (heading: string): string => `<!doctype html><title>App</title><h1>${heading}</h1>`

/**
 * The steps that write a file: the desktop's file tool, or a command on Aeven Web, which has no file tools.
 * @param device - where.
 * @param path - the file.
 * @param text - its text, without single quotes.
 * @param app - whether it is the page of an app.
 * @returns the steps.
 */
export function write(device: Device, path: string, text: string, app = false): ToolCall[] {
  if (device.kind === 'desktop') return [{ name: 'write', args: { file_path: path, content: text, ...app ? { app_entry: true } : {} } }]
  return [{ name: 'bash', args: {
    command: `mkdir -p '${dirname(path)}' && printf '%s' '${text}' > '${path}'`, description: 'Write a file', output_files: [path],
    ...app ? { app_entry: path } : {},
  } }]
}

/**
 * The steps that change text in a file. They fail when the file does not hold the text, so a device that works on an old
 * copy is found at once.
 * @param device - where.
 * @param path - the file.
 * @param from - the text it holds.
 * @param to - the text it then holds.
 * @returns the steps.
 */
export function edit(device: Device, path: string, from: string, to: string): ToolCall[] {
  if (device.kind === 'desktop') return [{ name: 'read', args: { file_path: path } }, { name: 'edit', args: { file_path: path, old_string: from, new_string: to } }]
  return [{ name: 'bash', args: {
    command: `grep -qF '${from}' '${path}' && perl -0pi -e 's|\\Q${from}\\E|${to}|' '${path}'`, description: 'Change a file', output_files: [path],
  } }]
}

/**
 * A command as a step.
 * @param command - the shell command.
 * @returns the step.
 */
export const run = (command: string): ToolCall[] => [{ name: 'bash', args: { command, description: 'Run a command' } }]

/**
 * Have an app made in a chat of its own.
 * @param device - where.
 * @param name - the app's folder and file name.
 * @param heading - what its page shows.
 * @returns the app.
 */
export async function make(device: Device, name: string, heading: string): Promise<App> {
  const app = { sessionId: await chat(device), path: `${name}/${name}.html` }
  await say(device, app.sessionId, `make ${name}`, write(device, app.path, page(heading), true))
  return app
}

/**
 * Have the heading of an app's page changed.
 * @param device - where.
 * @param app - the app.
 * @param from - the heading it shows.
 * @param to - the heading it then shows.
 */
export async function change(device: Device, app: App, from: string, to: string): Promise<void> {
  await say(device, app.sessionId, `${from} to ${to}`, edit(device, app.path, `<h1>${from}<`, `<h1>${to}<`))
}

/**
 * Open an app, as a click on its card does.
 * @param device - where.
 * @param app - the app.
 * @returns where it is, its name, and whether it is published.
 */
export async function open(device: Device, app: App): Promise<OpenedApp> {
  const { status, body } = await device.post('/api/app-preview', app)
  if (status !== 200) throw new Error(`${device.name} opens ${app.path}: ${String(status)} ${JSON.stringify(body)}`)
  return body as OpenedApp
}

/** One request to a preview's own address, which only this computer resolves. */
function fetchPreview(
  url: string, method: string, headers: Record<string, string>, body?: string,
): Promise<{ status: number; text: string }> {
  const { hostname, port, pathname, search } = new URL(url)
  return new Promise((done, fail) => {
    const options = {
      host: '127.0.0.1', port, path: pathname + search, method,
      headers: { host: `${hostname}:${port}`, ...headers },
    }
    const sent = request(options, (response) => {
      const parts: Buffer[] = []
      response.on('data', (part: Buffer) => { parts.push(part) })
      response.on('end', () => { done({ status: response.statusCode!, text: Buffer.concat(parts).toString() }) })
    })
    sent.on('error', fail)
    sent.end(body)
  })
}

/**
 * The page an app shows on a device.
 * @param device - where.
 * @param app - the app.
 * @returns the page's source.
 */
export async function view(device: Device, app: App): Promise<string> {
  const opened = await open(device, app)
  const granted = await fetchPreview(`${opened.origin}/__aeven/grant`, 'POST', { 'content-type': 'application/json' }, JSON.stringify({ grant: opened.grant }))
  if (granted.status !== 200) throw new Error(`${device.name}: the preview's permission: ${String(granted.status)} ${granted.text}`)
  const { credential } = JSON.parse(granted.text) as { credential: string }
  const shown = await fetchPreview(opened.url, 'GET', { 'x-aeven-preview': credential, accept: 'text/html' })
  if (shown.status !== 200) throw new Error(`${device.name}: the page: ${String(shown.status)} ${shown.text.slice(0, 200)}`)
  return shown.text
}

/**
 * Every device shows an app with a heading.
 * @param devices - where.
 * @param app - the app.
 * @param heading - the heading.
 */
export async function shows(devices: readonly Device[], app: App, heading: string): Promise<void> {
  await Promise.all(devices.map(device => until(`${device.name} shows ${app.path} with "${heading}"`, async () => {
    expect(/<h1>([^<]*)/u.exec(await view(device, app))?.[1]).toBe(heading)
    return true
  })))
}

/**
 * Every device holds an app's own file, which it needs to change the app while it is apart from the others. A device
 * shows an app before that, from the copy kept of its page.
 * @param devices - where.
 * @param app - an app {@link make} made.
 * @param heading - the heading the file has.
 */
export async function arrived(devices: readonly Device[], app: App, heading: string): Promise<void> {
  await Promise.all(devices.map(device => until(`${device.name} holds ${app.path} with "${heading}"`, () => {
    expect(/<h1>([^<]*)/u.exec(text(join(device.folder, 'chats', app.path)) ?? '')?.[1]).toBe(heading)
    return true
  })))
}

/**
 * The cards of a chat on the Created page.
 * @param device - where.
 * @param sessionId - the chat.
 * @returns the cards.
 */
export async function cards(device: Device, sessionId: string): Promise<Card[]> {
  const found: Card[] = []
  let cursor: string | null = null
  do {
    const answer: { items: Card[]; nextCursor: string | null } = await device.call('artifacts/list', { request: cursor === null ? {} : { cursor } })
    found.push(...answer.items)
    cursor = answer.nextCursor
  } while (cursor !== null)
  return found.filter(card => card.sessionId === sessionId && card.pending !== true)
}

/**
 * Every device has exactly one card of an app, for the app's own page.
 * @param devices - where.
 * @param app - the app.
 */
export async function oneCard(devices: readonly Device[], app: App): Promise<void> {
  await Promise.all(devices.map(device => until(`${device.name} has one card of ${app.path}`, async () => {
    const found = await cards(device, app.sessionId)
    expect(found.map(card => [card.path.endsWith(app.path), card.missing === true])).toEqual([[true, false]])
    return true
  })))
}

/**
 * Publish an app, as the Publish button does, and wait until it is live.
 * @param device - where.
 * @param app - the app.
 */
export async function publish(device: Device, app: App): Promise<void> {
  const { status, body } = await device.post('/api/app-preview/publish', app)
  if (status === 200) return
  if (status !== 202) throw new Error(`${device.name} publishes: ${String(status)} ${JSON.stringify(body)}`)
  // Another device holds the folder and publishes; the button follows it.
  await until(`${device.name} sees the publish end`, async () => {
    const { body: progress } = await device.post('/api/app-preview/progress', app)
    expect((progress as { forwarded?: { state: string } }).forwarded?.state).toBe('published')
    return true
  })
}

/**
 * Take an app off the web.
 * @param device - where.
 * @param app - the app.
 */
export async function unpublish(device: Device, app: App): Promise<void> {
  expect((await device.post('/api/app-preview/unpublish', app)).status, `${device.name} unpublishes`).toBe(200)
}

/**
 * The button and the card of every device say the same: published, under one name and address, or not published.
 * @param devices - where.
 * @param app - the app.
 * @param name - the name it is published under, or undefined when it is not published.
 */
export async function publishedAs(devices: readonly Device[], app: App, name: string | undefined): Promise<void> {
  await Promise.all(devices.map(device => until(`${device.name} says ${name === undefined ? 'not published' : `published as ${name}`}`, async () => {
    const opened = await open(device, app)
    expect((await cards(device, app.sessionId)).map(card => card.published === true)).toEqual([name !== undefined])
    if (name === undefined) expect(opened.published).toBeUndefined()
    else expect([opened.name, opened.published?.url]).toEqual([name, `https://${name}.sites.test/`])
    return true
  })))
}

/**
 * What visitors of a published app see.
 * @param device - a device that knows the app.
 * @param app - the app.
 * @returns the heading of the live page.
 */
export async function live(device: Device, app: App): Promise<string | undefined> {
  return /<h1>([^<]*)/u.exec(device.standIns.published((await open(device, app)).name) ?? '')?.[1]
}

// ── bots ────────────────────────────────────────────────────────────────────

/**
 * Call a bot operation, as the Bots page does.
 * @param device - where.
 * @param operation - the operation, such as `create`.
 * @param payload - its input.
 * @returns its value.
 */
// The caller names the fields it reads; the answer comes over the wire, where no type reaches.
export async function bots<T>(device: Device, operation: string, payload: object = {}): Promise<T> {
  const { body } = await device.post(`/automation-control/${operation}`, { type: 'client-request', rpcId: randomUUID(), method: operation, payload })
  const { result } = body as { result?: { ok: boolean; value: T } }
  if (result?.ok !== true) throw new Error(`${device.name} ${operation}: ${JSON.stringify(body).slice(0, 400)}`)
  return result.value
}

// ── what else an account keeps ──────────────────────────────────────────────

/**
 * The account's file-sync patterns, the one setting that follows an account.
 * @param device - where.
 * @returns the patterns, with the revision a change of them names.
 */
export async function ignores(device: Device): Promise<{ readonly revision: number; readonly patterns: readonly string[] }> {
  const { namespaces } = await device.call<{ namespaces: { ns: string; revision: number; value: { ignores?: string[] } }[] }>('settings/describe')
  const found = namespaces.find(({ ns }) => ns === 'file-sync')
  if (found === undefined) throw new Error(`${device.name} has no file-sync settings`)
  return { revision: found.revision, patterns: found.value.ignores ?? [] }
}

/**
 * Add a skill of the person's own.
 * @param device - where.
 * @param name - the skill's name; a new one by default.
 * @returns its name.
 */
export async function addSkill(device: Device, name = `skill-${randomUUID().slice(0, 8)}`): Promise<string> {
  const text = `---\nname: ${name}\ndescription: A skill from the ${device.name}.\n---\n\nSay hello.\n`
  await device.call('accountIntegrations/importSkill', { files: [{ path: 'SKILL.md', base64: Buffer.from(text).toString('base64') }] })
  return name
}

/**
 * The person's own skill on a device.
 * @param device - where.
 * @param name - the skill.
 * @returns the skill, or undefined while the device does not have it.
 */
export async function skill(device: Device, name: string): Promise<{ readonly name: string; readonly enabled: boolean } | undefined> {
  const { skills } = await device.call<{ skills: { name: string; enabled: boolean }[] }>('accountIntegrations/list')
  return skills.find(item => item.name === name)
}

/**
 * Rate the first answer of a chat.
 * @param device - where.
 * @param sessionId - the chat.
 * @returns the rated answer.
 */
export async function ratedAnswer(device: Device, sessionId: string): Promise<string> {
  const answer = (await events(device, sessionId)).find(event => event.type === 'assistant/message')
  return (answer!.data.message as { id: string }).id
}

/** A rating as a device shows it. */
export interface Rating {
  readonly messageId: string
  readonly rating: string
  readonly note?: string
  readonly version: string
}

/**
 * The ratings of a chat on a device.
 * @param device - where.
 * @param sessionId - the chat.
 * @returns the ratings.
 */
export async function ratings(device: Device, sessionId: string): Promise<readonly Rating[]> {
  return (await device.call<{ items: Rating[] }>('messageFeedback/list', { request: { sessionId } })).items
}

// ── files and projects ──────────────────────────────────────────────────────

/**
 * Read a file if it is there.
 * @param path - the file.
 * @returns its text, or undefined.
 */
export const text = (path: string): string | undefined => existsSync(path) ? readFileSync(path, 'utf8') : undefined

/**
 * Write a file by hand, as another program on the computer does.
 * @param path - the file.
 * @param value - its text.
 */
export function put(path: string, value: string): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, value)
}

/**
 * A file is the same in every folder.
 * @param folders - the folder on each device, by device name.
 * @param file - the file, under the folder.
 * @param value - its text, or undefined when it must be gone.
 * @param ms - longest wait.
 */
export async function same(
  folders: Readonly<Record<string, string>>, file: string, value: string | undefined, ms = ARRIVES_MS,
): Promise<void> {
  await Promise.all(Object.entries(folders).map(([name, folder]) =>
    until(`${name} has ${value === undefined ? 'no ' : ''}${file}`, () => {
      const now = text(join(folder, file))
      if (now !== value) throw new Error(`it holds ${now === undefined ? 'nothing' : JSON.stringify(now.slice(0, 100))}`)
      return true
    }, ms)))
}

/**
 * Open a folder of a desktop as a project, and wait until every device has its files.
 * @param devices - every device; the first one has the folder.
 * @param folder - the folder on the first device.
 * @param file - a file of it every device must have.
 * @returns the project's id, and its folder on each device by device name.
 */
export async function openProject(
  devices: readonly Device[], folder: string, file: string,
): Promise<{ id: string; folders: Record<string, string> }> {
  const { workspace } = await devices[0]!.call<{ workspace: WorkspaceRow }>('workspace/create', { request: { path: folder } })
  const id = workspace.workspaceId
  return { id, folders: await projectFolders(devices, id, file) }
}

/**
 * Wait until every device has a project's files.
 * @param devices - where.
 * @param id - the project.
 * @param file - a file of it every device must have.
 * @returns its folder on each device, by device name.
 */
export async function projectFolders(devices: readonly Device[], id: string, file: string): Promise<Record<string, string>> {
  return Object.fromEntries(await Promise.all(devices.map(async device => [device.name, await until(`${device.name} has the project's files`, async () => {
    const entry = (await sidebar(device)).items.find(item => item.workspaceId === id)
    const ready = entry?.path !== undefined && (entry.files === undefined || entry.files === null)
    if (ready && existsSync(join(entry.path, file))) return entry.path
    throw new Error(JSON.stringify(entry))
  })] as const)))
}

/**
 * Run Git in a folder.
 * @param folder - the folder.
 * @param args - the arguments.
 * @returns what it printed.
 */
export function git(folder: string, ...args: string[]): string {
  const printed = execFileSync('git', ['-c', 'user.name=Device Test', '-c', 'user.email=device@devices.test', ...args], {
    cwd: folder, encoding: 'utf8', env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_OPTIONAL_LOCKS: '0' },
  })
  return printed.replace(/\n$/u, '')
}

/**
 * Make a Git repository with one commit.
 * @param folder - where.
 * @param files - its files.
 */
export function repository(folder: string, files: Readonly<Record<string, string>>): void {
  for (const [file, value] of Object.entries(files)) put(join(folder, file), value)
  git(folder, 'init', '--quiet', '-b', 'main')
  git(folder, 'add', '.')
  git(folder, 'commit', '--quiet', '-m', 'first')
}
