# Agent Note: Notification previews and presence by focus

Status: implemented

English | [中文](2026-12-16-notification-previews-and-focus.zh.md)

## Problem

Chat notifications rarely arrived, and the ones that did said little. [Push notifications](2026-12-10-push-notifications.md) held a notification back while any page of the owner was visible on the chat. A desktop window behind another app stays visible, so a chat left open on the desktop never notified on any device; bot runs, which run in chats nobody has open, were the only notifications most readers saw. Each notification carried the chat title and one fixed line such as "Finished".

## Decision

**Presence follows focus.** `@aeven/client-ui-push` reports the chat a page shows only while the page is visible and its window has focus, and removes the report on blur. A blur checks again after the focus move settles, so focus moving into a frame of the page keeps the report. The mobile app counts as looking whenever it is visible, because its web view need not report focus before a tap.

**A notification shows a preview.** The owner chose previews over chat names only. `@aeven/push-notify` adds `preview` to each report: plain text of the start of the turn's last reply for finished and bot-finished, and the first question or the approval's reason for needs-input. Markdown, code blocks and images are removed and the text is cut at `previewChars` (180 by default). The API accepts at most 300 characters. It shows the preview as the whole line for finished and bot-finished, after the localized "Needs your answer" line for needs-input, and ignores it for failed, whose own line stays. The notification prompt's copy now says a notification shows the start of the reply or question.

**A newer notification alerts again.** The service worker sets `renotify` with the per-chat tag, so a second moment of the same chat replaces the first and still alerts.

## Alternatives considered

- **Reply actions on the notification.** The owner chose open-only: a click opens the chat on every platform, and an inline reply would work on some platforms only.
- **Presence by visibility with a shorter expiry.** A visible but unfocused window is not being read; a shorter expiry would not change that.

## Consequences

- Reply and question text now passes through the Aeven API and the push services of Google, Apple and Mozilla; the API relays it and stores none of it.
- A Host older than this change sends no preview, and the API shows the fixed line as before; an API older than this change ignores the field.
- A desktop chat left open behind another app now notifies, like any other chat the reader is not looking at.
