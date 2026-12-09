import { describe, expect, it } from 'vitest'
import { deletesData } from '../src/database.ts'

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
