# Agent Note: Ask for device control in the chat and let the model give it up

Status: implemented

English | [中文](2026-12-01-device-access-asked-in-chat.zh.md)

## Problem

Model control of simulators and emulators is the `agentAccessEnabled` consent of `@aeven/device`. The only control that changed it was the "Allow the model to control devices" switch in the Device pane's setup dialog, and the pane shows that dialog only until setup is completed or while device support is off. A user who left the switch off could never grant access afterwards, a user who turned it on could never revoke it, and the device tools told the model to send the user to a pane switch that was no longer shown.

## Decision

`@aeven/tool-device` asks instead of refusing. While access is off, `device_list`, `device_open`, `device_screenshot`, and `device_close` ask the user through `ctx.userQuestions` whether Æven may control their simulators and emulators. "Allow" calls `ctx.devices.configure({ agentAccessEnabled: true })`, the same standing consent the setup switch writes, and the call continues; "Not now", a typed answer, or a deployment without a question answerer fails the call with `DEVICE_NO_ACCESS`, and a typed answer reaches the model verbatim. A fifth tool, `device_revoke_access`, calls `configure({ agentAccessEnabled: false })` when the user asks the model to stop; the model cannot grant access to itself. No regular-mode control was added.

## Alternatives considered

- **The approval card (`ctx.approval`).** Rejected: its grants are one call or one session, and its note tells the user that allowing applies to one call, while device consent starts the agent-device daemon and outlives the call. A question states the standing effect in its own text.
- **A switch in the Device pane or in Settings.** Rejected for now: regular-mode UI was to stay unchanged.
- **Reopening setup from Developer mode.** Rejected: users without Developer mode would still have no way to change the consent.

## Consequences

The consent stays one setting with one enforcement point in `DeviceService`, now changeable after setup from the chat in both directions. The question text and its options are English host strings, as the browser hand-off question is. Turning device support itself off after setup still has no control. The model sees one more tool entry.
