# Agent Note: A row takes its place once it has a view

Status: implemented

English | [中文](2026-12-25-a-row-takes-its-place-once-it-has-a-view.zh.md)

## Problem

In the phone app, after a reply of about 700 words the conversation stopped updating: the reply showed whole, but its action row never came and later messages did not appear until the conversation was opened again. Short replies ended correctly. No error was logged, and the events had all arrived.

`ChildList` in `mobile/src/dom/document.ts` places a child that arrives at a mounted parent by comparing native views. A transcript row that has mounted nothing yet has no view, so it was put at the end of the list, after the floor sentinel, and stayed there when it later drew. `Rows.update` in `mobile/src/dom/rows.ts` takes the children to be in flow order; with the reply's row last, the rows inserted before it counted as far above the reader and were never mounted.

## Decision

`ChildList` remembers the children it listed without a view. The next read of the order places each one that has a view by then, the way an arriving child is placed.

## Alternatives considered

- **Make `Rows.update` tolerate rows out of order.** The order is also what sibling selectors and `nextElementSibling` read, so the list itself has to be right.

## Consequences

- A child that never gets a view stays at the end and is checked on each read of the order; such children are rows that have mounted nothing, which hold no children to search.
