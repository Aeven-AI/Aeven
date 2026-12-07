# Agent Note: the connector catalog and the Connectors page views

Status: implemented

English | [中文](2026-12-06-connector-catalog-and-page-views.zh.md)

## Problem

On 2026-12-06 the owner compared the Connectors page with the connector list of Hermes Agent (NousResearch/hermes-agent) and asked for every vendor Æven lacked. The page listed each category in full on one scroll, so roughly seventy more rows would have buried the everyday connectors.

## Decision

- **Each category previews six rows.** A category on the Connectors page shows its connected providers and fills the rest up to six in the order of `connectorCategory`; a search shows every match. The category bar's View all opens the category as its own page with a back button.
- **All connectors is a Settings header tab.** `@aeven/client-ui-settings-integrations` registers an `all-connectors` section with `view: 'all'`, and `SettingsRoot` groups it with `connectors` under the header pills, as Account and Sync are grouped. The view lists every provider alphabetically.
- **Categories name what the reader does.** Twelve headings, top to bottom: Mail and messages, Calendar, Files, Tasks, Design, Sales, Payments and finance, Travel ([Google Maps](2026-12-07-google-maps-connector-through-the-aeven-api.md)), Reference, Development, Data, Custom. `connectorCategory` is written in reading order, and `connectorRank` derives the order inside a category from it, so GitLab follows GitHub.
- **Vendors join only with a verified hosted MCP server.** On 2026-12-06 each candidate's Streamable HTTP endpoint was sent an `initialize` request and its OAuth metadata read. Fifty-eight answer with OAuth and dynamic client registration and join `HOSTED_MCP_ENDPOINTS`; six answer without authentication and join `OPEN_MCP_ENDPOINTS`. Kiwi.com, trivago, and Strava answered too, but the owner left them out, and Travel and fitness with them.
- **Asana and Box sign in through Æven's own apps.** Their authorization servers take no dynamic registration, so Æven registered an app at each vendor with hello@aeven.io. They join `HOSTED_MCP_ENDPOINTS` like the others; the Aeven API's `FIXED_MCP` table holds their endpoints and `ASANA_CLIENT_*` and `BOX_CLIENT_*` hold their clients.
- **Public servers connect without sign-in.** The Host's provider view carries `noSignIn: true` for an open server, and the switch calls `connect` directly; the Host mounts the server with an empty credential. A tool the server annotates read-only, or whose name reads as a read, runs directly; any other tool asks first.
- **Provider ids hold no digits.** Hosted tool names match `mcp__<provider>_<8 hex>__<tool>` with the provider part `[a-z-]+`, so Context7 is `context-seven`. Close is `close-crm`, because `close` is the Close button's locale key.

## Alternatives considered

- **Add every Hermes vendor.** Plaid serves only SSE, Greptile needs an API key, PandaDoc's server is documentation only, and Adobe, AllTrails, Coinbase, Craft, People Data Labs, Robinhood, SendGrid, Turso, Unreal, Wispr and Wolfram did not answer at their published addresses; listing them would show rows that cannot connect.

## Consequences

- A hosted row shows as configured whenever the Host has a broker for it. The Aeven API's `HOSTED_MCP` table must list the same fifty-eight providers, and its environment must hold the Asana and Box clients, before this reaches users, otherwise their sign-in fails with "provider sign-in is not configured".
- Scopes follow each vendor's protected-resource metadata when it lists eight or fewer; otherwise the request names none and the vendor applies its default.
- Sign-in was not completed for each new vendor, because that needs an account at each one.

## Verification

- `tsc -b`, lint, `build:lib:host` and `build:client` pass.
- `packages/host/account-integrations/tests/hosted-mcp.spec.ts` covers the hosted and public endpoints; `packages/client/ui-settings-integrations/tests/connector-catalog.client.spec.tsx` covers headings, icons, copy, and order.
- The category previews, View all pages and the All connectors tab were checked in the Aeven Dev window.
