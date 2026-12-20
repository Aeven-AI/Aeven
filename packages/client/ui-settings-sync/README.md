---
description: "Settings → Sync: this device's switch, protecting the account with a passkey, and the account's devices; and the passkey popup."
kind: "package-reference"
---

# @aeven/client-ui-settings-sync

English | [中文](README.zh.md)

## Summary

The Settings section over the `sync` Remote, refreshed by the forwarded `sync/status` event: this device's switch, the upload meter, the passkey switch, which turns protection on only after a confirmation that the user acknowledges the data cannot be recovered without a device or the passkey, and the passkey count, unlocking, and the account's devices. A `shell.overlay` popup offers protection after a sign-in on the page (the reader's `signedInThisPage`), asks for the passkey while this device is locked, and asks before syncing under a key the relay took back; it reads the status at most every two seconds. The Sync page and the rows in Account → Security read it at most twice a second, and only while the reader sees them or a passkey step runs. Dismissing a question hides it on this device for the signed-in reader, through browser storage keyed by user id: declining protection for 90 days, unlocking for 7 days, and the key-taken-back question for 1 day; finishing a step is not a dismissal. After a passkey sign-in whose prompt also unlocked the account, the popup takes that unlock from the reader's `takePasskeyUnlock` once, hands it to `unlockFromSignIn`, and asks for the passkey only if the device is still locked afterwards. A passkey step opens its page in the system browser from the click. In Account → Security a passkey that only unlocks (`signIn: false`) offers "Use to sign in", which starts an `upgrade` step for it. Copy lives in the `settings.sync` dictionaries (English, Chinese, Spanish). See the [account sync group](../../sync/README.md).

The upload counter and progress bar appear while uploads are pending. Download catch-up keeps the status at Syncing; an idle device shows Up to date without an empty counter. A muted status icon opens a standard menu with failure details and a retry action.

Conversation preparation shows the complete discovered backlog separately from upload batches. The status stays syncing while conversation preparation, queued uploads, or download catch-up remain. Device-list changes refresh the list independently of upload status, and overlapping notifications share one active read and one pending refresh. The device list is read-only. A laptop-minimal-check icon marks this device with a localized tooltip and accessible label; laptop-minimal marks other devices. Add a passkey keeps its black background on hover.

## Table of Contents

- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

<a id="model-experience"></a>
## Model Experience

None, as account sync moves stored data between devices and adds nothing to model requests. Imported conversations and memory reach a model only through the packages that already own them.

#### KV Cache effect

None.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Shared with the group** — the limits of account sync are listed once in the [group README](../../sync/README.md#known-limitations-and-deferred-work).

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>

**Runtime invariant:** No runtime invariant companion is published because a Client presentation package renders the injected sync snapshot and owns no runtime relation.
