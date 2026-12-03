# Agent Note: The Ghost connector holds the site's Admin API key on the Host

Status: implemented

English | [中文](2026-12-03-ghost-connector-holds-admin-api-key.zh.md)

## Problem

Ghost sites need a connector for writing, publishing, and emailing posts. Ghost has no OAuth for outside applications and publishes no hosted MCP server: a site grants access only through a custom integration's Admin API key, which the caller turns into a five-minute HS256 token itself. The community servers on GitHub, the largest being `MFYDev/ghost-mcp` (MIT), serve about forty tools, including member, staff, and webhook deletion, as CommonJS with axios and no tests.

## Decision

- **Aeven's own server, curated.** `native/ghost-mcp` serves one site per stdio process, like `native/shopify-mcp`: nine reads (site, posts and pages, tags, authors, newsletters, members, tiers, offers) and writes for posts (`create_post` drafts only, `update_post`, `publish_post`, `delete_post`), tags, members (add and update, no delete), image upload, and webhooks, matching the capabilities Lovable's Ghost connector lists. Emailing a post happens only through `publish_post` with a named `newsletter`, so the step that cannot be recalled is a distinct call.
- **The key is the grant, held on the Host.** Nothing goes through the Aeven API's broker. `connectGhost` normalizes the site's address, signs a token, proves it on the posts listing, and stores the key as the connector's `api-key` credential record under the account-derived key; the row records the site's address and title. The child signs a fresh token per request, so no token expires mid-call.
- **Read hints decide approvals.** Ghost joins `OWN_SERVER_APPROVAL_REASONS`: the server's own `readOnlyHint` runs reads directly and every write asks.
- **Same address rule as custom MCP servers.** HTTPS, or HTTP on loopback, without credentials; redirects fail so a key is never carried to another host.

## Alternatives considered

- **Vendoring `MFYDev/ghost-mcp`.** Its tool surface exceeds what a model should hold without review, and its module format and dependencies would need reworking anyway.
- **Uploading from an address.** Fetching it would let the Host request arbitrary URLs. `upload_image` takes a file path instead; on a multi-account Host `ghostReadRoot` confines it to the owner's own folder, symbolic links resolved, and the hosted Host sets that root unconditionally rather than only under its sandbox, as WhatsApp's is.

## Consequences

The key never leaves the Host, so Ghost works without the Aeven API's broker; a key rotated in Ghost Admin has to be entered again in Settings. Each connected site runs its own stdio process while in use. The curated tool set keeps every write reviewable, and a Ghost feature outside it needs a change to `native/ghost-mcp`.
