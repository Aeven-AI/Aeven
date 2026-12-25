# telegram-mcp (vendored)

English | [中文](README.zh.md)

Aeven's Telegram connector daemon. The directory holds two things: a pinned copy of
[`bstuff/telegram-mcp`](https://github.com/bstuff/telegram-mcp) under `source/`, and the Aeven-owned
daemon entry under `aeven/` that the connector spawns.

| Piece | Owner | Role |
|---|---|---|
| `source/` | upstream, with the local modifications below | MCP server over a personal Telegram account: `src/server.ts` registers 33 tools, `src/client.ts` owns the teleproto client and its session |
| `aeven/server.ts` | Aeven | The served server: upstream's 33 tools plus the Aeven-owned tools registered on the same instance |
| `aeven/main.ts` | Aeven | Executable entry: builds the sign-in adapter, starts the daemon, announces its address on stdout, stops when stdin closes |
| `aeven/daemon.ts` | Aeven | Loopback HTTP daemon: MCP at `/mcp`, account control at `/status`, `/login/*`, `/logout` |
| `aeven/auth.ts` | Aeven | Phone → code → 2FA, or QR scan → 2FA, sign-in as a resumable state machine, replacing upstream's interactive `bin/login.ts` |
| `aeven/qr.ts` | Aeven | Renders each `tg://login` token as the SVG QR code Settings shows |
| `aeven/teleproto.ts` | Aeven | teleproto-backed sign-in: parks Telegram's callbacks on the values the control endpoints resolve |
| `aeven/tools.ts` | Aeven | Which tools run without a prompt, and the names of the Aeven-owned tools |
| `aeven/contacts.ts` | Aeven | The saved-contacts listing: the whole address book, including people with no chat |
| `aeven/refs.ts` | Aeven | Arguments and resolution shared by the Aeven-owned tools: a person by id, @username, link, or name, and a member inside a chat |
| `aeven/rights.ts` | Aeven | The two rights vocabularies: what a promotion grants, and what a group withholds from its members |
| `aeven/moderation.ts` | Aeven | Blocking, spam reports, and member administration: kick, ban, unban, list banned, promote, demote |
| `aeven/groups.ts` | Aeven | Group and channel administration: create, join, leave, name and description, member permissions, invite links |
| `aeven/api.ts` | Aeven | One raw tool that reaches every request class teleproto ships, apart from the refused namespaces |
| `aeven/paths.ts` | Aeven | Which local file `send_file` may read and which folder `download_media` may write into under `TELEGRAM_MCP_READ_ROOTS` |
| `scripts/build.ts` | Aeven | Compiles `source/` and `aeven/` into `dist/`; the connector spawns `dist/aeven/main.js` |
| `tests/` | Aeven | Sign-in step handling, the HTTP surface, the served tool list, and the Aeven-owned tool helpers, without Telegram credentials |
| `dist/` | build output, git-ignored | Emitted JavaScript; Node cannot strip types under `node_modules` |

## Pin

Upstream commit [`3615273ed9cb2ada6ceed0e190bba01cc815af43`](https://github.com/bstuff/telegram-mcp/commit/3615273ed9cb2ada6ceed0e190bba01cc815af43)
(2026-09-27), MIT, kept in `source/LICENSE`. A sync replaces `source/`, keeps `aeven/`, rebuilds, and
re-runs the tests in `tests/`.

`teleproto` is pinned to `1.229.1` exactly: `source/src/tools/polls.ts` imports
`teleproto/tl/generated/api-definitions.js`, which teleproto `1.234.0` no longer ships. Raising the pin waits for an
upstream sync whose `source/` stops importing that file.

## Local modifications

Every Aeven addition is a separate file under `aeven/`, apart from two edits to `source/` that an
upstream sync must replay: the dialog cache pages, and the two file tools stay inside named folders.

Upstream loaded only the `TELEGRAM_MCP_DIALOG_LIMIT` (400) most recent dialogs, so `list_chats`
filters and chat lookups by id or title never saw older chats. `src/client.ts` now keeps a cursor
over the full dialog list and exports `findDialogs`, which loads older pages, one
`TELEGRAM_MCP_DIALOG_LIMIT` page at a time, only while too few loaded dialogs match. `resolveChat`
and the Aeven person lookups in `aeven/refs.ts` walk older pages only when no loaded dialog matches,
and `list_chats` (`src/tools/chats.ts`) takes an `offset` for the next page. A walk caches its
pages for the cache lifetime (`TELEGRAM_MCP_DIALOG_TTL`).

Upstream's `send_file` read any local path and `download_media` wrote into any `dir`. `src/config.ts`
now reads `TELEGRAM_MCP_READ_ROOTS` into `config.readRoots` and refuses to load when an entry is not
absolute, and `src/tools/media.ts` passes both paths through `aeven/paths.ts`. With roots named,
`send_file` sends only a file that resolves inside one of them after symbolic links are followed, and
`download_media` writes only into a root or the daemon's own download folder, refusing before it
creates a folder. With none named, both behave as upstream's.

## Daemon contract

`node dist/aeven/main.js` binds `127.0.0.1:0`, writes one JSON line to stdout (its only stdout
output) — `{"listening":"127.0.0.1:<port>"}` — and serves:

| Route | Method | Purpose |
|---|---|---|
| `/mcp` | POST, GET, DELETE | MCP over Streamable HTTP |
| `/status` | GET | `{ state, phone, reason, identity, qr }`, where `state` is `login`, `code`, `qr`, `password`, `authorized`, `unlinked`, or `failed`, and `qr` is the SVG data URL of the current login code in the `qr` state; `?verify=1` also confirms the session with Telegram |
| `/login/start` | POST | `{ phone }` sends the login code and returns once Telegram delivered it |
| `/login/qr` | POST | Requests a login token for the Telegram app to scan (Settings → Devices → Link Desktop Device) and returns once Telegram issued it; the token is replaced before it expires, and a scanned account with 2FA continues at `/login/password` |
| `/login/code` | POST | `{ code }` completes sign-in, or reports that a 2FA password is needed |
| `/login/password` | POST | `{ password }` completes 2FA sign-in |
| `/logout` | POST | Terminates the Telegram session and clears the stored session string |

Every route requires `Authorization: Bearer <TELEGRAM_MCP_TOKEN>`; the connector generates the token
per process and passes it in the environment. Credentials and the session string never travel in
request bodies or responses. The environment supplies `TELEGRAM_API_ID`, `TELEGRAM_API_HASH`,
`TELEGRAM_MCP_HOME` (the Aeven-owned per-account directory holding `session`, `identity.json`, and
`downloads/`), and `TELEGRAM_MCP_TZ`. Closing stdin shuts the daemon down, so a crashed Host leaves
no process holding a session. On a multi-account Host the connector also sets `TELEGRAM_MCP_READ_ROOTS`,
folders separated by the platform's path delimiter, to the owner's own folder.

A rejected code or 2FA password leaves the attempt on the same step and reports `reason`, so the user
can type another value; the connector's own expiry abandons an attempt that is never finished.

Telegram content returned by the read tools is other people's content: the connector treats it as
untrusted data, and the writing tools sit behind the user's approval.

## Aeven-owned tools

Upstream's 33 tools keep their names. The daemon registers 19 more on the same server, so the served
list is 52. `aeven/tools.ts` names the Aeven-owned tools and marks the four that only read, and
`tests/daemon.spec.ts` fails if the served annotations drift from that list. The connector mirrors
the read list in `packages/host/account-integrations` for its approval gate, so every tool that
changes something asks first.

| Group | Tools |
|---|---|
| Contacts | `list_contacts` |
| Blocking | `block_contact`, `unblock_contact`, `list_blocked` |
| Reports | `report_spam` |
| Member administration | `kick_member`, `unban_member`, `list_banned`, `promote_member`, `demote_admin` |
| Groups and channels | `create_group`, `join_chat`, `leave_chat`, `set_group_info`, `set_group_permissions` |
| Invite links | `create_invite_link`, `list_invite_links`, `revoke_invite_link` |
| Raw access | `telegram_api_call` |

Banning and promoting exist only in supergroups; a basic group has no bans, so `kick_member` removes
a member there outright. Blocking a person is an account-level action and never removes them from a
group. A member is named by id, @username, link, or name, and an id that the dialog cache cannot
resolve is looked up in the chat the tool was given, because a member list carries the access hash
the bare id lacks.

`list_contacts` reads the address book through `contacts.GetContacts`, whose `User` objects carry
full 64-bit ids. teleproto's schema declares `contacts.GetContactIDs` as `Vector<int>` while Telegram
sends 64-bit ids, so through `telegram_api_call` it returns half the list with a zero after each id.

`telegram_api_call` reaches any request class in teleproto's generated schema by name, so a
capability the named tools do not cover needs no daemon change. The `auth.*`, `account.*`, and
`payments.*` namespaces are refused: signing in, account security, and spending real money stay
outside the tool surface.
