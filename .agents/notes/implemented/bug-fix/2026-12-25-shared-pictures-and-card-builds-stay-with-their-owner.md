# Agent Note: Shared pictures and card builds stay with their owner

Status: implemented

English | [中文](2026-12-25-shared-pictures-and-card-builds-stay-with-their-owner.zh.md)

## Problem

Two Host services read files for a signed-in account from places that account may not open. `message-share` embedded the pictures a shared message names from every registered workspace of the Host, by path or by workspace address, so a message naming a picture in another account's workspace published it. `artifact-previews`, drawing the card of an app's source page, took the first `builtPages` candidate that existed beside it, following a `dist` or `build` link out of the folder. Both were found by reading the code; neither was tried against the live Host.

## Decision

`message-share` passes `buildSnapshot` only the workspaces whose `owner` is the sharing account, as `project-context` and `sandbox-policy` already select them; the session's own directory stays allowed. `artifact-previews` finds the build through `builtPage`, which accepts a candidate only when it resolves inside the source page's folder.

## Alternatives considered

- **Confine both through `workspace-files`.** Rejected for now: both read with Node directly for a browser and for sizes, and the route's confinement is per session, not per folder.

## Consequences

A shared message in a shared project still embeds pictures from the session's own directory. A page drawn for a card can still name other files of the disk in its own markup; whether the preview browser may read them was not checked and is the open part of this finding.
