# Agent Note: The sidebar browser draws the agent pointer inside the page, and hands it to the toolbar

Status: implemented

English | [中文](2026-12-03-sidebar-browser-pointer-in-page.zh.md)

## Problem

The sidebar browser drew the agent pointer in the app window over the `<webview>`, while the Aeven extension draws the same overlay inside the page it drives. The owner compared the two on 2026-12-03 and judged the extension's pointer better in four ways: in the sidebar, the pointer jumped (`reposition`, no glide) to follow the element it last touched every time the page scrolled; it stayed on screen through the agent's whole turn, even while the agent thought for minutes; and it could stutter, because the app window that animated it was also rendering the streaming chat. The fourth point was the opposite request: the pointer had to keep travelling to the address field, back, forward, refresh, and the three-dot menu's rows, and every action had to run only after its pointer animation.

## Decision

Page steps (`move`, `click`, `type`, `scroll`, `cancel`) draw inside the guest's page through its debugger, exactly as the extension's tabs do: `presentCursorInPage` in `@aeven/browser-engine` is now the one implementation, used by `ChromeTab` and by the desktop's guest target. The pointer therefore animates in the page's renderer, stays where it is when the page scrolls, and fades after the overlay's 20-second idle time. Toolbar steps keep the column overlay in the app window, which now fades after the same 20 seconds and is never held.

Before drawing a page step, the shell asks the window: the window answers whether the guest is on screen (a hidden pane draws nothing and is not waited for) and where its own pointer stood, then hides it; the page's pointer enters from that point, which can lie above the viewport, so the arrow glides down from the toolbar control it pressed. Before a toolbar gesture, the pane withdraws the page's pointer through `webview.executeJavaScript` and starts its own from the point where the page's pointer stood. The page-scroll reporter and its IPC channel, which only fed the re-anchoring, are gone.

While the agent acts in a sidebar tab, a pill copied from the extension's status tag, without its glow, names the step; a handoff shows "Æven needs your input" and the turn's end shows "Æven finished" for four seconds.

## Alternatives considered

**Keep one window-drawn pointer and only drop the scroll re-anchoring and the hold.** That fixes two of the four complaints, but the pointer would still animate on the app window's busy main thread.

**Draw everything in the page.** The page cannot draw over the pane's toolbar, so the pointer could no longer press refresh or open the menu, which the owner required.

## Consequences

The sidebar and the extension share one page-cursor implementation, and the pointer stays on its element when the page scrolls. Each page step costs one IPC round trip, because the shell asks the window before drawing, and toolbar steps keep a separate overlay, so two paths draw the pointer.
