---
description: "Shared resolution of the Aeven home and user-data paths for packages that need one consistent root, tilde expansion, and stable watch paths."
kind: "package-library"
---

# @aeven/home-paths

English | [中文](README.zh.md)

GUI launchers call `claimOrAttachHost` before mounting stateful plugins. A kernel lock at `runtime/host.lock` holds ownership through boot and serving; an atomic, owner-only `runtime/host.json` publishes the authenticated endpoint. Contenders reuse that endpoint or reject after the readiness deadline; a timeout never authorizes another Host. Process death releases the kernel lock, so `liveHostLease` reads a record whose process id is in use while the lock is free as left by an ended Host: the id belongs to another program, as after a restart of the machine. The lock's taker replaces that record. Persistent lock files must not be removed while Hosts can run. The record names the Host's `lifetime` and `avnVersion`: a `leased` Host belongs to the desktop shell that launched it, a `foreground` Host to the terminal that runs it. Before teardown, `withdrawHostUrl` removes the URL so contenders wait for the process to exit instead of attaching to a closing server.

A process that renders another process's `leased` Host holds `acquireHostClientLease` so that Host keeps serving after its launching shell quits. Each lease is a kernel file lock under `runtime/host-clients/`, released by the returned function or by process death. `countHostClientLeases` counts held leases and removes the files of exited holders; a free lock whose holder process is alive counts as held, because the holder creates its file before locking it.

## Summary

`avn-home-paths` resolves the single Aeven home that all user data lives under, and joins child paths onto it, so every product package agrees on where its files go. Precedence is explicit: a configured path wins, then `$AVN_HOME`, then `~/.aeven`, and an empty or whitespace-only `$AVN_HOME` counts as unset. The package also expands `~`, `~/...`, and `~\...` prefixes against the operating-system home, and canonicalizes a watch target so a native filesystem watcher gets one stable path spelling even when the final components do not exist yet. It is a library using the existing Koffi runtime for kernel locking that product packages import directly; a `cordis.yml` cannot load it.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Use these helpers wherever a package must agree with the rest of the harness about where user data lives: resolve the home once, then derive every child path from it.

### Resolving the home

```ts
import { resolveAvnHome, avnHomePath } from '@aeven/home-paths'

const home = resolveAvnHome()                // configured path, else $AVN_HOME, else ~/.aeven
const settings = avnHomePath('settings')     // join one child onto the resolved home
```

An explicit configured path has the highest precedence, then `$AVN_HOME`, then the default `~/.aeven`. An empty or whitespace-only `$AVN_HOME` is treated as unset, so a blank override never resolves the home to the current working directory.

### Locating an account's data

```ts
import { accountHomePath } from '@aeven/home-paths'

const owner = 'example-account'
const memory = accountHomePath(owner, 'memory')   // <home>/accounts/<sha256 of owner>/memory
```

Per-account state lives under `accounts/`, one directory per account named by `accountDirectoryName`: the hex SHA-256 of the account id, which is filesystem-safe for any id and does not spell it out.

### Displaying a home

For user-facing paths, render the root symbolically rather than as a machine path: the default home displays as `~/.aeven` and any configured home displays as `$AVN_HOME`. The display form never leaks an absolute machine path.

### Expanding user paths

`expandHomePath` expands a leading `~`, `~/`, or `~\` against the operating-system home and leaves everything else untouched — non-tilde paths and named-user forms such as `~alice/...` pass through unchanged.

### Canonicalizing watch paths

`canonicalizeWatchPath` gives a native filesystem watcher one canonical spelling of its target: the deepest existing ancestor is resolved through `realpath` and any missing suffix is restored, so a file or directory can be watched before it is created. This prevents Windows from treating a regular-file ancestor as ordinary absence, and prevents 8.3 short-name aliases from mixing with the long paths the native watcher backend emits.

### Opening a file only inside a folder

`openInside(root, file)` opens a regular file for reading and answers undefined when the opened file lies outside `root`: it opens first, without following a link in the path's last part, and then checks the opened file itself, on Linux by the path the kernel holds for the descriptor and elsewhere by the device and inode of the file its resolved path names. A reader that lists a folder and opens its files later uses it, so a file or parent folder swapped for a link in between is not read.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The package is built on one principle: all harness user data lives under one root, and every other helper derives from that decision.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Home resolution, path joining, display, tilde expansion, and watch-path canonicalization |
| — | No runtime invariant companion is published; this pure utility owns no event stream or mutable runtime data; its value algebra is enforced by unit tests. |

### Resolution rules

`resolveAvnHome` reads the explicit override, then `$AVN_HOME`, then falls back to the operating-system home joined with `.aeven`. The chosen value is tilde-expanded and normalized to an absolute path; `avnHomePath` joins child segments with Node's platform path rules. `avnHomeDisplay` compares the resolved path against the default root and returns the symbolic label, so a configured home never leaks its absolute path.

### Canonicalization mechanics

`canonicalizeWatchPath` walks up from the target until it finds an existing ancestor, resolves it with `realpath`, proves it is an enumerable directory, and restores the missing suffix. Errors other than absence propagate, and a missing-suffix ancestor that is not a directory is rejected.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

Read these pages when you need the launcher or the consumers that depend on a single home root.

- [Boot package](../../boot/app-boot/README.md) — the launcher that resolves the home before any plugin mounts.
- [Shell environment](../../shell/shell-env/README.md) — how `AVN_HOME` reaches model shell calls.

-----

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>


These limits define when the helpers are not the right tool. They are current package constraints, not a task backlog.

- **Expansion is deliberately narrow** — only bare `~`, `~/...`, and `~\...` use the current operating-system home; named-user forms such as `~alice/...`, environment variables, and shell expressions remain unchanged.
- **Canonicalization reads but never mutates** — `canonicalizeWatchPath` performs `realpath` probes and propagates errors other than absence; callers still own directory creation, permissions, and trust policy for the resulting path.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
