# Agent Note: Seasonal composer decoration

Status: implemented

English | [中文](2026-12-14-composer-snow.zh.md)

## Problem

The seasonal decoration needs a local end date and a way to dismiss it across conversations.

## Decision

InputBar checks the local date on mount and at midnight while the decoration is visible. The close button stores the dismissal in localStorage. The memory preferences follow Browser extension under Advanced and retain their existing account settings.

## Alternatives considered

Component state alone would restore the decoration when a new composer mounts. Account storage would carry a visual choice to other devices.

## Consequences

The dismissal survives reloads and future seasons on the same origin. Clearing browser storage also clears it.
