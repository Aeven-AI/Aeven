# Agent Note: Archiving the open chat keeps it open in archive mode

Status: implemented

English | [中文](2026-12-03-archived-session-stays-open.zh.md)

## Problem

On 2026-12-03 the person asked that archiving the chat on screen leave it on screen, marked "This session is archived. Unarchive it to continue.", and that Archive be the last item of the session popup. The workspace navigation replaced an archived current selection with a new chat, and the conversation header repeated Fork, Archive, and Unarchive from the sidebar row's menu.

## Decision

`UiWorkspace.archiveSession` leaves the current selection in place; the conversation reads as archived behind its Unarchive bar. The replace-on-archive bookkeeping in `ui-workspace/src/client/navigation.ts` (`clearArchivedCurrent` and its three markers) is removed. The conversation header's options keep Export and Move and no longer offer Fork, Archive, or Unarchive, which the sidebar row's menu holds with Archive last.

## Alternatives considered

**Keep replacing the archived chat but show a toast.** The person wanted to stay on the chat they archived, not be moved away from it.

## Consequences

An archived chat can be read in place and unarchived from its bar. Starting a new chat after archiving is an explicit New Session action. The header has fewer options, so Fork is reachable only from the sidebar row's menu.
