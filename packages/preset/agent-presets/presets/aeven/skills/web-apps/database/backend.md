# Æven's cloud backend for web and phone apps

How to give an app made with the web-apps skill its database, sign-in, AI, mail, files, live updates and server functions. `$SKILL` is the web-apps skill's directory. For a phone app, read “The cloud backend” in `$SKILL/phone/phone-apps.md` first: it names the few steps that differ.

## Database and sign-in

Each app gets its own PostgreSQL database in Æven's cloud. People sign in to the app with their Æven account; anyone without one gets it on the way.

1. Call `app_database` with action `enable` and the app's folder, then write the three lines it answers into `<folder>/.env`. They are public values, safe to ship; access is decided by the database's policies, so never put a secret in the app.
2. Copy `$SKILL/database/aeven-db.ts` to `<folder>/src/lib/aeven-db.ts` unchanged. In the person's own app, also run `npm install @supabase/supabase-js`; Æven's cloud template already has it.
3. Create tables, policies and functions with `app_database` action `sql`; each call runs in one transaction. Read the current state with action `schema` rather than guessing.
4. Every table starts with row-level security on and no policy, so pages can neither read nor write it until a policy allows it. Signed-in requests run as the `authenticated` role, others as `anon`. In policies, `auth.uid()` is the signed-in person's id and `auth.email()` their email; `auth.users` holds `id`, `email` and `name` of everyone who signed in to the app. For example:

   ```sql
   create table todos (
     id bigint generated always as identity primary key,
     user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
     title text not null,
     done boolean not null default false,
     created_at timestamptz not null default now()
   );
   create policy "own todos" on todos for all to authenticated
     using (user_id = auth.uid()) with check (user_id = auth.uid());
   ```

   Data everyone may read takes `for select to anon, authenticated using (true)`; data only the owner may see takes `using (auth.uid() = '<owner id>')`.

   When a visitor saves a row they may not read back, such as a booking, insert it without asking for the row: `db.from('bookings').insert(row)` and no `.select()` after it. With `.select()`, PostgreSQL also checks a select policy and refuses the insert with code `42501`. A function a policy calls reads tables as the visitor, under the same policies; declare it `security definer` when it must see rows the visitor may not, such as other people's bookings to find a free time. `app_database` runs SQL as the database's owner, past every policy, and cannot act as a visitor: to try a policy, call the database from a command with the `.env` values and no sign-in.
5. In the app, import from `src/lib/aeven-db.ts`: `db` is a supabase-js client (`db.from('todos').select()`, `.insert()`, `.update()`, `.delete()`, `db.rpc()`, `db.storage`, `db.functions`), and `finishSignIn()` must run once when the app starts, before it reads data. Use the helper's sign-in instead of `db.auth`, which is not available.
6. Build the sign-in screen yourself, in the app's own design, like every other screen: buttons “Continue with Google”, “Continue with X” and “Continue with Apple” that call `signIn({ with: 'google' })`, `'x'` and `'apple'`, and an email field with a button that calls `sendSignInLink(email)`, then a message in the app's voice asking the person to open the link in their email. The link brings them back to the same page, signed in. After `finishSignIn()`, `signInLinkProblem()` answers `'other-browser'` when the link was opened in another browser or device than the one that asked (ask them to open it there, or send a new link) and `'expired'` for a used or old link. `currentUser()`, `onUserChange()` and `signOut()` follow the signed-in person. `signIn()` without a name sends them to Æven's own sign-in page, with every way in.
7. Build again after writing `.env`, since the build reads it. When an app that kept its data in the browser or on the phone gets a database, save that data to the person's rows at their first sign-in, once, so nothing they entered is lost.
8. `enable` and `status` also answer whether the app is published and at which address. Name that address when the person asks where their app or its sign-in page is, and never guess one. Visitors see the version last published, so after a change to a published app works in the preview, update the published site with the `publish_app` tool; never wait or check for the person to publish it. The first publish is the person's, from the preview.
9. Mail comes in two kinds, both from the app's name at `no-reply@aeven.app`, with a daily limit for each app and each address:
   - **About a new row**, such as a booking, an order, a sign-up or a message: to the person who typed their email into the form and to the app's owner (the person you build it for), without anyone signing in. Turn it on per table with `app_database` action `sql`, for example:

     ```sql
     alter table bookings add column email_confirmed_at timestamptz;
     comment on column bookings.client_name is 'Name';
     select aeven.enable_mail('bookings', title => 'booking',
       fields => array['service_name', 'booking_date', 'start_time', 'client_name', 'client_phone', 'notes'],
       email_column => 'client_email', confirm_column => 'email_confirmed_at', confirm_path => '/book', locale => 'en');
     ```

     `title` is what one row is, in the app's language (`locale`: `en`, `es` or `zh`). `fields` are the columns the mail lists, at most 12, each labelled with its column comment, else its name. `email_column` holds the person's address; leave it out to mail only the owner, or pass `notify_owner => false` to mail only the person. The key column is `id` unless `key_column` names another. After the page inserts a row, call `sendRowMail()`. Æven writes both mails from those columns, so the page chooses neither their words nor their recipients, and the owner's mail replies to the person.

     With `manage_column`, a `text` or `uuid` column holding a random key only that row has, and `manage_path`, an app path holding `{value}` once, the person's mail adds a link that changes or cancels the row, such as `manage_column => 'cancel_token', manage_path => '/appointment/{value}'` for a booking's own cancel token. Build that page to find the row by that key alone, through a `security definer` function, and never by an email or phone number someone could type for another person. To let people find a booking again, insert one row per upcoming booking into a second mail table with `notify_owner => false` from a `security definer` function that takes the email, so the link goes only to that address.

     With `confirm_column`, an empty `timestamptz` column, and `confirm_path`, the app page that confirms, the person's mail links to that page. There, call `confirmFromLink()` when it loads and show its answer in the app's own words: `{ confirmed: true, table }`, `{ confirmed: false, problem }` with `'expired'` or `'unavailable'`, or null when the page was not opened from such a link. Show the owner which rows are confirmed, such as in the agenda. Run `aeven.enable_mail` again after renaming the table or its columns; `select aeven.disable_mail('bookings');` turns it off.
   - **From a signed-in person**, such as a reminder: call `sendMail({ to, subject, text, sendAt, replyToOwner })` while they are signed in. `to: 'me'` reaches their own Æven address, and `to: 'owner'` reaches the app's owner, with replies going to the signed-in person. `sendAt` schedules it up to 90 days ahead; keep the returned `id` in a table to `cancelMail(id)` it later, for example when a booking is canceled.

   Both kinds open with the app's name. `select aeven.set_mail_style(background => '#f7f5ed', ink => '#24331f', accent => '#486e46');` paints them in the app's colours, as `#rrggbb` values taken from its own stylesheet: background, text and links; `aeven.set_mail_style(null, null, null)` returns to Æven's grey. When the owner wants their mail at another address, such as the business's own, run `select aeven.set_studio_email('hello@example.com');`: Æven mails that address a link to confirm, and only once it is confirmed do the owner's mails go there and replies to the owner reach it. Tell the person to open that mail; `select studio_email, studio_email_confirmed_at from aeven.mail_settings;` shows whether it is confirmed. To let the owner change it in the app's admin screen, write a `security definer` function that checks `auth.uid()` is the owner's id, then calls `aeven.set_studio_email(address)` and answers its result; when that result is `'waiting for confirmation'`, the page calls `sendStudioEmailConfirmation()`. A second owner-checked function can return `studio_email` and whether `studio_email_confirmed_at` is set, so the screen shows the status.

   An app cannot mail any other address.

## Who may see what

Assume strangers will try. The app's address, its `.env` values, every server function's address and every table's name are public, and anyone can make an account and sign in: `authenticated` means “anybody with an account”, never “our staff” or “our clients”. Only policies and the checks inside functions protect data; hiding a screen or a button does not.

- **Decide for each table who reads, adds, changes and deletes, and write one policy for each.** Client lists, notes, bookings, payments and messages are for the owner (`auth.uid() = '<owner id>'`) and, for their own rows, the person they are about (`user_id = auth.uid()`). `using (true)` is only for what every visitor may see, such as prices and opening hours.
- **Never keep a password, key or token where a page can read it.** People sign in to the app with `signIn` and `sendSignInLink`, so the app stores no password; a service's key is a secret of a server function. `sql` refuses SQL that would let pages read a column such as `password`, `api_key` or `access_token`, with `credential-exposed`, and publishing refuses a build that holds a key: take the credential out, never rename it to get past.
- **Several people can build one app, and several can run it; these are different things.** Everyone in a shared project works on the app as its owner does: its database, functions, secrets and published version, and the owner still pays. In the app itself they are ordinary visitors. Ask the owner who may see the owner's screens, such as a colleague at the reception, and keep them in a table only the owner writes:

  ```sql
  create table staff (user_id uuid primary key references auth.users (id) on delete cascade, added_at timestamptz not null default now());
  create policy "the owner manages staff" on staff for all to authenticated using (auth.uid() = '<owner id>') with check (auth.uid() = '<owner id>');
  create policy "people see that they are staff" on staff for select to authenticated using (user_id = auth.uid());
  create function is_staff() returns boolean language sql stable security definer set search_path = ''
    as $$ select auth.uid() = '<owner id>' or exists (select 1 from public.staff where user_id = auth.uid()) $$;
  ```

  `openToEveryone` names `is_staff()`, which may stay open: it tells callers only about themselves, and policies need it. Policies for the running of the business then use it, and a server function `await isStaff(request)` in place of `isOwner(request)`; keep payments back, staff and prices with the owner unless they say otherwise. Someone can be added once they signed in to the app: find them in `auth.users` by the email the owner names, show the owner that account, and add its id, never the email. Give the owner a screen to remove them, and remind the owner of it when somebody leaves the project: leaving the project does not take away the row.
- **Two people may be changing the app at once.** Read the current state with `schema` and `functions` before a change instead of trusting what this conversation did earlier, write SQL that only adds or alters what it needs, and never recreate a table to change it.
- **A policy covers whole rows, not columns.** Keep what a client may not see about themselves, such as the owner's notes, in a table of its own. Where a person may change their own row, put what they may not change, such as a price, a status or a role, in another table, or have a trigger refuse the change.
- **Never recognize a person by an email address, phone number or name they type.** Anyone can type somebody else's. Use `auth.uid()`, or a long random key only that row has, as in a mailed link.
- **A view shows its rows past the policies:** create it `with (security_invoker = true)`. A `security definer` function runs past them too, and everyone may call a new function: check `auth.uid()` in it, or `revoke execute on function … from public, anon, authenticated` when only server functions use it. Give each one `set search_path = ''`.
- **After SQL that changes access, `app_database` answers `openToEveryone`** with what anyone can reach. Read every line; close what is not meant for every visitor at once, before anything else. It knows common mistakes only: an empty answer does not prove that the app is safe.
- **Live updates tell anyone that a named table changed**, and when, but nothing of the row. Do not turn them on for a table whose name or activity is itself private.
- **Uploads of people go in a private bucket**, in a folder named by their id; a public bucket is for the app's own pictures.
- **Keep only what the app needs, and let it go.** Use `on delete cascade` from a client's other rows to the client, give the owner a button that deletes a client with everything about them, files too, and do not print names, numbers or messages with `console.log`: the calls' logs are kept for a week. What is deleted stays in Æven's nightly backups for two weeks; say so where the app has a privacy text.
- **Try it as a stranger before you say it is safe:** from a command, with the `.env` values and no sign-in, read and change each table and call each function, and see every one refused that should be. Then tell the owner in a sentence who can see what.

## AI in the app

An app can ask Æven's AI about text and pictures, and have it make pictures: read the calories of a meal from its photo, sort a receipt, show a client with another haircut. Nobody needs a key. **The app's owner pays**, from their own Æven plan, whoever asks; the people who use the app only sign in. Tell the owner so, in one sentence, when you add AI. It needs the cloud backend and a sign-in, nothing on a server.

1. `askAI({ prompt, instructions, images })` answers text, and `askAIForData<T>({ … })` an object. `instructions` hold the task and the exact keys: for a meal, `'You estimate food from photos. Answer {"name": string, "calories": number, "protein": number, "carbs": number, "fat": number, "confident": boolean}, in kcal and grams for the whole portion shown. If the photo shows no food, answer {"calories": 0, "name": ""}.'` Check the values you use, and show them in fields the person can correct before saving: a photo hides oil and portion size.
2. `makePicture({ prompt, images })` makes one picture in about half a minute and answers an address an `<img>` or `<Image>` shows. For a haircut: the client's photo first, then `'The same person in the same photo, with a chin-length bob with a fringe. Keep the face, skin, expression, clothes, background and light exactly as they are. Change only the hair.'` Offer styles as buttons and write the prompts yourself. Ask the person's permission before using their photo, and say that the result is an idea, not a promise. Nothing keeps the picture: to save it, upload `await (await fetch(picture)).arrayBuffer()` with `contentType: 'image/jpeg'` to a private bucket.
3. `images` takes up to 4 pictures. On the web pass the chosen `File` of an `<input type="file" accept="image/*">`, which also offers the camera on a phone. In a phone app pass `asset.uri` of `expo-image-picker`, opened with `launchCameraAsync` or `launchImageLibraryAsync` and `{ mediaTypes: ['images'], quality: 0.3 }`. The helper makes them small enough; do not shrink or store them first.
4. Show that it is working while it answers, and never ask twice for one press. It throws an `AIError` whose `problem` the app puts in its own words: `'signed-out'`, `'no-credit'` (the owner has none left: say it does not work right now), `'too-many-requests'`, `'invalid-request'` and `'no-answer'` (offer to try again). Always leave a way to do it by hand, such as typing the calories.
5. Ask only when the person does something, never on a timer or for each row of a list: it is paid from the owner's credits. A question costs less than 0.01 credits, a picture about 0.08 credits. One person may ask 100 questions and make 10 pictures a day; the whole app 1,000 questions and 50 pictures. `app_database` action `ai_limits` shows what was used today and, with `questions` or `pictures`, changes the app's two limits; change them when the owner asks, and tell them how many credits that could cost in a day.
6. What people type or photograph can try to steer the AI. Give it only what that person may see, and never let its answer decide what someone may do: the policies do that.

For clients who book, `$SKILL/functions/reservations.md` lets them say in their own words when they want to come.

## Files

Photos, documents and other uploads go into the app's storage with `db.storage`, as in Supabase. Create a bucket with SQL, then policies on `storage.objects` that say who may upload, read and delete; `storage.foldername(name)` splits a path into folders. For example, a public bucket of salon photos that only the owner fills, and private files each person keeps in a folder named by their id:

```sql
insert into storage.buckets (id, public, file_size_limit, allowed_mime_types)
  values ('photos', true, 10485760, array['image/*']), ('documents', false, null, null);
create policy "owner uploads photos" on storage.objects for insert to authenticated
  with check (bucket_id = 'photos' and auth.uid() = '<owner id>');
create policy "own documents" on storage.objects for all to authenticated
  using (bucket_id = 'documents' and (storage.foldername(name))[1] = auth.uid()::text)
  with check (bucket_id = 'documents' and (storage.foldername(name))[1] = auth.uid()::text);
```

In a page, `db.storage.from('photos').upload(path, file)` stores a file, `getPublicUrl(path)` gives a public bucket's address, `createSignedUrl(path, seconds)` a private file's temporary address, and `list()` and `remove()` work as in supabase-js. A file holds at most 50 MB, and an app 2 GB.

## Live updates

A screen that several people watch, such as a booking calendar, should update by itself. Turn live updates on for each table it shows with `app_database` action `sql`: `select aeven.enable_live('bookings');`. In the screen, `onTableChange(['bookings'], () => reload())` calls back after every change to those tables, by anyone, and the returned function stops it when the screen closes. A change names only the table, so read the rows again with `db`, which applies the policies; with TanStack Query, invalidate the screen's query.

## Server functions

For payments and subscriptions read `$SKILL/functions/payments.md`, and for what people buy inside a phone app `$SKILL/functions/store.md`: both come with a tested function to copy. WhatsApp messages need no function: a bot sends them from the owner's own number, as `$SKILL/database/whatsapp.md` explains. When another feature needs an account somewhere else, such as Resend for mail of the app's own, or a maps service, guide the person there step by step: the exact website, the menu and button names to click, and which key to copy (the secret key, the test key while trying things out). Ask them to paste it in the chat, store it at once with `app_database` action `set_secret`, and tell them it is stored safely and will not be shown again. A secret never goes into the app's files, its `.env`, or a page.

Code that must not run in the browser, because it uses a secret key, takes a payment, receives a webhook, or must be trusted, runs as a server function, like a Supabase Edge Function:

1. Write it at `<folder>/functions/<name>.ts`, with a name such as `create-checkout`. It default-exports a handler that takes a Web `Request` and returns a `Response` (`Deno.serve(handler)` also works). It runs on Node 22 with `fetch`; call outside services with `fetch` and their HTTP API. Your commands in Æven's cloud can use only the template's packages; on the person's computer, `npm install` any package it imports.
2. It reads secrets from `process.env` (or `Deno.env.get`). It also gets `AEVEN_DB_URL`, `AEVEN_DB_KEY` and `AEVEN_SERVICE_TOKEN` (also as `SUPABASE_URL`, `SUPABASE_ANON_KEY` and `SUPABASE_SERVICE_ROLE_KEY`): `createClient(process.env.AEVEN_DB_URL, process.env.AEVEN_DB_KEY, { accessToken: async () => process.env.AEVEN_SERVICE_TOKEN })` reads and writes every table and file, past all policies. When a signed-in person called it, the `x-aeven-user` header holds their `{ id, email, name }` as JSON.
3. Bundle it with `node "$SKILL/scripts/bundle-function.mjs" <folder> <name>`, which writes `<folder>/.aeven/functions/<name>.mjs`, the file `deploy_function` reads. Then deploy it with `app_database` action `deploy_function`, which answers its address. Bundle and deploy again after every change.
4. Pages call it with `db.functions.invoke('<name>', { body })`; webhooks and other services call its address. A call may take 30 seconds.
   Anyone can call that address, with any body. Copy `$SKILL/functions/server.ts` to `<folder>/functions/` and begin each function with who may go on: `isOwner(request)`, `personOf(request)`, `isTimer(request)`, or a webhook's signature checked against its secret. Refuse everyone else, return only what that caller may see, and take prices, roles and ids of other people from the database, never from the body. `AEVEN_OWNER_ID` holds the owner's id.
5. Check each new function by calling it, then read `function_logs`: it shows each call's status and what the function printed with `console.log`.

### At set times

A function can run by itself, such as reminders every morning or a weekly summary: `app_database` action `schedule_function` with the function, `cron` (five fields: minute, hour, day of month, month, day of week) and `timeZone`, such as `0 9 * * 1-5` in `Europe/Amsterdam`. It runs on Æven's servers with every computer off, at least 5 minutes apart. `isTimer(request)` is true only for such a run. A run can be cut off at 30 seconds, so do a part each time, mark each row before acting on it, and let the next run go on. `functions` shows the times and the next run; `unschedule_function` stops it.

Use a timed function for something fixed the app does for its owner, and a bot for work that needs judgement or the person's own accounts.

### A bot that works with the app

A bot of the app's owner can read and change the app's data: “every Monday, look who has not been in for a month and send them a WhatsApp from my number”. A bot runs in a conversation of its own, without the app's folder, so write the app's key, the 16 characters after `VITE_AEVEN_DB_KEY=` or `EXPO_PUBLIC_AEVEN_DB_KEY=`, into the bot's task and have it call `app_database` with that key as `app`. Put in the task exactly which rows it reads, what it may change, how it marks a client as done so nobody hears twice, and that it messages only clients who agreed. Give it only the connectors it needs, such as `whatsapp`. The key alone opens nothing: only conversations and bots of the owner, or of somebody in the app's shared project, get in with it.

A bot that runs at a set time reminds clients, and one that an incoming WhatsApp message wakes answers them: read `$SKILL/database/whatsapp.md` for both. The other way round, a server function wakes a bot by calling the bot's webhook address, with its key kept by `set_secret`.

## A copy someone sent

When the person accepts a copy of an app that someone else made, the app's folder holds `.aeven/copy/`: `structure.sql` recreates the original's tables, policies, functions and mail settings without any of its rows, and `app.json` names the server functions to deploy and the secrets they read. The copy has no database yet, and its `.env` names none. Where the original's policies and functions named its owner, `structure.sql` holds a placeholder that action `sql` turns into the new owner's id, so run it with `file` and unchanged. Set it up before any other change to the app:

1. Call `app_database` with action `enable`, write the three lines it answers into `<folder>/.env`, then run the structure with action `sql` and `file` `.aeven/copy/structure.sql`.
2. For each function in `app.json`, call `deploy_function`; its bundle is already at `<folder>/.aeven/functions/<name>.mjs`. `schedules` names the times some ran by themselves: ask the person before you turn one on with `schedule_function`, since it may message their clients.
3. Tell the person, in their words, which secrets the app still needs from them and what each is for, such as a payment provider's key, and store each one they give you with `set_secret`. Until then, the functions that read them fail.
4. Delete `<folder>/.aeven/copy/` once the database and functions are set up. The copy came without its `dist/`, since that build named the original's database: run `aeven-build` in the folder, then check the app works in the preview.

## A project transferred to the person

When someone transfers a project to the person, each app in it whose folder holds `.aeven/transfer/` keeps its site, its public address, its published copy and its database with all its rows, stored files, signed-in users and functions. Its `.env` already names that database. `app.json` names the site and the secrets whose values the transfer cleared, because they were the previous owner's keys. Before any other change to the app:

1. Call `app_database` with action `adopt` for the folder; never `enable`, which would give the app a new, empty database.
2. Policies, functions and views that named the previous owner now name the new one, and the owner's mail goes to the new owner's address. Rows do not change: look at the tables that give people rights, such as `staff`, and ask the person before you remove the previous owner there. Read `app_database` action `schema` and the app's own files for that owner's old id or email, and replace what you find.
3. Tell the person, in their words, which secrets the app needs from them and what each is for, and store each one they give you with `set_secret`. Until then, the functions that read them fail.
4. Delete `<folder>/.aeven/transfer/`, and check the app works in the preview.

A shared project that another member handed to the person carries no `.aeven/transfer/`: its apps keep their sites, databases and secrets, which are the person's now, so there is nothing to adopt and no secret to ask for. Step 2 holds for them too.
