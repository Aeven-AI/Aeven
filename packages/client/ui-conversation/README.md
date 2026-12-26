---
description: "Target-neutral conversation assembly and browser shell: event and view registries, per-session bindings, input state, slots, and temporary composer takeovers."
kind: "package-reference"
---

# @aeven/client-ui-conversation

English | [中文](README.zh.md)

## Summary

`ui-conversation` owns target-neutral Conversation assembly and the shared browser shell. It consumes Session Controller `SessionEventLikeEntry` feeds, exposes React-free registries and per-Session bindings through `ctx.uiConversation`, and contributes the `useConversation`, `useInput`, and `inputActions` standard props through `ctx.uiSession`. It also owns the per-session durable image URL cache: `ctx.uiConversation.imageUrl(sessionId, attachment)` resolves one session-authorized browser URL per attachment and revokes it with the Session binding, so every Conversation target shares one `session.attachment` read. Concrete targets such as Chat are separate packages that register their own Definitions, snapshot builders, Views, and renderers.

Its browser shell consumes the centralized Aeven 1024px reading axis, responsive insets, and 30px flat composer surface. A blank Session centers the Hero composer group in the conversation column; an active Session docks that same composer at the bottom without remounting it, and View tabs retain their selections. Above that composer the Hero names the product and greets the reader by the name the authentication gate stated on the page, in Aeven's own time-of-day wording.

## Table of Contents

- [Conversation assembly](#conversation-assembly)
- [Shell and standard props](#shell-and-standard-props)
- [Temporary composer entries](#temporary-composer-entries)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="conversation-assembly"></a>
## Conversation assembly

`UiConversation.events` is the single registry for event Definitions, and `UiConversation.views` is the single registry for target snapshot builders. Both registries reject duplicate keys, preserve registration order, return idempotent disposers, and rebuild existing bindings when their contribution roster changes. `UiConversation.binding(bindingOrSessionId)` returns one identity-stable Conversation binding for the current Session Controller binding. It does not open another event source.

The adapter passes each `SessionEventLikeEntry` directly to the assembler. Its outer `type` distinguishes scalar and packed records, while its inner `event` always exposes `type`, `seq`, `time`, and `data`; Definitions receive that inner `SessionEventLike`. Historical replace and prepend accept both entry variants, while live append accepts only `SessionLiveEventEntry`. A `pack` change swaps live deltas already assembled for their packed rows in the assembler's inputs, each owning Context's matches, and the Location index; Context state, nodes, and view snapshots stay as they are and nothing is published, so a long turn does not keep one input, match, and Location per token. Every Definition uses the same `match` and `update` methods for both event forms, while `start` receives only a standard event and the assembler rejects a packed start. Definitions that do not consume Assistant deltas return `null` for the packed tags. Replacement windows and revision gaps rebuild from the complete loaded window; contiguous append and prepend revisions use incremental assembly without expanding packed members. The assembler owns Context matching, Turn/Step locations, target node materialization, target activity, and stable target sources. `ConversationSnapshot` contains only target-neutral views and active-target facts; Session lifecycle state remains in `SessionSnapshot`.

The assembler hides the events a loaded `session/rewind` discarded, and the message a loaded removal notice replaced: a `user/message` with a `removal` source whose `surfaceOp` replaces it. Either one, arriving live or in an older page, rebuilds the window without them.

A target becomes active when shell selection resolves it or when its source receives a first subscriber. The assembler replaces that target from current Contexts once and keeps it active for later incremental flushes; creating a source does not activate it and unsubscription does not deactivate it.

Target packages declaration-merge their snapshot and Location data maps, then register with `ctx.uiConversation.events.register(...)` and `ctx.uiConversation.views.register(...)`. A target reads its Session-owned source with `ctx.uiConversation.binding(binding).target(targetId)`. Registrations are Cordis effects and their returned disposers remove the contribution from the same registry.

<a id="shell-and-standard-props"></a>
## Shell and standard props

Registered start addresses select keyed `conversation.start` entries while a blank session retains the ordinary composer. Each address owns one page, so `/inspiration` and `/automations` cannot render each other’s content. A claim's `page` names another start address whose entry shows the address, so moving between the two keeps that page mounted.

The package registers the optional-Session `conversation` shell, strict Session header/body entries, the resident navigation band and its utilities, View list, composer chain and bar, input regions, Hero regions, queue dock, draft persistence, and phase calculation. `ctx.uiSession.provide()` materializes the Conversation and input sources from the same Session binding and supplies `inputActions` as a stable standard prop.

View selection is deterministic: a registered persisted selection wins, otherwise registered `chat` wins, otherwise no View renders. It never chooses the first registered View. Shell phase combines Session lifecycle with the active-target set; no target-specific snapshot is read by the shell. The conversation column covers the transcript with a spinner until the selected Session view has painted; the session header and composer stay uncovered and stay in place, including while `conversation.session` remounts under that overlay. That overlay stays off while `#avn-preloader` is present without `.screen-hidden`.

The shell reads the persisted View preference before rendering when a Session first binds or a cached Session becomes current, activates the registered preferred View or Chat fallback, and activates later tab or focus selections before committing them to the store. The navigation band — its bar, background, and right-aligned utilities — is resident rather than Session-owned, so it is there from the cold start; only the Session header's own content appears once a Session exists, and it then remains visible through the blank Hero and active conversation. A blank Session still omits the `conversation.view` slot, so no unselected target is activated.

The resident composer survives no-Session and Session transitions. The no-Session state keeps the same composer surface mounted but inert while the Workspace picker connects a blank Session. The surface is a shell-owned Lexical editor: reference chips are atomic decorator nodes carrying the owner's serialization identity (submission expands them through the owner codec), claimed slash commands stay styled leading text, folder text references carry the folder glyph as an icon prefix, and the draft's clipboard projection is mirrored into the per-Session Conversation store. Queue operations address exact queue occurrences through the scoped `ctx.conversation` service; queue previews render sent text through the shared inline reference projection from `ui-primitives` (wire session forms fold to their label) and show local image previews or durable image parts as thumbnails, while an edit exposes the literal sent text. Durable thumbnails resolve through the session image URL cache. Busy Enter behavior is stored in the Host-backed `ui-conversation` settings namespace. A message a link left in `sessionStorage` (moved there from `#q=` by `avn-client-web`'s boot) becomes the draft and is sent once the session list reports the selected Session blank; it stays stored while the selected Session has history.

Composer Options opens the image and video model pickers beside their rows, using the same selectors as `/image-model` and `/video-model`.

The attach menu's Photos opens a field for pictures and clips: the photo library on a phone, the file window limited to them on a computer. The attach menu's Camera opens the device in a popup: an icon capsule over the viewfinder switches between a still and a clip, the shutter waits three seconds by default for a still (the timer disc beside it turns that count off, and a second press ends it), and a clip records the stream itself — sound included — into one WebM file that the reader replays before `Use` hands it to the file intake. Neither capture reaches the draft on its own: the popup stays open with `Retake` and `Use` for both. The stream belongs to the popup and stops with it, including when it flips to the other camera; a refused microphone costs the sound, not the camera. File uploads and removal use the page's authenticated Host transport, including account renewal; browser account cookies authorize reads only. Uploading files show a spinner until the Host stages them.

Default sends commit optimistically: Enter clears the draft, occurrence table, and undo history in the same transaction, keeps the composer in `plain`, and runs the send as a detached attempt, so typing and further sends continue during the flight. `sendSession` registers a Session submission echo (`session.beginSubmission`) with the delivery mode before serializing; Session derives the placement from that mode and its current running state, so idle sends use the transcript, busy Queue sends use QueueDock, and busy Steer sends use the pending-steering surface. Plain Enter follows the busy-Enter preference even before the running bit arrives, because the Host resolves the delivery window: a steer with no live turn starts an ordinary one. It then yields one paint and encodes images through the browser's native `FileReader` data-URL path. Concurrent failures are restored together in submission order until the user edits the restored content; command submissions keep the frozen `submitting` phase. Detached attempts retain their image ids through admission and Session scope disposal. When an echo retires as observed, the durable image cache exposes its preview immediately, fetches the admitted attachment, replaces the preview with the canonical URL, and revokes each URL after its use ends. Direct subagent continuations skip local echoes because their transport does not preserve the browser request id.

While a normal composer is running, its primary pointer action remains Stop when the draft is empty or input is unavailable. Actionable text or attachments switch the same seat to Send; clearing or successfully submitting the draft restores Stop. Send and plain Enter deliver through the busy-Enter setting's Queue or Steer action, and the Cmd/Ctrl chord uses the other one ([decision](../../../.agents/notes/implemented/bug-fix/2026-11-19-pointer-send-follows-busy-enter.md)). Continuable subagents keep separate Send and Stop actions ([decision](../../../.agents/notes/implemented/bug-fix/2026-08-20-running-draft-primary-send.md)).

After a completed turn the empty composer shows the `nextPrompt` projection of [`session-next-prompt`](../../session/session-next-prompt/README.md) in place of its placeholder. Tab, the right arrow, or a press on it while the draft has focus fills it in; without focus a press only focuses the draft. Nothing is sent. It hides while the draft holds anything, a turn runs, or the account has turned suggestions off in Settings › Appearance, under Advanced. After a send on a screen with a coarse pointer the composer gives the focus back, so the on-screen keyboard leaves; with a fine pointer it keeps the focus. A draft that lost the focus to such a send counts as focused for the next press on the suggestion, until it is focused again: one press fills in the suggestion that answers that send's reply.

On a phone, Æven's reply plays light taps as its text streams into the chat on screen, at most one per 90 ms, while Settings › Appearance's **Vibration** switch is on, as it is until the reader turns it off on that device. The mobile app plays the system's selection haptic through its `haptics` capability. Android browsers pulse through the Vibration API. WebKit on iPhone has no Vibration API, so a tap toggles a hidden `<input type="checkbox" switch>`, which plays the system's selection haptic. Devices with none of these routes show no row ([decision](../../../.agents/notes/implemented/feature/2026-12-10-reply-haptics.md)).

<a id="temporary-composer-entries"></a>

`ConversationRoot` publishes the composer seat's measured height as `--avn-composer-seat-height`. While the height moves, as in a fold of the to-dos, only the layer above the composer takes it; the root, whose value restyles the whole transcript, takes it once the seat has kept one height for 120 ms ([decision](../../../.agents/notes/implemented/bug-fix/2026-12-25-a-moving-composer-height-reaches-the-root-once-it-rests.md)).

## Temporary composer entries

`conversation.composer` is a generic chain. Its complete owner currency is:

```ts type-equiv
/** Owner values used to elect a composer takeover. */
interface ComposerChainProps {
  /** Current Session identity used by temporary business-owned entries. */
  sessionId: SessionId | undefined
  /** Current Session lifecycle state, absent without a selected Session. */
  session: SessionSnapshot | undefined
  /** Effective business-owned interaction awaiting the user in this Session. */
  pendingInteraction: SessionPendingInteraction | undefined
}
```

A business package may install one entry only while a Remote waterfall request is pending:

```tsx
import type { ComposerChainProps } from '@aeven/client-ui-conversation/client'
import type { ChainSelect, PropsRuntime } from '@aeven/client-ui-slots'
import type { SessionId } from '@aeven/session/types'

interface Request {
  readonly sessionId: SessionId
}

type RequestComposerProps =
  PropsRuntime<'conversation.composer'> & { matched: Request }

const select: ChainSelect<ComposerChainProps, Request> = owner =>
  owner.sessionId === request.sessionId ? request : null

const dispose = ctx.slots.register(
  { name: 'conversation.composer', select },
  RequestComposer,
)

try {
  return await request.result
} finally {
  dispose()
}
```

The selector must be a pure function of the owner currency. Its non-null return is delivered to the component as `matched`; `PropsRuntime<'conversation.composer'>` supplies the standard Session and global props. Chain order remains ascending `priority`, then registration order, and the first non-null selector wins. The shell keeps the default composer mounted beneath a takeover. Request state, listeners, response encoding, and any request-specific child slots belong to the business package; they are not carried by `SessionSnapshot` or declared by this core package.

<a id="model-experience"></a>
## Model Experience

None, as this package renders browser state and sends user-admitted inputs through Session Controller APIs without constructing model requests.

#### KV Cache effect

None; Conversation assembly and browser input state do not alter provider-side prompt caching.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Only registered targets can render** — the shell deliberately has no implicit fallback target beyond the registered `chat` preference.
- **A clip arrives as facts, not as pictures** — `@aeven/document-extract-video` claims the video formats so the file intake accepts a recording, and stores one sentence with the clip's duration, frame size, codec, container and size. Nothing watches the frames or transcribes the sound, so the model knows a clip exists and what it is, not what it shows.


<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>

**Runtime invariant:** No companion is published. Conversation Definitions, target builders, and Views are already validated by their owning registries and the Slot ledger.
