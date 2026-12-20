// What an app's server functions share: who is calling, the database past its policies, Æven's AI, and row mail.
//
// A function's address is public: anyone can call it, with any body. Each function therefore decides first who may go
// on, with `isOwner`, `isTimer` or `personOf`, and answers `forbidden()` to everyone else. `rows` and `call` then read
// and write every row of the app, so a function returns only what that caller may see.

/** The signed-in person who called, as Æven vouches for them; a caller cannot set this themselves. */
export interface Person {
  readonly id: string
  readonly email: string | null
  readonly name: string | null
}

/** A value the function was started with; a missing secret stops the call instead of skipping a check. */
export function secret(name: string): string {
  const value = process.env[name]
  if (value === undefined || value === '') throw new Error(`the secret ${name} is not set`)
  return value
}

/** Who is signed in to the app and called, or null for anyone else. */
export function personOf(request: Request): Person | null {
  const stated = request.headers.get('x-aeven-user')
  return stated === null ? null : (JSON.parse(stated) as Person)
}

/** Whether the app's owner called. */
export function isOwner(request: Request): boolean {
  return personOf(request)?.id === secret('AEVEN_OWNER_ID')
}

/** Whether the app's owner called, or somebody in the app's `staff` table; only for an app that has one. */
export async function isStaff(request: Request): Promise<boolean> {
  const person = personOf(request)
  if (person === null) return false
  return isOwner(request) || (await rows(`staff?user_id=eq.${encodeURIComponent(person.id)}&select=user_id`)).length > 0
}

/** Whether the function runs by itself because its time came; nobody can call it this way. */
export function isTimer(request: Request): boolean {
  return request.headers.has('x-aeven-schedule')
}

/** An answer as JSON. */
export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } })
}

/** The answer for a caller who may not go on. */
export function forbidden(): Response {
  return json({ error: 'forbidden' }, 403)
}

/** Send a request to the app's own cloud address as the server. */
async function cloud(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers)
  headers.set('Authorization', `Bearer ${secret('AEVEN_SERVICE_TOKEN')}`)
  if (init.body !== undefined) headers.set('Content-Type', 'application/json')
  return await fetch(`${secret('AEVEN_DB_URL')}${path}`, { ...init, headers })
}

/** What the database refused. `code` is PostgreSQL's, such as `23505` for a row that exists already. */
export class DatabaseError extends Error {
  constructor(readonly code: string, message: string) { super(message) }
}

/** The refusal in an answer, without PostgreSQL's details: those can quote another person's row. */
function refused(what: string, text: string): DatabaseError {
  let told: { code?: string; message?: string } = {}
  try { told = JSON.parse(text) as typeof told } catch { /* Not JSON: the cloud could not be reached. */ }
  return new DatabaseError(told.code ?? '', `the database refused ${what}: ${told.code ?? 'no answer'} ${told.message ?? ''}`.trim())
}

/**
 * Read or write rows past every policy.
 * @param path - a table with PostgREST filters, such as `clients?id=eq.4&select=name`. Put a value that came from
 * outside through `encodeURIComponent`.
 * @returns the rows; a write returns the rows it wrote.
 * @throws DatabaseError when the database refuses.
 */
export async function rows<T>(path: string, init: { method?: string; body?: unknown; prefer?: string } = {}): Promise<T[]> {
  const response = await cloud(`/rest/v1/${path}`, {
    method: init.method ?? 'GET',
    headers: { Prefer: ['return=representation', init.prefer].filter(Boolean).join(',') },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  })
  const text = await response.text()
  if (!response.ok) throw refused(path.split('?')[0] ?? '', text)
  return text === '' ? [] : (JSON.parse(text) as T[])
}

/**
 * Call a database function past every policy.
 * @throws DatabaseError when the database refuses.
 */
export async function call<T>(name: string, values: Record<string, unknown> = {}): Promise<T> {
  const response = await cloud(`/rest/v1/rpc/${name}`, { method: 'POST', body: JSON.stringify(values) })
  const text = await response.text()
  if (!response.ok) throw refused(`${name}()`, text)
  return (text === '' ? null : JSON.parse(text)) as T
}

/** A question for Æven's AI; `images` are data URLs. The app's owner pays. */
export interface Question {
  readonly prompt: string
  readonly instructions?: string
  readonly images?: readonly string[]
}

/** Ask Æven's AI for an object. Check every value before using it: what people typed can steer the answer. */
export async function askAIForData<T>(asked: Question): Promise<Partial<T>> {
  const response = await cloud('/ai/v1/ask', { method: 'POST', body: JSON.stringify({ ...asked, json: true }) })
  const answer = (await response.json()) as { data?: Partial<T>; error?: string }
  if (!response.ok || answer.data === undefined) throw new Error(`the AI gave no answer: ${answer.error ?? response.status}`)
  return answer.data
}

/** Send the mails about rows this function added, for tables with `aeven.enable_mail`. */
export async function mailNewRows(): Promise<void> {
  await cloud('/mail/v1/notify', { method: 'POST' })
}
