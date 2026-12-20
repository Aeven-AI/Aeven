import type { Context } from '@deepseek-ai/cordis'
import type { Session } from '@aeven/session'
import type { ToolDefinition, ToolRunContext } from '@aeven/tools'
import { describe, expect, it, vi } from 'vitest'
import { AppDatabases, appFolder, deletesData, registerAppDatabaseTool, senderCall, type AppSite, type AppTransferredSite } from '../src/database.ts'

const OWNER_ID = 'fedcba98-7654-3210-fedc-ba9876543210'

describe('deletesData', () => {
  it('lets the setup of a new app through: foreign-key actions, delete policies, grants and quoted names', () => {
    expect(deletesData(`
      create table bookings (
        id bigint generated always as identity primary key,
        service_id bigint references services (id) on delete set null,
        staff_id bigint references staff (id) ON DELETE CASCADE
      );
      create policy "owner deletes bookings" on bookings for delete to authenticated using (auth.uid() = owner);
      create policy "owner can delete" on bookings for all to authenticated using (true);
      grant select, insert, update, delete on bookings to authenticated;
    `)).toBe(false)
  })

  it('lets a delete through that names its rows', () => {
    expect(deletesData("delete from bookings where client_email in ('test@example.com')")).toBe(false)
  })

  it('asks for statements that delete every row, drop or truncate objects, or revoke access', () => {
    expect(deletesData('delete from bookings')).toBe(true)
    expect(deletesData('select 1 where true; delete from bookings')).toBe(true)
    expect(deletesData('create table a (id int); drop table bookings')).toBe(true)
    expect(deletesData('truncate bookings')).toBe(true)
    expect(deletesData('revoke select on bookings from anon')).toBe(true)
    expect(deletesData('grant select on bookings to anon; delete from bookings')).toBe(true)
    expect(deletesData('with gone as (delete from bookings returning id) select count(*) from gone')).toBe(true)
  })

  it.each([
    ['a comment mark inside a string', "select '--'; drop table users"],
    ['block comment marks inside strings', "select '/*'; drop table users; select '*/'"],
    ['an escape string whose quote does not end it', String.raw`select E'it\'s'; delete from users; select ' where '`],
    ['a block', 'do $$ begin drop table users; end $$'],
    ['a block with a tag and a language', 'do language plpgsql $body$ begin delete from users; end $body$'],
    ['a block written as a string', "do 'begin truncate users; end'"],
    ['a function', 'create function wipe() returns void language sql as $$ delete from users $$'],
    ['a text a block runs', "do $$ begin execute 'drop table users'; end $$"],
    ['the where of another part of the statement', 'with x as (select 1 from t where id = 1) delete from users'],
    ['the where of the query around it', 'with gone as (delete from users returning id) select id from gone where id > 1'],
    ['strings whose end depends on a setting', String.raw`set standard_conforming_strings = off; select '\'; drop table users; --'`],
  ])('asks where the statement stands behind %s', (_, sql) => {
    expect(deletesData(sql)).toBe(true)
  })

  it.each([
    ['a string', "insert into notes (body) values ('drop table users; delete from it')"],
    ['a dollar-quoted text', 'insert into notes (body) values ($$truncate it$$)'],
    ['a comment inside a comment', 'select 1 /* old: /* drop table a */ drop table b */'],
    ['a quoted name', 'select "drop" from "revoke"'],
    ['a block that names its rows', 'do $$ begin delete from users where id = 1; end $$'],
    ['a delete inside parentheses that names its rows', 'with gone as (delete from users where id = 1 returning id) select id from gone'],
  ])('lets a word through that stands in %s', (_, sql) => {
    expect(deletesData(sql)).toBe(false)
  })
})

describe('appFolder', () => {
  it('keeps a Windows path on its drive', () => {
    const bases = { cwd: 'C:\\work', roots: ['C:\\work'] }
    expect(appFolder('C:\\work\\shop', bases)).toBe('shop')
    expect(appFolder('..\\other', bases)).toBe('C:/other')
    expect(appFolder('D:\\', bases)).toBe('D:')
    expect(() => appFolder('..\\..\\other', bases)).toThrow('climbs above the filesystem root')
    expect(() => appFolder('C:\\..\\D:\\shop', bases)).toThrow('climbs above the filesystem root')
  })
})

describe('app_database sql', () => {
  const SESSION = { id: 'session-1' } as unknown as Session

  /** The tool, with an app folder holding `files` and a database that records the SQL it runs. */
  function tool(files: Record<string, string>, approval: string = 'allowed-once') {
    let registered: ToolDefinition | undefined
    const request = vi.fn(async () => await Promise.resolve(approval))
    const ctx = {
      tools: { register: (definition: ToolDefinition) => { registered = definition } },
      approval: { request },
    } as unknown as Context
    const sql = vi.fn(async () => await Promise.resolve({ command: 'CREATE', rowCount: null }))
    const read = vi.fn(async (_session: Session, _app: string, inside: string) => await Promise.resolve(files[inside]))
    registerAppDatabaseTool(ctx, {
      databases: { sql } as unknown as AppDatabases,
      siteOf: async () => await Promise.resolve({ siteId: 'site-1', name: 'bakery', owner: 'owner-1', address: 'https://bakery.aeven.app/', published: false }),
      hasFolder: async () => await Promise.resolve(true),
      readAppFile: read,
      adoptSite: async () => await Promise.reject(new Error('not adopting')),
    })
    const definition = registered!
    const run = async (args: Record<string, unknown>): Promise<unknown> => await definition.execute(
      { action: 'sql', app: 'bakery', ...args },
      { agent: { session: SESSION }, name: 'app_database', callId: 'call-1', signal: new AbortController().signal } as unknown as ToolRunContext,
    )
    return { run, sql, read, request }
  }

  it('runs the statements of a file inside the app folder', async () => {
    const { run, sql, read } = tool({ '.aeven/copy/structure.sql': 'CREATE TABLE public.orders (id bigint);' })

    await run({ file: './.aeven/copy/structure.sql' })
    expect(read).toHaveBeenCalledWith(SESSION, 'bakery', '.aeven/copy/structure.sql', expect.any(AbortSignal))
    expect(sql).toHaveBeenCalledWith('owner-1', 'site-1', 'CREATE TABLE public.orders (id bigint);')
  })

  it('still runs the sql argument when no file is named', async () => {
    const { run, sql } = tool({})

    await run({ sql: 'select 1' })
    expect(sql).toHaveBeenCalledWith('owner-1', 'site-1', 'select 1')
  })

  it('asks before a file\'s statements that delete data, and runs nothing when refused', async () => {
    const { run, sql, request } = tool({ 'reset.sql': 'drop table orders;' }, 'denied')

    await expect(run({ file: 'reset.sql' })).rejects.toThrow('the user did not approve this SQL (denied); nothing was run')
    expect(request).toHaveBeenCalledOnce()
    expect(sql).not.toHaveBeenCalled()
  })

  it('refuses both arguments, a path leaving the folder, a missing file and an empty file', async () => {
    const { run, sql, read } = tool({ 'empty.sql': '  \n' })

    await expect(run({ sql: 'select 1', file: 'a.sql' })).rejects.toThrow('give the statements in `sql` or in `file`, not both')
    await expect(run({ file: '../other/x.sql' })).rejects.toThrow(/inside the app's folder/)
    await expect(run({ file: '/etc/passwd' })).rejects.toThrow(/inside the app's folder/)
    await expect(run({ file: 'C:\\x.sql' })).rejects.toThrow(/inside the app's folder/)
    await expect(run({ file: 'missing.sql' })).rejects.toThrow('the app\'s folder has no file "missing.sql"')
    await expect(run({ file: 'empty.sql' })).rejects.toThrow('Send the SQL as a non-empty string.')
    expect(read).toHaveBeenCalledTimes(2)
    expect(sql).not.toHaveBeenCalled()
  })
})

describe('app_database adopt', () => {
  const SESSION = { id: 'session-1', header: { owner: 'owner-2' } } as unknown as Session
  const TRANSFERRED: AppTransferredSite = {
    siteId: 'site-9', name: 'bakery', published: { page: 'index.html', at: 1_765_000_000_000 }, secrets: ['STRIPE_SECRET_KEY'], ownerId: OWNER_ID,
  }
  const ADOPTED: AppSite = { siteId: 'site-9', name: 'bakery', owner: 'owner-2', address: 'https://bakery.aeven.app/', published: true }

  /** The tool over an app folder holding `files`, a directory answering `found`, and a Host adopting into `adopted` (null: refuses). */
  function tool(files: Record<string, string>, found: AppTransferredSite | undefined, adopted: AppSite | null = ADOPTED) {
    let registered: ToolDefinition | undefined
    const ctx = { tools: { register: (definition: ToolDefinition) => { registered = definition } } } as unknown as Context
    const siteOf = vi.fn(async () => await Promise.resolve(found))
    const folderSite = vi.fn(async () => await Promise.reject(new Error('a new site was made')))
    const adoptSite = vi.fn(async () => await Promise.resolve(adopted ?? undefined))
    registerAppDatabaseTool(ctx, {
      databases: { siteOf } as unknown as AppDatabases,
      siteOf: folderSite,
      hasFolder: async () => await Promise.resolve(true),
      readAppFile: async (_session: Session, _app: string, inside: string) => await Promise.resolve(files[inside]),
      adoptSite,
    })
    const definition = registered!
    const run = async (): Promise<unknown> => await definition.execute(
      { action: 'adopt', app: 'bakery' },
      { agent: { session: SESSION }, name: 'app_database', callId: 'call-1', signal: new AbortController().signal } as unknown as ToolRunContext,
    )
    return { run, siteOf, folderSite, adoptSite }
  }

  it('takes over the site that holds the database the .env names, without making the folder a new site', async () => {
    const { run, siteOf, folderSite, adoptSite } = tool({ '.env': 'VITE_AEVEN_DB_URL=https://x\nVITE_AEVEN_DB_KEY="abc123"\n' }, TRANSFERRED)

    const answer = await run()
    expect(siteOf).toHaveBeenCalledWith('owner-2', 'abc123')
    expect(adoptSite).toHaveBeenCalledWith(SESSION, 'bakery', TRANSFERRED)
    expect(folderSite).not.toHaveBeenCalled()
    expect(answer).toContain('The app\'s site "bakery" is now the person\'s')
    expect(answer).toContain('published at https://bakery.aeven.app/')
    expect(answer).toContain('the transfer cleared: STRIPE_SECRET_KEY. Ask the person for each value and store it with set_secret.')
  })

  it('reads the database a phone app names', async () => {
    const { run, siteOf } = tool({ '.env': 'EXPO_PUBLIC_AEVEN_DB_KEY=abc123\n' }, TRANSFERRED)

    await run()
    expect(siteOf).toHaveBeenCalledWith('owner-2', 'abc123')
  })

  it('names the new owner as the app\'s policies see them', async () => {
    const { run } = tool({ '.env': 'VITE_AEVEN_DB_KEY=abc123\n' }, TRANSFERRED)

    expect(await run()).toContain(`The app's owner has auth.uid() '${OWNER_ID}'`)
  })

  it('names no secrets when the functions read none', async () => {
    const { run } = tool({ '.env': 'VITE_AEVEN_DB_KEY=abc123\n' }, { ...TRANSFERRED, secrets: [] })

    expect(await run()).not.toContain('secrets')
  })

  it('refuses a folder without a database line, a database the account has no site for, and a name held elsewhere', async () => {
    await expect(tool({}, TRANSFERRED).run()).rejects.toThrow('names no database')
    await expect(tool({ '.env': 'PORT=3000\n' }, TRANSFERRED).run()).rejects.toThrow('names no database')
    const foreign = tool({ '.env': 'VITE_AEVEN_DB_KEY=abc123\n' }, undefined)
    await expect(foreign.run()).rejects.toThrow('only an app transferred to the person can be taken over')
    expect(foreign.adoptSite).not.toHaveBeenCalled()
    await expect(tool({ '.env': 'VITE_AEVEN_DB_KEY=abc123\n' }, TRANSFERRED, null).run()).rejects.toThrow('holds the site\'s name')
  })
})

describe('app_database for a bot and its app', () => {
  const KEY = '3izfj9ui567cdpsm'
  const NEXT = '2026-12-21T08:00:00.000Z'

  /** The tool in a conversation that holds the `folders`, over an account with the databases of `apps`. */
  function tool(options: {
    folders?: readonly string[]
    apps?: readonly string[]
    files?: Record<string, string>
    caller?: string
    visitor?: { phone?: string }
  } = {}) {
    const session = { id: 'bot-1', header: { owner: options.caller ?? 'owner-1' } } as unknown as Session
    let registered: ToolDefinition | undefined
    const ctx = {
      tools: { register: (definition: ToolDefinition) => { registered = definition } },
      get: (name: string) => name === 'automations' ? { visitorOf: (id: string) => id === 'bot-1' ? options.visitor : undefined } : undefined,
    } as unknown as Context
    const databases = {
      siteOf: vi.fn(async (_owner: string, key: string) =>
        await Promise.resolve(options.apps?.includes(key) === true ? { siteId: 'site-crm', name: 'salon', published: null, secrets: [], ownerId: OWNER_ID } : undefined)),
      get: vi.fn(async () => await Promise.resolve({ ref: KEY, name: 'salon', url: 'https://x', key: KEY, signInUrl: 'https://y', ownerId: OWNER_ID })),
      sql: vi.fn(async () => await Promise.resolve({ rows: [{ name: 'Ana' }] })),
      functions: vi.fn(async () => await Promise.resolve({
        functions: [
          { name: 'reminders', url: 'https://x/reminders', size: 1, schedule: { cron: '0 9 * * *', timeZone: 'Europe/Amsterdam', nextRunAt: NEXT } },
          { name: 'stripe', url: 'https://x/stripe', size: 1, schedule: null },
        ],
        secrets: ['STRIPE_SECRET_KEY'],
      })),
      deployFunction: vi.fn(async () => await Promise.resolve({ name: 'pay', url: 'https://x', size: 2 })),
      schedule: vi.fn(async (_owner: string, _site: string, _name: string, cron: string, timeZone: string) =>
        await Promise.resolve({ cron, timeZone, nextRunAt: NEXT })),
      unschedule: vi.fn(async () => await Promise.resolve(true)),
      aiUsage: vi.fn(async () =>
        await Promise.resolve({ limits: { questions: 1000, pictures: 50 }, today: { questions: 3, pictures: 1 } })),
    }
    const site = { siteId: 'site-1', name: 'bakery', owner: 'owner-1', address: 'https://bakery.aeven.app/', published: false }
    const siteOf = vi.fn(async () => await Promise.resolve(site))
    registerAppDatabaseTool(ctx, {
      databases: databases as unknown as AppDatabases,
      siteOf,
      hasFolder: async (_session: Session, app: string) => await Promise.resolve(options.folders?.includes(app) === true),
      readAppFile: async (_session: Session, _app: string, inside: string) => await Promise.resolve(options.files?.[inside]),
      adoptSite: async () => await Promise.reject(new Error('not adopting')),
    })
    const definition = registered!
    const run = async (args: Record<string, unknown>): Promise<unknown> => await definition.execute(
      args, { agent: { session }, name: 'app_database', callId: 'call-1', signal: new AbortController().signal } as unknown as ToolRunContext,
    )
    return { run, databases, siteOf }
  }

  it('reaches an app by its database key, as the conversation\'s owner, and makes no site', async () => {
    const { run, databases, siteOf } = tool({ apps: [KEY] })

    expect(await run({ action: 'sql', app: KEY, sql: 'select name from clients' })).toContain('Ana')
    expect(databases.siteOf).toHaveBeenCalledWith('owner-1', KEY)
    expect(databases.sql).toHaveBeenCalledWith('owner-1', 'site-crm', 'select name from clients')
    expect(siteOf).not.toHaveBeenCalled()
  })

  it('calls a function for the person whose message woke the run, and for nobody in any other conversation', async () => {
    const { run, databases } = tool({ apps: [KEY], visitor: { phone: '+31612345678' } })
    expect(await run({ action: 'call_for_sender', app: KEY, function: 'whatsapp_visits' })).toContain('Ana')
    expect(databases.sql).toHaveBeenCalledWith('owner-1', 'site-crm', 'select * from public."whatsapp_visits"("sender" => \'+31612345678\')')
    for (const other of [tool({ apps: [KEY] }), tool({ apps: [KEY], visitor: {} })]) {
      await expect(other.run({ action: 'call_for_sender', app: KEY, function: 'whatsapp_visits' })).rejects.toThrow('only a bot woken by a WhatsApp message')
      expect(other.databases.sql).not.toHaveBeenCalled()
    }
  })

  it('refuses the key of an app the owner does not hold, and what needs the app\'s folder', async () => {
    await expect(tool().run({ action: 'sql', app: KEY, sql: 'select 1' })).rejects.toThrow('No app of this account has this database key')
    const own = tool({ apps: [KEY] })
    await expect(own.run({ action: 'deploy_function', app: KEY, function: 'pay' })).rejects.toThrow('name the app by its folder')
    await expect(own.run({ action: 'sql', app: KEY, file: 'setup.sql' })).rejects.toThrow('name the app by its folder')
    expect(own.databases.deployFunction).not.toHaveBeenCalled()
  })

  it('tells a member of a shared project who the owner is, and who they are themselves', async () => {
    const member = await tool({ apps: [KEY], caller: '0123456789abcdef0123456789abcdef' }).run({ action: 'status', app: KEY }) as string
    expect(member).toContain(`The app's owner has auth.uid() '${OWNER_ID}'`)
    expect(member).toContain("is not the owner, but builds the app with them in a shared project; their own auth.uid() is '01234567-89ab-cdef-0123-456789abcdef'")
    const owner = await tool({ apps: [KEY], caller: 'fedcba9876543210fedcba9876543210' }).run({ action: 'status', app: KEY }) as string
    expect(owner).toContain(`The app's owner has auth.uid() '${OWNER_ID}'`)
    expect(owner).not.toContain('shared project')
  })

  it('takes a folder that is named like a key for the folder', async () => {
    const { run, databases, siteOf } = tool({ folders: [KEY], apps: [KEY] })

    await run({ action: 'sql', app: KEY, sql: 'select 1' })
    expect(siteOf).toHaveBeenCalledOnce()
    expect(databases.siteOf).not.toHaveBeenCalled()
  })

  it('deploys no function whose code holds a key', async () => {
    const key = ['sk', 'live', 'a1B2'.repeat(6)].join('_')
    const { run, databases } = tool({ files: { '.aeven/functions/pay.mjs': `const key = "${key}"` } })

    const refused = await run({ action: 'deploy_function', app: 'bakery', function: 'pay' }).then(() => '', String)
    expect(refused).toContain('holds a Stripe secret key in its code')
    expect(refused).not.toContain(key)
    expect(databases.deployFunction).not.toHaveBeenCalled()
  })

  it('turns a timer on and off, and lists when each function runs', async () => {
    const { run, databases } = tool()

    expect(await run({ action: 'schedule_function', app: 'bakery', function: 'reminders', cron: '0 9 * * *', timeZone: 'Europe/Amsterdam' })).toContain(NEXT)
    expect(databases.schedule).toHaveBeenCalledWith('owner-1', 'site-1', 'reminders', '0 9 * * *', 'Europe/Amsterdam')
    const listed = await run({ action: 'functions', app: 'bakery' }) as string
    expect(listed).toMatch(/- reminders: .*runs by itself at "0 9 \* \* \*" \(Europe\/Amsterdam\)/)
    expect(listed).not.toMatch(/- stripe: .*runs by itself/)
    expect(await run({ action: 'unschedule_function', app: 'bakery', function: 'reminders' })).toContain('no longer runs by itself')
  })

  it('reads the AI limits, and changes only the one it is given', async () => {
    const { run, databases } = tool()

    expect(await run({ action: 'ai_limits', app: 'bakery' })).toContain('Today it asked 3 and had 1 made')
    expect(databases.aiUsage).toHaveBeenLastCalledWith('owner-1', 'site-1', {})
    await run({ action: 'ai_limits', app: 'bakery', pictures: 0 })
    expect(databases.aiUsage).toHaveBeenLastCalledWith('owner-1', 'site-1', { pictures: 0 })
  })
})

describe('a call for the person who wrote', () => {
  it('always passes their own number, whatever else is given', () => {
    expect(senderCall('whatsapp_visits', undefined, '+31612345678')).toBe('select * from public."whatsapp_visits"("sender" => \'+31612345678\')')
    expect(senderCall('book', { starts_at: "2027-01-12'; drop table clients; --", guests: 2, note: null }, '+31612345678')).toBe(
      'select * from public."book"("sender" => \'+31612345678\', '
      + '"starts_at" => \'2027-01-12\'\'; drop table clients; --\', "guests" => \'2\', "note" => null)')
  })

  it.each([
    ['another sender', 'book', { sender: '+31600000000' }], ['an argument that is no name', 'book', { 'a" => 1, "sender': 'x' }],
    ['a value that is no plain one', 'book', { who: ['x'] }], ['a name that is no function', 'book"(); drop table clients; --', {}],
    ['a function of another schema', 'auth.users', {}], ['no name', undefined, {}],
  ])('refuses %s', (_, name, values) => {
    expect(() => senderCall(name, values, '+31612345678')).toThrow()
  })
})

describe('AppDatabases timers and AI limits', () => {
  it('asks the API\'s own routes', async () => {
    const fetch = vi.fn(async (_url: string, _init: RequestInit) =>
      await Promise.resolve(new Response(JSON.stringify({ schedule: { cron: '0 9 * * *' }, removed: true, limits: {}, today: {} }))))
    vi.stubGlobal('fetch', fetch)
    const databases = new AppDatabases({ apiUrl: 'https://api.test/', timeoutMs: 1000, sessionToken: async () => await Promise.resolve('token') })
    await databases.schedule('owner-1', 'site-1', 'reminders', '0 9 * * *', 'UTC')
    await databases.unschedule('owner-1', 'site-1', 'reminders')
    await databases.aiUsage('owner-1', 'site-1', {})
    await databases.aiUsage('owner-1', 'site-1', { questions: 10 })
    vi.unstubAllGlobals()
    const at = 'https://api.test/api/app-databases/site-1'
    expect(fetch.mock.calls.map(([url, init]) => [init.method, url, init.body])).toEqual([
      ['PUT', `${at}/functions/reminders/schedule`, '{"cron":"0 9 * * *","timeZone":"UTC"}'],
      ['DELETE', `${at}/functions/reminders/schedule`, undefined],
      ['GET', `${at}/ai`, undefined],
      ['PATCH', `${at}/ai`, '{"questions":10}'],
    ])
  })
})

describe('AppDatabases.siteOf', () => {
  /** A client whose API answers `status` with `body` and records the request. */
  function client(status: number, body: unknown) {
    const fetch = vi.fn(async () => await Promise.resolve(new Response(JSON.stringify(body), { status })))
    vi.stubGlobal('fetch', fetch)
    const databases = new AppDatabases({ apiUrl: 'https://api.test/', timeoutMs: 1000, sessionToken: async () => await Promise.resolve('token') })
    return { databases, fetch }
  }

  it('reads the site by database reference, with the published time in milliseconds', async () => {
    const { databases, fetch } = client(200, {
      siteId: 'site-9', name: 'bakery', published: { page: 'index.html', at: '2025-12-06T05:46:40.000Z' }, secrets: ['A'], ownerId: OWNER_ID,
    })

    expect(await databases.siteOf('owner-2', 'abc123')).toEqual({
      siteId: 'site-9', name: 'bakery', published: { page: 'index.html', at: Date.parse('2025-12-06T05:46:40.000Z') }, secrets: ['A'], ownerId: OWNER_ID,
    })
    expect(fetch).toHaveBeenCalledWith('https://api.test/api/app-databases/sites/abc123', expect.objectContaining({ method: 'GET' }))
    vi.unstubAllGlobals()
  })

  it('answers undefined when no site of the account holds the database, and throws other refusals', async () => {
    expect(await client(404, { error: 'not-found' }).databases.siteOf('owner-2', 'abc123')).toBeUndefined()
    await expect(client(503, { error: 'app-databases-unavailable' }).databases.siteOf('owner-2', 'abc123')).rejects.toThrow('not available')
    vi.unstubAllGlobals()
  })
})
