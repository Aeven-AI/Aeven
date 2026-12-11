---
description: "Send a copy of a workspace folder to another person: the projectOffer Remote encrypts the copy on this device, offers it through the Aeven API, and lists the account's notifications."
kind: "package-reference"
---

# @aeven/host-project-offer

English | [中文](README.zh.md)

## Summary

`@aeven/host-project-offer` sends a copy of one of the signed-in user's folder workspaces to an email address, and lets the person it is addressed to accept or decline it. The Host encrypts the folder on this device with a random content key and uploads only ciphertext to the Aeven API's `/api/offers` routes with the user's own `AEVEN_TOKEN`. The content key is kept in the sender's synced document `project-offer/keys`, and is sealed to the recipient's public key as soon as the recipient has one: at once when the recipient already uses Æven, otherwise by whichever of the sender's devices is on after the recipient signs up. Each account's X25519 key pair is derived from its account key, so every device of an account has the same pair, with or without a passkey. Accepting downloads and decrypts the copy into a new folder under the Aeven folder's `Projects` folder and registers it as a workspace. The same Remote lists the account's notifications: offers it received, and the answers to offers it sent.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

The `avn-web-app` bundle mounts it with `apiUrl` from `AEVEN_API_URL`. It needs `credentials`, `identityUsers`, `workspaceRegistry`, and `sync`; `aevenFolder` is read when present, and accepting a copy is refused as `unavailable` without it.

### Configuration

| Field | Default | Effect |
| --- | --- | --- |
| `apiUrl` | required | Aeven API origin that stores offers; HTTPS, or HTTP on loopback. |
| `appUrl` | required | Address the offer mail links to; the API must list its origin in `offers.linkOrigins`. |
| `credentialRef` | `AEVEN_TOKEN` | Credential holding each user's Aeven access token. |
| `timeoutMs` | `60000` | Budget for one API call that carries no blob. |
| `blobTimeoutMs` | `600000` | Budget for one blob upload or download. |
| `excludes` | `.git`, `node_modules`, `.venv`, build caches, and similar | File and folder names a copy leaves out wherever they appear. |
| `chunkBytes` | `33554432` | Largest plaintext chunk of one blob; with its encryption overhead it must fit the API's `offers.maxBlobBytes`. |
| `maxBytes` | `2147483648` | Largest project a copy carries; at most the API's `offers.maxBundleBytes`. |
| `folder` | `Projects` | Folder under the recipient's Aeven folder that accepted copies are placed in. |
| `scratchPath` | `<avn home>/project-offer/scratch` | Folder the encrypted blobs are written to while a copy is sent. |

### Remote methods

| Method | Request | Value |
| --- | --- | --- |
| `sendCopy` | `{ workspaceId, email }` | `{ offerId, mailed }`; `mailed` is false when the API did not send the mail |
| `notifications` | none | `{ items, unread }`: each item has `id`, `kind` (`offer`, `accepted`, `declined`), `at`, `read`, `from`, `title`, `offerId` |
| `markRead` | `{ ids }` | The notifications after marking |
| `accept` | `{ offerId }` | `{ workspaceId }` of the new workspace |
| `decline` | `{ offerId }` | `{ declined: true }` |

Every method answers `{ ok: true, value }` or `{ ok: false, error: { code } }`, where `code` is `signed-out`, `locked`, `workspace-not-found`, `invalid-email`, `too-large`, `limit`, `offer-not-found`, `waiting-for-sender`, or `unavailable`. `locked` means this device cannot read the account key yet; `waiting-for-sender` means no device of the sender has sealed the content key to the recipient yet.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

### The bundle

The folder is walked without following links and without the `excludes` names. Every file is cut into chunks of at most `chunkBytes`; each chunk is sealed with AES-256-GCM under the content key and named by the SHA-256 of its ciphertext, so the API can check an upload without reading it. The manifest lists each file's path, size, executable bit, and chunk names, and is itself sealed as one more blob. A path that leaves the folder or holds a segment no system accepts is refused on both sides; the recipient writes each file with exclusive creation into a folder that did not exist.

### Apps in the folder

An `.env` (or `.env.<name>`) that holds an `VITE_AEVEN_` line belongs to an app on Æven's cloud backend. The copy carries that file without those lines, so the copied app never reaches the sender's database. When its `VITE_AEVEN_DB_KEY` names a database of the sender's, the Aeven API's `/api/app-databases/copies/<reference>` route answers the database's structure without rows and the names of its functions and secrets, and the copy carries them as `.aeven/copy/structure.sql` and `.aeven/copy/app.json` in the app's folder ([`src/app-copy.ts`](src/app-copy.ts)). The functions' bundles already sit in the folder under `.aeven/functions/`. The recipient's Æven sets the copy up from these files as the web-apps skill's `database/backend.md` says: a new database, the structure, the functions, and the secrets the recipient gives. A reference of another account's database gets no copy files, and while the API cannot answer for app databases the send fails as `unavailable`.

### Keys

The account's key pair comes from `ctx.sync.secret(owner, 'project-offer/x25519')`, which is readable on every device that holds the account key. The content key is sealed with an X25519 sealed box labelled `aeven-offer/content-key`, so a box sealed for another purpose never opens as an offer key. Reading notifications publishes the account's public key when the API lacks it and seals the account's own pending offers to recipients who published a key since; a seal the API refuses because the recipient's key changed is tried again on the next read.

### Source map

| File | Role |
| --- | --- |
| [`src/index.ts`](src/index.ts) | `ProjectOfferService`: config, the `projectOffer` Remote, keys and sealing |
| [`src/bundle.ts`](src/bundle.ts) | Builds the encrypted bundle from a folder, with replaced and added files, and imports one into a new folder |
| [`src/app-copy.ts`](src/app-copy.ts) | Finds an app's database reference in its `.env`, strips the database lines, and names the copy files |
| [`src/api.ts`](src/api.ts) | `/api/offers`, `/api/account-key`, `/api/notifications`, and `/api/app-databases/copies` client and the mapping of API refusals to failure codes |
| [`src/types.ts`](src/types.ts) | Remote request, value, and failure types |
| — | No runtime invariant companion is published; offers live only on the Aeven API, so the Host holds no second observation to check. |

</details>

-----

<a id="model-experience"></a>
## Model Experience

None, as sending and accepting a copy never touch a Session log, so no request the model receives changes.

#### KV Cache effect

None; offers touch no request content.

## Known Limitations and Deferred Work

- **Copy only**: transferring a project and working on it together are planned in the [project sharing note](../../../.agents/notes/proposed/feature/2026-12-11-give-copy-and-share-projects.md).
- **Folder and app structure only**: the copy carries the workspace folder and each app's database structure and function list; the workspace's conversations, the published copy, the database's rows and uploads, and secret values never move.
- **No push notification**: a new offer shows in Notifications the next time the list is read.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
