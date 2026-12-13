# Agent Note: Computer use holds input into the app the person is using

Status: implemented

English | [中文](2026-12-13-computer-use-holds-input-in-the-front-app.zh.md)

## Problem

The provider held only foreground driver calls while the person was using their computer. A background `type_text`, `set_value` or click into the app the person had in front ran at once, so its keys could land in the middle of their typing. `set_value` replaced a composer's whole text, and the skill never said to keep a draft the person had written there. The desktop runtime shipped Cua Driver 0.45.2; 0.73.7 adds stale-tree refusals for element actions, a bounded macOS capture-consent read that kept `get_window_state` from hanging, smaller screenshot options, and `agent_display`, a macOS virtual display for working off the person's screen. Claude's desktop app (6.28899.6) pauses background actions in the person's front app until they pause typing and refuses to type over existing text without an explicit overwrite.

## Decision

The desktop runtime pins Cua Driver 0.73.7. The hold settings are renamed `holdWhileActiveMs` and `holdWaitMs`, since they now cover more than foreground calls. A background input call (`click`, `double_click`, `right_click`, `drag`, `scroll`, `type_text`, `press_key`, `hotkey`, `set_value`, `invoke_menu`, or a `run_steps` containing one) into the front app waits while the person is active, up to `holdWaitMs`, and then runs: it is never denied. The front app comes from `lsappinfo` on macOS and from the foreground window's process on Windows, read by one long-lived PowerShell helper that also answers the idle-time read and starts at the first driver call, so neither read starts a process or compiles C# per call (a read takes about 3 ms on the Windows 11 VM; the helper takes about 2 s to start). A call that names no `pid` or `app` counts as acting in the app the last driver call named, since its element tokens come from that read. Linux holds no input call.

The default allowlist admits `agent_display`. The skill tells the model to keep a draft that `set_value` would replace, to read text back after entering it, to cap screenshots with `max_dimension` and read small text through `zoom`, and on macOS to move long or foreground work onto a virtual display.

## Alternatives considered

**Ask the driver for the front app.** `list_apps` reports the active app, but a call from inside the hold would add an MCP round trip and an app enumeration to every input call.

**Deny an input call when the person keeps typing.** The person asked that computer use carry no refusal wording; a wait that ends in the call running keeps the task moving.

**Claude's hard limits: no typing into terminals, links only through the browser, protected password-manager and System Settings panes.** Each adds refusal wording to the model's instructions, which Aeven's prompts do not carry.

## Consequences

On macOS every background input call costs two `lsappinfo` runs (about 15 ms) and, when the target is in front, an idle read every 250 ms while held. A held input call can run while the person is still typing once `holdWaitMs` ends. The Windows helper is a PowerShell child for the provider's lifetime. A new 0.73 driver refuses to connect to an older daemon, which the embedded mode avoids through its per-run private socket; a standalone CuaDriver.app install must be updated as a whole.
