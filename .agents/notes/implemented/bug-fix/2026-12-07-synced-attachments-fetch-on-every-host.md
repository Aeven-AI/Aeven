# Agent Note: a synced conversation's attachments reach every device that reads them

Status: implemented

English | [中文](2026-12-07-synced-attachments-fetch-on-every-host.zh.md)

## Problem

On 2026-12-07 a synced conversation continued on a desktop failed every turn with `Attachment object is missing.` A turn that ran on Aeven Cloud on 2026-12-02 had produced a PDF and a page preview; the desktop held the log but not the objects. Each model request projects the logged file into its stored text (`ctx.llm` reads `attachments.readFileText`), the read failed within 15 ms, and the conversation could not take another turn. The objects were on the account's relay: another desktop of the account downloaded all four that morning.

`attachment-local` raises `attachment/missing` when a read finds no object, but the only listener was in `@aeven/hosted-app`, added on 2026-11-06 for hosted videos. A desktop Host never fetched a missing object at read time; it depended on the import pass downloading every cited object, and that download is not durable: an object the index names only after its events arrive waits in an in-memory set that a restart drops, a download that fails after the events were appended is never tried again, and its failure aborted the downloads of the batch's other objects. On the publishing side, a failed upload was tried again only when a later batch cited the same object.

The same gap appeared in other readers: the original of an attached file, whose path the model receives, was never fetched; Created thumbnails and search text read stored copies by host path, and search kept an empty text for a copy not yet on the device, so its content never became searchable; and `readFetchedAttachment` searched every synced account of a Host when no account was named.

## Decision

`@aeven/session-sync`, the provider that owns `fetchAttachment`, listens to `attachment/missing` on every Host that mounts it. It fetches from the sync of the running turn's account (`ctx.agents.currentInitiator()`), otherwise of the signed-in account (`ctx.identityUsers.actingUser()`), and delegates when neither names an account or the fetch fails. `fetchAttachment` requires the account, so no read searches every account of a Host. The listener in `@aeven/hosted-app` and the `readFetchedAttachment` wrapper are removed: page routes, films, and turns all reach the same listener through the store.

An attachment no device has published is asked for in the `attachmentRequests` map of the account's `sessions/index` document. A device that holds the object and stores a conversation or waiting inbox input of that account citing it publishes it and removes the request, as the request arrives or when the device next starts; the citation check keeps a Host's shared store from publishing another account's object. A request no device answers is dropped `attachmentRequestTtlMs` after the last read that asked (30 days by default). One failed download no longer stops an import's other downloads.

`AttachmentStore.retrieveObject` makes the store hold an object without reading it. The model request starts it for each attached file whose original path it names, without waiting, so a tool that opens the path later in the turn finds the file; `/api/attachment-file`, Created thumbnails, and search text use it too. Search records a Session indexed while a copy is still arriving as incomplete, so the next round indexes it again.

## Alternatives considered

**Prefetch every cited object when a device claims a conversation** — still misses objects a read outside a turn needs, and duplicates the read-time fetch.

**Persist the awaited-attachment set** — repairs one cause of a missed download, not a failed download or a failed upload.

**Retry a failed upload on a timer** — a restart loses the timer, and an object whose upload never started is not covered; a request in the synced index survives restarts on both devices.

**Replace an unreadable attachment with a note in the model request** — would let the turn run, but the request would then depend on store state the session log does not record.

## Consequences

A read inside a turn waits up to `attachmentWaitMs` (30 s by default) for an object no device has published yet, instead of failing at once. A read for another account, or with no account named, still fails with `ATTACHMENT_NOT_FOUND` without waiting. Answering a request reads the stored logs of the account until it finds the citation, a cost paid only when an object is missing everywhere but on one device. Devices on older builds neither ask nor answer; an object only such a device holds arrives once it updates. Specs: `tests/loader-composition.spec.ts` (two Loader-composed Hosts, reads through a turn, another account's turn, and a page), the request, restart, citation, expiry, and partial-import specs in `tests/session-sync.spec.ts`, `retrieveObject` in `attachment-local`, the request's original retrieval in `@aeven/llm`, and stored-copy search in `@aeven/host-artifacts`.
