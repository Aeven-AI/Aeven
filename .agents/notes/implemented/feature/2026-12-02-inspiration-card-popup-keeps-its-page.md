# Agent Note: An Inspiration card's popup keeps its page mounted

Status: implemented

English | [中文](2026-12-02-inspiration-card-popup-keeps-its-page.zh.md)

## Problem

Opening an Inspiration card moved the address to the card's start address, such as `/inspiration/instagram-original`, which had its own `conversation.start` entry. The slot renderer keys an entry by its identity, so the move unmounted the category grid and mounted a new one under the popup: every clip restarted and every card showed its spinner again, which read as a page reload.

## Decision

`StartAddressClaim` gains `page`, the registered start address whose `conversation.start` entry shows the claimed address, and `UiWorkspace.startPage()` returns it as the page key. Each Inspiration category registers one entry at its own address, and its card pattern claims `page: <category address>`, so opening or closing a card's popup re-renders the same mounted grid.

## Alternatives considered

- **Key keyed-slot entries by component instead of entry identity.** Rejected: the renderer's error boundary relies on a fresh mount when the winning entry changes, and every keyed slot would start keeping state across entries.
- **Keep each card's settled picture state in module memory.** Rejected: the remount would still restart clips and re-run every card's effects.

## Consequences

Any start address can show another registered address's page. A claim whose `page` names an address with no `conversation.start` entry shows the slot's fallback, as an unregistered key does.

## Verification

In Aeven Dev, open `/inspiration` and click a card: the popup opens at the card's address and the grid's card elements stay the same DOM nodes.
