# Agent Note: The file bar's controls keep their places

Status: implemented

English | [中文](2026-12-19-file-bar-controls-keep-their-places.zh.md)

## Problem

Opening a file in the Files pane moved the buttons of its bar once or twice in the first second. Publish was drawn before the Host had said whether a site serves the page, and left when none did; Share and the options menu then jumped to the other side of Open with. On Aeven Web the Open with button gave way to a narrower one once the Host had said it has no desktop. Publish grew when it became Published. A press aimed at one button could land on another, or on a button that had just been replaced.

## Decision

An HTML file's bar has one order, whatever the answers. The index page carries whether the Host opens paths on a desktop, so the bar knows its way to open a file from the first render. `useBarPlaces` draws the controls that are likely, keeps the place of one an answer withdraws while the file stays open, and remembers for the visit which controls the file ended with. Open in browser shows beside the source as well as the page, so switching the view moves nothing. Publish and Published lie on one another in the button.

## Alternatives considered

- **Draw the bar once every answer is here:** nothing moves, but the controls appear late on every file.
- **Draw a control only once its answer is here:** each arriving control still moves its neighbours.

## Consequences

A file whose controls turn out fewer than expected shows an empty place in its bar the first time it opens in a visit.
