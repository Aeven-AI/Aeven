# Agent Note: the Google Maps connector through the Aeven API

Status: implemented

English | [中文](2026-12-07-google-maps-connector-through-the-aeven-api.zh.md)

## Problem

On 2026-12-07 the owner asked for Google's travel tools. Google publishes no Flights MCP server; its Maps tools server (`mapstools.googleapis.com/mcp`) searches places, routes, weather, and Maps links, but it authenticates with an API key, not with a user's OAuth grant, so it fits neither `HOSTED_MCP_ENDPOINTS` nor `OPEN_MCP_ENDPOINTS`.

## Decision

- **The key stays on the Aeven API.** `isProxiedMcp('google-maps')` makes the Host mount `<apiUrl>/connectors/mcp/google-maps` with the user's Aeven session as its bearer. The API's `KEYED_MCP` table adds `X-Goog-Api-Key` from `GOOGLE_MAPS_TOOLS_API_KEY` and forwards only POST and DELETE with the MCP request headers.
- **Connect verifies the Aeven session only.** The provider view carries `noSignIn: true`; `connect` asks the broker for the user's session and stores the row with the proxy address.
- **Google limits the key.** In the `aeven-connectors` project the key works only for the Maps Experience agent tools API and only from pink's address, and each of the seven tools is capped at 330 requests a day, below the free 10,000 a month.
- **Travel returns as a category** holding Google Maps.
- **Granola leaves the Calendar preview.** It moves behind Circleback, the seventh Calendar row, at the owner's request.

## Alternatives considered

- **A per-user Maps key in Settings.** Every user would need a Google Cloud billing account; the shared capped key needs none.

## Consequences

- The connector works only after the Aeven API with `KEYED_MCP` is deployed and its environment holds `GOOGLE_MAPS_TOOLS_API_KEY`; until then each call fails with `provider-not-configured`.
- When a tool's daily cap is reached, Google refuses its calls for all users until the next day.

## Verification

- `packages/host/account-integrations/tests/hosted-mcp.spec.ts` and `tests/broker.spec.ts` cover the proxied provider and its address.
- A `search_places` call through the key returned places before the address restriction and `Permission denied on the service` from another address after it.
