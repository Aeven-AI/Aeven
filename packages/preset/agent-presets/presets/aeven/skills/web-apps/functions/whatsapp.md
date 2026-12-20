# The business's own WhatsApp number: reminders, stop, and answers

For requests such as “every client who has not been in for four weeks gets a WhatsApp”. Messages come from the business's number through Meta's WhatsApp Business Platform, on Æven's servers, with every computer off. Follow “Server functions” in `$SKILL/database/backend.md`.

When the person would rather use the WhatsApp they already linked to Æven, do not build this: make a bot instead, as “A bot that works with the app” in `backend.md` describes. WhatsApp can block a personal number that sends many unasked messages, so use that for a few people who know the business, and say so.

## What the person sets up with Meta

Meta changes its screens, so read its current “Get started” page for the WhatsApp Business Platform before you name a button. Guide the person through these one at a time, in their words:

1. A Meta business account and an app with WhatsApp, at `developers.facebook.com`, and the business's phone number in it. Meta charges the business for each reminder, so it needs a payment method there too. Ask before the number is moved: one that is in use in the WhatsApp app may stop working there.
2. Four values, each stored at once with `set_secret`: the number's *Phone number ID* (`WHATSAPP_PHONE_ID`, not the phone number), the *App secret* (`WHATSAPP_APP_SECRET`), a permanent token of a *system user* with the permissions `whatsapp_business_messaging` and `whatsapp_business_management` (`WHATSAPP_TOKEN`; the token on the first page works for a day only), and `WHATSAPP_VERIFY_TOKEN`, a long random word you make up.
3. A message template named `visit_reminder` in their language, category Marketing, with the client's name as its one variable, such as “Hi {{1}}, it has been a while! Would you like to come by again? Reply STOP for no more reminders.” Meta approves it, usually within a day; nothing is sent before that.
4. After the function is deployed: its address as the webhook's callback address, with the verify token, subscribed to `messages`.

## Build it

1. Ask who agreed to receive WhatsApp messages. Only a client who said yes may get a reminder: the law and WhatsApp both require it. Add a box nobody ticked for them to the booking form and the client's screen, and never fill `whatsapp_consent_at` for clients who were not asked.
2. Create the tables, with the names of the app's own client and booking tables and the period the person named:

   ```sql
   alter table clients add column if not exists whatsapp_consent_at timestamptz;
   create table whatsapp_reminders (
     client_id bigint not null references clients (id) on delete cascade,
     last_visit timestamptz not null,
     state text not null default 'sending' check (state in ('sending', 'sent', 'failed', 'unknown')),
     message_id text,
     error text,
     created_at timestamptz not null default now(),
     primary key (client_id, last_visit)
   );
   create table whatsapp_messages (
     id text primary key,
     phone text not null,
     outgoing boolean not null,
     body text not null default '',
     status text,
     error text,
     created_at timestamptz not null default now()
   );
   create index on whatsapp_messages (phone, created_at);
   -- Numbers that said stop, in digits. A number stays here when its client is deleted, so nobody reminds it by mistake later.
   create table whatsapp_stopped (phone text primary key, stopped_at timestamptz not null default now());
   create policy "only the owner reads reminders" on whatsapp_reminders for select to authenticated using (auth.uid() = '<owner id>');
   create policy "only the owner reads messages" on whatsapp_messages for select to authenticated using (auth.uid() = '<owner id>');
   create policy "only the owner reads stopped numbers" on whatsapp_stopped for select to authenticated using (auth.uid() = '<owner id>');

   -- Clients who agreed, came at least once, not in the last four weeks, have nothing planned, and were not reminded since.
   create function whatsapp_reminders_due() returns table (client_id bigint, phone text, name text, last_visit timestamptz)
     language sql stable set search_path = '' as $$
       select c.id, c.phone, c.name, v.last_visit
       from public.clients c
       join lateral (
         select max(b.starts_at) as last_visit from public.bookings b where b.client_id = c.id and b.status <> 'canceled'
       ) v on v.last_visit < now() - interval '4 weeks'
       where c.whatsapp_consent_at is not null and c.phone ~ '^\+[1-9][0-9]{7,14}$'
         and not exists (select 1 from public.whatsapp_stopped s where s.phone = substr(c.phone, 2) and s.stopped_at >= c.whatsapp_consent_at)
         and not exists (select 1 from public.whatsapp_reminders r where r.client_id = c.id and r.last_visit = v.last_visit)
       order by v.last_visit desc limit 200
     $$;
   create function whatsapp_stop(sender text) returns void
     language sql set search_path = '' as $$
       insert into public.whatsapp_stopped (phone) values (sender) on conflict (phone) do update set stopped_at = now()
     $$;
   -- Deleting a client, or changing their number, deletes the conversation, unless another client has the number.
   create function whatsapp_forget() returns trigger
     language plpgsql security definer set search_path = '' as $$
       begin
         delete from public.whatsapp_messages m where m.phone = regexp_replace(old.phone, '[^0-9]', '', 'g')
           and not exists (select 1 from public.clients c where regexp_replace(c.phone, '[^0-9]', '', 'g') = m.phone);
         return null;
       end
     $$;
   create trigger whatsapp_forget after delete or update of phone on clients for each row execute function whatsapp_forget();
   revoke execute on function whatsapp_reminders_due(), whatsapp_stop(text), whatsapp_forget() from public, anon, authenticated;
   ```

   A phone number needs its country, as `+31612345678`: have the forms store it that way, convert the numbers already there, and show the owner the ones you could not.
3. Copy `$SKILL/functions/server.ts`, `free-times.ts` and `whatsapp.ts` to `<folder>/functions/`, and set `TEMPLATE`, `LANGUAGE` and the time zone in `whatsapp.ts`. `KEEP_DAYS` is how long messages are kept, a year unless the owner wants it shorter. `ANSWER_WITH_FREE_TIMES` lets it answer a client who writes with free times and the booking page, once `free_times()` from `reservations.md` exists. Bundle and deploy `whatsapp`.
4. Give the owner a screen that shows who gets a reminder next (`db.functions.invoke('whatsapp', { body: { action: 'due' } })`), what was sent and what failed (`whatsapp_reminders`), and what clients wrote (`whatsapp_messages`), with a field that answers (`{ action: 'answer', phone, text }`, within 24 hours of the client's last message). `{ action: 'remind' }` sends the due reminders now.
5. Show the owner the list of who is due and let them say yes before the first time it runs: these are messages to real people. Then turn the timer on with `app_database` action `schedule_function`, such as cron `*/10 10-11 * * *` in the business's time zone: each run goes on where the one before stopped, so a long list still goes out, and no client gets a message at night.

A client who said stop gets no reminder until they agree again after it: save a new `whatsapp_consent_at` only when they tick the box themselves. A visit is reminded of once, also when a run is cut off. A reminder in state `failed` has the reason beside it, such as a number without WhatsApp. When `function_logs` shows that a run stopped, the cause is Meta's, such as an expired token or a template that is not approved yet; the clients stay due.
