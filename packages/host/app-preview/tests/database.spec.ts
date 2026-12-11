import type { Context } from '@deepseek-ai/cordis'
import type { Session } from '@aeven/session'
import type { ToolDefinition, ToolRunContext } from '@aeven/tools'
import { describe, expect, it, vi } from 'vitest'
import { type AppDatabases, deletesData, registerAppDatabaseTool } from '../src/database.ts'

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
      readAppFile: read,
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
