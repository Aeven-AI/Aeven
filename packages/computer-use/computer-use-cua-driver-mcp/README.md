---
description: "Configure local computer use with an installed Cua Driver MCP executable and exclusive provider registration."
kind: "package-reference"
---

# @aeven/computer-use-cua-driver-mcp

English | [中文](README.zh.md)

## Summary

Let the model operate the local desktop through an already installed Cua Driver. Mount this package with the computer-use service to expose the driver's own tool descriptions, arguments, and results through MCP. Installation and desktop permissions remain with Cua Driver, and no driver activates by default. The provider reserves computer use until its connection and tools finish closing; callers coordinate concurrent Sessions themselves.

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

Choose this provider when Cua Driver is already installed and configured on the same machine as Aeven. The [upstream installation and permissions guide](https://github.com/trycua/cua/blob/cua-driver-rs-v0.73.7/libs/cua-driver/README.md) owns platform setup.

### Minimal configuration

Add these rows to a composition that already provides tools and system-prompt services. Screenshots also require an attachment store and a model route declaring image input.

```yaml
- name: '@aeven/computer-use'
- name: '@aeven/computer-use-cua-driver-mcp'
  config:
    command: cua-driver
    args: [mcp]
```

| Field | Default | Meaning |
|---|---|---|
| `command` | `cua-driver` | Installed executable path or PATH command |
| `args` | `[mcp]` | Arguments passed directly without a shell |
| `embedded` | `false` | Run the driver as an embedded child of the hosting application, appending `--embedded --direct` |
| `toolCallTimeoutMs` | MCP client default | Per-call timeout override in milliseconds |
| `reconnect` | MCP client policy | Optional reconnection overrides |
| `allowedTools` | core desktop set | Raw driver tool names the model may call; the default leaves out driver configuration, updates, extension installs, `kill_app`, trajectory recording and replay, cursor styling, and deprecated tools |
| `minimumVersion` | `0.35.0` | Oldest accepted driver; an older one is not started and the setup tool asks the person to update it |
| `windowChangeTimeoutMs` | driver default (1000 on macOS) | How long the driver watches for a window an action opened; `0` made five Calculator clicks take 1.2 s instead of 2.1 s but drops focus-steal protection. Applies only when the runtime runs in the child (`embedded` or `--direct`) |
| `keyGapMs` | driver default (8) | macOS gap between synthesized keys; shorter types faster, and some apps drop keys. Same runtime condition |
| `holdWhileActiveMs` | `3000` | Hold a driver call while the person used their mouse or keyboard within this window, when the call brings a window forward or moves the real pointer, or when it clicks, types or scrolls in the app they have in front; input during or before the provider's last driver call does not count, and `0` turns the hold off |
| `holdWaitMs` | `10000` | How long a held call waits for the person to pause; a foreground call is then refused, an input call runs; `0` ends the wait at once |

Compositions pass an explicit `command` naming each platform's install location: the CuaDriver application bundle on macOS, `%LOCALAPPDATA%\Programs\Cua\cua-driver\bin\cua-driver.exe` on Windows, and `~/.local/bin/cua-driver` on Linux, the script location a user-level install writes. `AVN_CUA_DRIVER` overrides it; the installed desktop application sets it to the driver it ships, with `AVN_CUA_DRIVER_EMBEDDED=1` selecting `embedded`. Every default is an absolute path, so an absent driver takes the install-guidance path below instead of failing the composition. Every launch sets `DO_NOT_TRACK=1`, which switches off the driver's usage telemetry to Cua.

The generated [configuration catalog](../../../docs/config-catalog.md#aevencomputer-use-cua-driver-mcp) lists accepted fields. The [MCP client](../../mcp/mcp-client/README.md) owns timeout and reconnection defaults.

### Activation and ownership

`awaitStartup` defaults to `true`. With `false`, activation does not wait for the driver; tools arrive after discovery and startup failures follow the MCP reconnect policy.

The provider registers as `cua-driver-mcp` before connecting. A second computer-use provider fails activation, including another instance of this package. Failed initialization or initial tool discovery rejects this entry and releases its registration after cleanup. Later disconnects retain the registration while the MCP client reconnects or exhausts its attempt budget; unload the entry to release it.

The model sees tools under the fixed `mcp__cua-driver-mcp__` namespace. Tool names, descriptions, input schemas, canonical results, and image admission follow the existing [MCP bridge](../../mcp/mcp-client/README.md). There is no additional Aeven action catalog or provider-selection tool. The provider adds one tool of its own, `computer_use_setup`: every call asks the person for approval, then starts the driver's `permissions grant` flow. On macOS that flow launches CuaDriver through LaunchServices, so the system attributes the Accessibility and Screen Recording requests to that app and opens the matching System Settings panes. The flow is not awaited; the model re-checks with `check_permissions` and `prompt: false`. An `embedded` driver instead runs inside the hosting application's launch chain, so macOS checks that application's grants and the driver never prompts; on macOS `computer_use_setup` then requests Accessibility and Screen Recording for the hosting application through `osascript` and tells the person to switch it on and reopen it. On macOS an `embedded` driver runs as a `serve --embedded` daemon that the provider starts as its own child on a private socket and connects to through `mcp --socket`; the daemon draws the agent cursor, a pointer that shows where the model acts without moving the real one. The provider restarts a daemon that exits on its own, stops after five exits within five seconds of starting, and stops the daemon after the MCP child on unload. On Windows and Linux an embedded driver runs with `--direct` in the MCP child.

Foreground driver calls (`delivery_mode: "foreground"`, `run_steps` with `foreground_fallback`, `bring_to_front`, desktop-scope input, or a `run_script` that mentions `foreground`) are held while the person is using the computer: the provider reads the time since the last physical input (macOS `HIDIdleTime`, the GNOME idle monitor, Windows `GetLastInputInfo`) and waits for the person to pause, checking every 250 ms for up to `holdWaitMs`; if they keep going, it denies the call with a reason that tells the model to stay in the background or try again once they pause. A background input call (`click`, `double_click`, `right_click`, `drag`, `scroll`, `type_text`, `press_key`, `hotkey`, `set_value`, `invoke_menu`, or a `run_steps` with one of them) into the app the person has in front is held the same way, so its keys and clicks do not land in the middle of their typing, and it runs once they pause or the wait ends. The provider names the front app through Launch Services (`lsappinfo`) on macOS and the foreground window's process on Windows, and matches it against the call's `pid` or `app` (display name, bundle id or process name); a call that names neither counts as acting in the app the last driver call named, because its element tokens come from that read. Linux never holds input calls: a Wayland session does not name the front app. On Windows one PowerShell helper, started at the first driver call and stopped on unload, answers both reads, so a read costs no process start. Input during or before the last driver call counts as the driver's own, because a background key press resets the macOS idle timer. An unreadable idle time or front app never holds a call. Before connecting, the provider runs `<command> --version`; a driver older than `minimumVersion` is not started, and `computer_use_setup` tells the person to run `<command> update --apply` and restart Aeven. On Linux and Windows the setup tool also runs `cua-driver doctor --json` and reports every probe that is not `ok`. When `command` is an absolute path that does not exist, the provider neither reserves computer use nor starts the driver. It registers only `computer_use_setup`, whose description tells the model that computer use needs Cua Driver and whose result names the missing path and the upstream installation guide. The capability therefore stays discoverable through tool search on a machine without the driver; after installing it, the person restarts Aeven. A PATH command is not checked before spawning.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

[`src/index.ts`](src/index.ts) groups the computer-use reservation and owned MCP child into one ordered effect. Child teardown finishes before the reservation disposer runs, including during failed activation. The MCP client owns credential scrubbing, subprocess termination, tool synchronization, cancellation, and durable image projection.

No runtime invariant companion is published: the provider exposes no independent driver state to compare with its registration, and the child owns its connection and tool generations.

### Verify an installed driver

From the repository root, opt into the live compatibility test with the absolute path of a Cua Driver executable. It discovers tools, calls `check_permissions` with `prompt: false`, and verifies teardown. On macOS, `--direct` runs the runtime in the MCP process using the launching host's permissions; omit `AVN_COMPUTER_USE_MCP_ARGS` to use the default `["mcp"]` arguments.

```sh
AVN_COMPUTER_USE_MCP_EXECUTABLE=/absolute/path/to/cua-driver \
AVN_COMPUTER_USE_MCP_ARGS='["mcp","--direct"]' \
pnpm run test:e2e packages/computer-use/computer-use-cua-driver-mcp/tests/installed-driver.e2e.ts
```

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Computer-use service](../../computer-use/computer-use/README.md) — exclusive named registration.
- [MCP client](../../mcp/mcp-client/README.md) — protocol discovery, execution, and image behavior.
- [Cua Driver](https://github.com/trycua/cua/blob/cua-driver-rs-v0.73.7/libs/cua-driver/README.md) — upstream executable and platform setup.

-----

<a id="model-experience"></a>
## Model Experience

### Cua Driver tools and screenshots

#### What the model sees

The installed driver's advertised tool descriptions and input schemas appear under `mcp__cua-driver-mcp__<tool>` names. Successful calls retain ordered text and admitted screenshots; unsupported image routes receive the MCP bridge's diagnostic text. Tool calls and projected results enter the Session log through the normal execution pipeline.

#### Token effect

Registered schemas enter model requests, and tool arguments, text results, and admitted images add context until compaction. Canonical inline image bytes stay outside Session events; durable attachment references identify model-visible images.

#### KV Cache effect

Unchanged tool discovery preserves the tool-definition prefix. Catalog changes can invalidate reuse from the first changed schema onward; appended tool results preserve the preceding request prefix.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

This provider relies on the installed driver and the MCP bridge's supported capabilities.

- Desktop access requires upstream installation and platform permissions; plugin activation alone does not prove that every desktop action is permitted.
- Sessions share one desktop. Run one computer-use workflow at a time or coordinate them externally; the registration does not serialize Session actions.
- Linux does not hold background input into the app the person has in front: no Wayland interface this provider reads names that app.
- Driver upgrades can change the discovered catalog. The provider has no runtime driver switching, dedicated desktop permission UI, or Aeven action abstraction.
- Startup deadlines and rich-result restrictions follow the [MCP client's limitations](../../mcp/mcp-client/README.md#known-limitations-and-deferred-work).

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
