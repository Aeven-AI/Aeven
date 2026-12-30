# Booking with AI: a client says when, and gets times that are free

“Tuesday after 4, a cut with Lisa” becomes buttons with times that are really free. The AI only chooses from a list the database answers, sees nobody's bookings, and books nothing: the app's own booking rules decide when the client presses a time. Follow “Server functions” in `$SKILL/database/backend.md`; `<owner id>` below is the id `app_database` answers with `enable` and `status`.

1. Two clients must never get the same time, whoever asks and however fast they press. Let the database refuse it, with the table's own names:

   ```sql
   create extension if not exists btree_gist;
   alter table bookings add constraint one_booking_at_a_time
     exclude using gist (staff_id with =, tstzrange(starts_at, ends_at) with &&) where (status <> 'canceled');
   ```

   When it refuses with code `23P01`, tell the client in the app's words that the time was just taken, and show the others.
2. Write a database function `free_times(from_day date, to_day date)` that answers `starts_at timestamptz, service text, staff text, minutes integer` for every free time, from the app's opening hours, staff, services and bookings, leaving out the past. Make it `security definer` with `set search_path = ''` and, for the calendar of a visitor who is not signed in, callable by everyone, since a client may not read other people's bookings, and answer nothing about them: no names, no taken times. The app's own calendar can use it too.
3. Copy `$SKILL/functions/server.ts`, `free-times.ts` and `find-time.ts` to `<folder>/functions/`, and set `TIME_ZONE` in `find-time.ts`. Bundle and deploy `find-time`.
4. On the booking page, give a signed-in client a field such as “When would you like to come?” beside the calendar, never instead of it. It calls `db.functions.invoke('find-time', { body: { words } })`; show `data.message` and a button for each of `data.times`, and book the pressed one the way the calendar does. Keep the calendar for a client who is not signed in and when the AI gives no answer.

The owner pays less than 0.01 credits for each question; “AI in the app” in `backend.md` says how to change the daily limit.
