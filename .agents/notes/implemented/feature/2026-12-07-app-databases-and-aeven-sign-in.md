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

- **Mail from apps.** A signed-in reader's page can send mail at `<database address>/mail/v1/send`, now or up to 90 days ahead, and cancel a queued one; the helper's `sendMail` and `cancelMail` call it. A mail goes only to the reader's own verified Æven address or to the app's owner, whose addresses the server reads from the accounts, so an app cannot mail an address it typed. It comes from the app's name at `no-reply@aeven.app` through Æven's SES account, ends with a note naming the app, and counts toward daily limits per app and per reader. A mail to the owner replies to the reader.

## Alternatives considered

- **A Supabase project per app, or Neon.** Each costs per database; self-hosting keeps the cost at one server Æven already runs.
- **Supabase's own auth server.** It would be a second account system next to Æven's. Signing in with Æven gives every reader an Æven account and keeps one identity.
- **Letting apps mail any address.** It would let any app send spam from Æven's domain; the reader and the owner cover confirmations, reminders and booking notices.
- **Asking for consent on every sign-in.** It repeats a question the reader already answered; the grant is stored per account and app.
- **A subdomain per database.** The Cloudflare origin certificate covers one level of `*.aeven.app`, and a path needs no new certificate or DNS record.

## Consequences

- Backups are nightly `pg_dump` files on the same server, kept 14 days; a disk failure loses the databases and their backups together.
- A database's PostgREST starts on its first request after being idle, which adds its start time to that request.
- Apps reach their database only through PostgREST; there is no direct PostgreSQL connection, file storage or realtime.
- Bringing an app's own Supabase project is not supported yet.
- App mail needs SES to have verified `aeven.app` (DKIM, SPF and DMARC records); until then sends fail and are retried, then marked failed.
