# Agent Note: The Squarespace connector is Aeven's own server, and the Aeven API renews idle grants

Status: implemented

English | [中文](2026-12-19-squarespace-connector-renews-idle-grants.zh.md)

## Problem

Squarespace stores need a connector for products, stock, orders, contacts, and discounts. Squarespace runs a hosted MCP server at `mcp.squarespace.com`, but offers its commerce tools there only to ChatGPT and Claude; any other client gets domain search. The commerce APIs are open to every registered app through OAuth. Their refresh tokens last seven days and work once, so a connection that only refreshes when a conversation uses it ends after a quiet week.

## Decision

- **Aeven's own server over the official APIs.** `native/squarespace-mcp` serves one site per stdio process, like `native/shopify-mcp`. It has typed tools rather than one request tool: the APIs are REST with several versions and body formats, and no schema the model could query.
- **The grant goes through the broker.** The Aeven API holds one Squarespace app's credentials. The user picks the site on Squarespace's consent page, so Settings collects nothing. The token endpoint takes HTTP Basic and a required `User-Agent`, and states expiry as epoch seconds; the broker's provider entry carries those differences.
- **The Aeven API renews idle grants.** Every hour it refreshes the grants whose refresh token lapses within four days. A renewal shares one in-flight refresh with the Host's token requests, because a second use of a rotating token fails.
- **Read hints decide approvals.** Squarespace joins `OWN_SERVER_APPROVAL_REASONS`: reads run directly, every write asks.
- **Uploads stay in the owner's folder.** `squarespaceReadRoot` confines `upload_product_image` on a multi-account Host, and the hosted Host sets it unconditionally, as it does for Ghost.

## Alternatives considered

- **Mounting Squarespace's hosted MCP server.** It withholds the commerce tools from Aeven. If Squarespace admits other clients, it can replace this server.
- **Community servers on GitHub.** They ask the user for a site API key, which only some Squarespace plans can create, and cover fewer of the APIs.
- **Renewing from the Host.** A desktop Host may be off for a week; the Aeven API always runs.

## Consequences

Each account connects one site; connecting again replaces it. The connector is hidden until a deployment sets `squarespaceEnabled`, which waits for Squarespace's approval of the app: a new app starts in Squarespace's Demo Mode, and a listed connector whose sign-in fails is worse than an absent one. A connection survives any time without use, until the user disconnects it here or at Squarespace. An outage has to last the remaining four days of a token before it costs a connection.
