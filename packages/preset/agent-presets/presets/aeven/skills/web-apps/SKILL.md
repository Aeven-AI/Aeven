---
name: web-apps
description: Make a web app with React and Vite — pages, forms, charts, dashboards, tools, games — and show it running beside the conversation. Use when someone asks for an app or an interactive site, not for a single static page.
---

# Web apps

Run `command -v aeven-new-app` first: its answer decides how the app is made.

## When `aeven-new-app` exists

Your commands run in Æven's cloud, where every app starts from one shared React + Vite + TypeScript + Tailwind CSS template and builds in a fraction of a second.

1. Run `aeven-new-app <folder>` inside the conversation's folder. It copies the starting app; never copy, link or edit its `node_modules`.
2. Use only the template's packages, imported by exactly these names: `react`, `react-dom/client`, `@tanstack/react-router`, `@tanstack/react-query`, `radix-ui`, `motion/react`, `zod`, `react-hook-form`, `@hookform/resolvers/zod`, `recharts`, `sonner`, `class-variance-authority`, `clsx`, `tailwind-merge`, `lucide-react`, `date-fns`, `@supabase/supabase-js`, plus Tailwind CSS 4 and `tw-animate-css` in CSS. Other paths into these packages, such as `@radix-ui/react-dialog`, end up inside the app's bundle and slow every build. No other package can be installed: if the app truly needs one, or the person brings an existing app with packages of its own, tell them it can be built in Æven Desktop.
3. Declare each page in `src/router.tsx` with `createRoute` and add it to `routeTree`; this app has no file-based routes.
4. Write components in the shadcn/ui style yourself in `src/components/ui/`, on `radix-ui` primitives (`import { Dialog } from 'radix-ui'`) and `cn` from `@/lib/utils`; there is no shadcn CLI here.
5. After every change, run `aeven-build` in the app's folder and fix every error it prints before you reply. A good build prints only `aeven-build: built dist/`. When a build passes but the page misbehaves, `npm run check` lists type errors.
6. Show the app by calling `sidebar_files` with action `open` and the path of its `index.html`: it runs beside the conversation, and the view reloads after each build.
7. The app has no server of its own: keep data in the browser, such as `localStorage`, fetch it from public HTTPS APIs in the page, or give it a cloud database as described below.

## Otherwise

Your commands run on the person's own computer. Make the app in a new folder of the session workspace. When that workspace holds another project's own code, such as a repository, make it in a new folder of the Aeven folder the runtime context names instead. Anywhere else on the computer, each file you read or write asks the person first.

`$SKILL` below is this skill's directory, from `<skill_resources>`. Create the app with `node "$SKILL/scripts/new-app.mjs" vite <folder>`: a React + TypeScript app on Vite, with its packages already installed. Add any other package it needs with `npm install`. Then show it by calling `sidebar_files` with action `open` and the path of its `index.html`: the Files view beside the conversation runs the project's own dev server, with live reload. Do not start the dev server yourself. The browser tools (`preview_*`) open web addresses, not this file.

Before you reply after changing the app, run its build (`npm run build`) and fix what it reports. Æven's web app and the person's other devices have no dev server for this project and show its last build.

For a TanStack Start app, create it with `node "$SKILL/scripts/new-app.mjs" tanstack-start <folder>`. It has no `index.html`; open `<folder>/index.html` with `sidebar_files` all the same, because that path stands for the running app. A published app, Æven's web app and the person's other devices show static files, so its `vite.config.ts` sets `spa: { enabled: true, prerender: { outputPath: '/index.html' } }` in the `tanstackStart()` options, which makes the build write an `index.html`. Remove that setting only when the person asks for an app that renders on the server.

## Working for someone who does not code

Assume the person cannot code and should never need to. Do every technical step yourself: never ask them to run a command, edit a file, open a terminal, or read code or SQL. Describe what you built in their words ("your booking calendar now updates by itself", "only you can see the bookings overview"), not in terms like tables, policies, functions or deploys. Try what you built yourself before you say it works: build it, call its functions, read their logs, and fix what fails.

When a feature needs an account somewhere else, such as Stripe for payments, Resend for mail of the app's own, or a maps or AI service, guide the person there step by step: the exact website, the menu and button names to click, and which key to copy (the secret key, the test key while trying things out). Ask them to paste it in the chat, store it at once with `app_database` action `set_secret`, and tell them it is stored safely and will not be shown again. A secret never goes into the app's files, its `.env`, or a page.

Give the owner the screens they need to run the app, not just the screens for visitors: for a salon, a bookings overview with today's appointments; for a shop, its orders. Protect them with a policy on the owner's id, which `app_database` answers with `enable` and `status`.

## Cloud database and sign-in

When the app needs data that outlasts one browser, is shared between people, or belongs to signed-in users, give it its own PostgreSQL database in Æven's cloud. It works the same in the preview, on the published site, and on `localhost`. People sign in to the app with their Æven account; anyone without one gets it on the way.

1. Call `app_database` with action `enable` and the app's folder, then write the three lines it answers into `<folder>/.env`. They are public values, safe to ship; access is decided by the database's policies, so never put a secret in the app.
2. Copy `$SKILL/database/aeven-db.ts` (`$SKILL` is this skill's directory, from `<skill_resources>`) to `<folder>/src/lib/aeven-db.ts` unchanged. In the person's own app, also run `npm install @supabase/supabase-js`; Æven's cloud template already has it.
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
