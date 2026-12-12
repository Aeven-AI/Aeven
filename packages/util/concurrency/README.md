---
description: "Bounded-concurrency map for Host and browser packages that run independent asynchronous work over a list with a fixed number in flight."
kind: "package-library"
---

# @aeven/concurrency

English | [中文](README.zh.md)

## Summary

`avn-concurrency` lets a package run independent asynchronous work over a list, such as one request per account or one inspection per stored session, with at most a fixed number in flight. Results come back in input order, and the first failure rejects the whole map without starting the items left. Each consumer still owns its limit, which it takes from its own configuration, and its failure handling per item.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

### When to use it

Use `mapConcurrent` when the items are independent and a sequential loop would wait on each in turn. Work that must stay ordered for one owner, such as the reports of one account, stays sequential inside the per-item function.

### Entry point

```ts
import { mapConcurrent } from '@aeven/concurrency'

declare const accounts: readonly string[]
declare function measure(account: string): Promise<number>

const sizes = await mapConcurrent(accounts, 4, async account => measure(account))
```

A per-item function that must not stop the others catches its own failures. See [`src/index.ts`](src/index.ts) for the exact TypeScript contract.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

`limit` workers take the next index from a shared counter until the list is used up or one call fails; each writes its result at its item's index.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | The bounded map |
| — | No runtime invariant companion is published because the map owns no event stream or shared mutable state; unit tests cover its bound, order, and failure. |
| [`tests/concurrency.spec.ts`](tests/concurrency.spec.ts) | Bound, input order, empty lists, first failure, and limit validation |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Utility package map](../README.md) — the other primitives shared across package groups.

-----

<a id="model-experience"></a>
## Model Experience

None, as this in-process helper registers nothing model-facing.

#### KV Cache effect

Nothing here enters a model request, so provider cache reuse is unaffected.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **No cancellation of work in flight** — after a failure, calls already running finish on their own; a consumer that must stop them passes its own `AbortSignal` into the per-item function.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
