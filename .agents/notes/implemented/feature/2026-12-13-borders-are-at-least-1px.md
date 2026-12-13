# Agent Note: Borders, rings, and divider lines are at least 1px

Status: implemented

English | [中文](2026-12-13-borders-are-at-least-1px.zh.md)

## Problem

The web UI drew neutral borders, the elevation stroke, and filled divider lines at 0.5px, and the ui-theme elevation spec rejected any neutral solid border or filled divider wider than that, keeping a debt registry for the 1px ones. The product owner does not want 0.5px lines anywhere. The rule also failed `main`: a project-offer checkbox drawn at 1px broke the sweep.

## Decision

Every border, outline, box-shadow ring (including `--dsw-elevation-stroke`), and line-sized height or width under `packages/` and `apps/` draws at 1px or wider; the 0.5px declarations became 1px. The elevation spec's hairline sweep and its two debt registries are replaced by one check that rejects any sub-pixel line in a package stylesheet. Offset drop shadows such as `0 0.5px 0.5px` are not lines and stay. `docs/web-styling.md` states the 1px floor.

This supersedes the 0.5px weight recorded in [the elevation stroke note](2026-09-01-web-elevation-stroke-shadows.md) and [the popup rim note](2026-09-13-popup-rim-and-one-control-cell.md).

## Alternatives considered

**Record the checkbox as border debt.** It fixed the test but kept a rule that pushes every new border toward 0.5px.

## Consequences

Outlines and separators read heavier on high-density screens. Inline styles in TypeScript (the subscription sign-in screen, the code view, the About window) were converted too; the spec scans stylesheets only.
