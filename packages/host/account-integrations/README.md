---
description: "Personal skill bundles and account-owned remote MCP connections."
kind: "package-reference"
---

# @aeven/host-account-integrations

English | [中文](README.zh.md)

## Summary

Signed-in users can import, inspect, enable, and remove their own skills, connect remote MCP servers, link WhatsApp numbers, sign in Telegram accounts, add Discord servers, and connect Slack workspaces. Every management operation derives its owner from the authenticated request. Where account sync runs, imported skills and skill switches are the same on every device of the account; connected services, their credentials and their daemons belong to the device they were connected on. Skills and connector credentials persist across restarts; conversations receive only their owner's integrations, and a shared project's chat receives, for each turn, those of the member who started it (`Session.actor`).

Connector write approvals offer a session grant for the same account and tool operation. Google Workspace raw calls additionally scope the grant to the service and resource-method path. Account ownership, connection, and enablement checks run before every approval request.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

## Use this package

The Web bundle mounts this plugin with the [Skills and Connectors pages](../../client/ui-settings-integrations/README.md). Settings lists the account’s own skills: imported bundles and installed skills. Discovered skills — a repository, the deployment’s preset, and every owned folder workspace — are not listed, because they are always available and carry no account-level switch; a skill a connector owns appears only in that connector’s details. Listing is independent of open conversations, and a disabled skill remains visible. Each listed skill has one persistent account-level invocation switch, and removing it deletes the stored bundle. The preference applies to that skill name and restricts both model and user invocation without changing files or expanding workspace access. A skill's detail view also carries a model-invocation switch: an import takes its first value from `disable-model-invocation`, and the account can change it afterwards, so a skill its source kept out of the model's catalog can still be recognised by intent while a costly or human-led one stays reachable only through its `/name` gesture. Import one `SKILL.md`, `.skill`, or ZIP bundle with exactly one skill definition. Resource paths must stay within its directory; duplicate paths, malformed frontmatter, and oversized bundles are rejected. Imports use the existing skill provider registry and invocation controls.

A reference import accepts a GitHub URL, an npm URL, a package name, or an `owner/repository` shorthand. The Host downloads the repository or package archive — a GitHub default branch, or the registry's latest or requested version — and imports every skill the archive carries, matching a skill by the `SKILL.md` nearest the top so a repository that also ships ready-made distributions imports each name once. A skill that names files above its own directory — a plugin's shared `docs/` or `agents/`, through a `../..` path or `${CLAUDE_PLUGIN_ROOT}` — receives those files inside its bundle under `plugin/`, and each such reference is rewritten to that copy, so the imported skill reads the files it names instead of paths its reader never receives. A reference that reaches the plugin root and that the archive does not carry stays as written and is reported as incomplete in the import result, so the reader learns which skills arrived without the files they call for. While the named skill name exists in a project root, the user's own roots, or Aeven's bundled set, the import keeps that skill and reports the name as skipped. Settings also lists the skills Claude Code and Codex installed on this computer, grouped by agent and sorted by name. A discovered skill appears only when switching it on can install it: its name must not already be answered by another provider, the user's roots, the bundled set, or `agentSkillExclusions`, and its bundle must pass the same validation an import runs, so a rejected name, an oversized bundle, or a directory that moved since discovery stays out. Switching one on copies its bundle into the account library, and switching it off removes that copy; the agent's own directory is never written. The `claudeHome`, `codexHome`, `agentsHome`, and `bundledSkillDir` configuration select the roots this reading covers.

When an account enables the installed `reverse-engineering` skill, that activation prepares REA and a compatible analysis engine inside `$AVN_HOME/runtimes/reverse-engineering` in the background, so the first conversation request after it already has the tools. Setup consults the host first: a Ghidra and JDK that `rea doctor` certifies are used where they are and nothing is downloaded, while a machine without one fetches the Ghidra and JDK archives once into a content-addressed cache that later attempts reuse. The Ghidra release archive carries no macOS decompiler, so on macOS setup builds one from the sources that archive ships, which needs the Xcode command line tools. No request waits for setup and a failed setup never fails the request: Settings shows progress and failure details with an explicit retry; automatic retries wait for `retryDelayMs`, and the REA tools are then connected per agent. The `reverseEngineering` configuration selects versions, budgets, and the retry delay. Discovery and downloads require network access. Specialized engines beyond Ghidra remain separate prerequisites.

Custom connections accept Streamable HTTP MCP endpoints and optional bearer tokens; GitHub also accepts a personal access token for its official remote endpoint. Connection creation verifies MCP discovery before saving. Tokens are write-only and stored through the credential provider under an account-derived key. Disablement and disconnection deny subsequent calls even when a conversation still holds an older tool catalog. On a Host whose [process jail](../../sandbox/sandbox-jail/README.md) forwards Git requests, an enabled, signed-in GitHub connection is also the credential of the account's own `git` commands for `github.com`: the jail's egress proxy sends it, and no command receives it.

Gmail, Google Drive, Google Calendar, Google Tasks, Google Contacts, and Google Meet use the maintained Google Workspace MCP bridge with service-specific Google OAuth scopes. Gmail holds the restricted `gmail.modify` scope, which reads, searches, labels, drafts, and sends mail; until the OAuth application passes Google's CASA security assessment, Google shows its unverified-app screen for Gmail and caps the users who may grant it. The other scopes are the widest that Google classes as sensitive or non-sensitive: Drive uses `drive.file`, so Drive operations see only files the user created or opened with Aeven, while the Docs, Sheets, Slides, and Forms scopes open any document, spreadsheet, presentation, or form the user can access, by id; Calendar, Tasks, and Contacts are full `calendar`, `tasks`, and `contacts`; Meet holds `meetings.space.created` and `meetings.space.readonly`, and reaches the Meet API through the bridge's generic Workspace method tool because the bridge has no Meet tools of its own. A grant counts as connected only when it holds the first scope of its connector's list. The OAuth application, its scopes, and every grant live on the Aeven API named by `apiUrl`; the Host holds no client secret or refresh token. Consent verifies API access before saving. Drive includes Docs, Sheets, Slides, Forms, and comments. Enable the Drive, Docs, Sheets, Slides, and Forms APIs for those skills; comments use the Drive API. The Tasks, People, and Meet APIs serve their connectors. Form creation and question edits follow ordinary document-edit permission handling; other raw Google writes retain the explicit approval gate. The discovered MCP tools determine available operations; skill instructions do not add tools.

Connector details list installed skill definitions from the existing registry: Drive owns its six Google document and file skills; Gmail, Calendar, GitHub, Microsoft 365, and each hosted MCP provider own their corresponding skill. Connector skills appear once by name only in connector details and require an enabled, authorized connection. Individual skill preferences do not control connector skills. Management keeps instructions visible when invocation is disabled. Disabling or disconnecting invalidates skill discovery and removes mounted tools; the executor also rejects stale calls. Disconnect cancels pending consent and waits for any in-flight callback before deleting the connection and credential.

Google, Microsoft, GitHub, and the hosted MCP providers sign in through the Aeven API's connector broker, authenticated with the signed-in user's own Aeven session. The API starts the consent with account-bound, expiring state and PKCE, receives the provider's redirect, spends the code with the application's secret, and stores the grant encrypted; its callback page tells the user to close the window and return to Aeven, naming a failed step without provider responses. When Settings is read again after the reader returns, the Host fetches an access token, verifies access to the selected API or MCP resource, and saves the connector, or removes the grant when verification fails. Before conversation steps the Host asks the API for a current access token, which the API refreshes; a grant the provider revoked marks the connector for reconnection. Microsoft 365 has no application on the Aeven API and is reported as not configured.

Every provider in `HOSTED_MCP_ENDPOINTS` (`hosted-mcp.ts`), from Notion, Vercel, Atlassian, Stripe, and BigQuery to GitLab, Sentry, Figma, and the rest of the catalog, mounts its vendor's hosted MCP server over Streamable HTTP with a grant the Aeven API holds. The Aeven API's `HOSTED_MCP` table must list the same providers: a row the Host shows as configured but the API does not broker fails at sign-in. Their authorization servers register OAuth clients dynamically, so the API registers itself on each provider's first consent, keeps that registration, and requests every grant for the vendor's MCP server as its resource; the deployment configures no credential for them. Asana and Box take no dynamic registration, so they sign in through Æven's own app at each vendor, whose client the Aeven API holds. BigQuery is Google's own server, which signs in through the Aeven API's Google application with the `bigquery` scope. A grant reaches only what the user allowed on the vendor's consent screen. A tool the vendor's own server annotates `readOnlyHint: true` runs directly, and every other tool asks first; Notion's reads instead come from Notion's published tool reference — search, fetch, page lists, people and teamspaces, data-source queries, comments, suggested edits, version history, and attachment downloads. Each approval may cover the same tool for the rest of the session. The public servers in `OPEN_MCP_ENDPOINTS` (Context7, DeepWiki, Microsoft Learn, AWS Knowledge, Twilio docs, Hugging Face) need no sign-in: Connect mounts the server with an empty credential at once, and the same read-only rule decides which of their tools ask first. Google Maps (`isProxiedMcp`) mounts Google's Maps tools server through the Aeven API instead: the Host connects to `<apiUrl>/connectors/mcp/google-maps` with the user's own Aeven session as its bearer, and the API forwards each request with Æven's Maps key, which Google accepts only from the API's address and caps per day. Connect needs no vendor sign-in; it verifies the Aeven session, and the same read-only rule applies.

Salesforce mounts an org's hosted MCP server at `api.salesforce.com`, the `salesforceMcpServer` server under `platform` for production and Developer Edition orgs and under `sandbox` for sandbox and scratch orgs. Salesforce has no shared application and no dynamic registration: the org's administrator creates an External Client App with the API's connector callback, the `mcp_api` and `refresh_token` scopes, and PKCE, and enables the server in Setup → API Catalog → MCP Servers. Settings then collects the org's My Domain and the app's consumer key, and its secret when the app requires one, and `authorizeSalesforce` starts the consent with them. The Aeven API accepts only a Salesforce My Domain host, keeps the app's credentials encrypted with the grant, and refreshes the access token every 15 minutes because Salesforce reports no lifetime. The row records the org's My Domain, org id, and the consenting user's id. Tools the server marks `readOnlyHint: true` run directly; every other tool asks first.

Azure DevOps mounts one organization's hosted MCP server at `mcp.dev.azure.com/<organization>`. Settings collects the organization as its name, its `dev.azure.com` URL, or its `visualstudio.com` host, and `authorizeAzureDevOps` starts a consent through the Aeven API's Microsoft application for work and school accounts with the `https://mcp.dev.azure.com/.default` permission; the API reads the account from the ID token, because the access token is for Azure DevOps rather than Graph. Oracle Cloud follows Salesforce: Oracle has no shared application and no dynamic registration, so the tenancy's administrator creates a confidential application in an OCI Identity Domain, and Settings collects the managed MCP server's URL (an `oraclecloud.com` HTTPS address), the Identity Domain, and the application's client id and optional secret for `authorizeOracle`. The Aeven API accepts only an `identity.oraclecloud.com` host, keeps the application's credentials encrypted with the grant, and requests `openid offline_access`; the roles the user holds in the application travel in the token. Both rows record the server they mount, and their tools follow the vendor `readOnlyHint` rule.

Shopify holds one connector row per store, each served by its own [`@aeven/shopify-mcp`](../../../native/shopify-mcp/README.md) stdio process over the store's Admin GraphQL API: `get_shop`, `describe_type`, and `graphql_query` read, and `graphql_mutation` changes the live store and asks first. Settings collects the store as a `myshopify.com` domain, a URL on it, an admin URL, or its handle, and `authorizeShopify` starts the install of the deployment's Shopify app into that store; connecting a store again re-consents its row. The Aeven API holds the app's credentials, checks Shopify's signature on the redirect and that it names the same store, and keeps an expiring offline token it refreshes. Consent completes once the store's Admin API answers with the store's name, which names the row. The child receives the store and a short-lived token in its environment, so a refreshed token restarts it. Uninstalling the app or Shopify's shop redaction deletes the store's grant on the Aeven API, and the row then asks to reconnect.

Squarespace holds one connector row per account, for the site the user picks on Squarespace's own consent page, served by an [`@aeven/squarespace-mcp`](../../../native/squarespace-mcp/README.md) stdio process over Squarespace's commerce APIs: twelve tools read products, stock, orders, transactions, contacts, discounts, and the site, and every tool that changes them asks first. `authorize('squarespace')` starts the consent, so Settings needs no form. The Aeven API holds the app's credentials and the grant, and renews a connection nobody uses before its seven-day refresh token lapses. Consent completes once Squarespace names the token's site, whose title names the row. The child receives a token that lasts thirty minutes in its environment, so a refreshed token restarts it. `upload_product_image` reads only from the owner's folder under `squarespaceReadRoot` when it is set, which the hosted Host always sets. Connecting again replaces the row's site.

Ghost holds one connector row per site, each served by its own [`@aeven/ghost-mcp`](../../../native/ghost-mcp/README.md) stdio process over the site's Admin API: nine tools read posts, pages, tags, authors, newsletters, members, tiers, offers, and the site, and every tool that writes posts, tags, members, images, or webhooks asks first. `upload_image` reads only from the owner's folder under `ghostReadRoot` when it is set, which the hosted Host always sets. Ghost has no OAuth for outside applications, so nothing involves the Aeven API: the site's owner adds a custom integration in Ghost Admin, and Settings collects the site's address (its admin URL or the integration's API URL also work; HTTPS, or HTTP on loopback) and the integration's Admin API key for `connectGhost`. The Host signs a token from the key, proves it on the site's posts listing, and reads the site's title, which names the row. The key is stored through the credential provider under the account-derived connector key and reaches only the child's environment; connecting the same site again replaces it. A deleted or rotated key fails each call with a message asking the user to connect the site again.

WhatsApp and Telegram hold one connector row per account, and each row owns one supervised daemon process bound to a loopback port the operating system chooses. The Host starts and restarts that process with backoff, holds its standard input open so a crashed Host leaves no process holding a session, logs the warning and error lines the daemon writes to stderr, and mounts its tools at `mcp__<provider>_<connector-id-prefix>__<tool>`. Every connector is mounted before each conversation step; one that cannot connect is logged and left out of steps for `connectorRetryMs`, or until its token, endpoint, or server entry changes, so a broken account never ends a turn and does not delay every step. Settings links a WhatsApp number by scanning a QR code, or, from the phone being linked, by typing the eight-character code `whatsAppPhoneCode` gets from the daemon's `/pair/phone` route for that number, typed with its country code, a `+`, `00`, or `(0)` allowed (the daemon opens a fresh login session for each code, because a code lives only as long as its session's 160-second QR window; when the phone was given a code that did not match, WhatsApp sends `refresh_code` and the daemon issues a new code that the pairing view's `phoneCode` carries, and WhatsApp's `429 rate-overlimit` after many attempts answers `rate-limited`), and signs in a Telegram account by typing its phone number, the code Telegram sends, and the account's 2FA password when Telegram asks for one. A WhatsApp linking attempt belongs to the Host, not the page: leaving the page to scan, or a phone browser discarding the tab, keeps it, and an unscanned attempt expires after the consent lifetime. A WhatsApp number is saved once the phone scans the code; a number already saved is refused while its own session still answers, and one whose session WhatsApp ended (a new phone, or the device removed on the phone) is linked again in place under the same connector id; a Telegram account is saved once Telegram authorizes it, and an account already signed in is rejected instead of added twice. Unlinking ends the session at the provider and deletes the connector's data directory. Each account keeps its own process and namespace, so a conversation can reach several accounts without mixing them. `whatsAppMessageMedia` serves a WhatsApp card the media of one message, base64-encoded, by the listing call's tool name: it answers only for a number the acting user linked, asking the named connector first and then the user's other linked numbers, because a listing made on another device names a connector this Host does not hold while every device linked to the phone knows the message by the same ID, through the daemon's token-protected `/media` route, which re-encodes a voice note as AAC so every browser plays it, and returns nothing for a file over `whatsappMediaMaxBytes`.

The Telegram daemon is the vendored [`bstuff/telegram-mcp`](../../../native/telegram-mcp/README.md) server under an Aeven entry that adds the loopback MCP endpoint and the sign-in control routes. The deployment's registered Telegram application identifiers come from the Aeven API with a signed-in user's session and are cached in the credential provider, so accounts already linked start at boot; the Host passes them only to the daemon's environment, so they never reach a tool schema, a model request, or a browser response. Every MTProto client presents these identifiers, so they identify the application and grant no account. Each account's session string, cached identity, and downloads stay in that account's own directory. A user signs in by scanning a QR code with the Telegram app or with a phone number and code, and Telegram then asks for the 2FA password when the account has one. A Telegram account keeps one connector id for each user, derived from the user and the Telegram user id: signing in a signed-out account again restores it in place, and signing it in again after unlinking it gets the same id, so its tool names stay stable for conversations that already use them. Signing in an account that is already signed in is refused as a duplicate.

Discord holds one connector row per guild. Every row is backed by the same Aeven Discord application and its bot, and the guild id is what separates them: tools mount per row as `mcp__<provider>_<connector-id-prefix>__<tool>`, each guild runs in its own stdio child process that takes no guild argument, and each row is enabled, disabled, and removed on its own. Adding a server opens Discord's bot authorization screen from Settings; the callback spends the code, confirms the bot is a member, reads the guild name, icon, and installer, and stores the row. Installing into a guild the account already connected refreshes that row instead of duplicating it, the connector id is derived from the account and the guild id so tool names survive reinstalling, and `maxDiscordGuilds` bounds the guilds one account may connect. Removing a server takes the Aeven bot out of the guild where Discord allows it, then deletes the row; a guild row owns no credential record of its own.

The Discord child process is the [native/discord-mcp](../../../native/discord-mcp/README.md) server: a curated surface of thirteen tools for reading channels, messages, threads, members, and server information and for posting, replying, reacting, uploading a file, and opening a thread, with administration and moderation — kick, ban, bulk-ban, timeout, message deletion and purging, roles, channels and permissions, invites, the audit log, AutoMod, and server settings — served only while `discordAdminTools` is on. The Aeven Discord application's client secret and bot token live on the Aeven API. The install consent goes through the API's connector broker, which confirms the bot joined the guild; the child process sends every Discord call to the API's Discord proxy with the owner's Aeven session, and the proxy acts as the bot only for paths inside a guild that owner installed it into. The child restarts with the new session when the owner's session rotates. `send_file` reads only from the owner's folder under `discordReadRoot` when that is set, which the hosted Host always does. Removing a server takes the bot out of the guild only once no other Aeven user still has it installed there. The install link requests the permission bitfield of the served surface, `discordPermissions` replaces it, and Discord reserves server-wide text search for user accounts, so `search_messages` walks messages under a scan budget and reports what it covered.

Slack holds one connector row per workspace and, unlike the brokered providers, needs no application on the Aeven API: Slack's PKCE client is a public client, so the login runs on this Host and the only Slack value a deployment configures is the application's public client id. `authorize('slack')` binds the configured loopback port, or, when `slackRedirectUrl` is set, awaits the redirect on that public route of this Host's web server, so a browser that reaches the Host over the network (the hosted Host at `https://chat.aeven.io/connectors/slack/callback`) can complete the login; it returns the consent URL for Settings to open, and completes the login when the browser returns with a code: the exchange sends `code_verifier` and no client secret, and Slack's own token test names the workspace and the account the row records. The connector id is derived from the account and the team id so tool names survive reconnecting, `maxSlackWorkspaces` bounds the rows, and the row mounts [Slack's MCP server](https://docs.slack.dev/ai/slack-mcp-server/) over Streamable HTTP with the stored user token as its bearer. The requested scopes are the workspace surface — searching public and private channels, files, and people, reading channels, threads, profiles, and channel members, and the writes those tools need — and `slackDirectMessages` adds direct-message search and history, which the application has to register as well. Reads run directly; a name that does not read as a read asks for approval and posts as the reader, not as a bot. `probeSlackToken` asks Slack about the stored token at most once per `slackVerifyIntervalMs`, so a revoked sign-in stops claiming to be connected, and disconnecting revokes the token at Slack.

Reading WhatsApp, Telegram, Discord, or Slack content — message text, file names, member lists — reaches the model as other people's data. Tools that only read an account run directly; sending, editing, deleting, forwarding, reacting, pinning, muting, marking as read, scheduling, typing indicators, dice, polls, and every group change ask the user for approval first. On Discord, posting, replying, reacting, uploading a file, and opening a thread ask for approval, and every administration or moderation call asks separately, naming the change. GitHub and custom MCP connectors have no read list of their own: a tool whose name reads (`get_*`, `list_*`, `search_*`, `*_read`) runs directly, and every other tool, such as opening or editing an issue, asks first. Each of these approvals may cover the same tool for the rest of the session.

Google, Microsoft, GitHub, the hosted MCP providers, Google Maps, Discord, and Telegram need the Aeven API whose connector broker holds their application credentials:

```yaml
- id: account-integrations
  config:
    apiUrl: https://api.aeven.example
```

Slack is the one provider that needs no credential on the Aeven API: its PKCE client is a public client, so the deployment holds one public client id and the login runs on the Host.

### Setting up the Slack application

Create the application in the Slack workspace that will use it, either by pasting the manifest below under **From a manifest** or by hand, then enable PKCE and copy the client id from **Basic Information → App Credentials**. The registered redirect has to match the port the Host binds, and every user scope the connector asks for has to be on the application:

```json
{
  "display_information": {
    "name": "Aeven"
  },
  "oauth_config": {
    "redirect_urls": [
      "http://127.0.0.1:12751/callback",
      "https://chat.aeven.io/connectors/slack/callback"
    ],
    "scopes": {
      "user": [
        "search:read.public",
        "search:read.private",
        "search:read.files",
        "search:read.users",
        "channels:read",
        "groups:read",
        "im:read",
        "mpim:read",
        "channels:history",
        "groups:history",
        "users:read",
        "files:read",
        "emoji:read",
        "chat:write",
        "reactions:read",
        "reactions:write",
        "files:write",
        "canvases:read",
        "canvases:write",
        "lists:read",
        "lists:write",
        "channels:write",
        "groups:write",
        "im:write",
        "mpim:write"
      ]
    },
    "pkce_enabled": true
  },
  "settings": {
    "org_deploy_enabled": false,
    "socket_mode_enabled": false,
    "token_rotation_enabled": false
  }
}
```

Two properties of that application are worth knowing before it exists. Enabling PKCE is a one-way setting: Slack will not let the application return to a confidential client without support. And Slack serves MCP only to applications published in its marketplace or to internal applications, so a workspace administrator has to approve the application before any workspace can connect.

Register the client id and the callback port in the profile that serves the connectors:

```yaml
- id: account-integrations
  config:
    apiUrl: https://api.aeven.example
    slackClientId: 1234567890.1234567890
    slackCallbackPort: 12751
```

| Field | Default | Meaning |
|---|---|---|
| `maxSkillBytes` | 10485760 | Maximum decoded bundle size |
| `claudeHome`, `codexHome` | `~/.claude`, `~/.codex` | Agent configuration roots the import picker reads installed skills from |
| `agentsHome` | `~/.agents` (or `AVN_AGENTS_HOME`) | Shared agent root whose `skills` folder counts as already installed, so no import replaces it |
| `bundledSkillDir` | `AVN_BUNDLED_SKILL_DIR` | Skill root Aeven ships, whose names an import keeps |
| `agentSkillExclusions` | `['computer-use']` | Agent skill names Aeven already serves through its own tools, left out of the picker |
| `timeoutMs` | 60000 | OAuth, MCP discovery, daemon control, and tool request budget |
| `connectorIdleMs` | 300000 | Time a conversation's Google, Microsoft, and Discord connector processes keep running after its last step or tool call; its next step starts them again. Must exceed `timeoutMs` |
| `connectorRetryMs` | 60000 | Time a connector that failed to connect is left out of conversation steps before a step tries it again; a new token, endpoint, or server entry retries at once |
| `consentLifetimeMs` | 600000 | Maximum consent or sign-in duration |
| `consentPollMs` | 2000 | Interval for checking pending sign-ins with the Aeven API, so a completed one connects without reopening Settings |
| `apiUrl` | none | Aeven API origin whose connector broker holds every provider credential; absent leaves Google, Microsoft, GitHub, the hosted MCP providers, Discord, and Telegram unavailable |
| `credentialRef` | `AEVEN_TOKEN` | Credential reference holding each signed-in user's Aeven access token |
| `maxEmailAccounts` | 20 | Email accounts one account may connect |
| `maxWhatsAppAccounts` | 10 | WhatsApp numbers one account may link |
| `maxTelegramAccounts` | 10 | Telegram accounts one account may sign in |
| `whatsappBinaryPath` | platform package | WhatsApp daemon executable; a linked platform package whose binary was never built leaves WhatsApp unavailable |
| `whatsappStartupTimeoutMs`, `whatsappStopGraceMs` | 15000, 3000 | Time to bind the loopback port, and to exit after stdin closes |
| `whatsappReadRoot` | none | Folder holding one working folder per account (`<root>/<owner>`); a linked WhatsApp number may send any file in its owner's folder there. The hosted bundle sets the jail's managed root, so a file a session made can be sent |
| `whatsappPairingTrace` | false | Log every linking-handshake message into the Host log to diagnose a refused link; the trace names the account's number |
| `whatsappPairingPollMs` | 1500 | Interval between QR-state reads |
| `whatsappRestartDelayMs`, `whatsappMaxRestartDelayMs` | 1000, 60000 | Restart backoff bounds |
| `whatsappMediaMaxBytes` | 33554432 | Largest message media file a WhatsApp card in the conversation reads; a larger one shows no preview |
| `telegramEntryPath` | vendored package | Telegram daemon entry |
| `telegramStartupTimeoutMs`, `telegramStopGraceMs` | 15000, 3000 | Time to bind the loopback port, and to exit after stdin closes |
| `telegramPairingPollMs` | 1500 | Interval between sign-in state reads |
| `telegramRestartDelayMs`, `telegramMaxRestartDelayMs` | 1000, 60000 | Restart backoff bounds |
| `telegramReadRoot` | absent | Folder of per-account folders (`<root>/<owner>`); a signed-in Telegram account sends files only from its owner's folder and saves media only there or in its own download folder, and absent allows any path the Host can reach |
| `maxDiscordGuilds` | 25 | Discord guilds one account may connect |
| `discordEntryPath` | vendored package | Discord connector server entry |
| `shopifyEntryPath` | `@aeven/shopify-mcp` | Shopify connector server entry; absent leaves Shopify unavailable |
| `shopifyApiVersion` | `2026-10` | Shopify Admin API version the Shopify server calls; Shopify supports each version for a year |
| `shopifyMaxResultBytes` | 100000 | Largest result text one Shopify tool call returns; a longer one is cut and says so |
| `squarespaceEnabled` | `false` | Offer the Squarespace connector; while false, Settings does not list it and sign-in is refused. Stays false until Squarespace approves Aeven's app |
| `squarespaceEntryPath` | `@aeven/squarespace-mcp` | Squarespace connector server entry; absent leaves Squarespace unavailable |
| `squarespaceMaxResultBytes` | 100000 | Largest result text one Squarespace tool call returns; a longer one is cut and says so |
| `squarespaceMaxUploadBytes` | 20000000 | Largest image file one Squarespace `upload_product_image` call sends |
| `squarespaceReadRoot` | absent | Folder of per-account folders (`<root>/<owner>`); a Squarespace site uploads images only from its owner's folder, and absent allows any file the Host can read |
| `ghostEntryPath` | `@aeven/ghost-mcp` | Ghost connector server entry; absent leaves Ghost unavailable |
| `ghostApiVersion` | `v5.0` | `Accept-Version` the Ghost server sends to the Admin API |
| `ghostMaxResultBytes` | 100000 | Largest result text one Ghost tool call returns; a longer one is cut and says so |
| `ghostMaxUploadBytes` | 10485760 | Largest image file one Ghost `upload_image` call sends |
| `ghostReadRoot` | absent | Folder of per-account folders (`<root>/<owner>`); a Ghost site uploads images only from its owner's folder, and absent allows any file the Host can read |
| `discordPermissions` | curated surface bitfield | Permission bitfield the install link requests |
| `discordAdminTools` | false | Serve the administration and moderation tools, and request the permissions they need |
| `discordVerifyIntervalMs` | 300000 | Time a verified guild membership is trusted before Discord is asked again |
| `discordMaxUploadBytes` | 10485760 | Largest file one Discord `send_file` call uploads; a larger one is refused before approval is asked |
| `discordReadRoot` | absent | Folder of per-account folders (`<root>/<owner>`); a Discord server uploads files only from its owner's folder, and absent allows any file the Host can read |
| `maxSlackWorkspaces` | 10 | Slack workspaces one account may connect |
| `salesforceMcpServer` | `sobject-all` | Salesforce hosted MCP server a Salesforce connector mounts; the org's administrator must have enabled it |
| `slackClientId` | none | The deployment's Slack application client id, which is public; absent leaves Slack unavailable |
| `slackCallbackPort` | 12751 | Loopback port the Slack application registered as `http://127.0.0.1:<port>/callback` |
| `slackRedirectUrl` | unset | Public HTTPS callback route of this Host, registered on the Slack application; set on a Host the browser reaches over the network |
| `slackDirectMessages` | false | Also request direct-message search and history, which the application must register too |
| `slackVerifyIntervalMs` | 300000 | Time a live Slack token is trusted before Slack is asked again |

Microsoft has five independently enabled providers — Outlook, Outlook Calendar, OneDrive, SharePoint, and Teams — and Microsoft 365, which serves all five services' tools with one consent and, because Teams and SharePoint exist only there, accepts work or school accounts only. The maintained Graph bridge receives a short-lived token from the broker and serves an explicit per-provider tool list. Bridge login and account-management tools never enter the harness catalog. Reads run directly; every served Microsoft write asks for approval by its actual tool identity, including names shortened by the MCP bridge. A completed consent is saved only after Graph account identity and a service read succeed. The row contains account and tenant metadata; refresh tokens stay on the API.

The Node API needs `MICROSOFT_CONNECTOR_CLIENT_ID` and `MICROSOFT_CONNECTOR_CLIENT_SECRET` for one application accepting work and personal accounts, with its web callback registered. SharePoint and Teams use work-only consent. Administrator refusals appear in Settings with the application's per-provider approval link; after approval the user signs in again. Expired or revoked grants require reconnecting.

## Understand the implementation

<details>
<summary>Implementation internals</summary>

The account domain stores metadata and validated skill resources; the credential provider owns secrets. The skill provider filters every lookup by account owner. Connector scopes belong to this plugin and are disposed when their conversation ends; the existing MCP client registers discovered tools in the owning agent's scope. Skill changes invalidate browser slash-menu catalogs through the forwarded registry event. No invariant companion is published because these operations use the storage, identity, credential, skill, and tool registries directly.

The Google connectors spawn the Workspace CLI binary through `GWS_BIN`. This package's postinstall, `scripts/ensure-gws.mjs --optional`, installs that binary from the releases `@googleworkspace/cli` names, so the host triple the package's own installer refuses — Windows on ARM — runs the emulated x64 build instead; both the workspace and the packaged Desktop seed deny the package's build script, and an existing binary is left untouched. Each asset download tries GitHub's browser download route and then its REST asset route, three rounds in all, and the archive must match its published `.sha256`. A postinstall that still fails prints a warning and exits 0, so a GitHub outage cannot fail a workspace install or a Desktop update; the first Google connection then runs the script without `--optional`, one install per Host process, and a failure there fails only that connection.

When `ctx.automations` is present, this package registers a calendar source for calendar-triggered bots. It lists the timed events of an owner's enabled Google Calendar, Outlook Calendar, and Microsoft 365 connectors straight from the Google Calendar API's primary calendar and Microsoft Graph's `calendarView`, with the connector's own access token and no MCP process, bounded by `timeoutMs` per read. Cancelled and all-day events are left out, Graph's `/me` addresses mark the owner's own attendees, and a connector whose read fails is logged and skipped. It also registers the source of WhatsApp messages that wake bots: the linked, enabled numbers of an owner on this Host, and what people sent one of them directly, read from that number's own daemon with `list_messages`, at most five pages of a hundred messages for one check.

</details>

## Model Experience

### Personal skill catalog

#### What the model sees

The [skill loader](../../skill/tool-skill/README.md) publishes enabled, model-invocable personal skills and loads their instruction bodies and resource directory on demand. The provider writes that directory owner-only; a resource whose first bytes are `#!` is written executable, so instructions that run a bundled script by its path work after an install.

#### Token effect

Catalog cost grows with enabled skills. Loaded instructions add their content to the session history.

#### KV Cache effect

Imports, replacement, and enablement changes alter the next catalog observation. Previously logged skill instructions remain part of the conversation history.

### Connector tools

#### What the model sees

The [MCP client](../../mcp/mcp-client/README.md) publish the enabled owner's tools under `mcp__<provider>_<connector-id-prefix>__<tool>` names. Credentials never enter tool schemas or model results.

#### Token effect

Enabled MCP servers add their discovered tool schemas. Calls add their results. This plugin adds no separate system prompt.

#### KV Cache effect

Connecting, disabling, or disconnecting a server changes the next step's tool catalog and can change its reusable request prefix.

## Known Limitations and Deferred Work

- Provider sign-in requires the Aeven API's registered applications and user authorization; compilation does not verify real consent. Microsoft work tenants may require administrator consent and publisher verification.
- Brokered connectors act through the owner's Aeven session: a conversation step that runs while the owner has no live session on this Host leaves Google, Microsoft, GitHub, and Discord tools out of that step.
- Linking a WhatsApp number needs the user's phone, and signing in Telegram needs that deployment's registered Telegram application plus the user's phone, code, and 2FA password. Neither path signs in against a live account in tests; the daemon's sign-in handling is covered with a replaced Telegram client.
- Telegram signs in as the user's own account (a user session, not a bot), so Telegram's API terms apply and automated bulk action can put the account at risk.
- The Workspace bridge exposes the selected Google services. Its available tools can differ from ChatGPT’s app-backed connector.
- Custom stdio servers and generic MCP OAuth discovery are not exposed by these pages.
- Adding a Discord server needs the Aeven Discord application on the Aeven API, with the Message Content and Server Members intents enabled in the Discord Developer Portal and the API's callback URL registered; no test installs against Discord.
- Discord messages arrive only when a conversation reads them; a Gateway listener for incoming messages and mentions is deferred.
- Discord reserves server-wide text search for user accounts, so `search_messages` covers the window it scanned and says so.
- Connecting a Slack workspace needs a Slack application with PKCE enabled and `http://127.0.0.1:<slackCallbackPort>/callback` registered, plus `slackRedirectUrl` on a hosted Host; Slack allows MCP only for marketplace-published or internal applications, and a workspace administrator can refuse the integration, so a first connection may need an administrator. No test connects to Slack.
- Enabling PKCE is one-way on the Slack application, and its refresh tokens expire after 30 days without use, so a workspace left idle has to be connected again.
- Direct-message search and history require `slackDirectMessages` at consent time and must be registered on the application; a workspace connected without them has to be connected again to gain them.
- Imported resources materialized for skill loading remain on disk after the catalog entry is removed.

### Dev Note

No Claude application binaries or proprietary bundled document skills are redistributed.
