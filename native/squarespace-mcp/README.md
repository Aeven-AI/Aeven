# squarespace-mcp

English | [中文](README.zh.md)

Aeven's Squarespace connector server. The connector spawns one stdio MCP process per connected site, so a model reads and changes that site's store through Squarespace's commerce APIs without ever naming a site in a tool call.

## One process per site

The connector passes a short-lived access token in the environment, and Squarespace reads the site from it. The token comes from the Aeven API, which holds the site's grant and refreshes it; a refreshed token restarts the process with the new one. Requests go to `api.squarespace.com` only and follow no redirect. stdout carries the MCP stream and nothing else.

## Environment

| Variable | Meaning |
|---|---|
| `SQUARESPACE_ACCESS_TOKEN` | Access token for the site |
| `SQUARESPACE_MAX_RESULT_BYTES` | Largest result text one call returns, at least 1024; a longer result is cut at a character boundary and says so |
| `SQUARESPACE_REQUEST_TIMEOUT_MS` | Network budget of one API call |
| `SQUARESPACE_MAX_UPLOAD_BYTES` | Largest image file one upload sends |
| `SQUARESPACE_READ_ROOTS` | Folders an uploaded image must resolve inside, separated like `PATH`; empty allows any file this process can read |

## Tools

| Area | `readOnlyHint: true` | `readOnlyHint: false` |
|---|---|---|
| Site | `get_site`, `list_store_pages`, `list_shipping_options` | |
| Products | `browse_products`, `read_products` | `create_product`, `update_product`, `delete_product`, `create_variant`, `update_variant`, `delete_variant`, `upload_product_image`, `update_product_image`, `delete_product_image` |
| Stock | `read_inventory` | `adjust_inventory` |
| Orders | `browse_orders`, `read_order`, `browse_transactions` | `fulfill_order` |
| Contacts | `search_customers`, `read_customer` | `create_customer`, `update_customer` |
| Discounts | `browse_discounts` | `create_discount`, `update_discount`, `delete_discount` |

The connector runs a tool marked `readOnlyHint: true` without approval and asks before every other one.

`browse_products` and `browse_orders` return a summary of each item, because fifty full records pass the result budget; `read_products` and `read_order` return everything. Every listing puts `pagination` first, so a result that is cut still carries the next page's cursor. A listing that names only one end of a time window is sent with both, which Squarespace requires, and a cursor is sent without the filters it already stands for.

`update_discount` reads the discount and sends it back whole with the change, because Squarespace's update replaces every field. `adjust_inventory` sends a fresh `Idempotency-Key` per call. A refused token, an expired site, a missing permission, and a rate limit are returned as failed calls that say what to do next, beside Squarespace's own message.

## Build and test

`pnpm --dir native/squarespace-mcp run build` compiles `aeven/` into `dist/main.js`, which the connector spawns; the root `build:connectors` step runs it. The suites under `tests/` run with the repository's unit tests and drive the tools through an in-memory MCP client against a fake API.

## Known Limitations and Deferred Work

- Squarespace's APIs cover commerce and contacts only; pages, blog posts, and design cannot be read or changed.
- Orders are read and fulfilled, not created, canceled, or refunded. Squarespace offers order creation for importing orders from other sales channels, and no API for the other two.
- Contacts cannot be deleted and their saved addresses cannot be changed here, although the API allows both.
- Digital products can be updated but not created, as in the API.
