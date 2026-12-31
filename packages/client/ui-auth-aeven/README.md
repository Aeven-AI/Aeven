---
description: "The Aeven sign-in, sign-up, OAuth-result, and naming screens for the AVN web client, plus the session restore, bearer refresh, and authenticated-transport helpers the boot kernel calls before the plugin graph exists."
kind: "package-library"
---

# @aeven/client-ui-auth-aeven

English | [中文](README.zh.md)

## Summary

`avn-client-ui-auth-aeven` gives the AVN web shell its Aeven authentication surface: it restores an existing Aeven session, presents the sign-in, sign-up, and OAuth-result screens when there is none, asks a reader Aeven holds no name for what to call them, and attaches the Aeven bearer to every AVN RPC call afterwards. The web boot kernel calls it directly, before any plugin runs, so a reader either arrives at an authenticated application or at a sign-in screen and never at a half-booted one. A session started in the Aeven client is understood here and the reverse, because both use the same storage keys and the same `appBearers` shape. Nothing in this package is model-facing.

After choosing a name, new readers go straight into the application; two-factor authentication is set up from Account settings. Accounts with two-factor authentication enabled complete an authenticator or recovery-code prompt after password or social sign-in. Pending sign-in challenges remain in memory and expire after five minutes.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

### When to use it

This is a library, not a plugin: the authentication gate runs before the plugin graph exists, so its code cannot arrive through the module system that delivers plugins. It is statically linked into [`avn-client-web`](../web/README.md), which is its only caller. Reach for it when you are changing the web shell's boot sequence; a feature that merely needs to know who is signed in should read the published reader instead of importing this package, because a plugin bundle cannot reach it.

### Entry point

The boot kernel gates on session restore and hands the container to a screen when nobody is signed in:

```text
import { restoreSession, mountAuthScreen, requireSignIn, installAuthenticatedTransport } from '@aeven/client-ui-auth-aeven'

const result = await restoreSession()
if (result.state === 'authenticated') installAuthenticatedTransport()
else if (result.state === 'unnamed') mountNameScreen(container, location.pathname)
else if (result.state === 'unauthenticated') { requireSignIn(location.pathname); mountAuthScreen(container, location.pathname) }
```

`restoreSession` answers `authenticated`, `unnamed`, `unauthenticated`, or `disabled`. `unnamed` is a restored session whose profile has no chosen name: the naming step owns the page until the reader gives one, which the API stores against the account. `disabled` means no Aeven API is configured in the served page, and the shell boots as it does without any authority. Success publishes the reader on the page, which is how a plugin bundle later reads it. That reader carries the account's own picture operations: `setImage` sends the file the reader picked to `/upload-avatar` as multipart and republishes the reader with the stored picture, and `removeImage` clears it through `/delete-avatar` and republishes a reader without one. Both send the bearer, and the account records the picture, so the next load and every other client draw it.

An Aeven that cannot be reached answers `authenticated` from the last profile it kept, rather than signing the reader out. The Host verifies the year-long refresh cookie against its own copy of the signing secret, so it still identifies the reader while Aeven is down and the application keeps reaching the model and OAuth providers the reader configured themselves. Only Aeven refusing the credential, or a sign-out, ends the session.

### What the screens do on success

The screens report success by leaving the authentication surface, and the boot gate is waiting on exactly that: it boots the application in the document the reader is already in, so a reader who signs in is not sent through a document load. The exception is a document that has already run the application: it loads again under the cover ([when the session ends](../web/README.md#when-the-session-ends)). The destination is the path they originally asked for, with its query string, remembered in `authReferrer`; the naming step reports success the same way after storing the name through `/set-display-name`, and the gate reads the profile again rather than trusting that the reader is done.

`/apps/authorize` is the page an app site made in Aeven sends a reader to for signing in with their Aeven account (`mountAppAuthorizeScreen`, `isAppAuthorizeRoute`). The reader signs in or up for the app itself, whichever account the browser is signed in to Aeven with: `app-session.ts` keeps that sign-in in the tab's `sessionStorage`, its requests carry no cookie, and it ends when the page returns to the app, so the browser's Aeven session is neither used nor changed. Once the reader has signed in, the gate mounts the page in place of the application. It reads the OAuth 2.0 request from the query string, asks `/api/app-sign-in/describe` whether the return address belongs to the app, and asks once, the first time, naming the app and that it receives the reader's name and email; a reader who already agreed returns to the app at once. Continue posts to `/api/app-sign-in/authorize` and leaves for the return address with the code and `state`; Cancel leaves with `error=access_denied`. A request the API refuses shows a notice and never leaves for its return address. `provider=google`, `x` or `apple` names the button the reader pressed in the app: the reader goes on to that provider without pressing it again, with Google's account chooser for Google, once per `state`, so coming back from the provider shows every way in (`takeAppProvider`). A deployment with the `window` provider flow has no sign-in of the tab's own and uses the browser's session.

A provider sign-in follows the flow the deployment states ([`oauthFlow`](../../identity/user-aeven/README.md#provider-sign-in-flow)). Under `redirect` this document goes to the provider and the provider returns it to `/oauth-result`, where the exchange runs. Under `window` a window of its own reaches the provider, exchanges the answer on its landing, and closes; this document keeps the page the reader asked for and picks the session up by reading it, so nothing about the application's document changes. The gate lends the screen its cover (`mountAuthScreen`'s `cover`), which rises from the press on. The pressed provider button shows progress, and pressing any provider again starts over. A reader who comes back without finishing gets the form back as it was, with no provider in progress, once this document has held focus for 0.75 seconds after losing it, or for five seconds without ever losing it; finishing in the other window afterwards still signs them in. A sign-in that finished in another window resolves `authenticated` with `elsewhere`, and the gate then raises the cover without fading it in. A shell that runs the provider sign-in itself, as the desktop app does in the default browser, dispatches `aeven:provider-signed-in` on `window` once the session exists, which makes this document read it at once, and `aeven:provider-sign-in-ended` when the sign-in ended without one, which puts the form back the same way. Under such a shell the document reads no session while it waits and follows only these reports.

X starts with a handoff under `redirect`. On a phone the X app opens for x.com and finishes the sign-in in whatever browser it prefers, which holds none of this browser's session, while this document stays where it was. The start therefore carries `app=web` and the SHA-256 of a verifier drawn on the press, and this document asks the Aeven server's `/oauth/desktop/claim` once a second for up to ten minutes. A sign-in the X app finished elsewhere is stored there for this document, which finishes it through `/oauth-result` as a redirected one; the other browser ends on the server's signed-in page. The cover stays up while the provider's app is in front; a reader who comes back without finishing gets the form back as under `window`, and the page also asks at once whenever it becomes visible again, so a finished sign-in usually lands before that. A sign-in that finishes in this browser redirects as before, and the wait ends with the document.

An iPhone or iPad Home Screen web app (`navigator.standalone`) takes the same wait for every provider, under either flow, and starts with `app=desktop` instead. There a page of another origin opens in an overlay that keeps every page after it, so a sign-in that redirected back would sign the overlay in and leave the app on its sign-in screen. With `app=desktop` the server stores every finished sign-in for this document and leaves the overlay on its signed-in page, which the reader closes.

The sign-in screen offers a passkey button when the deployment states `passkeyOAuthUrl`, and the button reaches that page on the Aeven site as a provider is reached, under either flow; the sign-up screen does not offer it, since a passkey signs in only to an account that registered it from Settings → Sync. When the screen mounts it draws a one-use X25519 key pair and a verifier, keeps them in session storage, and gives the passkey page `#key=…&vault=…&salt=…`, so the same prompt that signs the reader in also evaluates the passkey's PRF and deposits it sealed to that key. The published reader's `takePasskeyUnlock` hands the pair to the Settings → Sync plugin once, which unlocks the account's synced data with it; a browser without X25519 in Web Crypto signs in without the fragment. The fragment is drawn on mount because the `window` flow must open its window inside the press.

### Signing in from an invitation

A signed-out reader who follows an invitation's mail link, `/invite/<offer id>`, gets the sign-in screens with the invitation on them. `loadSignInInvitation` reads it without a session from `/api/invitations/<offer id>` before the first paint; the provider list and the email steps then show the inviter's picture or initial, who invited the reader to what, and the invited address, which the email fields start with. An address without an account starts on sign-up. The link is kept as the page to return to, so the account joins after any kind of sign-in, and `settleInvitationReturn` forgets it once the reader is in. An invitation that was answered, taken back, or not read within four seconds leaves the plain screens. The published reader carries `invitation`, which reads one, and `pictureUrl`, which completes another account's stored picture path.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

This section covers how the surface is assembled; observable behavior is covered in [Use this package](#use-this-package).

### Ported screens with a supplied service layer

The screens are carried over from the Aeven client as they stand, so the service objects they reach for are assembled here from small local modules rather than edited out of the markup. That keeps the two clients' sign-in behavior identical and confines the port to one seam. React is brought forward for this one purpose, because the screens must be on screen before the UI renderer that normally supplies it.

### The mark on the black half

The screens' dark column carries the Aeven website's own mark and motion: `MarkBackdrop` renders the website's layer tree into `.graphics-container` and moves it with the same values, so the two surfaces look alike. The arrival and the breathing are CSS animations, which the browser runs without redrawing the blurred layers; GSAP moves only the light that follows the pointer. The phone app replaces the module with its own (`mobile/src/native/MarkBackdrop.tsx`), drawn beside the form above 1024 points. The styling lives in the vendored stylesheet, scoped to the auth view's selector chain so no rule reaches the header's own `.auth-mark`. A reader who asks for reduced motion sees the settled picture with nothing running. The values are the website's, so a change to that motion is mirrored here.

### The header's brand link and language

A deployment that states `brandUrl` makes the header's monogram a link to that page, such as the Aeven website on the hosted app; without it the monogram is not a link. The header's far end holds a vertical-ellipsis button whose popup is the account menu's own markup and card. It offers Install app on Android and iOS outside the installed app, and Language, which opens the account menu's ui-primitives language list (loaded on first use, as the screens' popup is) with English, 中文 and Español in their own names. A pick is kept in this browser's storage under `aeven.auth.locale` and outranks the browser's languages on these screens only; the application after sign-in resolves its language on its own. The button is a white circle with a black glyph over the black panel of a wide screen, and a black circle with a white glyph, as the monogram is, where the form takes the whole width (1024px and below).

### Installing to the home screen

`services/install.ts` captures Chromium's `beforeinstallprompt` on Android and iOS from the moment the boot kernel loads this package and keeps it for an Install item; on other devices it leaves the event to the browser's own install UI. The item is shown by the header menu and, through the published reader's `installOffer`/`installApp`, the account menu. On Android the item opens the browser's install dialog. iOS offers no install API, so there, and on an Android browser that never fired the event, the item shows the platform's manual steps: Share then Add to Home Screen on iOS, the browser menu's Install app or Add to Home screen on Android. Off a phone, or inside the installed app (`display-mode` standalone, fullscreen or minimal-ui, or iOS `navigator.standalone`), no item is shown.

### Reading back a password

A field of `type="password"` carries a reveal control: Lucide's `eye` and `eye-off` in a button that flips the input between `password` and `text`, returns focus to the field, and takes its label from the dictionary (`field.showPassword` / `field.hidePassword`).

### Two credentials, two transports

The refresh token is an httpOnly cookie nothing here can read; the API exchanges it for a fresh access token. Every authenticated call goes through `currentBearer`, which returns the held token when it is unexpired and names the right user, and otherwise refreshes. HTTP presents the bearer as `Authorization`. A browser cannot set a header on a WebSocket upgrade, so the Remote stream socket offers the same bearer through the `socketCredential` hook, which rejects while the page holds none rather than letting the socket fall back to a refresh cookie another tab may have replaced. Both are installed through the transport hook the connection plugin already reads, rather than teaching that plugin about Aeven.

### Serialized refresh

The API rotates the refresh token on every exchange, refuses the token it replaced, and clears both cookies when it refuses. Two exchanges presenting the same cookie therefore end the session. Callers in one tab share a single in-flight renewal, and renewals across tabs of one origin run under the `aeven-session-refresh` Web Lock, which re-reads the stored token before exchanging so a renewal another tab just completed is adopted. A plain-HTTP deployment has no Web Locks and serializes within each tab only.

### Session lifetime after boot

`installAuthenticatedTransport` also renews the access token shortly before it expires, and again when the page becomes visible or the network returns; each renewal rotates the year-long refresh token, so an open page stays signed in. A Host 401 renews the bearer and retries the call once. A Host 401 to a request that presented no bearer cannot be renewed — the refresh cookie identified nobody either — so the page records the refusal and signs in again. When the API refuses a renewal with 400 or 401, or another tab's sign-out removes the stored bearer, the page discards the held bearer and tells whoever owns the page through `onSessionEnded` — the boot kernel, which disposes the plugin tree and runs its gate again, so the reader reaches the sign-in screen in the document they are in rather than in a new one. Installing the transport a second time replaces the watcher rather than adding one. A transport failure or 5xx leaves the session in place and retries. A sign-out started on the page (`signOut`) takes it out of its session before the API is asked: from then on nothing in that document renews the bearer, takes the `aeven-session-refresh` lock, or runs the gate, because the caller loads the next document itself, and a renewal holding the lock across that load would leave the new document's gate waiting on it. `pageIsLeaving()` tells an embedding shell that the document has left its session, between a sign-out here and the next gate run; a shell that draws the client without a browser uses it to load the client anew where a browser would load the page.

**One document holds one account.** `appBearers` and `userId` are shared by every tab of the origin, so a sign-in in another tab changes what this one would present. A stored id or an exchange grant naming another account than the page restored is never adopted: the page ends its own session and runs its gate again as the account the browser now holds, which loads the document again, so the reader, the navigation and the Sessions on screen all move together. The account that replaced it keeps its bearer — only the tab that signed in signs out. Between sessions (`pageIsLeaving`) the transport presents nothing at all and answers the caller `401` without reaching the Host, because a request sent then would be authenticated by whichever account replaced this one's.

While Aeven is unreachable the access token lapses and no renewal can replace it, so calls go out with no `Authorization` header and the Host authenticates them by the refresh cookie alone. Requests keep succeeding, and the first renewal after Aeven returns restores the bearer. A Remote stream socket that reconnects in that window waits for the renewal instead, because the cookie alone cannot prove it belongs to this page's account.

### The kept profile

Every `/get-profile` answer is kept under `aevenProfile`, and a boot that cannot reach Aeven restores the reader from it, so the account menu shows their name and picture instead of a bare user. A name the reader chooses is written back into that kept entry, so the next load does not ask again. A sign-out discards it along with the bearer; an unparsable entry, or one naming nobody, is treated as absent and the reader signs in. A Host refusal — a 401 this document had no bearer to renew — also outranks it for the pass that follows, because a cookie that identified nobody cannot carry an application whose every call needs a credential.

### Early requests

The page's HTML carries [`src/client/early-requests.ts`](src/client/early-requests.ts) as an inline script, which runs before the application code has loaded. When the browser holds a bearer the client would send without renewing it, the script repeats the reads the account's last visit began with and leaves the requests on `window.__AVN_EARLY__`. `installAuthenticatedTransport(earlyReads)` offers their answers to the connection as the `early` transport hook, only when they were sent as the account the page restored and under the bearer it holds; a call with the same endpoint and payload takes the answer in place of sending the request. A refused, failed, or unmatched early request leaves the call to be sent as usual. The boot closes the hook once the page has drawn its first data.

Only requests are kept between visits, under `aevenEarlyReads` by account id: the endpoint, the payload, and for a read that depends on the page address, the path. No answer is stored, so everything the page draws is the Host's answer of this load. The script sends only endpoints on the list the page build gives it, and nothing while the tab signs a reader in to an app. A sign-out discards the account's kept reads.

Where Aeven Web's service worker controls the page, the same reads leave when the page is requested, before its document has arrived. [`src/client/early-worker.ts`](src/client/early-worker.ts) hands the worker the kept reads ready to send, with the bearer and the time until which it is sent, after each visit's first data and after each bearer renewal; the worker keeps them in its own cache storage and drops them when the page names another account or a sign-out. The inline script marks its requests with the `x-aeven-early` header, and the worker answers a marked request with the one it sent for that page when path, headers and body are the same, under the script's request id. A browser without a service worker, a worker holding another bearer, or an answer older than the worker's limit leaves the script's request to reach the Host itself.

### Following the page's own loopback host

A configured `localhost` origin is rewritten to the page's own hostname when both are loopback. `localhost` and `127.0.0.1` are different sites to a browser, so a cookie the API set under one is never returned under the other. A configured non-loopback host is a deployment's deliberate choice and is left alone.

### Source map

| File | Role |
|---|---|
| [`src/client/index.ts`](src/client/index.ts) | The gate: `restoreSession`, `requireSignIn`, and `installAuthenticatedTransport` |
| [`src/client/auth/mount.tsx`](src/client/auth/mount.tsx) | Mounting a screen, following in-surface navigation, and handing over on success |
| [`src/client/auth/com/MarkBackdrop.tsx`](src/client/auth/com/MarkBackdrop.tsx) | The black half's mark: arrival and breathing in CSS, pointer follow and the idle walk in GSAP |
| [`src/client/auth/com/Input.tsx`](src/client/auth/com/Input.tsx) | The ported field, including the password reveal control |
| [`src/client/auth/views/NameCheck.tsx`](src/client/auth/views/NameCheck.tsx) | The naming step: the greeting, the name field, and Continue |
| [`src/client/auth/services/tokens.ts`](src/client/auth/services/tokens.ts) | Held bearers, usability check, and the serialized refresh exchange |
| [`src/client/auth/services/watch.ts`](src/client/auth/services/watch.ts) | Background renewal, leaving for the sign-in screen when the session ends, and ending this document's session when the browser holds another account |
| [`src/client/auth/services/errors.ts`](src/client/auth/services/errors.ts) | `AevenApiError`, the session-refusal classification, and the identity-change code |
| [`src/client/auth/services/api.ts`](src/client/auth/services/api.ts) | The Aeven authentication routes the screens call |
| [`src/client/auth/services/config.ts`](src/client/auth/services/config.ts) | Reading the injected endpoints and the loopback-following rule |
| [`src/client/auth/services/reader.ts`](src/client/auth/services/reader.ts) | Stating the restored reader on the page for plugin bundles |
| [`src/client/locales.ts`](src/client/locales.ts) | The `auth.aeven` dictionaries and the browser-language lookup the screens read copy through |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

Read these when the surface alone is not enough: the shell that calls it, the authority that verifies what it establishes, and the menu that shows the result.

- [avn-client-web](../web/README.md) — the boot kernel that gates on this library before the plugin graph.
- [avn-identity-user-aeven](../../identity/user-aeven/README.md) — the Host authority that verifies the credential and states the endpoints this library reads.
- [avn-client-ui-account-aeven](../ui-account-aeven/README.md) — the account menu that reads the reader this library publishes.
- [client group map](../README.md) — the browser family this package belongs to.

-----

<a id="model-experience"></a>
## Model Experience

None, as the authentication surface is browser-side UI and transport wiring that registers nothing model-facing.

#### KV Cache effect

None; this package neither assembles nor sends a provider request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These are current constraints of the surface, not a task backlog.

- **Signing in after a session ended costs a document load** — a document boots the application once, so only the first sign-in continues in place.
- **The surface picks its language from the browser alone** — an explicit locale preference lives in Host user settings, which only a signed-in reader has, so the sign-in screen cannot honour one. A reader whose chosen language differs from their browser's sees the sign-in screen in the browser's language.
- **Storage failures degrade to a session-less page** — private modes and blocked site data make the bearer store unreadable, which reads as no session. The page still works; the reader signs in again.
- **Only one Aeven account at a time** — the page session is a module-level singleton, matching what the ported screens expect.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>

**Runtime invariant:** No companion is published. The library owns browser-local session state with no independently observable relationship; restore, refresh, and route matching are covered by the package's own tests.
