---
description: "Host and Client session control: create, resume, prompt, follow history, and project live session state."
kind: "package-reference"
---
# Session Controller

English | [中文](README.zh.md)

## Summary

`@aeven/api-session-controller` owns the Host `ctx.sessionController` service and the generated Client `session`, `skills`, and `fileReferences` Remote namespaces. It serves Session lifecycle and history, the Host-generation model catalog, workspace-path opening, user-invocable skill discovery, and the adapter for Agent-scoped file references. Use it through API Gateway when a Client needs operations addressed by a Session.

## Table of Contents

- [Use this package](#use-this-package)
- [Configuration](#configuration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

History pages and follow opening snapshots carry a discriminated `SessionHistoryRecord`. Both variants use `{ type, event }`: `type: 'event'` carries one raw `SessionWireEvent`, while `type: 'chunks'` carries one lossless `ChunkRowEvent` for consecutive same-block `assistant/chunk` deltas. Both inner values expose `type`, `seq`, `time`, and `data`, so the Client retains each accepted record as one `SessionEventLikeEntry` without record-by-record conversion. A packed event's `seq` and `time` identify its first member, and `data` retains the fragment and timestamp-gap arrays. Live follow frames remain individual `event` records. Tool arguments, result content, failures, and `tool/result.data.meta` pass through unchanged; the controller does not resolve a Tool definition, run a presenter, or attach UI data.

Each endpoint states its activation policy. List, search, attachment, history pages, log following, skill discovery, and workspace-path opening can inspect persistence without activating an Agent; `canOpenWorkspacePath()` reports native-opening availability without addressing a Session. Queue mutation and cancellation require live state; model, rename, prompt, goal, command, and file-reference operations may resolve or resume an ordinary Session. Create and fork are the only operations that create a new Agent directly. Create resuming a Session another workspace already files leaves it there. A fork of a shared project's chat belongs to the caller and joins the caller's own workspace linked to the project; it copies the log from its first event, so a member who does not read the chat's earlier history gets `session/fork-unavailable`. Delete stops a running turn and the Session's live subagents, then erases the subagents' conversations and the Session through `sessionPersistence.erase`; it refuses a subagent's own conversation, and every device's controller relays `session-persistence/erased` as `api-session/removed`. Move writes the log into a new Session in the target Workspace and erases the source with `replacedBy` naming it, which removes the source from every device of the account and keeps what the new Session uses. The skill catalog instead uses a live Agent when present or the recorded preset's standing scope when cold, so listing never starts an Agent.

`list()` rows carry partial projection hints. They omit `imageLimits` and `fileIntake`, whose values come from Host configuration and repeat for every Session; the history snapshot that opens a Session carries both. A request that names `projections` receives only those keys and `sessionListMetadata` in each row; a request that names `sessions` lists only those Sessions. The Web client draws its rows from one request for `title`, `schedule`, `subagentTiming`, and `tokenUsage`, the keys its rows read, and reads the complete hints only of the Sessions it opens, with requests naming them. That request names `title` and `schedule` as `rootProjections`, the keys a row of a Session other than a subagent's draws, so only a subagent's row carries the other two. A complete list carries `revision`, a digest of its rows; a request whose `unlessRevision` equals the digest of the rows it would return is answered `unchanged` with no rows. The Web client sends it on the read that follows a reconnect, which on a page load follows the first read at once. A projection value pushed for a listed Session, as a running Session pushes one per committed event, replaces that Session's row only; order and lineage are rebuilt when anything else in the list changes.

A Session created in a workspace linked to a shared project (`workspace/shared-project`) records the project in its header unless the create request sets `private`; creating a shared one needs the caller to be a member of the project. Every command reaches a Session through `IdentityUsers.mayReach`: every member of its project reads and drives it (prompts, edits, model and queue changes, cancel, fork, move, and every Remote method that takes an Agent), and delete, trash, restore, removing another person's message, and the history setting take the project's owner or an admin (`IdentityUsers.mayManage`). Anyone else gets `session/not-found`. `follow` checks the caller's reach again before each event it sends, so a member taken out of the project reads nothing written after and the stream ends with `session/not-found`. `api-session/removed` cannot reach an account that no longer reaches the Session, and a member who joins gets no `api-session/added` for the project's earlier chats, so each `workspace/sharing` account is relayed as `api-session/reach`, which the gateway delivers to that account only. When an announced account is no longer a member, the Host drops the messages it queued in the project's chats running here and stops a turn it started, keeping the other members' queued messages; a step also takes no queued message whose sender is no longer a member, so nothing runs on a former member's account. A prompt, a removal and a history change check the caller's reach or role again once their waits end, so access taken away meanwhile refuses them.

`move` with `shared: true` moves a chat into a workspace linked to a shared project and records that project in the copy's header; it refuses with `not-shared` when the workspace is linked to none. A chat that already belongs to a project moves nowhere (`shared-chat`), and `list()` marks such a chat `shared` so a Client can leave its move out. A `create` that names an id another device published, which this device has not stored yet, answers `session/conflict` with the published chat's cwd instead of writing a second log under that id. A `create` that names an id a move replaced, as an old address or a notification from before the move does, creates nothing and answers with the chat that holds the log, naming the requested id in `movedFrom`; one that names a deleted chat's id answers `session/not-found`, since account sync never lists an erased id on the account's other devices.

A user message sent through this API records the signed-in account that sent it as the source's `sender`, with the display name and picture that `IdentityUsers.profileOf` gives when the account has none of its own, so every member's Chat can name who wrote it.

In a shared project's chat only a message's author edits it (`session/edit-unavailable` otherwise), and every member's Clients receive the turn's approvals and questions, where the first answer wins, except an approval to act through the turn member's own connected account, which goes only to that member (`Session.actor`). `removeMessage` lets the project's owner or an admin remove a person's message: after a running turn ends, a `user/message` with a `removal` source naming the remover replaces it on the surface. `access` tells the caller whether it may `write` a Session or also `manage` it.

A shared project's chat is a group chat: members write to each other, and Æven answers only a message that calls it with `@aeven`, `@Æven` or `@æven` as a word of its own (`callsAeven`). Such a message queues or steers as any prompt, except that only the member who started a running turn steers it: another member's call, sent as a steer or steered from the queue, waits for a turn of its own, so each call's answer ends a turn (`joinsRunningTurn`). Any other message is logged at once as a log-only `group/message`, so every member sees it while a turn runs without changing that turn. A step that takes a member's call first takes the members' messages model history lacks, as copies with a `group` source and notes that they are context, not requests (`groupCopies`, `withSenderNotes`). `edit` of a `group/message` logs a `group/edit` and reruns nothing; `removeMessage` of one logs a `group/delete` and may come from its author as well as the owner or an admin; either replaces a copy already in model history once no turn runs. The list metadata counts a `group/message` as a prompt, so a chat holding only members' messages is not blank. On a desktop, a call to Æven in a shared project's chat whose selected route this desktop publishes (`ctx.sessionHandoff.publishesRoute`), such as the member's Claude subscription, runs on this desktop instead of going to the chat's always-on home; while another device runs a turn of the chat it is forwarded with `here` and waits on this desktop. The turn runs under the read-limited sandbox of a shared project's chat.

Content search on a Host that limits sessions to their owner asks the search provider for the caller's sessions only (an `owner` filter), so other accounts' matches cannot crowd a caller's results out of a page; every hit is still authorized. For a member who joined a shared project's chat after it began, while the chat hides its earlier history, a hit is moved to the best match from their join on; where that part starts is read from a stored chat's log once per log revision. Directoryless synced chats use the session runner lease to continue on the device receiving input; a missing local folder does not pin them to the previous writer. A chat whose latest turn ran on an always-on device such as Aeven Cloud is the exception: a turn-starting input typed elsewhere is forwarded to that device with this device's session credentials, so it runs with the sender's model access. Account sync names the member who sent an input forwarded in a shared project's chat, and this Host applies it as that member; a project chat is released here for each member signed in. `goal` and `command` are the only client entries for goal changes and slash-command lines, so they work on a synced Session that is a read-only copy on this device: pausing, completing, and clearing a goal claim the Session and write here, or travel to the device that runs a turn of it, as a model selection does; creating, editing, and resuming a goal and running a command line can start turns, so they go where a prompt goes, to the Session's home device first. Each receipt says whether this device applied the input or forwarded it; an applied goal change answers the goal's new revision, and a forwarded command reports no execution, and its logged `command/run` and `command/done` events render the outcome. `placement` lists the desktops a synced conversation can go to, each with its presence and whether it is the conversation's home: on an always-on Host every desktop of the account, on a desktop this desktop first (`self`) and then the other desktops. `continueOn` moves an idle conversation to this device (`here`) or to one listed desktop that is online (`desktop` with its `device`), refuses an offline desktop with `gateway/bad-request`, and rejects with `session/agent-busy` while a turn runs. A prompt typed here in a conversation whose model only the account's desktops serve, such as Claude Code, is refused with `session/desktop-away`, naming the desktop that last served it, while none that serves it is on. When the desktop running a turn this Host showed stops confirming it mid-turn, the clients get an `api-session/input-failed` notice with reason `desktop-away` and that desktop's name.

Plugins on the Host read and change a live Agent's model selection through two in-process methods with no client entry: `modelSelectionOf(agent)` returns the selection its next request uses, and `selectReasoningEffort(agent, effort)` installs an effort the current model offers on the same provider and model. The effort is recorded as a `model/selection` event like a picked one, but it is not saved as this device's default for new conversations; `/megacook` uses it.

The authenticated `/api/file` route serves absolute paths through the composed filesystem provider. Each file response carries the file's version as its `ETag` with `Cache-Control: private, no-cache`, so a browser re-displaying an unchanged image gets an empty 304 after one `stat`, and every load still passes authentication. For extensionless raster files, including durable attachment objects, it identifies PNG, JPEG, WebP, and GIF bytes so a Markdown image can reference the stored path directly. `pathReads: false` leaves the route unregistered, for a Host serving several accounts whose readers must reach files only through a Session of their own. `/api/attachment-file` serves a stored original only when the Session log cites it: as a file content block, or as a non-image file reference a tool result records in its metadata, such as the film `show_motion` stores. Stored originals are addressed by their content digest, so `/api/attachment-file` and `/api/attachment-image` answer `Cache-Control: private, max-age=31536000, immutable` and a browser reads each copy once.

`GET /api/attachment-file` serves a stored copy the Session log cites as a file, as an image (a produced image's copy, which a tool result shares as an image, or the copy `reply-images/stored` records of a local image a reply shows), or only by id in a tool result's produced files, whose name and media type then come from the produced path. One pass over the loaded log answers every picture of a chat, and later events are read alone. The body streams from the attachment store and a `Range` request reads only its own bytes, so a player seeks through a large video without the Host loading it; a copy this device lacks is fetched from the account first. `openWorkspacePath` refuses with `session/open-unavailable` while `canOpenWorkspacePath()` reports false, so a Host without a desktop never runs a native opener for a caller. When the native opener fails and nothing exists at the path, it refuses with `session/path-missing` and the path, such as a file another device of the account wrote; any other failure is `gateway/internal` with the opener's stderr, not the `Command failed:` line that names its argv. `workspacePathApplications` saves the default application of each listed file's extension in the `default_applications` storage domain, where `storageDomain` is composed, and the index page carries the saved set as the `__AVN_DEFAULT_APPLICATIONS__` global on a Host that opens files on a desktop, so a file's open button shows its application before the desktop answers.

The Client adapter exposes `SessionEventStream`, a Gateway `RemoteJournalStream` bound to one ordinary or direct-subagent address. It opens follow before the initial page and at the same time reads the opening window through the unary `opening` Remote, which answers what a follow generation's snapshot carries and activates a stored Session the same way; the window that arrives first is published, so opening a conversation does not wait for the stream carrier. A Host without `opening` leaves opening to the follow snapshot. `sessions.expectOpen(id)` starts that read before the Session is selected: Workspace navigation calls it at startup for the Session the page address names, while the lists that selection waits for are still loading, and the Session's first open uses the answer; selecting another Session first discards it. It publishes only contiguous `replace`, `prepend`, and `append` changes, and repairs reconnect or sequence gaps through a tail page. When an `assistant/message` ends a step and 512 or more live `assistant/chunk` entries have gathered since the last packing, the window packs every run of them into the rows a history page carries and publishes a `pack` change that names the new rows; the window stands for the same events, and a consumer swaps the members it holds for their row. Backwards paging has two verbs: `loadOlder()` pulls one 50-message page, and `loadThrough(seq)` — the turn-jump loader — installs one 200-message window anchored on the target seq in a single round trip however far back that is, lowering a shared target when a repeated call joins the pass in flight, stopping once the installed window already covers that target, and reporting busy through the same `loadingOlder` snapshot bit. Ordinary records cover `[event.seq, event.seq]`; packed rows cover `[event.seq, event.seq + memberCount - 1]`. A business, persistence, or unresolved continuity failure terminates the stream, while only physical carrier loss selects automatic resumption. When the stream of an open Session ends with `session/not-found`, the Session keeps the window it read and reads as `removed` instead of `openState: 'error'`; once the Host lists it again it follows it again. On `api-session/reach` the Client reads the list again, removes the Sessions it no longer lists and restores the ones it lists again. `SessionControlStream` is a Gateway `RemoteSnapshotStream`; every generation opens with a complete process-local baseline, so reconnect replaces queue, jobs, and projection state instead of treating transient values as durable events.

The Session object also carries local submission echoes: `session.beginSubmission` inserts one into `SessionSnapshot.pendingSubmissions` synchronously, before the caller serializes and prompts, so a conversation UI can show the message on the submit click's own frame. Session derives each echo's `transcript`, `queued`, or `steering` placement from its current running state and the requested delivery mode, then retains that placement while serialization is in flight. The prompt's `requestId` is the correlation identity: the Host echoes it as the durable user source's `rpcId`, and queue occurrences project it as `SessionQueuedItem.rpcId`. A prompt account sync submits a second time, because the turn that first answered it never reached the account history, carries `resent: true` on that source and as `SessionQueuedItem.resent`; only a forwarded input sets it. An echo retires one animation frame after its durable event or queue occurrence is observed (the delay keeps it renderable until the replacement is ready), immediately when its identified prompt fails or is abandoned, and as failed on disposal; each retirement fires the registered `onRetire` callback exactly once. Echoes are Client memory only; reload and reconnect rebuild the conversation from durable events alone.

Prompt retries use the request identity in the first committed inbox insertion, including after the message is claimed or removed. Admission checks again after asynchronous attachment preparation, so concurrent retries accept one input. Acceptance acknowledges insertion, not execution or completion.

-----

<a id="configuration"></a>
## Configuration

| Field | Default | Meaning |
|---|---:|---|
| `coldBlankProbeMaxBytes` | `1,024` | Maximum physical size of a cold Session artifact eligible for blankness verification; `0` disables probes |
| `nativeOpen` | platform-detected | Whether Session workspace paths can be handed to a native desktop opener; when false, `openWorkspacePath` refuses every request |
| `pathReads` | `true` | Whether the `/api/file` route registers |

`modelCatalog()` builds from the live LLM registry on every call, so a route whose model list grew since startup — a `catalogRefresh` that landed after mount, for instance — is reflected without a restart. Providers, and the models inside each provider, are ordered by the label the browser shows, with the model id as a tie-break so entries sharing a name keep a stable order between calls. Comparison is numeric-aware, so `GLM 5.2` precedes `GLM 5.3` precedes `GLM 5.10`. Provider failures keep registry order: that list is the diagnostic channel, not the list a person scans. Ordering lives here rather than in the route's own catalog, which stays in configuration order for everything that dispatches.

The generated [configuration catalog](../../../docs/config-catalog.md#aevenapi-session-controller) is the exhaustive source for accepted fields and their JSDoc.

-----

<a id="model-experience"></a>
## Model Experience

### Member sender row

#### What the model sees

In a shared project's Session, a hidden context row before each user message tells the model which member sent it. Other Sessions get no such row; the Agent commands this package invokes own every other model-visible effect, including the profile name recorded on an accepted user message.

##### Named member

```markdown
The next message is from "<name>", a member of this shared project.
```

##### Member without a known name

```markdown
The next message is from another member of this shared project.
```

#### Token effect

One short row per user message in a shared project's Session, kept for as long as the message stays in the request.

#### KV Cache effect

The row is derived from each message's logged `sender` in the request step, so earlier rows stay byte-identical across requests and the prefix cache holds; Sessions outside a shared project are unchanged.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- `list()` serves cold rows from the durable projection cache, and refolds at most 20 rows per call from their logs: title-less rows, and blank rows whose account catalog history is longer than the cached row. A home whose cache is wholly unreadable — an older build facing records a newer one wrote — therefore recovers a slice of its titles per listing rather than all at once, though each refold writes its row back, so repeated listings converge.
- Control baselines represent process-local state and therefore cannot reconstruct jobs after a Host restart.
- A failed follow resumption remains visible to the caller instead of retrying indefinitely.
- File-reference completion uses the shared Agent lookup and can resume a cold Session; the `skills/list` catalog is the non-activating alternative for skill metadata.


<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>

**Runtime invariant:** No companion is published. Every page and frame is checked against the addressed durable Session.
