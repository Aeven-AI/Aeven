# Æven's cloud backend for web apps

How to give an app made with the web-apps skill its database, sign-in, files, live updates, server functions and mail. `$SKILL` is the web-apps skill's directory.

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
5. In the app, import from `src/lib/aeven-db.ts`: `db` is a supabase-js client (`db.from('todos').select()`, `.insert()`, `.update()`, `.delete()`, `db.rpc()`, `db.storage`, `db.functions`), and `finishSignIn()` must run once when the app starts, before it reads data. Use the helper's sign-in instead of `db.auth`, which is not available.
6. Build the sign-in screen yourself, in the app's own design, like every other screen: an email field and a button that calls `sendSignInLink(email)`, then a message in the app's voice asking the person to open the link in their email. The link brings them back to the same page, signed in. After `finishSignIn()`, `signInLinkProblem()` answers `'other-browser'` when the link was opened in another browser or device than the one that asked (ask them to open it there, or send a new link) and `'expired'` for a used or old link. `currentUser()`, `onUserChange()` and `signOut()` follow the signed-in person. `signIn()` instead sends them to Æven's own sign-in page; offer it only as a second choice, such as "Continue with Æven".
7. Build again after writing `.env`, since the build reads it.
8. To mail someone, such as a booking confirmation or a reminder, call `sendMail({ to, subject, text, sendAt, replyToOwner })` while the person is signed in. `to: 'me'` reaches their own Æven address, and `to: 'owner'` reaches the app's owner (the person you build it for), with replies going to the signed-in person. An app cannot mail any other address. `sendAt` schedules it up to 90 days ahead; keep the returned `id` in a table to `cancelMail(id)` it later, for example when a booking is canceled. Mails come from the app's name at `no-reply@aeven.app`, and each person and app have a daily limit.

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

Code that must not run in the browser, because it uses a secret key, takes a payment, receives a webhook, or must be trusted, runs as a server function, like a Supabase Edge Function:

1. Write it at `<folder>/functions/<name>.ts`, with a name such as `create-checkout`. It default-exports a handler that takes a Web `Request` and returns a `Response` (`Deno.serve(handler)` also works). It runs on Node 22 with `fetch`; call outside services with `fetch` and their HTTP API. Your commands in Æven's cloud can use only the template's packages; on the person's computer, `npm install` any package it imports.
2. It reads secrets from `process.env` (or `Deno.env.get`). It also gets `AEVEN_DB_URL`, `AEVEN_DB_KEY` and `AEVEN_SERVICE_TOKEN` (also as `SUPABASE_URL`, `SUPABASE_ANON_KEY` and `SUPABASE_SERVICE_ROLE_KEY`): `createClient(process.env.AEVEN_DB_URL, process.env.AEVEN_DB_KEY, { accessToken: async () => process.env.AEVEN_SERVICE_TOKEN })` reads and writes every table and file, past all policies. When a signed-in person called it, the `x-aeven-user` header holds their `{ id, email, name }` as JSON.
3. Bundle it with `node "$SKILL/scripts/bundle-function.mjs" <folder> <name>`, then deploy it with `app_database` action `deploy_function`, which answers its address. Bundle and deploy again after every change.
4. Pages call it with `db.functions.invoke('<name>', { body })`; webhooks and other services call its address. A call may take 30 seconds.
5. Check each new function by calling it, then read `function_logs`: it shows each call's status and what the function printed with `console.log`.
