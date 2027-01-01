---
description: "Report and block in the iPhone and iPad app: the report dialog, the block confirmation, the Report buttons of a conversation, and the blocked people in Settings."
kind: "package-reference"
---

# @aeven/client-ui-safety

English | [中文](README.zh.md)

## Summary

A reader of the iPhone and iPad app can report a reply, a picture, a person or another member's message, and block a person. This package owns both dialogs, the calls behind them and the list of blocked people. It does nothing in any other client: `apply()` returns at once unless `clientApp()` of `@aeven/client-store` answers `ios` and an account is signed in, and only the mobile app's roster lists it.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## Use this package

| What | Where the action sits |
|---|---|
| A reply of Æven | `Report` in the reply's action row, after Share |
| Another member's message in a shared chat | `Report` in that message's action row; never on the reader's own message |
| A generated picture, clip or film | `Report` in the corner of its frame in the chat, and in the full-screen viewer of the chat and of the Created page |
| A member of a shared chat or workspace | `Report` and `Block` in the ⋯ menu of their row in the members dialog |
| The sender of a received invitation or offer | `Report` and `Block` in the ⋯ menu of its notification and of the invitation dialog |
| The people the account blocked | `Blocked people` in Settings, General, the last row before Advanced |

A report asks for a reason, takes an optional note, and ends with a confirmation. It goes to `POST /api/reports` with the ids that find the content, the reported text, and the reported picture when it can be read and is at most 20 MiB; otherwise the report goes without the picture. A clip is reported with its still.

Blocking asks first. The blocked person's messages then disappear from shared chats, and the Aeven API stops their invitations, offers, mentions and notifications.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

`SafetyDesk` (`src/client/desk.ts`) holds the dialog on show, the blocked people and the calls. The plugin publishes its actions through `publishSafetyActions()` of `@aeven/client-ui-primitives`; the packages that draw pictures, members, invitations and messages read them with `useSafetyActions()`, which answers undefined where nothing is published, and then draw what they draw without this package. The two conversation actions and the Settings row are slot registrations.

The list lives on the account. It is read at start, when the app returns to the front, and when the account's socket reports a change, which the API sends to every open page of the account after a block or an unblock. The last list is kept in `localStorage` per account, so a start without a connection hides the same people.

<a id="further-exploration"></a>
## Further Exploration

- [Content check of generated media](../../media/media/README.md)
- [Conversation surface](../ui-chat/README.md)
- [Mobile app](../../../mobile/README.md)

<a id="model-experience"></a>
## Model Experience

None, as the package is a browser-side UI plugin layer that registers nothing model-facing.

#### KV Cache effect

None; this package neither assembles nor sends a provider request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **A block shows only in the iPhone and iPad app** — the same account still sees the person's messages on the web, on desktop and on Android, which offer no list to unblock from.
- **Only messages are hidden** — chat search results, chat titles and Æven's replies may still contain a blocked person's words.
- **Some pictures have no Report** — attachments in the composer, and pictures opened from the Files pane, from the produced-files row or inside a document.


### Dev Note

No invariant companion is published: the package holds one list read from the Aeven API and observes nothing else it could disagree with.
