# Agent Note: the Google Maps connector through the Aeven API

Status: implemented

English | [中文](2026-12-07-google-maps-connector-through-the-aeven-api.zh.md)

## Problem

On 2026-12-07 the owner asked for Google's travel tools. Google publishes no Flights MCP server; its Maps tools server (`mapstools.googleapis.com/mcp`) searches places, routes, weather, and Maps links, but it authenticates with an API key, not with a user's OAuth grant, so it fits neither `HOSTED_MCP_ENDPOINTS` nor `OPEN_MCP_ENDPOINTS`.

## Decision

- **The key stays on the Aeven API.** `isProxiedMcp('google-maps')` makes the Host mount `<apiUrl>/connectors/mcp/google-maps` with the user's Aeven session as its bearer. The API's `KEYED_MCP` table adds `X-Goog-Api-Key` from `GOOGLE_MAPS_TOOLS_API_KEY` and forwards only POST and DELETE with the MCP request headers.
- **Connect verifies the Aeven session only.** The provider view carries `noSignIn: true`; `connect` asks the broker for the user's session and stores the row with the proxy address.
- **Google limits the key.** In the `aeven-connectors` project the key works only for the Maps Experience agent tools API and only from pink's address, and each of the seven tools is capped at 330 requests a day, below the free 10,000 a month.
- **Searches and routes draw a Google map in the conversation.** `@aeven/client-ui-settings-integrations` registers `GoogleMapsCard` for `mcp__google-maps__search_places` and `mcp__google-maps__compute_routes`, which shows outside the folded tool group like the WhatsApp message cards. One place found draws that place, more draw the search, and a route draws its directions with the requested travel mode. The iframe loads `<apiUrl>/connectors/maps/embed/<mode>`, and the Aeven API redirects it to the Maps Embed API with `GOOGLE_MAPS_EMBED_API_KEY`, a second key restricted to that API, which Google offers at no charge. The key has no website restriction, because the desktop window's `aeven://` pages send no usable referrer.
- **Maps need no connector.** `@aeven/tool-image-search` registers `show_map` for every session: the model names a place, a search, or a route, the result says only that the map is shown, and the same card draws it. It uses only the embed key, so it costs nothing and touches no daily cap. The Google Maps connector stays opt-in for exact places, routes, and travel times.
- **Travel returns as a category** holding Google Maps.
- **Granola leaves the Calendar preview.** It moves behind Circleback, the seventh Calendar row, at the owner's request.

## Alternatives considered

- **A per-user Maps key in Settings.** Every user would need a Google Cloud billing account; the shared capped key needs none.

## Consequences

- The connector works only after the Aeven API with `KEYED_MCP` is deployed and its environment holds `GOOGLE_MAPS_TOOLS_API_KEY`; until then each call fails with `provider-not-configured`.
- When a tool's daily cap is reached, Google refuses its calls for all users until the next day.

## Verification

- `packages/host/account-integrations/tests/hosted-mcp.spec.ts` and `tests/broker.spec.ts` cover the proxied provider and its address; `packages/client/ui-settings-integrations/tests/google-maps.client.spec.ts` covers which map a call draws.
- A `search_places` call through the key returned places before the address restriction and `Permission denied on the service` from another address after it.
