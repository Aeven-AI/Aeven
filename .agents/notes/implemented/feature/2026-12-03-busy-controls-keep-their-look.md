# Agent Note: A control waiting on its own request keeps its look

Status: implemented

English | [中文](2026-12-03-busy-controls-keep-their-look.zh.md)

## Problem

On 2026-12-03 the person asked to remove every grey loading state. Buttons, switches, and selects across the client set `disabled` while their own request ran, which dimmed them to 40% opacity for a moment after every press, so the interface flickered grey on ordinary clicks. Several vendor auth controls also dimmed on hover.

## Decision

A control waiting on its own request sets `aria-busy` instead of `disabled` and keeps its normal look; its press handler returns early while busy, so a second press cannot submit twice. `Button`, `Switch` (a `busy` prop), `SettingsSelect`, and the module CSS of each surface style `[aria-busy]` without dimming. `disabled` stays for controls that cannot act for another reason, such as an empty required field. The hover dimming in `ui-auth-aeven`'s vendored stylesheet is removed.

## Alternatives considered

**Keep `disabled` and restyle it without opacity.** A control that is disabled because its input is invalid would then look identical to an enabled one, and the two states need to differ.

**Show a spinner on every busy control.** Most of these requests finish in well under a second, so a spinner would flash as much as the grey did; spinners stay where the wait is long enough to read.

## Consequences

Presses no longer flicker grey. Each busy-guarded handler must check its own busy flag, because `aria-busy` does not stop the browser from delivering the click; a handler that forgets can submit twice.
