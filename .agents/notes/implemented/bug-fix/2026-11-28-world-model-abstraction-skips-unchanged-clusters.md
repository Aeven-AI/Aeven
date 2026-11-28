# Agent Note: World-model abstraction skips clusters whose policies did not change

Status: implemented

English | [中文](2026-11-28-world-model-abstraction-skips-unchanged-clusters.zh.md)

## Problem

After the shared-model output cap was lifted ([note](2026-11-28-world-model-abstraction-output-cap.md)), world-model abstraction succeeded again, and the clusters it had quarantined became eligible. On the hosted Host one account then ran nine abstraction passes back to back between 13:31 and 14:54, each over the same 81 clusters with one model call per cluster, and each re-merged 72 to 80 world models that had not meaningfully changed. Every induced policy triggers a pass (`l2.policy.induced`), and `cooldownDays: 0` lets every cluster through every pass.

## Decision

`clusterFingerprint` in the vendored `core/memory/l3/l3.ts` hashes what an abstraction reads from a cluster's policies: ids, title, trigger, procedure, verification, boundary, support, and status. After a cluster's world model is persisted, the fingerprint is stored under `l3.abstracted.<cluster key>`; a later pass skips a cluster whose fingerprint is unchanged with reason `unchanged`, before loading evidence or calling the model. Gain is left out because every reward moves it slightly without changing what the world model describes. [vendor/README.md](../../../../vendor/README.md) logs the change as local modification 44.

## Alternatives considered

- **Raise `cooldownDays`.** Rejected: it delays abstracting a cluster that did change, and the cooldown is keyed by the cluster's primary tag, so one change would block unrelated clusters sharing it.
- **Include gain in the fingerprint.** Rejected: gain moves on every reward, so nearly every pass would re-abstract every cluster again.

## Consequences

A pass after an induced policy calls the model only for clusters whose policies changed, typically the one the new policy joined. A world model's confidence still moves through feedback, which does not depend on abstraction. Evidence traces are not part of the fingerprint: a new trace changes a policy's support, which is. `tests/l3-unchanged.spec.ts` in `@aeven/memory-memos` runs `runL3` twice over unchanged policies and once after support changed; it fails on the previous code.
