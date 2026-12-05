# Agent Note: A separate font size for mobile devices

Status: implemented

English | [中文](2026-12-05-mobile-font-size.zh.md)

## Problem

On 2026-12-05 the owner asked for a second font size setting for mobile, defaulting to 17 px, that overrides the regular font size on mobile devices. The Appearance section had one `fontSize` value, applied the same way on every device.

## Decision

- **A second field in the same namespace.** The `ui-theme` settings section gains `mobileFontSize`, an integer from 12 through 24 px that defaults to 17 px. Each row writes only its own field.
- **Input hardware decides what counts as mobile.** A device is mobile when it matches `(hover: none) and (pointer: coarse)`, a touch screen without hover. A narrow desktop window does not match, so it keeps the regular size.
- **One applied size.** `ThemeSnapshot.fontSize` is the size this device applies, and `regularFontSize` and `mobileFontSize` carry the stored values for the rows. ui-layout's presenter and the terminal keep reading `fontSize` unchanged. The runtime republishes when the device starts or stops matching the mobile query and the applied size changes.
- **First paint picks the size too.** The Host boot script embeds both sizes and evaluates the mobile query before writing the root font size, so a phone never paints the regular size first.

## Alternatives considered

- **A viewport-width breakpoint (`max-width: 640px`).** A narrowed desktop window would switch sizes while being resized.
- **Show only the row that applies on the current device.** Both rows stay visible everywhere so the mobile size can be set from a desktop.

## Consequences

Sections stored before this change read `mobileFontSize` from the schema default, so every phone and tablet starts at 17 px instead of the regular size. An iPad with a trackpad or a touch laptop matches hover or a fine pointer and keeps the regular size.

## Verification

`pnpm run build`, `pnpm run check:ci`, and `pnpm run test`; the `ui-theme` specs cover the boot script, the runtime's mobile switching, the Host defaults, and the mobile row.
