# Agent Note: A site's grant rides on the page load

Status: implemented

English | [中文](2026-12-24-a-site-grant-rides-on-the-page-load.zh.md)

## Problem

A reader whose browser holds no valid credential of a preview site made three requests in a row before the page showed: the entry document, the grant exchange at `/__aeven/grant`, and the page. The Host answers each in under 1 ms, so on the hosted Host the time is the network: measured from Europe against the Oregon machine on 2026-12-24, one request takes 190 to 220 ms, the first one to a site's host about 550 ms, and a whole opening without a credential 1.4 to 1.6 s against 0.42 s with one. Every Host restart ends all credentials, so every reader pays this once after each deploy.

## Decision

- **The grant is stated on the page load.** The entry document hands the grant to the service worker and loads the address again. The worker states the grant in `X-Aeven-Preview-Grant` on that load, and the Host answers with the page and names the credential the grant bought in the `X-Aeven-Preview` response header. The exchange costs no request of its own.
- **The worker is registered while the grant is on its way.** A browser new to the site fetches the worker while the app answers the entry document.
- **The entry document waits for the worker of its own version.** It registers `/__aeven/sw.js?v=<hash of the worker's text>`. A browser that runs an earlier worker installs this one before the document hands it a grant, since an earlier worker would not answer.
- **A redirected load leaves its grant unspent.** A worker cannot read a redirect's headers. When the answer to a load that stated a grant is a redirect, the Host takes back the credential and holds the grant again, and the worker states it at the address the redirect leads to.
- **Use renews a credential, without a last day.** A request that states a credential renews it for the whole of `credentialTtlMs`, at most once every `credentialRenewEveryMs`, an hour by default, which bounds how often the file is written. The desktop and hosted compositions set 30 days, so a reader is sent through the entry document only after staying away that long. The owner chose this on 2026-12-24 over a fixed last day. An invited reader's credential is not renewed, since its hour bounds how long a withdrawn reader stays in.
- **A browser without service workers is unchanged.** It still posts its grant to `/__aeven/grant` for a cookie.
- **Credentials outlast a restart.** `credentialsFile` names a file that keeps each credential under the SHA-256 of its token, written with owner-only permissions; the token stays in the reader's browser alone. After a restart, such as a deploy, a reader's next opening is the page's request alone. The desktop and hosted compositions set it; a Host without it holds credentials in memory as before.

## Alternatives considered

- **A grant in the address.** A grant in the query would let the Host answer the first request with the page, but addresses are written to server and proxy logs.
- **The worker answering the entry document itself.** A worker without a credential cannot tell a reader the Host would refuse from a visitor the published copy answers.

## Consequences

- An opening without a valid credential makes two requests of the site before the page shows, in place of three, and one after a restart where the credential was issued before it.
- Signing out still does not end a credential, and where `credentialsFile` is set a restart no longer does either; it lapses once its reader stayed away for `credentialTtlMs`, and a browser that keeps being used stays let in without a last day.
- The file holds each reader's user record beside the hash, as the pass in memory does.
- The first request to a site's host waits for Cloudflare to open a connection to the origin, about 300 ms from Europe. That is a property of the route, not of this package.
