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
     user_id uuid not null default auth.uid() references auth.users (id),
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

## AI in the app

An app can ask Æven's model about text and pictures: read the calories of a meal from its photo, sort a receipt, rewrite a note. The signed-in person's own Æven plan pays, so nobody needs a key and the app's owner pays nothing for other people's use. It needs the cloud backend and a sign-in, nothing on a server.

1. Ask for it with the sign-in: pass `ai: true` in every sign-in button of such an app, as in `signIn({ with: 'google', ai: true })`. The person allows it once, on Æven's page. Someone who signed in by a mailed link, or before the app used AI, has not allowed it yet: `askAI` then throws the problem `'not-allowed'`, and a button “Allow AI” that calls `signIn({ ai: true })` puts it right. Show that button only after `askAI` threw `'not-allowed'`: the app cannot see beforehand that AI is allowed, so a button that always stands there also asks people who allowed it long ago.
2. `askAI({ prompt, instructions, images })` answers text, and `askAIForData<T>({ … })` an object. `instructions` hold the task and the exact keys: for a meal, `'You estimate food from photos. Answer {"name": string, "calories": number, "protein": number, "carbs": number, "fat": number, "confident": boolean}, in kcal and grams for the whole portion shown. If the photo shows no food, answer {"calories": 0, "name": ""}.'` Check the values you use, and show them in fields the person can correct before saving: a photo hides oil and portion size.
3. `images` takes up to 4 pictures. On the web pass the chosen `File` of an `<input type="file" accept="image/*">`, which also offers the camera on a phone. In a phone app pass `asset.uri` of `expo-image-picker`, opened with `launchCameraAsync` or `launchImageLibraryAsync` and `{ mediaTypes: ['images'], quality: 0.3 }`. The helper makes them small enough; do not shrink or store them first.
4. Show that it is working while it answers, which takes a few seconds, and never ask twice for one press. It throws an `AIError` whose `problem` the app puts in its own words: `'signed-out'`, `'not-allowed'`, `'no-credit'` (their Æven plan has none left; they can add some in Æven), `'too-many-requests'`, `'invalid-request'` and `'no-answer'` (offer to try again). Always leave a way to do it by hand, such as typing the calories.
5. Ask only when the person does something, never on a timer or for each row of a list: it is their credit, and an app may ask 100 times a day for each person.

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

When a feature needs an account somewhere else, such as Stripe for payments, Resend for mail of the app's own, or a maps service, guide the person there step by step: the exact website, the menu and button names to click, and which key to copy (the secret key, the test key while trying things out). Ask them to paste it in the chat, store it at once with `app_database` action `set_secret`, and tell them it is stored safely and will not be shown again. A secret never goes into the app's files, its `.env`, or a page.

Code that must not run in the browser, because it uses a secret key, takes a payment, receives a webhook, or must be trusted, runs as a server function, like a Supabase Edge Function:

1. Write it at `<folder>/functions/<name>.ts`, with a name such as `create-checkout`. It default-exports a handler that takes a Web `Request` and returns a `Response` (`Deno.serve(handler)` also works). It runs on Node 22 with `fetch`; call outside services with `fetch` and their HTTP API. Your commands in Æven's cloud can use only the template's packages; on the person's computer, `npm install` any package it imports.
2. It reads secrets from `process.env` (or `Deno.env.get`). It also gets `AEVEN_DB_URL`, `AEVEN_DB_KEY` and `AEVEN_SERVICE_TOKEN` (also as `SUPABASE_URL`, `SUPABASE_ANON_KEY` and `SUPABASE_SERVICE_ROLE_KEY`): `createClient(process.env.AEVEN_DB_URL, process.env.AEVEN_DB_KEY, { accessToken: async () => process.env.AEVEN_SERVICE_TOKEN })` reads and writes every table and file, past all policies. When a signed-in person called it, the `x-aeven-user` header holds their `{ id, email, name }` as JSON.
3. Bundle it with `node "$SKILL/scripts/bundle-function.mjs" <folder> <name>`, which writes `<folder>/.aeven/functions/<name>.mjs`, the file `deploy_function` reads. Then deploy it with `app_database` action `deploy_function`, which answers its address. Bundle and deploy again after every change.
4. Pages call it with `db.functions.invoke('<name>', { body })`; webhooks and other services call its address. A call may take 30 seconds.
5. Check each new function by calling it, then read `function_logs`: it shows each call's status and what the function printed with `console.log`.

## A copy someone sent

When the person accepts a copy of an app that someone else made, the app's folder holds `.aeven/copy/`: `structure.sql` recreates the original's tables, policies, functions and mail settings without any of its rows, and `app.json` names the server functions to deploy and the secrets they read. The copy has no database yet, and its `.env` names none. Set it up before any other change to the app:

1. Call `app_database` with action `enable`, write the three lines it answers into `<folder>/.env`, then run the structure with action `sql` and `file` `.aeven/copy/structure.sql`.
2. For each function in `app.json`, call `deploy_function`; its bundle is already at `<folder>/.aeven/functions/<name>.mjs`.
3. Tell the person, in their words, which secrets the app still needs from them and what each is for, such as a payment provider's key, and store each one they give you with `set_secret`. Until then, the functions that read them fail.
4. Delete `<folder>/.aeven/copy/` once the database and functions are set up. The copy came without its `dist/`, since that build named the original's database: run `aeven-build` in the folder, then check the app works in the preview.

## A project transferred to the person

When someone transfers a project to the person, each app in it whose folder holds `.aeven/transfer/` keeps its site, its public address, its published copy and its database with all its rows, stored files, signed-in users and functions. Its `.env` already names that database. `app.json` names the site and the secrets whose values the transfer cleared, because they were the previous owner's keys. Before any other change to the app:

1. Call `app_database` with action `adopt` for the folder; never `enable`, which would give the app a new, empty database.
2. Tell the person, in their words, which secrets the app needs from them and what each is for, and store each one they give you with `set_secret`. Until then, the functions that read them fail.
3. Delete `<folder>/.aeven/transfer/`, and check the app works in the preview.

A shared project that another member handed to the person carries no `.aeven/transfer/`: its apps keep their sites, databases and secrets, which are the person's now, so there is nothing to adopt and no secret to ask for.
