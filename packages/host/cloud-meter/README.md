---
description: "Hosted-Host metering of Aeven Cloud work: jailed CPU time, account storage and own-model turns reported to the Aeven API, and the gate that stops new cloud work once an account's credit is spent."
kind: "package-reference"
---

# @aeven/cloud-meter

English | [中文](README.zh.md)

## Summary

`@aeven/cloud-meter` bills the cloud work a hosted Host does for each account to that account's Aeven credit. It meters three things under the account a turn acts for (`Session.actor`: the session owner, or in a shared project's chat the member who started the turn), whose Aeven credential pays:

- the CPU seconds of the account's jailed commands, from `sandbox-jail/usage`;
- the bytes of the account's folder, measured once a day, leaving out directories the Host cannot read;
- each turn on a provider whose inference the Aeven API does not bill.

It sends them to `POST /api/cloud/meter/charges`, where the Aeven API prices them from its `cloud` configuration, applies the plan discount and charges the plan allowance first, then the purchased balance. An account the API reports as unfunded or signed out starts no jailed command and no turn on an unbilled provider. Reports the API has not taken are kept in a file, so a Host restart loses none of them.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

The `avn-hosted-app` bundle mounts it when `AVN_CLOUD_BILLING=1`, with `apiUrl` from `AEVEN_API_URL` and `accountsRoot` set to the jail's accounts folder. Turn the variable on once the Aeven API serves `/api/cloud/meter`; prices and discounts are edited there, not here.

### Configuration

| Field | Default | Effect |
| --- | --- | --- |
| `apiUrl` | required | Aeven API origin the reports and quotes go to. |
| `credentialRefs` | `[AEVEN_TOKEN]` | Credentials holding each owner's Aeven session, presented in order until the API stops answering `401`. The `avn-hosted-app` bundle states `[AEVEN_REFRESH_TOKEN, AEVEN_TOKEN]`, so the refresh token the connection stores per account keeps reports accepted after the account's last page has closed. |
| `flushIntervalMs` | `60000` | Milliseconds between sends of the queued reports. |
| `quoteTtlMs` | `60000` | Milliseconds an owner's funding answer stays fresh. |
| `accountsRoot` | none | Directory whose children are account folders named by owner; omitted, storage is not metered. |
| `storageIntervalMs` | `86400000` | Milliseconds between storage measurements; the first runs one minute after start. |
| `billedProviders` | the `@aeven/llm-aeven` provider (`aeven-cloud`) | Providers whose turns the Aeven API bills as inference; turns on any other provider are metered. The default is read from `llm-aeven`'s own constant. |
| `maxQueuedPerOwner` | `10000` | Reports kept per owner while the API is unreachable; the oldest are dropped first. |
| `queueFile` | none | File that keeps the unsent reports across Host restarts; the `avn-hosted-app` bundle states `cloud-meter/queue.json` in the AVN home. Omitted, they live in memory. |
| `refusedRetryMs` | `3600000` | Milliseconds before reports go out again under credentials the API refused without calling the account signed out. Changed credentials send at the next interval. |
| `accountConcurrency` | `8` | Owners whose reports are sent, or whose folders are measured, at once, so one slow owner does not hold back the others. |

### What an unfunded or signed-out account sees

A jailed command fails with `SANDBOX_UNAVAILABLE`, and a turn on an unbilled provider fails before its model request. Both carry the same message, telling the user to add credit or upgrade the plan, or to sign in again when the account has no signed-in session left. The latter stops a bot or scheduled run that outlives its account's last sign-in, whose work nothing could be billed for. An unreachable API, or an owner without a token, admits the work, and the reports wait in the queue.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

### Reports and ids

CPU seconds add up per owner until the next send, which turns them into one `sandbox` report with a random id. A turn's id is `turn:<session id>:<turn>`, and a storage report names its UTC day; a day's report still waiting makes a later measurement of that day add nothing. A report keeps its id until the API accepts it, so a report resent after a failed request is charged once; the API's ledger is keyed on the account and that id, and on the day for storage. A `400` answer drops the batch, because resending it cannot succeed; a `401` moves to the owner's next credential, and any other failure keeps the batch. A report the API answers as `failed` was not charged and stays queued under its id.

When the API calls an owner signed out, the owner's reports wait until the credentials change, which a sign-in on this Host does, until a quote of the owner is accepted, which finds a sign-in on another device, or until the owner has other usage to report. A storage report of the same size on a later day is not other usage. `queueFile` keeps a digest of what was refused, so a restart does not ask again. Reports refused for another reason, such as an expired token, wait until the credentials change or `refusedRetryMs` has passed. Waiting storage reports are replaced by the newest one, because the API reads only an account's latest measurement.

### Stopping and restarting

`queueFile` is written before each send, after each send that changed the queue, and when the plugin stops. On a stop the plugin first emits `sandbox-jail/report-usage`, which the jail answers synchronously with the CPU seconds it has not reported: the two plugins stop together, and the jail's own last report would find no listener. With `queueFile`, stopping does not wait on the API, and the next start sends what was kept; a report that was delivered but still in the file is charged once, by its id. A file that cannot be read is renamed beside itself with an error in the log.

### Funding

`GET /api/cloud/meter` answers `funded`, and so does every accepted send. A `401` whose body states `reason: "signed_out"` means the account has no session left and refuses new work until `credentials/session-updated` reports new credentials; any other `401`, such as an expired token, keeps the last answer. The answer is cached per owner for `quoteTtlMs`. `sandbox-jail/admit` is synchronous, so it answers from the cached quote and refreshes a stale one for the next command; the `agent/request` listener awaits the quote before a turn's first request.

### Folder limit

The quote also carries `storage`: the bytes and files the owner's folder may hold, which is the storage the plan includes, or the larger limit of a grace period after a downgrade. `sandbox-jail/disk-limit` answers it from the cached quote in KiB, and the jail's quota step applies it on the owner's next command when the quota record states another limit. Before the first quote of an owner, and while the API is unreachable, no answer is given, so the folder keeps the limit it has.

### Source map

| File | Role |
| --- | --- |
| [`src/index.ts`](src/index.ts) | Plugin entry: config, the report queue, quotes, the jail and turn listeners, storage measurement |
| [`tests/cloud-meter.spec.ts`](tests/cloud-meter.spec.ts) | Reports, resends, the funding gate and storage against a scripted API and a stand-in `du` |
| — | No runtime invariant companion is published; the plugin keeps a send queue and a quote cache whose authority is the Aeven API's ledger, so no second local observation can contradict them. |

</details>

-----

<a id="model-experience"></a>
## Model Experience

### Refusal of an unfunded or signed-out account

#### What the model sees

The plugin registers no tool, schema, or prompt section. For an account the Aeven API reports as unfunded, a jailed command's tool result carries `SANDBOX_UNAVAILABLE` with this message, and a turn on an unbilled provider fails before its model request with the same text:

##### Refusal message

```markdown
This account's Aeven credit is used up, so Aeven Cloud cannot run this. Add credit or upgrade the plan in Settings, Account, to continue.
```

##### Signed-out refusal message

```markdown
This account is signed out of Æven, so Æven Cloud cannot run this. Sign in again to continue.
```

#### Token effect

None while the account is funded and signed in; a refused command adds this one sentence to its tool result.

#### KV Cache effect

Prefix-stable: the plugin changes no request content, and a refusal is appended as a tool result.

## Known Limitations and Deferred Work

- **A Host that is killed loses its last interval**: usage since the last write of `queueFile`, at most `flushIntervalMs` plus the jail's `usageIntervalMs`, is gone when the process ends without stopping.
- **CPU time, not wall-clock**: a command that waits or sleeps costs nothing while it waits, and a command using both CPUs of its account's limit counts double.
- **Storage is measured with `du -sk`**, the disk space a folder takes: each account folder is walked once a day, which takes longer as folders grow. A directory the Host user cannot enter, such as a `0700` temporary folder a jailed command created, is left out of the total `du` prints, so such folders are not billed.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
