# ghost-mcp

English | [中文](README.zh.md)

Aeven's Ghost connector server. The connector spawns one stdio MCP process per connected Ghost site, so a model working on one site writes, publishes, and looks it up through the Ghost Admin API without ever naming a site in a tool call.

## One process per site

The connector passes the site's address and the Admin API key of a custom integration the site's owner created in the environment. Ghost has no OAuth for outside applications: the key is the grant, and it lives in the Host's credential provider. The server signs a fresh five-minute token from the key for every request (HS256 over the hex-decoded secret, the key id as `kid`, audience `/admin/`), so the secret never leaves the process. A new key restarts the process. stdout carries the MCP stream and nothing else.

## Environment

| Variable | Meaning |
|---|---|
| `GHOST_URL` | The site's address without a trailing slash, such as `https://example.com` or `https://example.com/blog`; HTTPS, or HTTP on loopback |
| `GHOST_ADMIN_API_KEY` | The integration's `<id>:<secret>` Admin API key |
| `GHOST_API_VERSION` | The `Accept-Version` the server sends, such as `v5.0` |
| `GHOST_MAX_RESULT_BYTES` | Largest result text one call returns, at least 1024; a longer result is cut at a character boundary and says so |
| `GHOST_REQUEST_TIMEOUT_MS` | Network budget of one Admin API call |
| `GHOST_MAX_UPLOAD_BYTES` | Largest image file `upload_image` sends |
| `GHOST_READ_ROOTS` | Optional folders, separated by the platform's path delimiter, that an uploaded image must resolve inside after symbolic links are followed; absent allows any file the process can read |

## Tools

| Tool | `readOnlyHint` | What it does |
|---|---|---|
| `get_site` | true | The site's title, description, address, and Ghost version |
| `browse_posts` | true | Lists posts or pages (`kind`) with an NQL `filter`, `order`, `limit`, and `page`, without their content |
| `read_post` | true | One post or page by id or slug, with its HTML, tags, and authors |
| `browse_tags` | true | Tags with their post counts |
| `browse_authors` | true | Staff users, whose email addresses name a post's authors |
| `browse_newsletters` | true | Newsletters, which `publish_post` names by slug |
| `browse_members` | true | Members with a `search`, `filter`, and `order` |
| `create_post` | false | Creates a draft post or page from HTML; it never publishes |
| `update_post` | false | Changes only the given fields of a post or page; `unpublish` returns it to draft |
| `publish_post` | false | Publishes now or schedules with `publish_at`; a `newsletter` also emails the post to its subscribers |
| `delete_post` | false | Deletes a post or page permanently |
| `create_tag`, `update_tag`, `delete_tag` | false | Creates, renames or edits, and deletes tags |
| `add_member` | false | Adds a member with labels and newsletter subscriptions; no sign-up email is sent |
| `update_member` | false | Changes a member's email, name, note, labels, or newsletter subscriptions |
| `browse_tiers` | true | Membership tiers with their prices and benefits |
| `browse_offers` | true | Offers on paid tiers |
| `upload_image` | false | Uploads a JPEG, PNG, GIF, WebP, SVG, or ICO file and returns its address on the site |
| `create_webhook` | false | Registers an HTTPS address Ghost calls on one event, such as `post.published` or `member.added` |
| `delete_webhook` | false | Deletes a webhook by the id `create_webhook` returned |

The connector runs a tool marked `readOnlyHint: true` without approval and asks before every other one. `update_post` and `publish_post` first read the item's `updated_at` and send it with the edit, which Ghost requires so an edit never overwrites a newer revision unseen. Content is sent as HTML with `source=html`, which Ghost converts to its editor format. A refused key, a rate limit, or an HTTP error is returned as a failed call carrying Ghost's own error message.

## Build

`pnpm --dir native/ghost-mcp run build` compiles `aeven/` into `dist/main.js`, which the connector spawns; the root `build:connectors` step runs it.

## Known Limitations and Deferred Work

- `upload_image` reads a file path, not an address: fetching an address would let the Host request arbitrary URLs. On a multi-account Host the connector sets `GHOST_READ_ROOTS` to the owner's own folder.
- Ghost's Admin API cannot list webhooks, so a webhook is deleted by the id its creation returned, or in Ghost Admin.
- Members cannot be deleted, and staff, tier and offer changes, and site settings are not served.
- Ghost(Pro)'s Starter plan does not offer custom integrations, so its sites cannot connect.
