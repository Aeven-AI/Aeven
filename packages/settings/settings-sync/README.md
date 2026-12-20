---
description: "Account sync Consumer for settings: every namespace its owner declares with the account reach is the same on every device of the account."
kind: "package-reference"
---

# @aeven/settings-sync

English | [中文](README.zh.md)

## Summary

Mirrors the account namespaces of each account that `ctx.sync` serves: every namespace registered with `reach: 'account'`, such as the file-sync ignore patterns, lives in the `settings/account` document, and each device applies a section another device changed through `ctx.settings.replace`. Each section carries the time it was written, so of two changes made on devices that were apart the later one stands, and a change made while the document could not open is published once it opens. A namespace the document lacks is published once the account's history arrived; otherwise the account's stored settings win over this device's. A namespace that keeps the device reach (appearance, language, default model, composer and media choices, ports, paths, provider keys, device support) never leaves the device, including one a Host keeps per account through `perAccount`. See the [account sync group](../../sync/README.md).

## Table of Contents

- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

<a id="model-experience"></a>
## Model Experience

Indirectly, through a namespace another device changed, which reaches a later request as the packages owning that setting render it; this package registers no prompt, schema, or result of its own.

#### KV Cache effect

None of its own; a changed namespace reaches a request the way a local settings edit does.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Merged per namespace** — a whole section is replaced when it changes, so two devices editing the same namespace at once keep the later section rather than merging fields within it. A section an earlier build wrote carries no time and is taken as it is.
- **The device's section is lost on first contact** — a device that joins an account whose settings document already holds a namespace adopts the account's section.
- **Shared with the group** — the rest of account sync's limits are in the [group README](../../sync/README.md#known-limitations-and-deferred-work).

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

The reach declaration lives in `@aeven/settings`; this package reads each descriptor's `synced` field from `describe()` and never keeps its own list of namespaces, so a new account-scoped setting syncs without a change here.

</details>

**Runtime invariant:** No runtime invariant companion is published because the mirror writes through `ctx.settings`, which stays the only owner of each namespace value.
