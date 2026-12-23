---
description: "Bounded-concurrency map and pausable computations for Host packages: independent asynchronous work over a list with a fixed number in flight, and long loops that let other work run in between."
kind: "package-library"
---

# @aeven/concurrency

English | [中文](README.zh.md)

## Summary

`avn-concurrency` lets a package run independent asynchronous work over a list, such as one request per account or one inspection per stored session, with at most a fixed number in flight. Results come back in input order, and the first failure rejects the whole map without starting the items left. Each consumer still owns its limit, which it takes from its own configuration, and its failure handling per item. It also runs one long computation in slices of a few milliseconds, so that a loop over a long session log does not hold the event loop.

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

Use `runInSlices` for a loop whose length grows with stored data, such as the events of a session. Write the loop as a generator that yields every few dozen items; the same generator also runs synchronously through `runAtOnce`. What it reads may change during a pause, so it works on data it owns or checks again afterwards.

### Entry point

```ts
import { mapConcurrent } from '@aeven/concurrency'

declare const accounts: readonly string[]
declare function measure(account: string): Promise<number>

const sizes = await mapConcurrent(accounts, 4, async account => measure(account))
```

A per-item function that must not stop the others catches its own failures. See [`src/index.ts`](src/index.ts) and [`src/pausable.ts`](src/pausable.ts) for the exact TypeScript contract.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

`limit` workers take the next index from a shared counter until the list is used up or one call fails; each writes its result at its item's index.

`runInSlices` advances its generator until 8 ms have passed, then waits for one turn of the event loop. `Slices` is that clock for an asynchronous loop that is no generator.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | The bounded map |
| [`src/pausable.ts`](src/pausable.ts) | Computations that run at once or in slices |
| — | No runtime invariant companion is published because the map owns no event stream or shared mutable state; unit tests cover its bound, order, and failure. |
| [`tests/concurrency.spec.ts`](tests/concurrency.spec.ts) | Bound, input order, empty lists, first failure, and limit validation |
| [`tests/pausable.spec.ts`](tests/pausable.spec.ts) | Results, pauses, and failures of sliced computations |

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
