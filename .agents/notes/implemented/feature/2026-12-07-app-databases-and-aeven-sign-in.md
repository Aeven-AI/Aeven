# Agent Note: Apps get a cloud database and Æven sign-in

Status: implemented

English | [中文](2026-12-07-app-databases-and-aeven-sign-in.zh.md)

## Problem

An app made in Æven had no server: its data stayed in one browser's `localStorage`, and nobody could sign in to it. Lovable, Base44 and Replit give every app a database and user sign-in; Lovable does it with a Supabase project per app, which Æven would have to pay for per app. Apps run in three places, the hosted preview, the published site and the person's own computer, and the database has to work in all of them.

## Decision

Each app site can turn on one PostgreSQL database in Æven's cloud, which the app's pages reach the way Supabase apps do, and its readers sign in with their Æven account. The servers repository (`servers/node`, `services/appDatabases`) owns the database server, the proxy and sign-in; this repository owns the agent's tool, the consent page and the app-side helper.

- **Supabase's model, self-hosted.** PostgreSQL 17 on Æven's server holds one database per app; PostgREST serves it to `supabase-js`, under row-level security. Each database has an owner role that runs migrations and an API role PostgREST logs in as; only those two roles may connect to it. An event trigger owned by the superuser turns row-level security on for every new table, so a table is closed to pages until a policy opens it. The `auth` schema (`auth.users`, `auth.uid()`, `auth.email()`) is created as the owner role, so nothing an owner writes runs with superuser rights.
- **One address per database.** `https://db.aeven.app/<ref>/rest/v1` reaches the database's PostgREST, which the API starts on the first request and stops when idle. The key `supabase-js` sends is the public reference; a request whose bearer is not that app's own token is refused before it reaches a database.
- **Æven sign-in.** An app sends the reader to `https://chat.aeven.io/apps/authorize` with an OAuth 2.0 authorization code request and PKCE. The web client's sign-in gate signs them in or up first, keeping the request's query string, and then shows the page in place of the application. The first sign-in to an app asks once, naming the app and that it receives the reader's name and email; later sign-ins return at once. The code buys a one-hour token signed with Æven's key, whose audience is the app's reference, so only that app's database accepts it and Æven's own API refuses it, plus a rotating 30-day refresh token. Token exchange and sign-out are at `<database address>/auth/v1/token` and `/auth/v1/logout`, where Supabase puts them. Returning to the app's published site, its preview, and loopback addresses on any port is allowed.
- **The agent's tool.** `app-preview` registers `app_database` when it has an Aeven API: `enable` turns the folder's site database on and answers the three `.env` lines, `sql` runs statements as the owner in one transaction, `schema` lists tables, policies and functions, and `status` answers the lines again. SQL that drops, truncates, deletes or revokes asks the user through `ctx.approval` first.
- **One helper for every app.** The web-apps skill ships `database/aeven-db.ts`, which apps copy unchanged: a `supabase-js` client whose `accessToken` option supplies the signed-in reader's token, and `signIn`, `finishSignIn`, `signOut`, `currentUser` and `onUserChange`. Hosted Hosts mount the skill's resources in the jail, so one copy serves both. The hosted template prebuilds `@supabase/supabase-js` at version 1.1.0; desktop apps install it with `npm`.

- **Mail from apps.** A signed-in reader's page can send mail at `<database address>/mail/v1/send`, now or up to 90 days ahead, and cancel a queued one; the helper's `sendMail` and `cancelMail` call it. A mail goes only to the reader's own verified Æven address or to the app's owner, whose addresses the server reads from the accounts, so a page cannot mail an address it typed. It comes from the app's name at `no-reply@aeven.app` through Æven's SES account, ends with a note naming the app, and counts toward daily limits per app and per reader. A mail to the owner replies to the reader.
- **Row mail.** A table the owner turns mail on for with `aeven.enable_mail` mails each new row, such as a booking or an order, to the address the row holds and to the owner, without anyone signing in. A trigger records the row's key in an outbox; after the insert the page calls the helper's `sendRowMail`, and the API reads the row past its policies and writes both mails from the columns the owner named, under Æven's own words, so a page chooses neither recipient nor text. Each row is mailed once per recipient, an address receives at most five row mails a day from all apps, and they count toward the app's daily limit. A confirming rule links the person's mail to an app page whose `confirmFromLink` sets the row's confirmation column, so the owner knows the address is the person's own.

- **Files.** `<database address>/storage/v1` answers Supabase Storage's routes, so `db.storage` works. Buckets and file rows live in the app database's `storage` schema, and every upload, read and removal touches the row as the requesting role, so the owner's policies on `storage.objects` decide access. The bytes sit on the server's disk under the row's id. A file holds at most 50 MB and an app 2 GB.
- **Live updates.** `aeven.enable_live('<table>')` adds a statement trigger that announces the table's name and the operation on a channel, with no row data. While pages listen at `<database address>/live/v1`, the API holds one connection per app and passes each announcement on as a server-sent event; the helper's `onTableChange` calls back and the page reads the rows again under its own policies.
- **Server functions.** Code with secrets runs at `<database address>/functions/v1/<name>`, called with `db.functions.invoke` or by webhooks. The agent bundles `functions/<name>.ts` with the app's own Rolldown (the skill's `bundle-function.mjs`) and deploys it with `app_database`; secrets the person pastes into the chat go to the API with `set_secret`, which stores them encrypted and never answers them back. Each call runs in its own bubblewrap jail in a separate `aeven-functions` service and user, with a seccomp filter and nftables rules that let it reach the internet but nothing on the server, 30 seconds at most. It gets the app's secrets, a `service_role` token that passes all policies, and the signed-in caller in `x-aeven-user`; the last 20 calls with their console output are kept 7 days for `function_logs`.
- **Sign-in in the app's own design.** The app's screen calls `sendSignInLink(email)`, which asks `<database address>/auth/v1/magic-link` to mail a link back to the same page; `finishSignIn` exchanges its token with the PKCE verifier of the browser that asked. A forwarded or scanned link therefore signs nobody in. An unknown address gets a verified Æven account; an account with an authenticator is sent to Æven's sign-in page for its code.
- **No coding by the person.** The skill tells the agent to do every technical step itself, to guide the person to each outside key and ask them to paste it, and to build the owner's own screens; `enable` and `status` answer the owner's `auth.uid()` for their policies.

## Alternatives considered

- **A Supabase project per app, or Neon.** Each costs per database; self-hosting keeps the cost at one server Æven already runs.
- **Supabase's own auth server.** It would be a second account system next to Æven's. Signing in with Æven gives every reader an Æven account and keeps one identity.
- **Letting apps mail any address.** It would let any app send spam from Æven's domain; row mail reaches only the address a new row holds, under Æven's own words and a limit per address.
- **Asking for consent on every sign-in.** It repeats a question the reader already answered; the grant is stored per account and app.
- **TanStack Start server functions or a Node server per app.** Each app would need a server process running; functions run only when called, in a fresh jail.
- **Sending the sign-in link to Æven's own page.** It would show Æven's design in the middle of the app's; the app now builds that screen itself.
- **A subdomain per database.** The Cloudflare origin certificate covers one level of `*.aeven.app`, and a path needs no new certificate or DNS record.

## Consequences

- Backups are nightly `pg_dump` files on the same server, kept 14 days; a disk failure loses the databases and their backups together.
- A database's PostgREST starts on its first request after being idle, which adds its start time to that request.
- Apps reach their database only through PostgREST; there is no direct PostgreSQL connection. Live updates name the changed table, not the rows.
- Stored files are not in the nightly database dumps.
- A sign-in link works only in the browser that asked for it.
- Bringing an app's own Supabase project is not supported yet.
- App mail needs SES to have verified `aeven.app` (DKIM, SPF and DMARC records); until then sends fail and are retried, then marked failed.
