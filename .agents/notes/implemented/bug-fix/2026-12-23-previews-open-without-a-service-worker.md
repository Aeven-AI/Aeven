# Agent Note: App previews open in a browser without service workers

Status: implemented

English | [中文](2026-12-23-previews-open-without-a-service-worker.zh.md)

## Problem

A preview site admits its reader by a credential that its service worker states on every request. A web view in an iPhone app has no service workers, so the entry document reported `unsupported` for every app there. The pane then showed the page's file instead: an empty page for a project whose `index.html` names its sources, and "No longer exists" where another device holds the folder.

## Decision

- **The entry document asks for a cookie where there are no service workers.** It sends `cookie: true` with its grant. The Host answers with the credential in a host-only cookie, `HttpOnly` and `SameSite=Lax`, and leaves it out of the response body.
- **The cookie counts only on the site's own requests.** Every preview site shares one registrable domain, so `SameSite` does not keep one app's page from sending requests to another. The Host reads the cookie as the credential header only when `Sec-Fetch-Site` is `same-origin` or `none`, and removes it from the request before a dev server sees it.
- **The app frames the site in a document of the site's own origin.** WebKit keeps no cookie for a frame of another site. The iPhone app writes the document around the frame itself, so it gives that document the site's address.

## Alternatives considered

- **`WKAppBoundDomains`, which gives a web view service workers.** Naming any domain there takes script and cookie access from every other web view of the app, among them the sidebar's browser.
- **A URL scheme the app answers itself, adding the header.** The page's origin would change, and the services an app calls admit it by that origin.
- **A cookie for every browser.** A browser may refuse a cookie to a frame of another site, which is why the service worker exists.

## Consequences

A browser that has neither still reports `unsupported` after two grants, and the pane shows the inlined page.

## Testing

`site.spec.ts` exchanges a grant for the cookie and reads the site with it from its own pages, from another site and without `Sec-Fetch-Site`. `entry-document.spec.ts` covers the request and the end after two attempts. The entry document was also run in a `WKWebView` on iOS 18.5, framed under the `frame-ancestors` rule: the page, its script and its request were admitted.
